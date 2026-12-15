import { fetchJson } from "../lib/fetch.js";
import { unixSecondsToIsoWithSourceOffset } from "../lib/time.js";
import type { RuntimeEnv } from "../lib/runtimeEnv.js";
import type { CalendarEvent, GameVersionInfo } from "../types.js";
import { classifyGachaEvent, extractGachaFeatured, isGachaEventTitle } from "./gacha.js";
import { SILVERPALACE_CALENDARS, type SilverPalaceCalendar } from "./silverpalaceCalendar.js";

// 白银之城 (Silver Palace, Happy Elements). The CN official site serves its news
// feed as JSON: a list (title, desc, category, show_time) plus one detail call per
// item for the HTML body. Banner and activity notices carry their window in a
// 「◇【开放时间】/【活动时间】」 section, e.g.
//   ◆ 服务器开放后 ~ 2027年1月4日 11:59:59（服务器时间）
//   ◆ 1.0版本更新后 ~ 2027年1月25日5:59:59（UTC+8）

const SILVERPALACE_DEFAULT_API_BASE = "https://www.silverpalace.cn/server/index.php";
const SILVERPALACE_SOURCE_TZ_OFFSET = "+08:00";
const SILVERPALACE_LANG = "zh-cn";
// Detail calls are one subrequest each; only recent notices can still be running.
const SILVERPALACE_MAX_DETAILS = 12;
const SILVERPALACE_DETAIL_LOOKBACK_SECONDS = 120 * 24 * 3600;
const SNAPSHOT_TTL_MS = 5 * 60 * 1000;

export type SilverPalaceNewsItem = {
  id?: string | number;
  title?: string;
  desc?: string;
  category?: string;
  banner_img?: string;
  cover?: string;
  show_time?: number | string;
  publish_date?: string;
};

export type SilverPalaceNotice = SilverPalaceNewsItem & {
  // HTML body from news_detail; absent when the detail was not fetched.
  content?: string;
};

type NewsListResponse = {
  code?: number;
  data?: { list?: SilverPalaceNewsItem[]; total_page?: number };
};

type NewsDetailResponse = {
  code?: number;
  data?: SilverPalaceNewsItem & { content?: string };
};

// Paid shop items, battle pass, top-up refunds and the image-only calendar are not activities.
const EXCLUDED_TITLE_WORDS = ["礼包", "行令", "充值", "返还", "日历", "上新", "商店", "测试"];

function normalizeText(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&amp;/gi, "&");
}

export function silverPalaceContentLines(html: string): string[] {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr|section)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .split("\n")
    .map((line) => normalizeText(line))
    .filter(Boolean);
}

function toSeconds(input: unknown): number | null {
  const n = typeof input === "number" ? input : Number(input);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

function offsetToMinutes(offset: string): number {
  const m = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(offset);
  if (!m) return 8 * 60;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? "0"));
}

function isoFromSeconds(seconds: number): string {
  return unixSecondsToIsoWithSourceOffset(seconds, SILVERPALACE_SOURCE_TZ_OFFSET);
}

/**
 * Parses one absolute date-time such as 「2027年1月4日 11:59:59（服务器时间）」,
 * 「2027/2/17 3:59:59(服务器时间)」 or 「2027年1月25日5:59:59（UTC+8）」 into epoch
 * seconds. Server time is UTC+8.
 */
export function parseSilverPalaceDateTime(raw: string): number | null {
  const text = raw.replace(/\s+/g, " ");
  const m =
    /(\d{4})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})\s*日?\s*(?:(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*(\d{2}))?)?/.exec(
      text
    );
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [hour, minute, second] = [Number(m[4] ?? "0"), Number(m[5] ?? "0"), Number(m[6] ?? "0")];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  const utcOffset = /UTC\s*([+-]\d{1,2}(?::?\d{2})?)/i.exec(text.slice(m.index + m[0].length))?.[1];
  const offsetMinutes = utcOffset ? offsetToMinutes(utcOffset) : 8 * 60;
  const ms = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000;
  const check = new Date(ms + offsetMinutes * 60_000);
  if (check.getUTCDate() !== day) return null;
  return Math.trunc(ms / 1000);
}

export type SilverPalaceWindowStart =
  | { kind: "absolute"; seconds: number }
  // 「1.0版本更新后」
  | { kind: "version"; version: string }
  // 「服务器开放后」: the launch of the game (or of the server after maintenance).
  | { kind: "launch" };

export type SilverPalaceWindowEnd =
  | { kind: "absolute"; seconds: number }
  | { kind: "relative"; text: string };

export type SilverPalaceWindow = {
  start: SilverPalaceWindowStart;
  end: SilverPalaceWindowEnd;
};

/** Parses a 「START ~ END」 window line. Returns null when either side is not understood. */
export function parseSilverPalaceWindowText(text: string): SilverPalaceWindow | null {
  const cleaned = normalizeText(text.replace(/^[◆◇●•·\-\s]+/, ""));
  const parts = cleaned.split(/\s*(?:~|～|〜|至)\s*/);
  if (parts.length < 2) return null;
  const startRaw = parts[0]!;
  const endRaw = parts.slice(1).join("~");

  let start: SilverPalaceWindowStart | null = null;
  const version = /(\d+\.\d+)\s*版本(?:更新|开启|上线)/.exec(startRaw)?.[1];
  const startSeconds = parseSilverPalaceDateTime(startRaw);
  if (startSeconds != null) start = { kind: "absolute", seconds: startSeconds };
  else if (version) start = { kind: "version", version };
  else if (/(?:服务器|游戏)?(?:开放|开服|维护)后|公测开启/.test(startRaw)) start = { kind: "launch" };
  if (!start) return null;

  let end: SilverPalaceWindowEnd | null = null;
  const endSeconds = parseSilverPalaceDateTime(endRaw);
  if (endSeconds != null) end = { kind: "absolute", seconds: endSeconds };
  else if (/版本结束|长期|常驻|永久/.test(endRaw)) {
    end = { kind: "relative", text: normalizeText(endRaw.replace(/[（(][^）)]*[）)]\s*$/, "")) };
  }
  if (!end) return null;
  return { start, end };
}

const WINDOW_HEADING = /【[^】]*(?:开放|活动|开启|上架|卡池|破幕)时间[^】]*】/;

/** Finds the notice's window: the first line after a 「◇【…时间】」 heading (or on the same line). */
export function extractSilverPalaceWindow(contentHtml: string): SilverPalaceWindow | null {
  const lines = silverPalaceContentLines(contentHtml);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const heading = WINDOW_HEADING.exec(line);
    if (!heading) continue;
    const sameLine = line.slice((heading.index ?? 0) + heading[0].length).replace(/^[：:\s]+/, "");
    const candidates = sameLine ? [sameLine] : [];
    candidates.push(...lines.slice(i + 1, i + 3));
    for (const candidate of candidates) {
      const window = parseSilverPalaceWindowText(candidate);
      if (window) return window;
    }
  }
  return null;
}

export function isSilverPalaceActivityTitle(title: string): boolean {
  if (!title) return false;
  if (isGachaEventTitle("silverpalace", title)) return true;
  return !EXCLUDED_TITLE_WORDS.some((word) => title.includes(word));
}

/** 「…2026年12月14日11:00正式开服」 in the launch FAQ or launch notice. */
function findLaunchSeconds(notices: SilverPalaceNotice[]): number | null {
  for (const notice of notices) {
    for (const text of [notice.desc ?? "", notice.content ?? ""]) {
      const plain = silverPalaceContentLines(text).join(" ");
      const m = /(\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*\d{1,2}\s*[:：]\s*\d{2})\s*(?:正式)?(?:开服|上线|开启公测)/.exec(plain);
      if (m) {
        const seconds = parseSilverPalaceDateTime(m[1]!);
        if (seconds != null) return seconds;
      }
    }
  }
  return null;
}

type MaintenanceWindow = { version: string; startSeconds: number; endSeconds: number };

/** 「X.Y版本更新维护…」 notices: the maintenance ends the previous version and starts X.Y. */
function findVersionMaintenance(notices: SilverPalaceNotice[]): MaintenanceWindow[] {
  const out: MaintenanceWindow[] = [];
  for (const notice of notices) {
    const title = normalizeText(notice.title ?? "");
    const version = /(\d+\.\d+)\s*版本.*(?:更新|维护)/.exec(title)?.[1];
    if (!version || !notice.content) continue;
    const lines = silverPalaceContentLines(notice.content);
    for (let i = 0; i < lines.length; i++) {
      if (!/维护时间/.test(lines[i]!)) continue;
      const text = [lines[i]!.replace(/^.*?维护时间[】\]]?[：:]?/, ""), lines[i + 1] ?? ""].join(" ");
      const parts = text.split(/\s*(?:~|～|〜|至|-)\s*/);
      const start = parseSilverPalaceDateTime(parts[0] ?? "");
      if (start == null) continue;
      let end = parseSilverPalaceDateTime(parts[1] ?? "");
      if (end == null) {
        // 「2027年1月25日 06:00 ~ 12:00」: same-day end time.
        const hm = /^(\d{1,2})\s*[:：]\s*(\d{2})/.exec((parts[1] ?? "").trim());
        if (hm) {
          const startOfDay = start - ((start + 8 * 3600) % 86_400);
          end = startOfDay + Number(hm[1]) * 3600 + Number(hm[2]) * 60;
        }
      }
      if (end != null && end > start) {
        out.push({ version, startSeconds: start, endSeconds: end });
        break;
      }
    }
  }
  return out;
}

export type SilverPalaceVersionWindow = {
  version: string;
  startSeconds: number;
  endSeconds: number;
};

function compareVersions(a: string, b: string): number {
  const [aMajor, aMinor] = a.split(".").map(Number);
  const [bMajor, bMinor] = b.split(".").map(Number);
  return (aMajor! - bMajor!) || (aMinor! - bMinor!);
}

// 「05:59:59」 ends belong to the 06:00 update.
function roundUpEndSecond(seconds: number): number {
  return seconds % 60 === 59 ? seconds + 1 : seconds;
}

/**
 * Builds version windows from the notices. A version's end is the most common
 * end of its 「X.Y版本更新后 ~ END」 activities (the battle pass runs longer, so
 * the plurality wins; ties take the earliest), or the next version's maintenance.
 * Its start is the launch (1.0), its own maintenance, or the previous version's end.
 */
export function buildSilverPalaceVersionWindows(notices: SilverPalaceNotice[]): SilverPalaceVersionWindow[] {
  const endsByVersion = new Map<string, number[]>();
  const firstShownByVersion = new Map<string, number>();
  for (const notice of notices) {
    if (!notice.content) continue;
    const window = extractSilverPalaceWindow(notice.content);
    if (window?.start.kind !== "version") continue;
    const version = window.start.version;
    const shown = toSeconds(notice.show_time);
    if (shown != null) {
      firstShownByVersion.set(version, Math.min(firstShownByVersion.get(version) ?? shown, shown));
    }
    if (window.end.kind !== "absolute") continue;
    const ends = endsByVersion.get(version) ?? [];
    ends.push(roundUpEndSecond(window.end.seconds));
    endsByVersion.set(version, ends);
  }

  const maintenance = findVersionMaintenance(notices);
  const launch = findLaunchSeconds(notices);
  const versions = [...new Set([...endsByVersion.keys(), ...maintenance.map((m) => m.version)])].sort(compareVersions);

  const out: SilverPalaceVersionWindow[] = [];
  for (const version of versions) {
    const ownMaintenance = maintenance.find((m) => m.version === version);
    const previous = out[out.length - 1];
    const startSeconds =
      ownMaintenance?.endSeconds ??
      (version === "1.0" ? launch : null) ??
      previous?.endSeconds ??
      firstShownByVersion.get(version) ??
      null;

    const next = versions[versions.indexOf(version) + 1];
    const nextMaintenance = next ? maintenance.find((m) => m.version === next) : undefined;
    let endSeconds: number | null = nextMaintenance?.startSeconds ?? null;
    if (endSeconds == null) {
      const counts = new Map<number, number>();
      for (const end of endsByVersion.get(version) ?? []) counts.set(end, (counts.get(end) ?? 0) + 1);
      const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
      endSeconds = ranked[0]?.[0] ?? null;
    }
    if (startSeconds == null || endSeconds == null || endSeconds <= startSeconds) continue;
    out.push({ version, startSeconds, endSeconds });
  }
  return out;
}

export function pickSilverPalaceVersion(
  windows: SilverPalaceVersionWindow[],
  nowSeconds: number
): SilverPalaceVersionWindow | null {
  const active = windows.filter((w) => w.startSeconds <= nowSeconds && nowSeconds < w.endSeconds);
  if (active.length > 0) return active.sort((a, b) => b.startSeconds - a.startSeconds)[0]!;
  const upcoming = windows.filter((w) => w.startSeconds > nowSeconds).sort((a, b) => a.startSeconds - b.startSeconds);
  if (upcoming.length > 0) return upcoming[0]!;
  return [...windows].sort((a, b) => b.endSeconds - a.endSeconds)[0] ?? null;
}

// 「「短途旅行指南」活动说明」, 「血色圣像，枝头的玫瑰」限时剧目开场 -> bare activity name.
function activityKey(title: string): string {
  return title
    .replace(/限时(?:剧目|独白)(?:开场|开启)?|活动说明|说明|活动|开启|开场/g, "")
    .replace(/[「」『』“”"，,、·・•\s]/g, "");
}

function rangesOverlap(a: CalendarEvent, startMs: number, endMs: number): boolean {
  const aStart = Date.parse(a.start_time);
  const aEnd = a.end_time ? Date.parse(a.end_time) : Number.POSITIVE_INFINITY;
  return aStart < endMs && startMs < aEnd;
}

/**
 * Events transcribed from the 版本日历 image. An official notice that covers the
 * same activity (same name, or a banner featuring the same character in an
 * overlapping window) replaces the transcribed entry.
 */
export function buildSilverPalaceCalendarEvents(
  official: CalendarEvent[],
  calendars: SilverPalaceCalendar[] = SILVERPALACE_CALENDARS
): CalendarEvent[] {
  const officialKeys = official.map((event) => activityKey(event.title)).filter(Boolean);
  const out: CalendarEvent[] = [];
  for (const calendar of calendars) {
    for (const entry of calendar.entries) {
      const startMs = Date.parse(entry.start);
      const endMs = Date.parse(entry.end);
      const key = activityKey(entry.title);
      const sameName = officialKeys.some((k) => k === key || (k.length >= 3 && key.includes(k)) || (key.length >= 3 && k.includes(key)));
      if (sameName) continue;
      if (entry.gacha) {
        const names = entry.gacha.featured.characters;
        const covered = official.some((event) => {
          if (!event.is_gacha || !rangesOverlap(event, startMs, endMs)) return false;
          const featured = event.gacha_featured ?? extractGachaFeatured("silverpalace", event.title, event.content);
          return names.some((name) => featured.characters.includes(name));
        });
        if (covered) continue;
      }

      const note = [
        `<p>来源：官方「版本日历」图片（${calendar.version}版本「${calendar.name}」）。</p>`,
        "<p>日历只标注日期，具体时刻按版本更新 / 每日 04:00 刷新推定",
        entry.estimatedEnd ? "，结束时间按日历条长度估算" : "",
        "，以游戏内为准。</p>",
      ].join("");
      out.push({
        id: `silverpalace:calendar:${entry.slug}`,
        title: entry.title,
        start_time: entry.start,
        end_time: entry.end,
        is_gacha: Boolean(entry.gacha),
        gacha_kind: entry.gacha?.kind,
        gacha_featured: entry.gacha?.featured,
        content: note,
        linkUrl: `https://www.silverpalace.cn/zh-cn/newsDetail?id=${calendar.noticeId}`,
      });
    }
  }
  return out;
}

/** Turns fetched notices into calendar events. */
export function buildSilverPalaceEvents(
  notices: SilverPalaceNotice[],
  calendars: SilverPalaceCalendar[] = SILVERPALACE_CALENDARS
): CalendarEvent[] {
  const versions = buildSilverPalaceVersionWindows(notices);
  const launch = findLaunchSeconds(notices);
  const out: CalendarEvent[] = [];

  for (const notice of notices) {
    const title = normalizeText(notice.title ?? "");
    const content = notice.content;
    if (!title || !content || notice.category === "news") continue;
    if (!isSilverPalaceActivityTitle(title)) continue;

    const window = extractSilverPalaceWindow(content);
    if (!window) continue;

    const shown = toSeconds(notice.show_time);
    let startSeconds: number | null;
    switch (window.start.kind) {
      case "absolute":
        startSeconds = window.start.seconds;
        break;
      case "version": {
        const version = window.start.version;
        startSeconds = versions.find((w) => w.version === version)?.startSeconds ?? (version === "1.0" ? launch : null) ?? shown;
        break;
      }
      case "launch": {
        // The latest version start at or before the notice went live (banners are posted shortly before opening).
        const candidates = versions.filter((w) => shown == null || w.startSeconds <= shown + 2 * 86_400);
        startSeconds = candidates.length > 0 ? candidates[candidates.length - 1]!.startSeconds : (launch ?? shown);
        break;
      }
    }
    if (startSeconds == null) continue;

    const endSeconds = window.end.kind === "absolute" ? window.end.seconds : null;
    if (endSeconds != null && endSeconds <= startSeconds) continue;

    const gachaKind = classifyGachaEvent("silverpalace", title, content);
    const isGacha = isGachaEventTitle("silverpalace", title);
    const event: CalendarEvent = {
      id: `silverpalace:${notice.id ?? `${title}:${startSeconds}`}`,
      title,
      start_time: isoFromSeconds(startSeconds),
      end_time: endSeconds != null ? isoFromSeconds(endSeconds) : null,
      is_gacha: isGacha,
      gacha_kind: isGacha ? gachaKind : undefined,
      banner: notice.banner_img || notice.cover || undefined,
      content,
      linkUrl: notice.id != null ? `https://www.silverpalace.cn/zh-cn/newsDetail?id=${notice.id}` : undefined,
    };
    if (window.end.kind === "relative") {
      event.end_time_kind = "relative";
      event.end_time_text = window.end.text;
    }
    out.push(event);
  }

  out.push(...buildSilverPalaceCalendarEvents(out, calendars));
  return out.sort(
    (a, b) =>
      Date.parse(a.start_time) - Date.parse(b.start_time) ||
      String(a.title).localeCompare(String(b.title), "zh-Hans-CN")
  );
}

export function buildSilverPalaceVersionInfo(
  notices: SilverPalaceNotice[],
  nowMs: number = Date.now()
): GameVersionInfo | null {
  const picked = pickSilverPalaceVersion(buildSilverPalaceVersionWindows(notices), Math.trunc(nowMs / 1000));
  if (!picked) return null;
  const name = SILVERPALACE_CALENDARS.find((calendar) => calendar.version === picked.version)?.name;
  return {
    game: "silverpalace",
    version: picked.version,
    ...(name ? { title: `${picked.version}版本「${name}」` } : {}),
    start_time: isoFromSeconds(picked.startSeconds),
    end_time: isoFromSeconds(picked.endSeconds),
  };
}

function apiBase(env: RuntimeEnv): string {
  return (env.SILVERPALACE_API_BASE_URL ?? SILVERPALACE_DEFAULT_API_BASE).replace(/\/+$/, "");
}

async function fetchNewsList(env: RuntimeEnv, type: string): Promise<SilverPalaceNewsItem[]> {
  const url = `${apiBase(env)}/home/news_list?lang=${SILVERPALACE_LANG}&type=${type}&page=1&size=30`;
  const res = await fetchJson<NewsListResponse>(url, { timeoutMs: 12_000 });
  if (res.code !== 0 || !Array.isArray(res.data?.list)) {
    throw new Error(`Silver Palace news_list(${type}) returned code ${String(res.code)}`);
  }
  return res.data!.list!;
}

async function fetchNewsDetail(env: RuntimeEnv, id: string | number): Promise<string | undefined> {
  const url = `${apiBase(env)}/home/news_detail?id=${encodeURIComponent(String(id))}&lang=${SILVERPALACE_LANG}`;
  const res = await fetchJson<NewsDetailResponse>(url, { timeoutMs: 12_000 });
  const content = res.data?.content;
  return res.code === 0 && typeof content === "string" ? content : undefined;
}

function needsDetail(item: SilverPalaceNewsItem, nowSeconds: number): boolean {
  const shown = toSeconds(item.show_time);
  if (shown == null || shown < nowSeconds - SILVERPALACE_DETAIL_LOOKBACK_SECONDS) return false;
  const title = normalizeText(item.title ?? "");
  if (item.category === "events") return isSilverPalaceActivityTitle(title);
  // Announcements only matter for version maintenance windows.
  return /\d+\.\d+\s*版本.*(?:更新|维护)/.test(title);
}

async function fetchSilverPalaceNoticesUncached(env: RuntimeEnv): Promise<SilverPalaceNotice[]> {
  const [events, announcements] = await Promise.all([
    fetchNewsList(env, "events"),
    fetchNewsList(env, "announcements"),
  ]);
  const nowSeconds = Math.trunc(Date.now() / 1000);
  const items = [...events, ...announcements];
  const detailTargets = items
    .filter((item) => item.id != null && needsDetail(item, nowSeconds))
    .sort((a, b) => (toSeconds(b.show_time) ?? 0) - (toSeconds(a.show_time) ?? 0))
    .slice(0, SILVERPALACE_MAX_DETAILS);

  const details = new Map<string, string | undefined>();
  await Promise.all(
    detailTargets.map(async (item) => {
      // One failed detail drops that notice, not the whole game.
      const content = await fetchNewsDetail(env, item.id!).catch(() => undefined);
      details.set(String(item.id), content);
    })
  );

  return items.map((item) => ({ ...item, content: details.get(String(item.id)) }));
}

// Events and version refreshes run together; share one upstream snapshot between them.
let snapshotCache: { key: string; expiresAt: number; promise: Promise<SilverPalaceNotice[]> } | null = null;

export async function fetchSilverPalaceNotices(env: RuntimeEnv = {}): Promise<SilverPalaceNotice[]> {
  const key = apiBase(env);
  const now = Date.now();
  if (snapshotCache && snapshotCache.key === key && snapshotCache.expiresAt > now) {
    return await snapshotCache.promise;
  }
  const promise = fetchSilverPalaceNoticesUncached(env);
  snapshotCache = { key, expiresAt: now + SNAPSHOT_TTL_MS, promise };
  promise.catch(() => {
    if (snapshotCache?.promise === promise) snapshotCache = null;
  });
  return await promise;
}

export function resetSilverPalaceSnapshotCache(): void {
  snapshotCache = null;
}

export async function fetchSilverPalaceEvents(env: RuntimeEnv = {}): Promise<CalendarEvent[]> {
  return buildSilverPalaceEvents(await fetchSilverPalaceNotices(env));
}

export async function fetchSilverPalaceCurrentVersion(env: RuntimeEnv = {}): Promise<GameVersionInfo | null> {
  return buildSilverPalaceVersionInfo(await fetchSilverPalaceNotices(env));
}

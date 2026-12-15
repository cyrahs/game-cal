import type { RuntimeEnv } from "../lib/runtimeEnv.js";
import type { CalendarEvent, GameVersionInfo } from "../types.js";
import { classifyGachaEvent, isGachaEventTitle } from "./gacha.js";
import { fetchAzurPromiliaNotices } from "./azurpromiliaSource.js";

/**
 * 蓝色星原：旅谣 (Azur Promilia, Manjuu). Public launch 2026-11-26 (CN).
 *
 * Source: the official site's notice board (azurpromilia.manjuu.com/home/news).
 * Banner (观测) notices carry an explicit 「✦观测时间✦」 window; update
 * maintenance notices carry the 「✦ 维护时间 ✦」 window that resolves
 * 「X月X日更新维护后」 starts. The game has no version numbers, so there is no
 * version info (like Snowbreak).
 */

export type AzurPromiliaNotice = {
  id: string;
  title: string;
  // "notice" | "news" | "activity"
  type?: string;
  // Publish time (epoch ms).
  startTime: number;
  // Rendered notice body (HTML fragment from the official CDN).
  html: string;
};

type DatePoint = { year: number; month: number; day: number; hour: number; minute: number };

type MaintenanceWindow = { start: DatePoint; end: DatePoint };

const SOURCE_TZ_OFFSET = "+08:00";
const SOURCE_TZ_OFFSET_MS = 8 * 3600 * 1000;
// Public launch opened at 10:00 (UTC+8); later 「开服后」 starts fall back to it.
const LAUNCH_HOUR = 10;
// Typical update maintenance window when the maintenance notice is not available.
const DEFAULT_MAINTENANCE_START_HOUR = 6;
const DEFAULT_MAINTENANCE_END_HOUR = 11;

export const AZURPROMILIA_NEWS_DETAIL_URL = "https://azurpromilia.manjuu.com/home/news/detail/";

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&amp;/gi, "&");
}

/** The notice body as trimmed text lines (one per paragraph / line break). */
export function noticeHtmlToLines(html: string): string[] {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style[\s\S]*?<\/style>/gi, "\n")
    .replace(/<title[\s\S]*?<\/title>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|figure)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(text)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** The notice body without the document wrapper (`<html><head>…<body>`). */
export function noticeBodyHtml(html: string): string {
  const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html;
  return body.replace(/<style[\s\S]*?<\/style>/gi, "").trim();
}

function firstImageSrc(html: string): string | undefined {
  return /<img[^>]+src=['"]([^'"]+)['"]/i.exec(html)?.[1]?.trim() || undefined;
}

function publishDate(ms: number): DatePoint {
  const d = new Date(ms + SOURCE_TZ_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

function inferYear(month: number, anchor: DatePoint): number {
  // Notices are published shortly before the dates they mention; handle the year turn.
  if (month < anchor.month && anchor.month - month >= 6) return anchor.year + 1;
  if (month > anchor.month && month - anchor.month >= 6) return anchor.year - 1;
  return anchor.year;
}

function isValidDate(p: DatePoint): boolean {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute));
  return (
    d.getUTCFullYear() === p.year &&
    d.getUTCMonth() + 1 === p.month &&
    d.getUTCDate() === p.day &&
    d.getUTCHours() === p.hour &&
    d.getUTCMinutes() === p.minute
  );
}

function dateKey(p: Pick<DatePoint, "year" | "month" | "day">): string {
  return `${p.year}-${p.month}-${p.day}`;
}

function toIso(p: DatePoint): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:00${SOURCE_TZ_OFFSET}`;
}

type ParsedPoint = {
  date: Omit<DatePoint, "hour" | "minute">;
  time: { hour: number; minute: number } | null;
  // 「开服后」 / 「维护后」 / 「维护前」 style anchors without a clock time.
  anchor: "launch" | "after-maintenance" | "before-maintenance" | null;
};

function parsePoint(raw: string, anchor: DatePoint): ParsedPoint | null {
  const s = raw.replace(/\s+/g, "");
  const date = /(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/.exec(s) ?? /(?:(\d{4})[./-])?(\d{1,2})[./-](\d{1,2})/.exec(s);
  if (!date) return null;
  const month = Number(date[2]);
  const day = Number(date[3]);
  const year = date[1] ? Number(date[1]) : inferYear(month, anchor);
  const rest = s.slice((date.index ?? 0) + date[0].length);
  const hm = /(\d{1,2})[:：](\d{2})/.exec(rest);
  const time = hm ? { hour: Number(hm[1]), minute: Number(hm[2]) } : null;
  let kind: ParsedPoint["anchor"] = null;
  if (/开服/.test(rest)) kind = "launch";
  else if (/(?:维护|更新)后/.test(rest)) kind = "after-maintenance";
  else if (/(?:维护|更新)前/.test(rest)) kind = "before-maintenance";
  const p: DatePoint = { year, month, day, hour: time?.hour ?? 0, minute: time?.minute ?? 0 };
  if (time && time.hour === 24 && time.minute === 0) {
    // 24:00 = next day 00:00
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    return {
      date: { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() },
      time: { hour: 0, minute: 0 },
      anchor: kind,
    };
  }
  if (!isValidDate(p)) return null;
  return { date: { year, month, day }, time, anchor: kind };
}

function splitRange(raw: string): [string, string] | null {
  const m = /^(.+?)\s*(?:-|~|～|至|—|–)\s*(.+)$/.exec(raw.trim());
  if (!m) return null;
  return [m[1]!, m[2]!];
}

/** Lines right after a 「✦ xx时间 ✦」 heading, or inline 「xx时间：A - B」 lines. */
function findTimeRanges(lines: string[], heading: RegExp): string[] {
  const ranges: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const inline = new RegExp(`^${heading.source}\\s*[：:]\\s*(.+)$`).exec(line.replace(/[✦◆◇●]/g, "").trim());
    if (inline && splitRange(inline[inline.length - 1]!)) {
      ranges.push(inline[inline.length - 1]!);
      continue;
    }
    const bare = line.replace(/[✦◆◇【】\s]/g, "");
    if (new RegExp(`^${heading.source}$`).test(bare)) {
      const next = lines[i + 1];
      if (next && splitRange(next)) ranges.push(next);
    }
  }
  return ranges;
}

/** Update maintenance windows keyed by their date, from 「✦ 维护时间 ✦」 sections. */
export function parseMaintenanceWindows(notices: readonly AzurPromiliaNotice[]): Map<string, MaintenanceWindow> {
  const windows = new Map<string, MaintenanceWindow>();
  for (const notice of notices) {
    if (!/维护/.test(notice.title)) continue;
    const anchor = publishDate(notice.startTime);
    for (const raw of findTimeRanges(noticeHtmlToLines(notice.html), /维护时间/)) {
      const range = splitRange(raw);
      if (!range) continue;
      const a = parsePoint(range[0], anchor);
      const b = parsePoint(range[1], anchor);
      if (!a?.time || !b?.time) continue;
      const start = { ...a.date, ...a.time };
      const end = { ...b.date, ...b.time };
      windows.set(dateKey(start), { start, end });
    }
  }
  return windows;
}

function resolvePoint(
  p: ParsedPoint,
  side: "start" | "end",
  maintenance: ReadonlyMap<string, MaintenanceWindow>
): string {
  if (p.time) return toIso({ ...p.date, ...p.time });
  const window = maintenance.get(dateKey(p.date));
  if (p.anchor === "launch") return toIso({ ...p.date, hour: LAUNCH_HOUR, minute: 0 });
  if (p.anchor === "before-maintenance") {
    return toIso(window?.start ?? { ...p.date, hour: DEFAULT_MAINTENANCE_START_HOUR, minute: 0 });
  }
  if (p.anchor === "after-maintenance") {
    return toIso(window?.end ?? { ...p.date, hour: DEFAULT_MAINTENANCE_END_HOUR, minute: 0 });
  }
  // A bare date: the start of that day, or (as an end) the end of that day.
  return side === "start"
    ? toIso({ ...p.date, hour: 0, minute: 0 })
    : toIso({ ...p.date, hour: 23, minute: 59 });
}

const EVENT_TIME_HEADING = /(?:观测|活动|开放|兑换|领取)时间/;

// Notices whose time sections are not in-game activities (maintenance, rate
// disclosures, pre-download, off-game campaigns).
const EXCLUDED_TITLE = /概率公示|维护|停机|预下载|激励计划|企业微信|防沉迷/;

function isWantedNotice(notice: AzurPromiliaNotice): boolean {
  if (isGachaEventTitle("azurpromilia", notice.title)) return true;
  return !EXCLUDED_TITLE.test(notice.title);
}

function cleanTitle(title: string): string {
  return title.replace(/^《蓝色星原：旅谣》\s*/, "").replace(/\s+/g, " ").trim();
}

/**
 * Calendar events from official notices: banners (观测) and any activity notice
 * with an explicit time section.
 */
export function buildAzurPromiliaEvents(notices: readonly AzurPromiliaNotice[]): CalendarEvent[] {
  const maintenance = parseMaintenanceWindows(notices);
  const events: CalendarEvent[] = [];
  const seen = new Set<string>();

  for (const notice of notices) {
    if (!isWantedNotice(notice)) continue;
    const lines = noticeHtmlToLines(notice.html);
    const raw = findTimeRanges(lines, EVENT_TIME_HEADING)[0];
    if (!raw) continue;
    const range = splitRange(raw);
    if (!range) continue;
    const anchor = publishDate(notice.startTime);
    const a = parsePoint(range[0], anchor);
    const b = parsePoint(range[1], anchor);
    if (!a || !b) continue;
    const start_time = resolvePoint(a, "start", maintenance);
    const end_time = resolvePoint(b, "end", maintenance);
    if (Date.parse(end_time) <= Date.parse(start_time)) continue;

    const title = cleanTitle(notice.title);
    const key = `${title}|${start_time}|${end_time}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const content = noticeBodyHtml(notice.html);
    const event: CalendarEvent = {
      id: notice.id,
      title,
      start_time,
      end_time,
      content,
      banner: firstImageSrc(content),
      linkUrl: `${AZURPROMILIA_NEWS_DETAIL_URL}${notice.id}/`,
    };
    if (isGachaEventTitle("azurpromilia", title)) {
      event.is_gacha = true;
      event.gacha_kind = classifyGachaEvent("azurpromilia", title, content);
    }
    events.push(event);
  }

  // Version activities listed in update notices; a notice with its own time
  // section (same name) wins.
  const named = new Set(events.map((e) => activityName(e.title)));
  for (const notice of notices) {
    for (const event of parseUpdateActivities(notice, maintenance)) {
      if (named.has(activityName(event.title))) continue;
      named.add(activityName(event.title));
      events.push(event);
    }
  }

  return events.sort((x, y) => Date.parse(x.start_time) - Date.parse(y.start_time));
}

function activityName(title: string): string {
  // 「祖灵战歌」活动说明 / 「祖灵战歌」即将开启 / 祖灵战歌 → 祖灵战歌
  const quoted = /「([^」]+)」/.exec(title)?.[1];
  return (quoted ?? title).replace(/\s+/g, "");
}

function escapeHtml(input: string): string {
  return input.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The 「● 全新活动」 list of an update maintenance notice. The site never posts
 * the in-game activity notices, but these version activities run from the end
 * of that maintenance until the next update: the same notice names it in its
 * compensation window (「…更新维护后 - 2027年1月5日更新维护前」), and activities
 * close at the 03:59 daily reset that morning (e.g. 「祖灵战歌」 ends
 * 2027-01-05 03:59 per its in-game notice).
 */
export function parseUpdateActivities(
  notice: AzurPromiliaNotice,
  maintenance: ReadonlyMap<string, MaintenanceWindow>
): CalendarEvent[] {
  if (!/更新维护/.test(notice.title)) return [];
  const lines = noticeHtmlToLines(notice.html);
  const headingIndex = lines.findIndex((l) => /^[●•]\s*全新活动\s*$/.test(l));
  if (headingIndex < 0) return [];

  const anchor = publishDate(notice.startTime);
  const window = findTimeRanges(lines, /维护时间/)
    .map((raw) => splitRange(raw))
    .map((range) => (range ? parsePoint(range[1], anchor) : null))
    .find((p) => p?.time);
  const fallbackDay = /(\d{1,2})月(\d{1,2})日/.exec(notice.title);
  let start: string | null = null;
  if (window?.time) start = toIso({ ...window.date, ...window.time });
  else if (fallbackDay) {
    const month = Number(fallbackDay[1]);
    const day = Number(fallbackDay[2]);
    const known = maintenance.get(dateKey({ year: inferYear(month, anchor), month, day }));
    start = toIso(known?.end ?? { year: inferYear(month, anchor), month, day, hour: DEFAULT_MAINTENANCE_END_HOUR, minute: 0 });
  }
  if (!start) return [];

  // The next update: the earliest 「X月X日更新维护前」 after this update starts.
  const ends = lines
    .flatMap((l) => [...l.matchAll(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日\s*(?:版本)?更新(?:维护)?前/g)])
    .map((m): DatePoint => {
      const month = Number(m[2]);
      return { year: m[1] ? Number(m[1]) : inferYear(month, anchor), month, day: Number(m[3]), hour: 3, minute: 59 };
    })
    .filter((p) => isValidDate(p))
    .map((p) => toIso(p))
    .filter((iso) => Date.parse(iso) > Date.parse(start!))
    .sort((x, y) => Date.parse(x) - Date.parse(y));
  const end = ends[0];
  if (!end) return [];

  const events: CalendarEvent[] = [];
  let current: { name: string; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    events.push({
      id: `${notice.id}#${current.name}`,
      title: current.name,
      start_time: start!,
      end_time: end,
      content: current.lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
      linkUrl: `${AZURPROMILIA_NEWS_DETAIL_URL}${notice.id}/`,
    });
  };
  for (const line of lines.slice(headingIndex + 1)) {
    if (/^[●•✦]/.test(line)) break;
    const name = /^「([^」]+)」$/.exec(line)?.[1];
    if (name) {
      flush();
      current = { name, lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return events;
}

export async function fetchAzurPromiliaEvents(env: RuntimeEnv = {}): Promise<CalendarEvent[]> {
  const notices = await fetchAzurPromiliaNotices(env);
  return buildAzurPromiliaEvents(notices);
}

export async function fetchAzurPromiliaCurrentVersion(_env: RuntimeEnv = {}): Promise<GameVersionInfo | null> {
  // No version numbers upstream (updates are named by date), so no version bar.
  return null;
}

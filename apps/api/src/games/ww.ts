import { fetchJson } from "../lib/fetch.js";
import { toIsoWithSourceOffset, unixSecondsToIsoWithSourceOffset } from "../lib/time.js";
import type { RuntimeEnv } from "../lib/runtimeEnv.js";
import type { CalendarEvent, GameVersionInfo } from "../types.js";
import { classifyGachaEvent, isGachaEventTitle } from "./gacha.js";

type WwOfficialNoticeItem = {
  id?: string | number;
  tabTitle?: string;
  startTimeMs?: string | number;
  endTimeMs?: string | number;
  category?: string | number;
  tag?: string | number;
  permanent?: string | number;
  tabBanner?: string | null;
  foldBanner?: string | null;
  content?: string;
};

type WwOfficialNoticeResponse = {
  game?: WwOfficialNoticeItem[];
  activity?: WwOfficialNoticeItem[];
  recommend?: WwOfficialNoticeItem[];
};

const WW_NOTICE_DEFAULT =
  "https://aki-gm-resources-back.aki-game.com/gamenotice/G152/76402e5b20be2c39f095a152090afddc/zh-Hans.json";
const WW_SOURCE_TZ_OFFSET = "+08:00";
const WW_INCLUDED_CATEGORIES = new Set<number>([2, 3]);

const WW_IGNORE_TITLE_WORDS = [
  "回归系统",
  "回馈系统",
  "快速体验",
  "签到工具",
  "版本活动笔记",
  "版本活动日历",
  "版本内容说明",
  "已知问题",
  "更新说明",
  "调整公告",
  "反馈",
  "防沉迷",
  "公平运营",
  "社区资讯",
  "官方录播",
];

const WW_PROMOTION_TITLE_WORDS = [
  "首充双倍",
  "限时特惠",
  "特别上架",
  "限时上架",
  "折扣上架",
  "商城礼包",
  "礼包",
  "周度演算卡",
  "先约电台",
];

const WW_VERSION_NOTICE_INCLUDE_WORDS = [
  "版本内容说明",
  "版本更新说明",
  "版本更新公告",
];

const WW_VERSION_NOTICE_EXCLUDE_WORDS = [
  "版本活动笔记",
  "已知问题",
  "维护预告",
];

function stableHash64(input: string): string {
  // FNV-1a 64-bit. Fast, deterministic, and works in both Node and Workers.
  // (Avoids importing Node builtins, since this file is typechecked in the worker package too.)
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;

  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }

  return hash.toString(16).padStart(16, "0");
}

function stableEventIdFromTitleAndStartTime(title: string, startTime: string): string {
  return stableHash64(`${title}|${startTime}`);
}

function parseMs(input: string | number | undefined): number | null {
  if (input == null) return null;
  const n = typeof input === "number" ? input : Number(input);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.trunc(n);
}

function parseIntLike(input: string | number | undefined): number | null {
  if (input == null) return null;
  const n = typeof input === "number" ? input : Number(input);
  if (!Number.isFinite(n)) return null;
  return Math.trunc(n);
}

function msToIsoWithSourceOffset(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return unixSecondsToIsoWithSourceOffset(seconds, WW_SOURCE_TZ_OFFSET);
}

function sourceYearFromMs(ms: number): number {
  const shiftedMs = ms + 8 * 60 * 60 * 1000;
  return new Date(shiftedMs).getUTCFullYear();
}

function stripHtml(input: string | undefined): string {
  return (input ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h\d|li|tr)>/gi, "\n")
    .replace(/<(p|div|h\d|li|tr)[^>]*>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, "\"")
    .replace(/&lsquo;|&rsquo;/g, "'")
    .replace(/&mdash;|&ndash;/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function pickBanner(item: WwOfficialNoticeItem): string | undefined {
  const tab = item.tabBanner?.trim();
  if (tab) return tab;
  const fold = item.foldBanner?.trim();
  if (fold) return fold;
  return undefined;
}

function normalizeTitle(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function hasPermanentAvailabilityText(text: string): boolean {
  return /(?:永久开放|常驻活动|常驻玩法)/.test(text);
}

function hasLimitedRewardText(text: string): boolean {
  return /(?:限时奖励|限时.*奖励|奖励.*限时|奖励领取期间|限时.*领取)/.test(text);
}

function shouldIgnorePermanentOnlyWwItem(item: WwOfficialNoticeItem): boolean {
  const text = stripHtml(item.content);
  const timeSection = extractWwTimeSection(text);
  if (!timeSection || !hasPermanentAvailabilityText(timeSection)) return false;
  if (hasLimitedRewardText(text)) return false;

  const startMs = parseMs(item.startTimeMs);
  const fallbackYear = startMs == null ? new Date().getFullYear() : sourceYearFromMs(startMs);
  const parsed = parseTimeRangeFromContent(item.content, { fallbackYear });
  return parsed.endIso == null;
}

function isLimitedWwWebActivity(item: WwOfficialNoticeItem, title: string): boolean {
  if (!title.includes("网页活动")) return false;

  const text = stripHtml(item.content);
  if (!/(?:奖励|可得|可获|兑换)/.test(text)) return false;

  const startMs = parseMs(item.startTimeMs);
  const fallbackYear = startMs == null ? new Date().getFullYear() : sourceYearFromMs(startMs);
  return parseTimeRangeFromContent(item.content, { fallbackYear, title }).endIso != null;
}

function shouldIgnoreWwItem(
  item: WwOfficialNoticeItem,
  opts: { title: string }
): boolean {
  const category = parseIntLike(item.category);
  const tag = parseIntLike(item.tag);
  const normalizedTitle = normalizeTitle(opts.title);
  const isIncludedCategory =
    category != null &&
    (WW_INCLUDED_CATEGORIES.has(category) ||
      (category === 4 && tag === 10) ||
      (category === 1 && isLimitedWwWebActivity(item, normalizedTitle)));
  if (!isIncludedCategory) return true;

  const permanent = parseIntLike(item.permanent);
  if (permanent === 1) return true;
  if (isGachaEventTitle("ww", normalizedTitle)) return false;
  // Feature guides such as 【先行体验】功能说明 describe a system, not a limited activity.
  if (normalizedTitle.includes("功能说明") && !extractWwTimeSection(stripHtml(item.content))) return true;
  if (shouldIgnorePermanentOnlyWwItem(item)) return true;
  if (WW_IGNORE_TITLE_WORDS.some((w) => normalizedTitle.includes(w))) return true;
  if (WW_PROMOTION_TITLE_WORDS.some((w) => normalizedTitle.includes(w))) return true;

  return false;
}

function isWwVersionNoticeTitle(title: string): boolean {
  const normalized = normalizeTitle(title);
  if (!normalized) return false;
  if (WW_VERSION_NOTICE_EXCLUDE_WORDS.some((w) => normalized.includes(w))) return false;
  return WW_VERSION_NOTICE_INCLUDE_WORDS.some((w) => normalized.includes(w));
}

function extractWwVersionLabel(title: string): string | null {
  const normalized = normalizeTitle(title);
  if (!normalized) return null;

  const quoted = /[「“"]([^「」”"]+)[」”"]/.exec(normalized);
  if (quoted?.[1]) return `「${quoted[1].trim()}」`;

  const numeric = /(\d+(?:\.\d+)+)\s*版本/.exec(normalized);
  if (numeric?.[1]) return numeric[1];

  const fromVPrefix = /\bV(\d+(?:\.\d+)+)\b/i.exec(normalized);
  if (fromVPrefix?.[1]) return fromVPrefix[1];

  return null;
}

type WwParsedTimeRange = {
  startIso: string | null;
  endIso: string | null;
};

const WW_TIME_SECTION_LABELS = ["活动时间", "唤取时间", "开放时间", "领取时间", "开启时间"];
const WW_MAINTENANCE_TIME_SECTION_LABELS = ["更新维护时间", "维护时间"];
const WW_TIME_SECTION_BOUNDARY_LABELS = [
  "参与条件",
  "活动介绍",
  "活动奖励",
  "活动说明",
  "活动规则",
  "活动内容",
  "活动任务",
  "活动商店",
  "开放条件",
  "解锁条件",
  "注意事项",
  "玩法说明",
  "任务说明",
  "奖励说明",
  "概率说明",
  "活动内数据统计",
];
const WW_DATE_TIME_PATTERN =
  String.raw`(?:\d{4}\s*[\/.\-年]\s*\d{1,2}\s*[\/.\-月]\s*\d{1,2}\s*日?\s*\d{1,2}\s*[:：]\s*\d{2}(?::\s*\d{2})?|\d{1,2}\s*月\s*\d{1,2}\s*日?\s*\d{1,2}\s*[:：]\s*\d{2}(?::\s*\d{2})?)`;
const WW_RANGE_SEPARATOR_PATTERN = String.raw`(?:-|~|～|至|到|—|–|\u2013|\u2014)`;
const WW_EXPLICIT_TIME_RANGE_RE = new RegExp(
  `(${WW_DATE_TIME_PATTERN})\\s*${WW_RANGE_SEPARATOR_PATTERN}\\s*(${WW_DATE_TIME_PATTERN})`
);
const WW_FUZZY_START_TIME_RANGE_RE = new RegExp(
  `${WW_RANGE_SEPARATOR_PATTERN}\\s*(${WW_DATE_TIME_PATTERN})`
);
const WW_SINGLE_START_TIME_RE = new RegExp(
  `(?:活动时间|唤取时间|开放时间|领取时间|开启时间)\\s*为?\\s*[：:]?\\s*(${WW_DATE_TIME_PATTERN})`
);
const WW_CHALLENGE_CYCLE_VERSION_RANGE_RE = new RegExp(
  String.raw`周期[^。；;]{0,60}?持续时间为[：:\s]*((?:\d+(?:\.\d+)+)\s*版本\s*${WW_RANGE_SEPARATOR_PATTERN}\s*(?:\d+(?:\.\d+)+)\s*版本)`
);

function extractWwTitleTokens(title: string | undefined): string[] {
  const normalized = normalizeTitle(title ?? "");
  if (!normalized) return [];

  const out = new Set<string>();
  for (const match of normalized.matchAll(/[\[【「]([^\]】」]+)[\]】」]/g)) {
    const token = normalizeTitle(match[1] ?? "");
    if (token.length >= 2) out.add(token);
  }

  return [...out];
}

function collectWwTimeSectionStarts(text: string): Array<{ idx: number; label: string }> {
  const starts: Array<{ idx: number; label: string }> = [];
  for (const label of WW_TIME_SECTION_LABELS) {
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const idx = text.indexOf(label, searchFrom);
      if (idx < 0) break;
      starts.push({ idx, label });
      searchFrom = idx + label.length;
    }
  }

  return starts.sort((a, b) => a.idx - b.idx);
}

function extractWwTimeSection(text: string, opts: { title?: string } = {}): string {
  const starts = collectWwTimeSectionStarts(text);

  const titleTokens = extractWwTitleTokens(opts.title);
  const first =
    titleTokens.length > 0
      ? starts.find(({ idx }) => {
          const prefix = text.slice(Math.max(0, idx - 36), idx);
          return titleTokens.some((token) => prefix.includes(token));
        }) ?? starts[0]
      : starts[0];
  if (!first) return "";

  // The time window is normally immediately after the section label. Keeping
  // this narrow avoids picking later challenge-cycle dates from the body text.
  const maxEnd = first.idx + 260;
  let end = maxEnd;
  let boundarySearchStart = first.idx + first.label.length;
  if (text[boundarySearchStart] === "✦") boundarySearchStart += 1;

  const decoratedBoundary = /\s✦[^✦]{1,32}✦/u.exec(
    text.slice(boundarySearchStart, maxEnd)
  );
  if (decoratedBoundary?.index != null) {
    end = Math.min(end, boundarySearchStart + decoratedBoundary.index);
  }

  for (const label of WW_TIME_SECTION_BOUNDARY_LABELS) {
    const idx = text.indexOf(label, boundarySearchStart);
    if (idx >= 0) end = Math.min(end, idx);
  }

  return text.slice(first.idx, end);
}

function normalizeWwDateTimeCandidate(
  input: string | undefined,
  fallbackYear: number
): string | null {
  const s = (input ?? "").replace(/：/g, ":").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const compact = s.replace(/\s+/g, "");

  const full =
    /^(\d{4})年(\d{1,2})月(\d{1,2})日?(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(
      compact
    ) ??
    /^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(
      s
    );
  if (full) {
    const yyyy = full[1]!;
    const mo = String(Number(full[2]!)).padStart(2, "0");
    const dd = String(Number(full[3]!)).padStart(2, "0");
    const hh = String(Number(full[4]!)).padStart(2, "0");
    const mi = full[5]!;
    const ss = full[6] ?? "00";
    return `${yyyy}-${mo}-${dd} ${hh}:${mi}:${ss}`;
  }

  const monthDay = /^(\d{1,2})月(\d{1,2})日?(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(
    compact
  );
  if (monthDay) {
    const mo = String(Number(monthDay[1]!)).padStart(2, "0");
    const dd = String(Number(monthDay[2]!)).padStart(2, "0");
    const hh = String(Number(monthDay[3]!)).padStart(2, "0");
    const mi = monthDay[4]!;
    const ss = monthDay[5] ?? "00";
    return `${fallbackYear}-${mo}-${dd} ${hh}:${mi}:${ss}`;
  }

  return null;
}

function parseExplicitWwTimeRange(
  input: string,
  opts: { fallbackYear: number }
): WwParsedTimeRange {
  const explicit = WW_EXPLICIT_TIME_RANGE_RE.exec(input);
  if (!explicit) return { startIso: null, endIso: null };

  const start = normalizeWwDateTimeCandidate(explicit[1], opts.fallbackYear);
  const end = normalizeWwDateTimeCandidate(explicit[2], opts.fallbackYear);
  return {
    startIso: start ? toIsoWithSourceOffset(start, WW_SOURCE_TZ_OFFSET) : null,
    endIso: end ? toIsoWithSourceOffset(end, WW_SOURCE_TZ_OFFSET) : null,
  };
}

function parseTimeRangeFromContent(
  content: string | undefined,
  opts: { fallbackYear: number; title?: string }
): WwParsedTimeRange {
  const text = stripHtml(content);
  if (!text) return { startIso: null, endIso: null };

  const section = extractWwTimeSection(text, { title: opts.title });
  if (!section) return { startIso: null, endIso: null };

  const explicit = parseExplicitWwTimeRange(section, opts);
  if (explicit.startIso || explicit.endIso) return explicit;

  const fuzzyStart = WW_FUZZY_START_TIME_RANGE_RE.exec(section);
  if (fuzzyStart) {
    const end = normalizeWwDateTimeCandidate(fuzzyStart[1], opts.fallbackYear);
    return {
      startIso: null,
      endIso: end ? toIsoWithSourceOffset(end, WW_SOURCE_TZ_OFFSET) : null,
    };
  }

  const singleStart = WW_SINGLE_START_TIME_RE.exec(section);
  if (singleStart) {
    const start = normalizeWwDateTimeCandidate(singleStart[1], opts.fallbackYear);
    return {
      startIso: start ? toIsoWithSourceOffset(start, WW_SOURCE_TZ_OFFSET) : null,
      endIso: null,
    };
  }

  return { startIso: null, endIso: null };
}

function extractWwMaintenanceTimeRangeFromContent(
  content: string | undefined,
  opts: { fallbackYear: number }
): WwParsedTimeRange {
  const text = stripHtml(content);
  if (!text) return { startIso: null, endIso: null };

  for (const label of WW_MAINTENANCE_TIME_SECTION_LABELS) {
    const idx = text.indexOf(label);
    if (idx < 0) continue;

    const section = text.slice(idx, idx + 220);
    const parsed = parseExplicitWwTimeRange(section, opts);
    if (parsed.startIso && parsed.endIso) return parsed;
  }

  return { startIso: null, endIso: null };
}

function extractWwNumericVersionLabel(input: string): string | null {
  const normalized = normalizeTitle(input);
  const match = /(\d+(?:\.\d+)+)\s*版本/.exec(normalized);
  return match?.[1] ?? null;
}

function buildWwVersionStartIsoByNumericLabel(
  items: WwOfficialNoticeItem[]
): Map<string, string> {
  const out = new Map<string, string>();

  for (const item of items) {
    const title = item.tabTitle?.trim();
    if (!title || !isWwVersionNoticeTitle(title)) continue;

    const version = extractWwNumericVersionLabel(title);
    if (!version) continue;

    const startMs = parseMs(item.startTimeMs);
    const fallbackYear = startMs == null ? new Date().getFullYear() : sourceYearFromMs(startMs);
    const maintenance = extractWwMaintenanceTimeRangeFromContent(item.content, { fallbackYear });
    if (maintenance.endIso) out.set(version, maintenance.endIso);
  }

  return out;
}

function resolveWwVersionRelativeStartIso(
  content: string | undefined,
  versionStartIsoByNumericLabel: Map<string, string>
): string | null {
  const text = stripHtml(content);
  if (!text || !/版本(?:更新|开启)后/.test(text)) return null;

  const version = /(\d+(?:\.\d+)+)\s*版本(?:更新|开启)后/.exec(text)?.[1];
  if (version) return versionStartIsoByNumericLabel.get(version) ?? null;

  if (versionStartIsoByNumericLabel.size === 1) {
    return [...versionStartIsoByNumericLabel.values()][0] ?? null;
  }

  return null;
}

function resolveWwEventTimeRange(
  item: WwOfficialNoticeItem,
  opts: {
    startMs: number;
    endMs: number;
    versionStartIsoByNumericLabel: Map<string, string>;
  }
): { startIso: string; endIso: string | null; endTimeText?: string } {
  const fallbackStartIso = msToIsoWithSourceOffset(opts.startMs);
  const fallbackEndIso = msToIsoWithSourceOffset(opts.endMs);
  const parsed = parseTimeRangeFromContent(item.content, {
    fallbackYear: sourceYearFromMs(opts.startMs),
    title: item.tabTitle,
  });
  const cycleEndText =
    parsed.endIso == null && item.tabTitle?.includes("挑战周期")
      ? WW_CHALLENGE_CYCLE_VERSION_RANGE_RE.exec(stripHtml(item.content))?.[1]
      : null;
  const versionRelativeStartIso = resolveWwVersionRelativeStartIso(
    item.content,
    opts.versionStartIsoByNumericLabel
  );
  const startIso = parsed.startIso ?? versionRelativeStartIso ?? fallbackStartIso;
  if (cycleEndText && Number.isFinite(Date.parse(startIso))) {
    return { startIso, endIso: null, endTimeText: cycleEndText.trim() };
  }

  const endIso = parsed.endIso ?? fallbackEndIso;

  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { startIso: fallbackStartIso, endIso: fallbackEndIso };
  }

  return { startIso, endIso };
}

type WwVersionNotice = {
  item: WwOfficialNoticeItem;
  title: string;
  startMs: number;
  endMs: number;
  startIso: string;
  endIso: string;
};

function pickCurrentWwVersionNotice(items: WwVersionNotice[]): WwVersionNotice | null {
  if (items.length === 0) return null;

  const nowMs = Date.now();
  const active = items
    .filter((x) => x.startMs <= nowMs && nowMs < x.endMs)
    .sort((a, b) => b.startMs - a.startMs);
  if (active.length > 0) return active[0]!;

  const upcoming = items
    .filter((x) => x.startMs > nowMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (upcoming.length > 0) return upcoming[0]!;

  const recentPast = items.sort((a, b) => b.endMs - a.endMs);
  return recentPast[0] ?? null;
}

export async function fetchWwEvents(
  env: RuntimeEnv = {}
): Promise<CalendarEvent[]> {
  const url = env.WW_NOTICE_API_URL ?? WW_NOTICE_DEFAULT;
  const res = await fetchJson<WwOfficialNoticeResponse>(url, {
    timeoutMs: 12_000,
  });

  const merged = [
    ...(res.game ?? []),
    ...(res.activity ?? []),
    ...(res.recommend ?? []),
  ];

  const deduped = new Map<string, CalendarEvent>();
  const versionStartIsoByNumericLabel = buildWwVersionStartIsoByNumericLabel(merged);

  for (const item of merged) {
    const title = item.tabTitle?.trim();
    if (!title) continue;

    const startMs = parseMs(item.startTimeMs);
    const endMs = parseMs(item.endTimeMs);
    if (startMs == null || endMs == null || endMs <= startMs) continue;
    if (shouldIgnoreWwItem(item, { title })) continue;

    const idText = String(item.id ?? "").trim();
    const fallbackId = stableEventIdFromTitleAndStartTime(title, String(startMs));
    const id = idText || fallbackId;
    const { startIso, endIso, endTimeText } = resolveWwEventTimeRange(item, {
      startMs,
      endMs,
      versionStartIsoByNumericLabel,
    });
    const gachaKind = classifyGachaEvent("ww", title, item.content);
    const isGacha = isGachaEventTitle("ww", title) || gachaKind !== "other";

    const event: CalendarEvent = {
      id,
      title,
      start_time: startIso,
      end_time: endIso,
      end_time_kind: endTimeText ? "relative" : undefined,
      end_time_text: endTimeText,
      is_gacha: isGacha,
      gacha_kind: isGacha ? gachaKind : undefined,
      banner: pickBanner(item),
      content: item.content,
    };

    const prev = deduped.get(id);
    if (!prev) {
      deduped.set(id, event);
      continue;
    }

    // Prefer richer entries when the same id appears in multiple sections.
    deduped.set(id, {
      ...prev,
      banner: prev.banner ?? event.banner,
      content: prev.content ?? event.content,
    });
  }

  return [...deduped.values()];
}

export async function fetchWwCurrentVersion(env: RuntimeEnv = {}): Promise<GameVersionInfo | null> {
  const url = env.WW_NOTICE_API_URL ?? WW_NOTICE_DEFAULT;
  const res = await fetchJson<WwOfficialNoticeResponse>(url, {
    timeoutMs: 12_000,
  });

  const merged = [
    ...(res.game ?? []),
    ...(res.activity ?? []),
    ...(res.recommend ?? []),
  ];

  const deduped = new Map<string, WwVersionNotice>();
  for (const item of merged) {
    const rawTitle = item.tabTitle?.trim();
    if (!rawTitle) continue;

    const title = normalizeTitle(rawTitle);
    if (!isWwVersionNoticeTitle(title)) continue;

    const startMs = parseMs(item.startTimeMs);
    const endMs = parseMs(item.endTimeMs);
    if (startMs == null || endMs == null || endMs <= startMs) continue;

    const idText = String(item.id ?? "").trim();
    const key = idText || `${title}|${startMs}|${endMs}`;

    deduped.set(key, {
      item,
      title,
      startMs,
      endMs,
      startIso: msToIsoWithSourceOffset(startMs),
      endIso: msToIsoWithSourceOffset(endMs),
    });
  }

  const notice = pickCurrentWwVersionNotice([...deduped.values()]);
  if (!notice) return null;

  const version = extractWwVersionLabel(notice.title);
  if (!version) return null;

  const idNum = parseIntLike(notice.item.id);
  const info: GameVersionInfo = {
    game: "ww",
    version,
    start_time: notice.startIso,
    end_time: notice.endIso,
    title: notice.title,
  };
  if (idNum != null && idNum > 0) {
    info.ann_id = idNum;
  }
  return info;
}

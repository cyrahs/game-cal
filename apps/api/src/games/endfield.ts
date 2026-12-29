import { fetchJson, fetchText } from "../lib/fetch.js";
import type { RuntimeEnv } from "../lib/runtimeEnv.js";
import { toIsoWithSourceOffset, unixSecondsToIsoWithSourceOffset } from "../lib/time.js";
import type { CalendarEvent, GameVersionInfo } from "../types.js";
import { classifyGachaEvent, combineGachaKinds, isGachaEventTitle } from "./gacha.js";

type HypergryphAggregateItem = {
  cid?: string;
  tab?: string;
  title?: string;
  header?: string;
  startAt?: number;
  data?: {
    html?: string;
  };
};

type HypergryphAggregateResponse = {
  code: number;
  msg?: string;
  data?: {
    list?: HypergryphAggregateItem[];
  };
};

type EndfieldVersionNotice = {
  item: HypergryphAggregateItem;
  version: string;
  maintenanceStartNaive: string;
  maintenanceEndNaive: string;
  maintenanceStartIso: string;
  maintenanceEndIso: string;
};

type EndfieldVersionScheduleEntry = {
  title: string;
  titleKey: string;
  family: string;
  timeText: string;
  startNaive: string;
  endNaive: string | null;
};

type EndfieldParsedWindow = {
  start: string | null;
  end: string | null;
  endText?: string | null;
  // Date-only start ("2026/12/29 闪断更新后"), as YYYY-MM-DD.
  startDate?: string | null;
};

const ENDFIELD_WEBVIEW_DEFAULT =
  "https://ef-webview.hypergryph.com/page/game_bulletin?target=IOS";

const ENDFIELD_AGGREGATE_API_DEFAULT =
  "https://game-hub.hypergryph.com/bulletin/v2/aggregate";
const ENDFIELD_SOURCE_TZ_OFFSET = "+08:00";
const ENDFIELD_MAINTENANCE_AFTER_RESET_MS = 2 * 60 * 60 * 1000;
const ENDFIELD_DUPLICATE_END_TOLERANCE_MS = 60 * 1000;
const ENDFIELD_DATE_TIME_PATTERN = String.raw`\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}\s*\d{1,2}:\d{2}(?::\d{2})?`;
const ENDFIELD_DATE_TIME_WITH_SUFFIX_PATTERN = `${ENDFIELD_DATE_TIME_PATTERN}(?:\\s*[（(][^）)]{0,32}[）)])?`;
const ENDFIELD_RANGE_SEPARATOR_PATTERN = String.raw`(?:-|~|～|至|到|—|–|\u2013|\u2014)`;

// Fallback: known working code observed from the webview bundle.
// This value may change upstream, so we try to auto-discover it first.
const ENDFIELD_CODE_FALLBACK = "endfield_5SD9TN";

function normalizeTitle(input: string | undefined): string {
  return (input ?? "")
    .replace(/\\[rnt]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTitleKey(input: string | undefined): string {
  return normalizeTitle(input)
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[·・•‧．.]/g, "")
    .replace(/[「」『』“”"'’‘]/g, "")
    .replace(
      /(?:常驻活动|签到活动|引入活动|供给活动|减耗活动|趣味活动|挑战活动|限时挑战活动|叙事活动|内容更新|系列更新(?:说明)?|开放)$/u,
      ""
    );
}

function extractLeadingQuotedTitleKey(input: string | undefined): string | null {
  const title = normalizeTitle(input);
  const match = /^[「『“"]([^」』”"]+)[」』”"]/.exec(title);
  if (!match?.[1]) return null;

  const key = normalizeTitleKey(match[1]);
  return key || null;
}

function getEndfieldEventTitleKeys(event: CalendarEvent): string[] {
  const keys = [normalizeTitleKey(event.title)].filter(Boolean);
  const quotedKey = extractLeadingQuotedTitleKey(event.title);
  if (quotedKey && !keys.includes(quotedKey)) keys.push(quotedKey);
  return keys;
}

function getEndfieldEventMergeKeys(event: CalendarEvent): string[] {
  const keys = getEndfieldEventTitleKeys(event);
  const endKey = event.end_time ?? event.end_time_text ?? "";
  return keys.map((key) => `${key}|${event.start_time}|${endKey}`);
}

function hasNearDuplicateEndTime(a: CalendarEvent, b: CalendarEvent): boolean {
  if (a.start_time !== b.start_time || !a.end_time || !b.end_time) return false;
  if (!getEndfieldEventTitleKeys(a).some((key) => getEndfieldEventTitleKeys(b).includes(key))) {
    return false;
  }

  const aEndMs = Date.parse(a.end_time);
  const bEndMs = Date.parse(b.end_time);
  return (
    Number.isFinite(aEndMs) &&
    Number.isFinite(bEndMs) &&
    Math.abs(aEndMs - bEndMs) <= ENDFIELD_DUPLICATE_END_TOLERANCE_MS
  );
}

function isEndfieldPermanentEvent(event: CalendarEvent): boolean {
  return event.end_time == null && /(?:长期|常驻)开放/.test(event.end_time_text ?? "");
}

function extractEndfieldVersionSeriesFamilyKey(event: CalendarEvent): string | null {
  const title = normalizeTitle(event.title);
  const match =
    /^[「『“"]([^」』”"]+)[」』”"]\s*挑战玩法更新[，,]?\s*开放[「『“"][^」』”"]+[」』”"]系列关卡$/u.exec(
      title
    );
  if (!match?.[1]) return null;

  const key = normalizeTitleKey(match[1]);
  return key || null;
}

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractFirstImgSrc(html: string | undefined): string | undefined {
  if (!html) return undefined;
  const m = /<img[^>]+src=['"]([^'"]+)['"]/i.exec(html);
  return m?.[1]?.trim() || undefined;
}

function normalizeDateTimeCandidate(input: string | undefined): string | null {
  const s = (input ?? "").replace(/\s*[（(][^）)]{0,32}[）)]\s*$/, "").trim();
  if (!s) return null;

  const m =
    /^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(
      s
    );
  if (!m) return null;

  const yyyy = m[1]!;
  const mo = String(Number(m[2]!)).padStart(2, "0");
  const dd = String(Number(m[3]!)).padStart(2, "0");
  const hh = String(Number(m[4]!)).padStart(2, "0");
  const mi = m[5]!;
  const ss = m[6] ? m[6] : null;

  return ss
    ? `${yyyy}-${mo}-${dd} ${hh}:${mi}:${ss}`
    : `${yyyy}-${mo}-${dd} ${hh}:${mi}`;
}

function extractRelativeEndText(input: string): string | null {
  const text = normalizeTitle(input);
  if (!text) return null;

  const permanentMatch =
    /(?:系列)?(?:开启|开放)后(?:长期|常驻)开放|(?:长期|常驻)开放/.exec(text);
  if (permanentMatch?.[0]) return permanentMatch[0];

  const maintenanceMatch = /(?:下次)?版本更新维护前/.exec(text);
  if (maintenanceMatch?.[0]) return maintenanceMatch[0];

  const versionPeriodMatch = /((?:[「『“"][^」』”"]+[」』”"]|\bV?\d+(?:\.\d+)+)?\s*版本期间)/i.exec(text);
  if (versionPeriodMatch?.[1]) return versionPeriodMatch[1].trim();

  const activationMatch = /((?:激活|开启|参与|登录|触发)(?:[「『“"][^」』”"]+[」』”"])?[^，,。；;]{0,24}?(?:之日|当日|当天|起|后)[^，,。；;]{0,64}?(?:结束|截止))/.exec(text);
  if (activationMatch?.[1]) return activationMatch[1].trim();

  const match = /(?:，|,)?\s*(于[^，,。]*?后结束(?:（[^）]*）)?)/.exec(text);
  return match?.[1]?.trim() || null;
}

export function parseEndfieldWindowText(input: string): EndfieldParsedWindow {
  const text = normalizeTitle(input);
  if (!text) return { start: null, end: null };

  const versionRelativeRange = new RegExp(
    `版本(?:开启后|更新(?:维护)?后(?:开启)?)\\s*${ENDFIELD_RANGE_SEPARATOR_PATTERN}\\s*((?:下次)?版本更新维护前)`
  ).exec(text);
  const firstExplicitTime = new RegExp(ENDFIELD_DATE_TIME_PATTERN).exec(text);
  if (
    versionRelativeRange &&
    (!firstExplicitTime || versionRelativeRange.index < firstExplicitTime.index)
  ) {
    return { start: null, end: null, endText: versionRelativeRange[1] };
  }

  // Prefer a clear "start - end" (or "~", "至") range.
  const range = new RegExp(
    `(${ENDFIELD_DATE_TIME_PATTERN})\\s*(?:[（(][^）)]{0,32}[）)])?\\s*${ENDFIELD_RANGE_SEPARATOR_PATTERN}\\s*(${ENDFIELD_DATE_TIME_PATTERN})`
  ).exec(text);
  if (range) {
    return {
      start: normalizeDateTimeCandidate(range[1]),
      end: normalizeDateTimeCandidate(range[2]),
    };
  }

  const relativeRange = new RegExp(
    `(${ENDFIELD_DATE_TIME_PATTERN})\\s*(?:[（(][^）)]{0,32}[）)])?\\s*${ENDFIELD_RANGE_SEPARATOR_PATTERN}\\s*([^。；;]+)`
  ).exec(text);
  const relativeEndText = extractRelativeEndText(relativeRange?.[2] ?? "");
  if (relativeRange && relativeEndText) {
    return {
      start: normalizeDateTimeCandidate(relativeRange[1]),
      end: null,
      endText: relativeEndText,
    };
  }

  // A version-long window listed ahead of a dated phase ("建设提速开启时间：…") is the
  // activity's own window; the later date only marks a phase inside it.
  const versionPeriod = /(?:[「『“"][^」』”"]+[」』”"]|\bV?\d+(?:\.\d+)+)?\s*版本期间/i.exec(text);
  if (versionPeriod && firstExplicitTime && versionPeriod.index < firstExplicitTime.index) {
    return { start: null, end: null, endText: versionPeriod[0].trim() };
  }

  // Sometimes the start is fuzzy (e.g. "公测开启") but the end is explicit.
  // In that case we still keep the end and let the caller fall back to startAt.
  const endFromRangeWithFuzzyStart = new RegExp(
    `(?:开放时间|活动时间|开启时间|开始时间)[^0-9]{0,80}${ENDFIELD_RANGE_SEPARATOR_PATTERN}\\s*(${ENDFIELD_DATE_TIME_PATTERN})`
  ).exec(text);

  // Fallback: try to find explicit start/end markers.
  const startKw = new RegExp(
    `(?:开放时间|活动时间|开启时间|开始时间)\\s*(?:[:：])?\\s*(${ENDFIELD_DATE_TIME_WITH_SUFFIX_PATTERN})`
  ).exec(text);
  const endKw = new RegExp(
    `(?:结束时间|截止时间|截至|截止)\\s*(?:[:：])?\\s*(${ENDFIELD_DATE_TIME_WITH_SUFFIX_PATTERN})`
  ).exec(text);
  // A date-only start ("2026/12/29 闪断更新后 - 2027/02/01 04:00") has no usable time,
  // so keep the explicit end and let the caller fall back to startAt.
  const endFromDateOnlyStart = new RegExp(
    `(\\d{4})[\\/.\\-](\\d{1,2})[\\/.\\-](\\d{1,2})(?!\\d|\\s*\\d{1,2}:)[^0-9。；;]{0,40}?${ENDFIELD_RANGE_SEPARATOR_PATTERN}\\s*(${ENDFIELD_DATE_TIME_PATTERN})`
  ).exec(text);
  const start = normalizeDateTimeCandidate(startKw?.[1]);
  const end = normalizeDateTimeCandidate(
    endKw?.[1] ?? endFromRangeWithFuzzyStart?.[1] ?? endFromDateOnlyStart?.[4]
  );
  const startDate =
    !start && !endKw && !endFromRangeWithFuzzyStart && endFromDateOnlyStart
      ? `${endFromDateOnlyStart[1]}-${endFromDateOnlyStart[2]!.padStart(2, "0")}-${endFromDateOnlyStart[3]!.padStart(2, "0")}`
      : null;
  const standaloneRelativeEndText = extractRelativeEndText(text);

  if (start || end) {
    return {
      start,
      end,
      endText: end ? null : standaloneRelativeEndText,
      ...(startDate ? { startDate } : {}),
    };
  }

  if (standaloneRelativeEndText) {
    return {
      start: null,
      end: null,
      endText: standaloneRelativeEndText,
    };
  }

  return {
    start: null,
    end: null,
  };
}

function tokenizeHtmlLines(input: string | undefined): string[] {
  return (input ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h\d|li|tr)>/gi, "\n")
    .replace(/<(p|div|h\d|li|tr)[^>]*>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\r/g, "\n")
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function isEndfieldTimeSectionLabel(line: string): boolean {
  return (
    /^(?:▼\/\/|■)\s*(?:活动时间|开放时间|开启时间|开始时间)(?:\s*[:：]\s*.*)?$/.test(
      line
    ) ||
    /^(?:活动时间|开放时间|开启时间|开始时间)(?:\s*[:：]\s*.*)?$/.test(line)
  );
}

function isEndfieldTimeSectionBoundary(line: string): boolean {
  return (
    /^(?:▼\/\/|■)\s*\S/.test(line) ||
    /^※\s*(?:例|例如|示例)(?:\s*[:：]|$)/.test(line) ||
    /^(?:例|例如|示例)\s*[:：]/.test(line) ||
    /^(?:参与条件|开放条件|活动说明|活动内容|活动奖励|活动规则|注意事项|玩法说明)\s*[:：]?$/.test(
      line
    )
  );
}

function extractTimeRangeFromHtml(html: string): EndfieldParsedWindow {
  const lines = tokenizeHtmlLines(html);
  let foundTimeSection = false;

  for (let i = 0; i < lines.length; i += 1) {
    if (!isEndfieldTimeSectionLabel(lines[i]!)) continue;
    foundTimeSection = true;

    const sectionLines = [lines[i]!];
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j]!;
      if (isEndfieldTimeSectionBoundary(line)) break;
      sectionLines.push(line);
    }

    const window = parseEndfieldWindowText(sectionLines.join(" "));
    if (window.start || window.end || window.endText) return window;
  }

  if (foundTimeSection) return { start: null, end: null };
  return parseEndfieldWindowText(stripHtml(html));
}

function parseExplicitDateRanges(input: string): Array<{ start: string; end: string }> {
  const out: Array<{ start: string; end: string }> = [];
  const re = new RegExp(
    `(${ENDFIELD_DATE_TIME_PATTERN})\\s*(?:[（(][^）)]{0,32}[）)])?\\s*${ENDFIELD_RANGE_SEPARATOR_PATTERN}\\s*(${ENDFIELD_DATE_TIME_PATTERN})`,
    "g"
  );

  for (const match of input.matchAll(re)) {
    const start = normalizeDateTimeCandidate(match[1]);
    const end = normalizeDateTimeCandidate(match[2]);
    if (!start || !end) continue;
    out.push({ start, end });
  }

  return out;
}

function extractMaintenanceTimeRangeFromNoticeHtml(
  html: string | undefined
): { start: string | null; end: string | null } {
  const lines = tokenizeHtmlLines(html);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!line.includes("维护时间")) continue;
    const next = lines[i + 1] ?? "";
    const ranges = parseExplicitDateRanges(`${line} ${next}`);
    if (ranges.length === 0) continue;
    return ranges[0]!;
  }
  return { start: null, end: null };
}

function toEndfieldIso(input: string): string {
  return toIsoWithSourceOffset(input, ENDFIELD_SOURCE_TZ_OFFSET);
}

function addMsToEndfieldIso(input: string, msToAdd: number): string | null {
  const ms = Date.parse(input);
  if (!Number.isFinite(ms)) return null;
  return unixSecondsToIsoWithSourceOffset(
    Math.floor((ms + msToAdd) / 1000),
    ENDFIELD_SOURCE_TZ_OFFSET
  );
}

function inferMaintenanceStartIsoFromScheduleEnd(endNaive: string): string | null {
  const endIso = toEndfieldIso(endNaive);
  if (!Number.isFinite(Date.parse(endIso))) return null;

  if (/\s04:00(?::00)?$/.test(endNaive)) {
    return addMsToEndfieldIso(endIso, ENDFIELD_MAINTENANCE_AFTER_RESET_MS);
  }

  return endIso;
}

function inferEndfieldVersionEndIsoFromSchedule(
  item: HypergryphAggregateItem,
  currentVersionStartIso: string
): string | null {
  const lines = tokenizeHtmlLines(item.data?.html);
  let isInStaminaSupplySection = false;
  const candidates: Array<{ endIso: string; endMs: number }> = [];

  for (const line of lines) {
    const numberedTitle = /^\d+\.\s*(.+)$/.exec(line);
    if (numberedTitle?.[1]) {
      isInStaminaSupplySection = numberedTitle[1].includes("理智补给");
      continue;
    }

    if (!isInStaminaSupplySection) continue;

    for (const range of parseExplicitDateRanges(line)) {
      const endIso = inferMaintenanceStartIsoFromScheduleEnd(range.end);
      if (!endIso) continue;
      const endMs = Date.parse(endIso);
      if (Number.isFinite(endMs)) candidates.push({ endIso, endMs });
    }
  }

  const scheduleEnds = candidates
    .filter((x) => x.endMs > Date.parse(currentVersionStartIso))
    .sort((a, b) => b.endMs - a.endMs);

  const latest = scheduleEnds[0];
  return latest?.endIso ?? null;
}

function extractDateTimeCandidates(input: string): string[] {
  const dates = [...input.matchAll(/(\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}\s*\d{1,2}:\d{2}(?::\d{2})?)/g)]
    .map((match) => normalizeDateTimeCandidate(match[1]))
    .filter((value): value is string => value != null);
  return dates;
}

function extractVersionRelativeEnd(input: string): string | null {
  const dates = extractDateTimeCandidates(input);
  return dates[dates.length - 1] ?? null;
}

function extractVersionRelativeStart(
  input: string,
  versionStartNaive: string | null
): string | null {
  if (!versionStartNaive) return null;
  if (!/版本(?:开启后|更新后(?:开启)?)/.test(input)) return null;
  return versionStartNaive;
}

function extractVersionRelativeRanges(
  input: string,
  versionStartNaive: string | null
): Array<{ start: string; end: string }> {
  const start = extractVersionRelativeStart(input, versionStartNaive);
  if (!start) return [];

  const end = extractVersionRelativeEnd(input);
  if (!end) return [];
  return [{ start, end }];
}

function isEndfieldVersionNotice(item: HypergryphAggregateItem): boolean {
  const title = `${item.header ?? ""} ${item.title ?? ""}`;
  return title.includes("版本更新说明");
}

function isEndfieldVersionMaintenancePreview(item: HypergryphAggregateItem): boolean {
  const title = `${item.header ?? ""} ${item.title ?? ""}`;
  return title.includes("版本更新维护预告");
}

export function isEndfieldVersionNoticeCandidate(
  title: string | undefined,
  header: string | undefined
): boolean {
  const item = { title, header };
  return isEndfieldVersionNotice(item) || isEndfieldVersionMaintenancePreview(item);
}

export function getEndfieldVersionNoticePriority(
  title: string | undefined,
  header: string | undefined
): number {
  return isEndfieldVersionNotice({ title, header }) ? 1 : 0;
}

export function compareEndfieldVersionNoticeOrder(
  a: { version: string; priority: number; maintenanceEndOrder: number },
  b: { version: string; priority: number; maintenanceEndOrder: number }
): number {
  if (a.version === b.version) {
    const priorityOrder = b.priority - a.priority;
    if (priorityOrder !== 0) return priorityOrder;
  }

  return b.maintenanceEndOrder - a.maintenanceEndOrder;
}

function extractEndfieldVersionLabel(item: HypergryphAggregateItem): string | null {
  const combinedTitle = normalizeTitle(`${item.header ?? ""} ${item.title ?? ""}`);
  const titleMatch = /「([^」]+)」版本/.exec(combinedTitle);
  if (titleMatch?.[1]) return `「${normalizeTitle(titleMatch[1])}」`;

  const text = stripHtml(item.data?.html ?? "");
  const welcomeMatch = /欢迎来到全新版本「([^」]+)」/.exec(text);
  if (welcomeMatch?.[1]) return `「${normalizeTitle(welcomeMatch[1])}」`;

  const updateMatch = /更新至全新版本「([^」]+)」/.exec(text);
  if (updateMatch?.[1]) return `「${normalizeTitle(updateMatch[1])}」`;

  return null;
}

function toEndfieldVersionNotice(item: HypergryphAggregateItem): EndfieldVersionNotice | null {
  if (!isEndfieldVersionNotice(item) && !isEndfieldVersionMaintenancePreview(item)) {
    return null;
  }

  const version = extractEndfieldVersionLabel(item);
  if (!version) return null;

  const maintenance = extractMaintenanceTimeRangeFromNoticeHtml(item.data?.html);
  if (!maintenance.start || !maintenance.end) return null;

  return {
    item,
    version,
    maintenanceStartNaive: maintenance.start,
    maintenanceEndNaive: maintenance.end,
    maintenanceStartIso: toIsoWithSourceOffset(maintenance.start, ENDFIELD_SOURCE_TZ_OFFSET),
    maintenanceEndIso: toIsoWithSourceOffset(maintenance.end, ENDFIELD_SOURCE_TZ_OFFSET),
  };
}

function pickCurrentEndfieldVersionNotice(items: HypergryphAggregateItem[]): EndfieldVersionNotice | null {
  const nowMs = Date.now();
  const notices = items
    .filter((item) => isEndfieldVersionNoticeCandidate(item.title, item.header))
    .map(toEndfieldVersionNotice)
    .filter((notice): notice is EndfieldVersionNotice => notice != null)
    .sort((a, b) =>
      compareEndfieldVersionNoticeOrder(
        {
          version: a.version,
          priority: getEndfieldVersionNoticePriority(a.item.title, a.item.header),
          maintenanceEndOrder: Date.parse(a.maintenanceEndIso),
        },
        {
          version: b.version,
          priority: getEndfieldVersionNoticePriority(b.item.title, b.item.header),
          maintenanceEndOrder: Date.parse(b.maintenanceEndIso),
        }
      )
    );

  return (
    notices.find((notice) => Date.parse(notice.maintenanceEndIso) <= nowMs) ??
    notices[0] ??
    null
  );
}

function parseVersionNoticeTimeRanges(
  input: string,
  versionStartNaive: string | null
): Array<{ start: string; end: string }> {
  const explicit = parseExplicitDateRanges(input);
  if (explicit.length > 0) return explicit;
  return extractVersionRelativeRanges(input, versionStartNaive);
}

function parseVersionScheduleWindow(
  input: string,
  versionStartNaive: string | null
): { start: string | null; end: string | null } {
  const ranges = parseVersionNoticeTimeRanges(input, versionStartNaive);
  if (ranges[0]) return ranges[0];

  const start =
    extractVersionRelativeStart(input, versionStartNaive) ??
    extractDateTimeCandidates(input)[0] ??
    null;
  return { start, end: null };
}

function isEndfieldEventWindowLabel(label: string): boolean {
  return /^(?:活动(?:开放|开启|开始)?时间|(?:开放|开启|开始)时间)$/.test(label);
}

function normalizeEndfieldVersionScheduleTitle(input: string): string {
  const normalized = normalizeTitle(input);
  const quoted = /^[「『“"]([^」』”"]+)[」』”"]\s*(.*)$/.exec(normalized);
  if (quoted?.[1]) {
    const suffix = normalizeTitle(quoted[2])
      .replace(/^(?:开放|开启)\s*/, "")
      .replace(/\s*(?:开放|开启|说明)$/, "");
    return normalizeTitle(`${quoted[1]} ${suffix}`);
  }

  return normalized.replace(/\s*(?:开放|开启|说明)$/, "");
}

function getEndfieldVersionScheduleFamily(title: string): string | null {
  const normalized = normalizeTitle(title);
  if (normalized.includes("申领")) return "申领";
  if (normalized.includes("寻访")) return "寻访";
  return null;
}

function parseEndfieldVersionScheduleEntries(
  item: HypergryphAggregateItem,
  versionStartNaive: string | null
): EndfieldVersionScheduleEntry[] {
  const html = item.data?.html;
  if (!html) return [];

  const lines = tokenizeHtmlLines(html);
  const out: EndfieldVersionScheduleEntry[] = [];
  let inScheduleSection = false;
  let currentTitle: string | null = null;

  for (const line of lines) {
    if (line.startsWith("■ ")) {
      const section = line.slice(2).trim();
      inScheduleSection = section === "全新寻访及申领";
      currentTitle = null;
      continue;
    }

    if (!inScheduleSection) continue;

    const numberedTitle = /^\d+\.\s*(.+)$/.exec(line);
    if (numberedTitle?.[1]) {
      currentTitle = normalizeEndfieldVersionScheduleTitle(numberedTitle[1]);
      continue;
    }

    if (!currentTitle) continue;

    const timeLine = /^·\s*开放时间\s*[:：]\s*(.+)$/.exec(line);
    if (!timeLine?.[1]) continue;

    const family = getEndfieldVersionScheduleFamily(currentTitle);
    if (!family) continue;

    const window = parseVersionScheduleWindow(timeLine[1], versionStartNaive);
    if (!window.start) continue;

    out.push({
      title: currentTitle,
      titleKey: normalizeTitleKey(currentTitle),
      family,
      timeText: timeLine[1],
      startNaive: window.start,
      endNaive: window.end,
    });
  }

  return out;
}

function buildEndfieldEvent(
  opts: {
    id: string;
    title: string;
    startNaive: string;
    endNaive?: string | null;
    endTimeText?: string;
    banner?: string;
    content?: string;
    classificationContent?: string;
  }
): CalendarEvent | null {
  const startIso = toIsoWithSourceOffset(opts.startNaive, ENDFIELD_SOURCE_TZ_OFFSET);
  const sMs = Date.parse(startIso);
  if (!Number.isFinite(sMs)) return null;
  const classificationContent = opts.classificationContent ?? opts.content;

  const relativeEndText = opts.endTimeText?.trim();
  if (relativeEndText && !opts.endNaive) {
    const gachaKind = classifyGachaEvent("endfield", opts.title, classificationContent);
    const isGacha = isGachaEventTitle("endfield", opts.title) || gachaKind !== "other";
    return {
      id: opts.id,
      title: opts.title,
      start_time: startIso,
      end_time: null,
      end_time_kind: "relative",
      end_time_text: relativeEndText,
      is_gacha: isGacha,
      gacha_kind: isGacha ? gachaKind : undefined,
      banner: opts.banner,
      content: opts.content,
    };
  }

  if (!opts.endNaive) return null;

  const endIso = toIsoWithSourceOffset(opts.endNaive, ENDFIELD_SOURCE_TZ_OFFSET);
  const eMs = Date.parse(endIso);
  if (!Number.isFinite(eMs) || eMs <= sMs) return null;

  const gachaKind = classifyGachaEvent("endfield", opts.title, classificationContent);
  const isGacha = isGachaEventTitle("endfield", opts.title) || gachaKind !== "other";
  return {
    id: opts.id,
    title: opts.title,
    start_time: startIso,
    end_time: endIso,
    is_gacha: isGacha,
    gacha_kind: isGacha ? gachaKind : undefined,
    banner: opts.banner,
    content: opts.content,
  };
}

function parseVersionNoticeEvents(
  item: HypergryphAggregateItem,
  versionStartNaive: string | null
): CalendarEvent[] {
  const html = item.data?.html;
  if (!html) return [];

  const lines = tokenizeHtmlLines(html);
  const out = new Map<string, CalendarEvent>();
  const banner = extractFirstImgSrc(html);
  let inEventSection = false;
  let currentTitle: string | null = null;

  for (const line of lines) {
    if (line.startsWith("■ ")) {
      const section = line.slice(2).trim();
      inEventSection = section === "全新活动" || section === "活动及玩法更新";
      currentTitle = null;
      continue;
    }

    if (!inEventSection) continue;

    const numberedTitle = /^\d+\.\s*(.+)$/.exec(line);
    if (numberedTitle?.[1]) {
      currentTitle = normalizeTitle(numberedTitle[1]);
      continue;
    }

    if (line.startsWith("同时，将同步开放")) {
      currentTitle = normalizeTitle(line.replace(/^同时，将同步开放/, ""));
      continue;
    }

    if (!currentTitle) continue;

    const timeLine = /^·\s*([^:：]{0,48}?)(?:[:：])\s*(.+)$/.exec(line);
    if (!timeLine) continue;

    const label = normalizeTitle(timeLine[1]);
    if (!isEndfieldEventWindowLabel(label)) continue;

    const ranges = parseVersionNoticeTimeRanges(timeLine[2] ?? "", versionStartNaive);
    if (ranges.length === 0) continue;

    for (let idx = 0; idx < ranges.length; idx += 1) {
      const range = ranges[idx]!;
      const event = buildEndfieldEvent({
        id: `${item.cid ?? "version"}:${normalizeTitleKey(currentTitle)}:${range.start}:${range.end}:${idx}`,
        title: currentTitle,
        startNaive: range.start,
        endNaive: range.end,
        banner,
      });
      if (!event) continue;
      const dedupeKey = `${normalizeTitleKey(event.title)}|${event.start_time}|${event.end_time}`;
      if (!out.has(dedupeKey)) out.set(dedupeKey, event);
    }
  }

  return [...out.values()];
}

function resolveEndfieldStartNaive(
  item: HypergryphAggregateItem,
  parsedStart: string | null,
  html: string,
  versionStartNaive: string | null,
  parsedStartDate?: string | null
): string | null {
  if (parsedStart) return parsedStart;
  if (parsedStartDate) {
    // Publication time on the stated day (e.g. right after a hotfix), else that day's start.
    const publishedNaive =
      item.startAt != null
        ? unixSecondsToIsoWithSourceOffset(item.startAt, ENDFIELD_SOURCE_TZ_OFFSET).slice(0, 19).replace("T", " ")
        : null;
    return publishedNaive?.startsWith(parsedStartDate) ? publishedNaive : `${parsedStartDate} 00:00:00`;
  }

  const text = stripHtml(html);
  if (/版本(?:开启后|更新(?:维护)?后(?:开启)?|期间)/.test(text)) {
    return versionStartNaive;
  }

  if (item.startAt != null) {
    const iso = unixSecondsToIsoWithSourceOffset(item.startAt, ENDFIELD_SOURCE_TZ_OFFSET);
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) {
      return iso.slice(0, 19).replace("T", " ");
    }
  }

  return null;
}

function inferEndfieldMissingWindow(
  item: HypergryphAggregateItem,
  opts: {
    title: string;
    versionScheduleEntries: EndfieldVersionScheduleEntry[];
  }
): { startNaive: string; endNaive?: string | null; endTimeText?: string } | null {
  const titleKey = normalizeTitleKey(opts.title || item.title);
  const family = getEndfieldVersionScheduleFamily(opts.title);
  if (!titleKey || !family) return null;

  const scheduleEntry = opts.versionScheduleEntries.find((entry) => entry.titleKey === titleKey);
  if (!scheduleEntry) return null;

  const startMs = Date.parse(toEndfieldIso(scheduleEntry.startNaive));
  if (!Number.isFinite(startMs)) return null;

  if (scheduleEntry.endNaive) {
    return { startNaive: scheduleEntry.startNaive, endNaive: scheduleEntry.endNaive };
  }

  const relativeEndText = extractRelativeEndText(scheduleEntry.timeText);
  if (relativeEndText) {
    return {
      startNaive: scheduleEntry.startNaive,
      endNaive: null,
      endTimeText: relativeEndText,
    };
  }

  const nextSameFamilyStart = opts.versionScheduleEntries
    .filter((entry) => entry !== scheduleEntry && entry.family === family)
    .map((entry) => ({
      startNaive: entry.startNaive,
      startMs: Date.parse(toEndfieldIso(entry.startNaive)),
    }))
    .filter((entry) => Number.isFinite(entry.startMs) && entry.startMs > startMs)
    .sort((a, b) => a.startMs - b.startMs)[0];

  return nextSameFamilyStart
    ? { startNaive: scheduleEntry.startNaive, endNaive: nextSameFamilyStart.startNaive }
    : null;
}

function extractEndfieldStandaloneSectionTitle(line: string): string | null {
  const section = /^▼\/\/(.+)$/.exec(line)?.[1];
  if (!section) return null;

  const quoted = /^「([^」]+)」/.exec(normalizeTitle(section));
  return quoted?.[1] ? normalizeTitle(quoted[1]) : null;
}

function extractEndfieldStandaloneTimeText(
  line: string,
  nextLine: string | undefined
): string | null {
  const normalized = line.replace(/^[·•]\s*/, "").trim();
  if (!isEndfieldTimeSectionLabel(normalized)) return null;

  const inlineTimeText = normalized
    .replace(
      /^(?:▼\/\/|■)?\s*(?:活动时间|开放时间|开启时间|开始时间)\s*[:：]?\s*/,
      ""
    )
    .trim();
  return inlineTimeText || nextLine || "";
}

function extractEndfieldCoopenedActivities(
  lines: string[]
): Array<{ title: string; anchorTitle: string | null }> {
  const activities = new Map<string, { title: string; anchorTitle: string | null }>();
  const text = lines.join("\n");
  const matches = [
    ...text.matchAll(
      /[「『“"]([^」』”"]+)[」』”"]\s*(?:限时)?签到活动\s*(?:同步|同时)开放/g
    ),
    ...text.matchAll(
      /(?:同时[，,]?\s*)?开放\s*[「『“"]([^」』”"]+)[」』”"]\s*干员试用活动/g
    ),
  ].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  for (const match of matches) {
    const title = normalizeTitle(match[1]);
    const titleKey = normalizeTitleKey(title);
    if (!titleKey || activities.has(titleKey)) continue;

    const nearbyPrefix = text.slice(Math.max(0, match.index - 240), match.index);
    const anchorMatches = [
      ...nearbyPrefix.matchAll(
        /[「『“"]([^」』”"]+)[」』”"][^「『“"\n]{0,40}?开放期间/g
      ),
    ];
    const anchorTitle = anchorMatches.at(-1)?.[1];

    activities.set(titleKey, {
      title,
      anchorTitle: anchorTitle ? normalizeTitle(anchorTitle) : null,
    });
  }

  return [...activities.values()];
}

function parseStandaloneSectionEvents(item: HypergryphAggregateItem): CalendarEvent[] {
  const html = item.data?.html;
  if (!html) return [];

  const lines = tokenizeHtmlLines(html);
  const out: CalendarEvent[] = [];
  const banner = extractFirstImgSrc(html);
  let currentTitle: string | null = null;
  let inheritedWindow: EndfieldParsedWindow | null = null;
  let noticeWindow: EndfieldParsedWindow | null = null;
  const sectionWindows = new Map<string, EndfieldParsedWindow>();
  let standaloneSectionCount = 0;
  let standaloneWindowCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const sectionTitle = extractEndfieldStandaloneSectionTitle(line);
    if (sectionTitle) {
      currentTitle = sectionTitle;
      standaloneSectionCount += 1;
      continue;
    }

    if (!currentTitle) {
      // A permanent window ahead of the first quoted section belongs to the
      // bulletin itself; quoted sub-activities below would otherwise hide it.
      if (!noticeWindow && isEndfieldTimeSectionLabel(line)) {
        const sectionLines = [line];
        for (let j = i + 1; j < lines.length; j += 1) {
          const next = lines[j]!;
          if (isEndfieldTimeSectionBoundary(next)) break;
          sectionLines.push(next);
        }
        const window = parseEndfieldWindowText(sectionLines.join(" "));
        if (
          window.start &&
          !window.end &&
          window.endText &&
          /(?:长期|常驻)开放/.test(window.endText)
        ) {
          noticeWindow = window;
        }
      }
      continue;
    }
    const timeText = extractEndfieldStandaloneTimeText(line, lines[i + 1]);
    if (timeText == null) continue;
    const window = parseEndfieldWindowText(timeText);
    if (!window.start) continue;
    standaloneWindowCount += 1;
    inheritedWindow ??= window;
    sectionWindows.set(normalizeTitleKey(currentTitle), window);

    const event = buildEndfieldEvent({
      id: `${item.cid ?? "event"}:${normalizeTitleKey(currentTitle)}:${window.start}:${window.end ?? window.endText ?? ""}`,
      title: currentTitle,
      startNaive: window.start,
      endNaive: window.end,
      endTimeText: window.endText ?? undefined,
      banner,
      content: html,
      classificationContent: "",
    });
    if (event) out.push(event);
  }

  if (out.length > 0 && noticeWindow?.start) {
    const noticeTitle = normalizeTitle(item.title);
    const noticeTitleKey = normalizeTitleKey(noticeTitle);
    if (
      noticeTitleKey &&
      !out.some((event) => getEndfieldEventTitleKeys(event).includes(noticeTitleKey))
    ) {
      const event = buildEndfieldEvent({
        id: `${item.cid ?? "event"}:${noticeTitleKey}:${noticeWindow.start}:${noticeWindow.endText ?? ""}`,
        title: noticeTitle,
        startNaive: noticeWindow.start,
        endTimeText: noticeWindow.endText ?? undefined,
        banner,
        content: html,
        classificationContent: "",
      });
      if (event) out.unshift(event);
    }
  }

  const existingTitleKeys = new Set(out.map((event) => normalizeTitleKey(event.title)));
  for (const activity of extractEndfieldCoopenedActivities(lines)) {
    const title = activity.title;
    const titleKey = normalizeTitleKey(title);
    if (!titleKey || existingTitleKeys.has(titleKey)) continue;

    const window = activity.anchorTitle
      ? sectionWindows.get(normalizeTitleKey(activity.anchorTitle))
      : standaloneSectionCount === 1 && standaloneWindowCount === 1
        ? inheritedWindow
        : null;
    if (!window?.start) continue;

    const event = buildEndfieldEvent({
      id: `${item.cid ?? "event"}:${titleKey}:${window.start}:${window.end ?? window.endText ?? ""}`,
      title,
      startNaive: window.start,
      endNaive: window.end,
      endTimeText: window.endText ?? undefined,
      banner,
      content: html,
      classificationContent: "",
    });
    if (!event) continue;
    out.push(event);
    existingTitleKeys.add(titleKey);
  }

  return out;
}

function mergeEvents(events: CalendarEvent[]): CalendarEvent[] {
  const merged = new Map<string, CalendarEvent>();
  const aliases = new Map<string, string>();

  for (const event of events) {
    const mergeKeys = getEndfieldEventMergeKeys(event);
    const exactPrimaryKey = mergeKeys.find((key) => {
      const primaryKey = aliases.get(key) ?? key;
      return merged.has(primaryKey);
    });
    const nearDuplicatePrimaryKey = exactPrimaryKey
      ? undefined
      : [...merged.entries()].find(([, existing]) => hasNearDuplicateEndTime(existing, event))?.[0];
    const permanentPrimaryKey = exactPrimaryKey || nearDuplicatePrimaryKey
      ? undefined
      : [...merged.entries()].find(([, existing]) => {
          if (existing.start_time !== event.start_time) return false;
          const existingIsPermanent = isEndfieldPermanentEvent(existing);
          const eventIsPermanent = isEndfieldPermanentEvent(event);
          if (existingIsPermanent === eventIsPermanent) return false;

          const permanentEvent = existingIsPermanent ? existing : event;
          const finiteEvent = existingIsPermanent ? event : existing;
          const seriesFamilyKey = extractEndfieldVersionSeriesFamilyKey(finiteEvent);
          return seriesFamilyKey === normalizeTitleKey(permanentEvent.title);
        })?.[0];
    const existingPrimaryKey = exactPrimaryKey ?? nearDuplicatePrimaryKey ?? permanentPrimaryKey;
    const primaryKey = existingPrimaryKey ? aliases.get(existingPrimaryKey) ?? existingPrimaryKey : mergeKeys[0];
    if (!primaryKey) continue;

    const prev = merged.get(primaryKey);
    if (!prev) {
      merged.set(primaryKey, event);
      for (const key of mergeKeys) aliases.set(key, primaryKey);
      continue;
    }

    if (!permanentPrimaryKey) {
      merged.set(primaryKey, {
        ...prev,
        is_gacha: prev.is_gacha || event.is_gacha,
        gacha_kind: combineGachaKinds(prev.gacha_kind, event.gacha_kind),
        banner: prev.banner ?? event.banner,
        content: prev.content ?? event.content,
      });
      for (const key of mergeKeys) aliases.set(key, primaryKey);
      continue;
    }

    const permanentEvent = isEndfieldPermanentEvent(event) ? event : prev;
    const identityEvent = permanentEvent === event ? prev : event;
    merged.set(primaryKey, {
      ...permanentEvent,
      id: identityEvent.id,
      title: identityEvent.title,
      is_gacha: prev.is_gacha || event.is_gacha,
      gacha_kind: combineGachaKinds(prev.gacha_kind, event.gacha_kind),
      banner: identityEvent.banner ?? permanentEvent.banner,
      content: permanentEvent.content ?? identityEvent.content,
    });
    for (const key of mergeKeys) aliases.set(key, primaryKey);
  }

  return [...merged.values()].sort((a, b) => {
    const sa = Date.parse(a.start_time);
    const sb = Date.parse(b.start_time);
    if (sa !== sb) return sa - sb;
    return a.title.localeCompare(b.title, "zh-Hans-CN");
  });
}

function extractCommonsJsUrl(html: string): string | null {
  const m = /<script[^>]+src="([^"]+\/commons\.[^"]+\.js)"/i.exec(html);
  if (m?.[1]) return m[1];
  const m2 = /https?:\/\/[^\s"'<>]+\/commons\.[^\s"'<>]+\.js/i.exec(html);
  return m2?.[0] ?? null;
}

function scoreCodeCandidate(code: string): number {
  const suffix = code.slice("endfield_".length);
  let score = suffix.length;
  if (/[0-9]/.test(suffix)) score += 10;
  if (/[A-Z]/.test(suffix)) score += 5;
  return score;
}

function extractEndfieldCodeFromCommonsJs(js: string): string | null {
  // Prefer the exact "code","endfield_XXXXXX" pattern.
  const direct = /"code","(endfield_[A-Za-z0-9]+)"/.exec(js);
  if (direct?.[1]) return direct[1];

  // Fallback: pick the best-looking endfield_* token.
  const matches = js.match(/endfield_[A-Za-z0-9]+/g) ?? [];
  const candidates = matches.filter((x) => x !== "endfield_webview");
  candidates.sort((a, b) => scoreCodeCandidate(b) - scoreCodeCandidate(a));
  return candidates[0] ?? null;
}

async function getEndfieldCode(env: RuntimeEnv): Promise<string> {
  const override = (env.ENDFIELD_CODE ?? "").trim();
  if (override) return override;

  const webviewUrl = env.ENDFIELD_WEBVIEW_URL ?? ENDFIELD_WEBVIEW_DEFAULT;

  try {
    const html = await fetchText(webviewUrl, { timeoutMs: 12_000 });
    const commonsUrl = extractCommonsJsUrl(html);
    if (!commonsUrl) throw new Error("Failed to find commons.*.js in webview HTML");

    const commonsJs = await fetchText(commonsUrl, { timeoutMs: 12_000 });
    const code = extractEndfieldCodeFromCommonsJs(commonsJs);
    if (!code) throw new Error("Failed to discover Endfield bulletin code");
    return code;
  } catch {
    // Best-effort only: keep a known working fallback for resilience.
    return ENDFIELD_CODE_FALLBACK;
  }
}

async function fetchEndfieldAggregateItems(
  env: RuntimeEnv = {}
): Promise<HypergryphAggregateItem[]> {
  const aggregateBase = env.ENDFIELD_AGGREGATE_API_URL ?? ENDFIELD_AGGREGATE_API_DEFAULT;
  const code = await getEndfieldCode(env);

  const url = new URL(aggregateBase);
  url.searchParams.set("type", "0");
  url.searchParams.set("code", code);
  url.searchParams.set("hideDetail", "0");

  const res = await fetchJson<HypergryphAggregateResponse>(url.toString(), { timeoutMs: 12_000 });
  return res.data?.list ?? [];
}

// 「X」版本更新维护前 names the maintenance that installs version X. Once that version's
// notice is out, its maintenance start is the concrete end instead of the next maintenance.
function resolveNamedVersionMaintenanceStart(
  html: string,
  maintenanceStartByVersion: Map<string, string>
): string | null {
  const text = stripHtml(html);
  const named = [...text.matchAll(/「([^」]+)」版本更新维护前/g)];
  if (named.length === 0 || named.length !== text.split("版本更新维护前").length - 1) return null;

  const versions = new Set(named.map((match) => `「${normalizeTitle(match[1]!)}」`));
  if (versions.size !== 1) return null;
  return maintenanceStartByVersion.get([...versions][0]!) ?? null;
}

// A notice parsed as one window still opens its side activities ("同时，开放「作战演练」
// 干员试用活动") for that same window.
function buildEndfieldCoopenedEvents(
  item: HypergryphAggregateItem,
  html: string,
  window: { startNaive: string; endNaive: string | null; endTimeText?: string }
): CalendarEvent[] {
  return extractEndfieldCoopenedActivities(tokenizeHtmlLines(html)).flatMap((activity) => {
    const titleKey = normalizeTitleKey(activity.title);
    if (!titleKey) return [];
    const event = buildEndfieldEvent({
      id: `${item.cid ?? "event"}:${titleKey}:${window.startNaive}:${window.endNaive ?? window.endTimeText ?? ""}`,
      title: activity.title,
      startNaive: window.startNaive,
      endNaive: window.endNaive,
      endTimeText: window.endTimeText,
      banner: extractFirstImgSrc(html),
      content: html,
      classificationContent: "",
    });
    return event ? [event] : [];
  });
}

export async function fetchEndfieldEvents(env: RuntimeEnv = {}): Promise<CalendarEvent[]> {
  const items = await fetchEndfieldAggregateItems(env);
  const versionNotice = pickCurrentEndfieldVersionNotice(items);
  const versionStartNaive = versionNotice?.maintenanceEndNaive ?? null;
  const versionScheduleEntries = versionNotice
    ? parseEndfieldVersionScheduleEntries(versionNotice.item, versionStartNaive)
    : [];
  const maintenanceStartByVersion = new Map<string, string>();
  for (const notice of items.map(toEndfieldVersionNotice)) {
    if (notice && !maintenanceStartByVersion.has(notice.version)) {
      maintenanceStartByVersion.set(notice.version, notice.maintenanceStartNaive);
    }
  }

  const coopenedEvents: CalendarEvent[] = [];
  const tabEvents = items
    .filter((it) => {
      const tab = String(it.tab ?? "").toLowerCase();
      return tab === "events" || tab === "event";
    })
    .flatMap((it): CalendarEvent[] => {
      const html = it.data?.html;
      if (!html) return [];

      const sectionEvents = parseStandaloneSectionEvents(it);
      if (sectionEvents.length > 0) return sectionEvents;

      const parsedWindow = extractTimeRangeFromHtml(html);
      const { start } = parsedWindow;
      const namedMaintenanceEnd =
        parsedWindow.end == null && parsedWindow.endText === "版本更新维护前"
          ? resolveNamedVersionMaintenanceStart(html, maintenanceStartByVersion)
          : null;
      const end = parsedWindow.end ?? namedMaintenanceEnd;
      const endText = namedMaintenanceEnd ? null : parsedWindow.endText;
      const startNaive = resolveEndfieldStartNaive(
        it,
        start,
        html,
        versionStartNaive,
        parsedWindow.startDate
      );
      if (!startNaive) return [];

      const title = normalizeTitle(it.title) || it.cid || "活动";
      const inferredWindow =
        end == null && !endText
          ? inferEndfieldMissingWindow(it, {
              title,
              versionScheduleEntries,
            })
          : null;
      const eventStartNaive = inferredWindow?.startNaive ?? startNaive;
      const endNaive = end ?? inferredWindow?.endNaive ?? null;
      const eventEndTimeText = endText ?? inferredWindow?.endTimeText;
      if (!endNaive && !eventEndTimeText) {
        // End time is missing with no usable relative wording -> treat as long-term and hide.
        return [];
      }

      const event = buildEndfieldEvent({
        id: it.cid ?? `${normalizeTitle(it.title)}:${it.startAt ?? startNaive}`,
        title,
        startNaive: eventStartNaive,
        endNaive,
        endTimeText: eventEndTimeText,
        banner: extractFirstImgSrc(html),
        content: html,
      });
      if (!event) return [];
      coopenedEvents.push(
        ...buildEndfieldCoopenedEvents(it, html, {
          startNaive: eventStartNaive,
          endNaive,
          endTimeText: eventEndTimeText,
        })
      );
      return [event];
    });

  const versionEvents = versionNotice
    ? parseVersionNoticeEvents(versionNotice.item, versionStartNaive)
    : [];

  // Side activities go last so a fuller title for the same activity (from its own notice or
  // the version notice) wins the merge.
  return mergeEvents([...tabEvents, ...versionEvents, ...coopenedEvents]);
}

export async function fetchEndfieldCurrentVersion(
  env: RuntimeEnv = {}
): Promise<GameVersionInfo | null> {
  const items = await fetchEndfieldAggregateItems(env);
  const currentNotice = pickCurrentEndfieldVersionNotice(items);
  if (!currentNotice) return null;

  const nextMaintenance = items
    .map(toEndfieldVersionNotice)
    .filter((notice): notice is EndfieldVersionNotice => notice != null)
    .filter(
      (notice) =>
        Date.parse(notice.maintenanceStartIso) > Date.parse(currentNotice.maintenanceEndIso)
    )
    .sort((a, b) => Date.parse(a.maintenanceStartIso) - Date.parse(b.maintenanceStartIso))[0];

  const endTime =
    nextMaintenance?.maintenanceStartIso ??
    inferEndfieldVersionEndIsoFromSchedule(currentNotice.item, currentNotice.maintenanceEndIso);
  if (!endTime) return null;

  const info: GameVersionInfo = {
    game: "endfield",
    version: currentNotice.version,
    start_time: currentNotice.maintenanceEndIso,
    end_time: endTime,
    title: normalizeTitle(currentNotice.item.header) || normalizeTitle(currentNotice.item.title),
  };

  const annId = Number(currentNotice.item.cid);
  if (Number.isInteger(annId) && annId > 0) {
    info.ann_id = annId;
  }

  return info;
}

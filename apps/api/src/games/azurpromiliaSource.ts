import { fetchJson, fetchText } from "../lib/fetch.js";
import { md5Hex } from "../lib/md5.js";
import type { RuntimeEnv } from "../lib/runtimeEnv.js";
import type { AzurPromiliaNotice } from "./azurpromilia.js";
import { isGachaEventTitle } from "./gacha.js";

/**
 * Official site notice board API (what azurpromilia.manjuu.com/home/news uses).
 * Requests carry the site's own `sign` header: md5(`${timestamp}${sorted query}`).
 * Notice bodies are static HTML on the official CDN (`contentUrl`).
 */
const DEFAULT_API_BASE = "https://api-grp.manjuu.com/announce/web/announcement";
// The API rejects page sizes above 10.
const PAGE_SIZE = 10;
const MAX_PAGES = 4;
// Notices older than this cannot describe a running banner or activity.
const MAX_NOTICE_AGE_MS = 75 * 24 * 3600 * 1000;
const DETAIL_CONCURRENCY = 4;

type ManjuuResponse<T> = { code?: number; msg?: string; data?: T };

type ListRow = { id?: string | number; title?: string; type?: string; startTime?: number };

type ListData = { total?: number; rows?: ListRow[] };

type DetailData = { title?: string; type?: string; contentUrl?: string; startTime?: number };

/** Sorted `k=v&k=v` query, the string the site's sign covers. */
export function manjuuSortedQuery(query: Record<string, string | number>): string {
  return Object.keys(query)
    .sort()
    .map((k) => `${k}=${query[k]}`)
    .join("&");
}

export function manjuuSignHeaders(query: Record<string, string | number>, nowMs: number): Record<string, string> {
  const timestamp = Math.ceil(nowMs);
  return { sign: md5Hex(`${timestamp}${manjuuSortedQuery(query)}`), timestamp: String(timestamp) };
}

async function getSigned<T>(base: string, path: string, query: Record<string, string | number>): Promise<T> {
  const url = `${base}/${path}?${manjuuSortedQuery(query)}`;
  const res = await fetchJson<ManjuuResponse<T>>(url, { headers: manjuuSignHeaders(query, Date.now()) });
  if (res.code !== 0 || res.data === undefined || res.data === null) {
    throw new Error(`Azur Promilia notice API error ${res.code}: ${res.msg ?? ""}`);
  }
  return res.data;
}

/** Notices whose body we need: banners, maintenance (for 维护后 times), activities. */
export function needsNoticeBody(title: string): boolean {
  if (isGachaEventTitle("azurpromilia", title)) return true;
  if (/概率公示|指南|防沉迷|公平运营|常见问题|企业微信|激励计划|预下载/.test(title)) return false;
  return /维护|活动|限时|开启|开放|福利|签到|兑换/.test(title);
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function fetchAzurPromiliaNotices(env: RuntimeEnv): Promise<AzurPromiliaNotice[]> {
  const base = (env.AZURPROMILIA_NOTICE_API_URL ?? DEFAULT_API_BASE).replace(/\/+$/, "");
  const cutoff = Date.now() - MAX_NOTICE_AGE_MS;

  const rows: ListRow[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await getSigned<ListData>(base, "pagelatestlist", { page, pageSize: PAGE_SIZE });
    const pageRows = data.rows ?? [];
    rows.push(...pageRows);
    const total = data.total ?? 0;
    const oldest = Math.min(...pageRows.map((r) => r.startTime ?? Number.POSITIVE_INFINITY));
    if (pageRows.length < PAGE_SIZE || page * PAGE_SIZE >= total || oldest < cutoff) break;
  }

  const wanted = rows.filter(
    (r) => r.id !== undefined && r.title && (r.startTime ?? 0) >= cutoff && needsNoticeBody(r.title)
  );

  const notices = await mapLimit(wanted, DETAIL_CONCURRENCY, async (row): Promise<AzurPromiliaNotice | null> => {
    const id = String(row.id);
    try {
      const detail = await getSigned<DetailData>(base, "getdetail", { id });
      if (!detail.contentUrl) return null;
      const html = await fetchText(detail.contentUrl);
      return {
        id,
        title: detail.title ?? row.title ?? "",
        type: detail.type ?? row.type,
        startTime: detail.startTime ?? row.startTime ?? 0,
        html,
      };
    } catch {
      // One unreadable notice should not drop the rest.
      return null;
    }
  });

  return notices.filter((n): n is AzurPromiliaNotice => n !== null);
}

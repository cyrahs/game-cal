# AGENTS.md

This repository is a small pnpm-workspace monorepo:

- `apps/web`: React + Vite single-page app (SPA)
- `apps/api`: Fastify server that proxies/scrapes upstream game schedule data

In development the web app proxies `/api/*` to the API to avoid CORS issues.
In production the API can serve the built SPA from `apps/web/dist` so UI + API share one origin.

## Quick Start (Local Dev)

Prereqs:
- Node.js 25.x recommended
- pnpm via Corepack (repo pins `pnpm@9.9.0`)

Commands:
- Install deps: `pnpm install`
- Run web + api (parallel): `pnpm dev`
- Typecheck all packages: `pnpm typecheck`
- Build all packages: `pnpm build`

Useful per-package commands:
- API only (watch): `pnpm --filter @game-cal/api dev`
- Web only (Vite): `pnpm --filter @game-cal/web dev`
- Build + run prod server from source:
  - `pnpm build`
  - `pnpm --filter @game-cal/api start`

Default dev URLs:
- Web (Vite): `http://localhost:5173`
- API (Fastify): `http://localhost:8787`

## Production

- Production is Worker-first: Cloudflare Worker + D1 (see `wrangler.jsonc`, `apps/worker`).
- The Node API (`apps/api`) is kept for local development; it can also serve `apps/web/dist` for simple self-hosting (`PORT=8787`, `HOST=0.0.0.0`).

## API Endpoints

Implemented in `apps/api/src/index.ts`:
- `GET /api/health`
- `GET /api/games`
- `GET /api/summary` (all games' events + version + updatedAtMs in one response; per-game failures are marked `ok: false`; the web app's hooks fetch this single endpoint)
- `GET /api/events?game=genshin|starrail|ww|zzz|snowbreak|endfield|silverpalace|azurpromilia`
- `GET /api/events/:game` (`genshin|starrail|ww|zzz|snowbreak|endfield|silverpalace|azurpromilia`)
- `GET /api/version?game=genshin|starrail|ww|zzz|snowbreak|endfield|silverpalace|azurpromilia`
- `GET /api/version/:game` (`genshin|starrail|ww|zzz|snowbreak|endfield|silverpalace|azurpromilia`; `genshin`/`starrail`/`ww`/`zzz`/`snowbreak` return non-null data)
- `GET /api/upstream/zzz/snapshot` (fixed-target relay for one complete official ZZZ raw snapshot)
- `GET /api/sync/:uuid` (always `501` in Node API; supported in Worker + D1 binding)
- `PUT /api/sync/:uuid` (always `501` in Node API; supported in Worker + D1 binding)
- `POST /api/sync/:uuid/rotate` (always `501` in Node API; supported in Worker + D1 binding)

## Environment Variables

Primary configuration knobs:
- `PORT` (default `8787`)
- `HOST` (default `0.0.0.0`)
- `CACHE_TTL_SECONDS` (default `28800`)
- `CORS_ORIGIN` (optional; comma-separated list; omit/empty to allow all)

Cloudflare D1 note:
- Node API does not use D1.
- `/api/sync/*` is backed by D1 only in Worker mode via `DB` binding.

Upstream override URLs (optional):
- `GENSHIN_API_URL`
- `GENSHIN_CONTENT_API_URL`
- `STARRAIL_API_URL`
- `STARRAIL_CONTENT_API_URL`
- `ZZZ_SNAPSHOT_API_URL` (optional complete raw snapshot; takes precedence over the individual ZZZ URLs)
- `ZZZ_API_URL`
- `ZZZ_ACTIVITY_API_URL`
- `ZZZ_CONTENT_API_URL`
- 白银之城 official site API base: `SILVERPALACE_API_BASE_URL` (default `https://www.silverpalace.cn/server/index.php`)
- 蓝色星原 official site notice API base: `AZURPROMILIA_NOTICE_API_URL` (default `https://api-grp.manjuu.com/announce/web/announcement`; requests carry the site's `sign` = md5(timestamp + sorted query))
- Wuthering Waves official notice JSON:
  - `WW_NOTICE_API_URL`
- Livestream (前瞻) redemption code sources:
  - `MIYOUSHE_USER_POST_API_URL` / `MIYOUSHE_HOME_API_URL` (米游社 official account posts / app home navigator)
  - `MIYOLIVE_INDEX_API_URL` / `MIYOLIVE_CODE_API_URL` (米游社 livestream info / livestream codes)
  - `WW_KUROBBS_SEARCH_API_URL` / `WW_KUROBBS_POST_DETAIL_API_URL` (库街区 post search / post detail)
  - `LIVESTREAM_CODES_DISABLED` (`1`/`true` skips all livestream code fetching; useful when checking parsers against upstream notices)

Notes:
- The API imports `dotenv/config`, so `.env` is loaded from the process working directory.
  - When run via pnpm scripts, cwd is typically `apps/api/`.
- Examples live in `.env.example` (repo root) and `apps/api/.env.example` (API-focused).

## Code Map (Where To Change Things)

Backend (`apps/api`):
- Server + routing + static SPA serving: `apps/api/src/index.ts`
- Game list + dispatch to per-game fetchers: `apps/api/src/games/index.ts`
- Fetchers:
  - `apps/api/src/games/genshin.ts`
  - `apps/api/src/games/starrail.ts`
  - `apps/api/src/games/ww.ts`
  - `apps/api/src/games/zzz.ts`
  - `apps/api/src/games/silverpalace.ts` (白银之城: silverpalace.cn news JSON; windows from each notice's 「◇【开放时间】」 line, version window from the launch notice + the shared end of 「X.Y版本更新后」 activities)
  - `apps/api/src/games/silverpalaceCalendar.ts` (白银之城 activities that only appear on the official 「版本日历」 image, transcribed per version; an official text notice for the same activity replaces the entry. Transcribe each new version's calendar here.)
  - `apps/api/src/games/azurpromilia.ts` (蓝色星原; official site notices via `azurpromiliaSource.ts`: banners from 「✦观测时间✦」, version activities from an update notice's 「● 全新活动」 list, running from that maintenance's end to 03:59 on the next update date it names)
  - Livestream (前瞻) redemption codes and announced stream times (`is_livestream` events) for Genshin / Star Rail / ZZZ (米游社) + Wuthering Waves (库街区), merged in `fetchEventsForGame()`: `apps/api/src/games/livestreamCodes.ts`
- Shared utilities:
  - Fetch with timeout + UA: `apps/api/src/lib/fetch.ts`
  - In-memory TTL cache + in-flight dedupe: `apps/api/src/lib/cache.ts`
  - Trusted ZZZ snapshot schema, sources, and isolated cache: `apps/api/src/lib/zzzSnapshot.ts`
- Types:
  - `apps/api/src/types.ts`

Frontend (`apps/web`):
- Dev proxy to API: `apps/web/vite.config.ts`
- API client wrapper: `apps/web/src/api/client.ts`
- API types (duplicated from API package): `apps/web/src/api/types.ts`
- Fetching + small in-memory cache: `apps/web/src/hooks/useEvents.ts`
- UI entrypoints:
  - Router/app shell: `apps/web/src/App.tsx`
  - Game page: `apps/web/src/pages/GamePage.tsx`
- Next version livestream (前瞻) prediction rules + dot on the game-page version bar: `apps/web/src/lib/livestream.ts`, `apps/web/src/components/LivestreamMarker.tsx`

## Making Changes Safely

When updating the API contract:
- Keep `ApiResponse<T>` shape stable unless you also update the web client.
- Update both `apps/api/src/types.ts` and `apps/web/src/api/types.ts` (they are separate).

When adding a new game:
- Add the new id to both `GameId` unions:
  - `apps/api/src/types.ts`
  - `apps/web/src/api/types.ts`
- Add to `GAMES` and `fetchEventsForGame()` in `apps/api/src/games/index.ts`.
- Implement a new fetcher under `apps/api/src/games/`.
- Update the UI to expose/route to the new game.
- Update docs (`README.md`) and examples if new env vars are required.

Caching behavior:
- Node API caches per-game snapshots in-memory for `CACHE_TTL_SECONDS` and sends a `Cache-Control` header.
- Worker API uses D1-backed `gc_events_cache` and `gc_versions_cache` when `DB` binding exists; otherwise it falls back to in-memory cache.
- Worker event cache refreshes every 10 minutes for a game during the 12 hours after an announced livestream starts (`eventCacheTtlMs()` in `livestreamCodes.ts`), so codes handed out during the stream show up promptly.
- Web hook (`useEvents`) also caches results for ~60s in-memory.

Upstream-fetch hygiene:
- Keep timeouts conservative (see `fetchJson()` default ~12s).
- Avoid aggressive polling; prefer caching instead.
- Preserve the existing User-Agent header behavior unless there is a good reason.

## Verification Checklist

Automated safeguard tests are available. Before opening a PR, prefer:
- `pnpm test:game-parsers`
- `pnpm test:web`
- `pnpm typecheck`
- `pnpm build`
- Manual smoke checks:
  - `curl http://localhost:8787/api/health`
  - `curl http://localhost:8787/api/games`
  - `curl 'http://localhost:8787/api/events?game=genshin'`
  - Open `http://localhost:5173` and confirm events render

## Repo Hygiene

- Use `pnpm` (not npm/yarn). Keep `pnpm-lock.yaml` consistent.
- Do not commit secrets or local `.env` files.
- Prefer small, focused diffs; update docs when behavior changes.

## Commit Message

- Follow Conventional-style terse subjects with a required type prefix in lowercase:
  - `feat:` 新功能
  - `fix:` 问题修复
  - `chore:` 维护/依赖/脚手架相关变更
  - `refactor:` 重构
  - `docs:` 文档更新
  - `test:` 测试相关
  - `build:` 构建/打包配置
- Use format: `<type>: <简短、说明性描述>`
- Keep描述控制在一行内，避免过度堆砌；
- 示例：
  - `fix: update Starrail announcement filters`
  - `feat: display update time`

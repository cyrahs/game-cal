import type { CalendarEvent, GameId, GameVersionInfo } from "../types.js";
import type { RuntimeEnv } from "../lib/runtimeEnv.js";
import { fetchGenshinCurrentVersion, fetchGenshinEvents } from "./genshin.js";
import { fetchStarRailCurrentVersion, fetchStarRailEvents } from "./starrail.js";
import { fetchWwCurrentVersion, fetchWwEvents } from "./ww.js";
import { fetchZzzCurrentVersion, fetchZzzEvents } from "./zzz.js";
import { fetchEndfieldCurrentVersion, fetchEndfieldEvents } from "./endfield.js";
import { fetchSnowbreakCurrentVersion, fetchSnowbreakEvents } from "./snowbreak.js";
import { fetchSilverPalaceCurrentVersion, fetchSilverPalaceEvents } from "./silverpalace.js";
import { fetchAzurPromiliaCurrentVersion, fetchAzurPromiliaEvents } from "./azurpromilia.js";
import { fetchLivestreamCodeEvents } from "./livestreamCodes.js";

export const GAMES: Array<{ id: GameId; name: string }> = [
  { id: "genshin", name: "原神" },
  { id: "starrail", name: "崩坏：星穹铁道" },
  { id: "ww", name: "鸣潮" },
  { id: "zzz", name: "绝区零" },
  { id: "snowbreak", name: "尘白禁区" },
  { id: "endfield", name: "明日方舟：终末地" },
  { id: "silverpalace", name: "白银之城" },
  { id: "azurpromilia", name: "蓝色星原：旅谣" },
];

/**
 * `previousEvents` is the caller's last cached result for this game; its
 * livestream code events are kept when the code sources fail this time.
 */
export async function fetchEventsForGame(
  game: GameId,
  env: RuntimeEnv = {},
  previousEvents: readonly CalendarEvent[] = []
): Promise<CalendarEvent[]> {
  const [events, codeEvents] = await Promise.all([
    fetchNoticeEventsForGame(game, env),
    fetchLivestreamCodeEvents(game, env, previousEvents),
  ]);
  return [...events, ...codeEvents];
}

async function fetchNoticeEventsForGame(
  game: GameId,
  env: RuntimeEnv
): Promise<CalendarEvent[]> {
  switch (game) {
    case "genshin":
      return await fetchGenshinEvents(env);
    case "starrail":
      return await fetchStarRailEvents(env);
    case "ww":
      return await fetchWwEvents(env);
    case "zzz":
      return await fetchZzzEvents(env);
    case "snowbreak":
      return await fetchSnowbreakEvents(env);
    case "endfield":
      return await fetchEndfieldEvents(env);
    case "silverpalace":
      return await fetchSilverPalaceEvents(env);
    case "azurpromilia":
      return await fetchAzurPromiliaEvents(env);
    default: {
      const _exhaustive: never = game;
      return _exhaustive;
    }
  }
}

export async function fetchCurrentVersionForGame(
  game: GameId,
  env: RuntimeEnv = {}
): Promise<GameVersionInfo | null> {
  switch (game) {
    case "genshin":
      return await fetchGenshinCurrentVersion(env);
    case "starrail":
      return await fetchStarRailCurrentVersion(env);
    case "zzz":
      return await fetchZzzCurrentVersion(env);
    case "ww":
      return await fetchWwCurrentVersion(env);
    case "snowbreak":
      return await fetchSnowbreakCurrentVersion(env);
    case "endfield":
      return await fetchEndfieldCurrentVersion(env);
    case "silverpalace":
      return await fetchSilverPalaceCurrentVersion(env);
    case "azurpromilia":
      return await fetchAzurPromiliaCurrentVersion(env);
    default: {
      const _exhaustive: never = game;
      return _exhaustive;
    }
  }
}

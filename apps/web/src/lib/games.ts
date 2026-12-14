import type { GameId } from "../api/types";

import genshinIcon from "../assets/genshin.webp";
import starrailIcon from "../assets/starrail.webp";
import zzzIcon from "../assets/zzz.webp";
import wwIcon from "../assets/wutheringwave.webp";
import snowbreakIcon from "../assets/snowbreak.webp";
import endfieldIcon from "../assets/endfield.webp";
import silverpalaceIcon from "../assets/silverpalace.webp";
import azurpromiliaIcon from "../assets/azurpromilia.webp";

export type GameRegistryEntry = {
  id: GameId;
  name: string;
  shortName: string;
  icon: string;
  route: string;
  dataSource: string;
};

// Single source of truth for supported games on the web side.
// Adding a game: add one entry here (plus its API parser in apps/api/src/games).
export const GAME_REGISTRY: readonly GameRegistryEntry[] = [
  { id: "genshin", name: "原神", shortName: "原神", icon: genshinIcon, route: "/genshin", dataSource: "米哈游公告 API" },
  { id: "starrail", name: "崩坏：星穹铁道", shortName: "星铁", icon: starrailIcon, route: "/starrail", dataSource: "米哈游公告 API" },
  { id: "zzz", name: "绝区零", shortName: "绝区零", icon: zzzIcon, route: "/zzz", dataSource: "米哈游公告 API" },
  { id: "ww", name: "鸣潮", shortName: "鸣潮", icon: wwIcon, route: "/ww", dataSource: "库洛公告 API" },
  { id: "snowbreak", name: "尘白禁区", shortName: "尘白", icon: snowbreakIcon, route: "/snowbreak", dataSource: "西山居公告 API" },
  { id: "endfield", name: "明日方舟：终末地", shortName: "终末地", icon: endfieldIcon, route: "/endfield", dataSource: "鹰角公告 API" },
  { id: "silverpalace", name: "白银之城", shortName: "白银之城", icon: silverpalaceIcon, route: "/silverpalace", dataSource: "乐元素官网公告 API" },
  { id: "azurpromilia", name: "蓝色星原：旅谣", shortName: "蓝原", icon: azurpromiliaIcon, route: "/azurpromilia", dataSource: "蛮啾官网公告" },
];

export const ALL_GAME_IDS: GameId[] = GAME_REGISTRY.map((g) => g.id);

export const GAME_REGISTRY_BY_ID: Record<GameId, GameRegistryEntry> = Object.fromEntries(
  GAME_REGISTRY.map((g) => [g.id, g])
) as Record<GameId, GameRegistryEntry>;

export const GAME_META: Record<GameId, { name: string; shortName: string; icon: string }> = GAME_REGISTRY_BY_ID;

// Per-game accent colors are CSS variables (see styles/index.css) so they follow the light/dark theme.
export function gameColorVar(gameId: GameId): string {
  return `var(--game-${gameId})`;
}

export function gameInkVar(gameId: GameId): string {
  return `var(--game-${gameId}-ink)`;
}

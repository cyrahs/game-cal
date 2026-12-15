import type { GachaFeatured } from "../types.js";

// 白银之城 publishes most of a version's schedule only as a 「版本日历」 image
// (news id 26 on silverpalace.cn); the official text feed covers just the
// banners and a few activities. These entries are transcribed from that image.
// The calendar marks days only, so times of day are inferred: version update
// 11:00 (1.0 launch) / 06:00 (next update), daily reset 04:00, banner phases
// 12:00. Bar ends that are not on a marked boundary are estimates (estimatedEnd).
// An official text notice for the same activity always replaces its entry.
//
// To add a version: transcribe its 版本日历 image here (only rows with a
// determinable end; story quests and permanent modes are left out).

export type SilverPalaceCalendarEntry = {
  // Stable slug, used in the event id.
  slug: string;
  title: string;
  start: string;
  end: string;
  estimatedEnd?: boolean;
  gacha?: { kind: "character" | "weapon"; featured: GachaFeatured };
};

export type SilverPalaceCalendar = {
  version: string;
  // Version name as printed on the calendar, e.g. 焚尽灰姑娘.
  name: string;
  // news_detail id of the 版本日历 notice the entries come from.
  noticeId: string;
  entries: SilverPalaceCalendarEntry[];
};

export const SILVERPALACE_CALENDARS: SilverPalaceCalendar[] = [
  {
    version: "1.0",
    name: "焚尽灰姑娘",
    noticeId: "26",
    entries: [
      {
        slug: "1.0-opening-checkin",
        title: "开幕签到",
        start: "2026-12-14T11:00:00+08:00",
        end: "2027-01-25T06:00:00+08:00",
        estimatedEnd: true,
      },
      {
        slug: "1.0-short-trip-guide",
        title: "短途旅行指南",
        start: "2026-12-31T04:00:00+08:00",
        end: "2027-01-14T04:00:00+08:00",
        estimatedEnd: true,
      },
      {
        slug: "1.0-daily-funding",
        title: "日常筹措",
        start: "2027-01-17T04:00:00+08:00",
        end: "2027-01-25T06:00:00+08:00",
        estimatedEnd: true,
      },
      {
        slug: "1.0-brainstorm-1",
        title: "头脑风暴·第一期",
        start: "2026-12-14T11:00:00+08:00",
        end: "2027-01-11T04:00:00+08:00",
      },
      {
        slug: "1.0-brainstorm-2",
        title: "头脑风暴·第二期",
        start: "2027-01-11T04:00:00+08:00",
        end: "2027-01-25T06:00:00+08:00",
      },
      {
        slug: "1.1-brainstorm-cognitive-sweep",
        title: "头脑风暴·认知清扫",
        start: "2027-01-25T06:00:00+08:00",
        end: "2027-02-08T04:00:00+08:00",
      },
      {
        slug: "1.0-gacha-red-rose",
        title: "「血色圣像·枝头的玫瑰」限时剧目",
        start: "2027-01-04T12:00:00+08:00",
        end: "2027-01-25T06:00:00+08:00",
        estimatedEnd: true,
        gacha: { kind: "character", featured: { characters: ["红蔷薇"], weapons: [] } },
      },
    ],
  },
];

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAzurPromiliaEvents,
  noticeHtmlToLines,
  parseMaintenanceWindows,
  type AzurPromiliaNotice,
} from "./azurpromilia.js";
import { extractGachaFeatured, formatGachaFeaturedTitle, isGachaEventTitle } from "./gacha.js";

const SPAN = '<span style="color:hsl(0,0%,47%);font-size:16px;">';

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><title>${title}</title></head><body><style type="text/css">.image{display:flex;}</style>${body}</body></html>`;
}

function p(text: string): string {
  return `<p>${SPAN}${text}</span></p>`;
}

// Trimmed from the official notice 912105412612984832 (published 2026-11-24 14:00 UTC+8).
const BOND_BANNER: AzurPromiliaNotice = {
  id: "912105412612984832",
  title: "羁点观测「绯影入怀」",
  type: "notice",
  startTime: Date.parse("2026-11-24T14:00:00+08:00"),
  html: page(
    "羁点观测「绯影入怀」",
    '<figure class="image"><img style="aspect-ratio:400/224;" src="https://l1-all-plat-server.manjuu.com/websiteManagent/img/notice/f2851be7.png" width="400" height="224"></figure>' +
      p("亲爱的星临者，") +
      p("羁点观测「绯影入怀」即将开启。") +
      "<p>&nbsp;</p>" +
      p("✦观测时间✦") +
      p("2026年11月26日开服后 - 2026年12月17日 03:59（UTC+8）") +
      "<p>&nbsp;</p>" +
      p("✦观测说明✦") +
      `<p>${SPAN}●</span><span style="font-size:12px;"> </span>${SPAN}活动期间，可通过「绯影入怀」观测获取当期限定五星灵子「花之舞（猛攻）」、限定四星灵子「折纸寄情（猛攻）」。</span></p>`
  ),
};

// Trimmed from the official notice 912104344520888320.
const CHARACTER_BANNER: AzurPromiliaNotice = {
  id: "912104344520888320",
  title: "弦定观测「桃笺为契」",
  type: "notice",
  startTime: Date.parse("2026-11-24T14:00:00+08:00"),
  html: page(
    "弦定观测「桃笺为契」",
    p("✦观测时间✦") +
      p("2026年11月26日开服后 - 2026年12月17日 03:59（UTC+8）") +
      p("● 活动期间，可通过「桃笺为契」观测获取当期限定五星角色「涂山小玉（猛攻·风&amp;光）」。") +
      p("● 活动期间，通过「桃笺为契」观测获取四星角色「枫糖（增幅·光&amp;木）」、「艾妮丝（赋予·光&amp;地）」的概率将大幅提升。")
  ),
};

// Trimmed from the official notice 920725774150012928 (published 2026-12-14 15:00 UTC+8).
const MAINTENANCE: AzurPromiliaNotice = {
  id: "920725774150012928",
  title: "12月17日更新维护停机公告",
  type: "notice",
  startTime: Date.parse("2026-12-14T15:00:00+08:00"),
  html: page(
    "12月17日更新维护停机公告",
    p("《蓝色星原：旅谣》预计将于2026年12月17日 06:00（UTC+8）进行版本更新维护。") +
      p("✦ 维护时间 ✦") +
      p("12月17日 06:00（UTC+8） - 12月17日 11:00（UTC+8）") +
      p("✦ 发放时间 ✦") +
      p("2026年12月17日更新维护后 - 2027年1月5日更新维护前") +
      p("● 全新观测") +
      p("「胧月绮影」弦定观测")
  ),
};

const RATE_DISCLOSURE: AzurPromiliaNotice = {
  id: "912783489026363392",
  title: "《蓝色星原：旅谣》弦定观测（角色限定观测）玩法概率公示",
  type: "notice",
  startTime: Date.parse("2026-11-26T10:00:00+08:00"),
  html: page("概率公示", p("观测时间：长期") + p("五星角色基础概率为0.8%")),
};

test("Azur Promilia: notice HTML becomes trimmed text lines", () => {
  const lines = noticeHtmlToLines(BOND_BANNER.html);
  assert.equal(lines[0], "亲爱的星临者，");
  assert.ok(lines.includes("✦观测时间✦"));
  assert.ok(lines.includes("2026年11月26日开服后 - 2026年12月17日 03:59（UTC+8）"));
  assert.ok(!lines.some((l) => l.includes(".image{")));
});

test("Azur Promilia: banners use the 观测时间 window, 开服后 = launch 10:00", () => {
  const events = buildAzurPromiliaEvents([BOND_BANNER, CHARACTER_BANNER, MAINTENANCE, RATE_DISCLOSURE]);
  assert.deepEqual(
    events.map((e) => [e.id, e.title, e.start_time, e.end_time, e.is_gacha, e.gacha_kind]),
    [
      ["912105412612984832", "羁点观测「绯影入怀」", "2026-11-26T10:00:00+08:00", "2026-12-17T03:59:00+08:00", true, "weapon"],
      ["912104344520888320", "弦定观测「桃笺为契」", "2026-11-26T10:00:00+08:00", "2026-12-17T03:59:00+08:00", true, "character"],
    ]
  );
  const bond = events[0]!;
  assert.equal(bond.linkUrl, "https://azurpromilia.manjuu.com/home/news/detail/912105412612984832/");
  assert.equal(bond.banner, "https://l1-all-plat-server.manjuu.com/websiteManagent/img/notice/f2851be7.png");
  assert.ok(!bond.content?.includes("<head>"));
});

test("Azur Promilia: banner titles name the limited five-star character or 灵子", () => {
  const [bond, character] = buildAzurPromiliaEvents([BOND_BANNER, CHARACTER_BANNER]);
  const bondFeatured = extractGachaFeatured("azurpromilia", bond!.title, bond!.content);
  assert.deepEqual(bondFeatured, { characters: [], weapons: ["花之舞"] });
  assert.equal(formatGachaFeaturedTitle("azurpromilia", bondFeatured), "灵子：花之舞");
  const charFeatured = extractGachaFeatured("azurpromilia", character!.title, character!.content);
  assert.deepEqual(charFeatured, { characters: ["涂山小玉"], weapons: [] });
});

test("Azur Promilia: rate disclosures are not banners", () => {
  assert.equal(isGachaEventTitle("azurpromilia", RATE_DISCLOSURE.title), false);
  assert.equal(isGachaEventTitle("azurpromilia", "弦定观测「桃笺为契」"), true);
  assert.equal(isGachaEventTitle("azurpromilia", "羁点观测「绯影入怀」"), true);
});

test("Azur Promilia: 更新维护后 starts resolve to the maintenance end", () => {
  const windows = parseMaintenanceWindows([MAINTENANCE]);
  assert.deepEqual(windows.get("2026-12-17"), {
    start: { year: 2026, month: 12, day: 17, hour: 6, minute: 0 },
    end: { year: 2026, month: 12, day: 17, hour: 11, minute: 0 },
  });

  const next: AzurPromiliaNotice = {
    id: "1",
    title: "弦定观测「胧月绮影」",
    type: "notice",
    startTime: Date.parse("2026-12-15T14:00:00+08:00"),
    html: page(
      "弦定观测「胧月绮影」",
      p("✦观测时间✦") +
        p("12月17日更新维护后 - 2027年1月5日 03:59（UTC+8）") +
        p("可通过「胧月绮影」观测获取当期限定五星角色「源千代（爆发·暗）」。")
    ),
  };
  const [withNotice] = buildAzurPromiliaEvents([MAINTENANCE, next]);
  assert.equal(withNotice!.start_time, "2026-12-17T11:00:00+08:00");
  assert.equal(withNotice!.end_time, "2027-01-05T03:59:00+08:00");

  // Without the maintenance notice the start falls back to 11:00 that day.
  const [fallback] = buildAzurPromiliaEvents([next]);
  assert.equal(fallback!.start_time, "2026-12-17T11:00:00+08:00");
});

test("Azur Promilia: activity notices with an inline 活动时间 line are kept", () => {
  const activity: AzurPromiliaNotice = {
    id: "2",
    title: "「刃鸣！狩猎盛典！」活动说明",
    type: "notice",
    startTime: Date.parse("2026-12-16T12:00:00+08:00"),
    html: page("x", p("活动时间：12月17日 11:00 - 1月4日 23:59") + p("活动内容……")),
  };
  const [event] = buildAzurPromiliaEvents([activity]);
  assert.equal(event!.title, "「刃鸣！狩猎盛典！」活动说明");
  assert.equal(event!.start_time, "2026-12-17T11:00:00+08:00");
  assert.equal(event!.end_time, "2027-01-04T23:59:00+08:00");
  assert.equal(event!.is_gacha, undefined);
});

test("Azur Promilia: request sign matches the official site (md5 of timestamp + sorted query)", async () => {
  const { manjuuSignHeaders, manjuuSortedQuery, needsNoticeBody } = await import("./azurpromiliaSource.js");
  assert.equal(manjuuSortedQuery({ pageSize: 5, page: 1 }), "page=1&pageSize=5");
  // Captured from the official news page.
  assert.deepEqual(manjuuSignHeaders({ page: 1, pageSize: 5 }, 1797238567606), {
    sign: "3064838657455d02887e0e315bd2e702",
    timestamp: "1797238567606",
  });
  assert.equal(needsNoticeBody("弦定观测「桃笺为契」"), true);
  assert.equal(needsNoticeBody("12月17日更新维护停机公告"), true);
  assert.equal(needsNoticeBody("《蓝色星原：旅谣》弦定观测（角色限定观测）玩法概率公示"), false);
  assert.equal(needsNoticeBody("Windows 10 / Windows 11|虚拟内存设置指南"), false);
});

// Trimmed from the official notice 920725774150012928 (12/17 update).
const UPDATE_NOTICE: AzurPromiliaNotice = {
  id: "920725774150012928",
  title: "12月17日更新维护停机公告",
  type: "notice",
  startTime: Date.parse("2026-12-14T15:00:00+08:00"),
  html: page(
    "12月17日更新维护停机公告",
    p("✦ 维护时间 ✦") +
      p("12月17日 06:00（UTC+8） - 12月17日 11:00（UTC+8）") +
      p("✦ 发放时间 ✦") +
      p("2026年12月17日更新维护后 - 2027年1月5日更新维护前") +
      p("✦ 领取条件 ✦") +
      p("2026年12月17日更新维护前注册并解锁游戏内邮箱功能的星临者") +
      p("✦ 更新内容 ✦") +
      p("● 全新观测") +
      p("「胧月绮影」弦定观测") +
      p("可通过「胧月绮影」观测获取当期限定五星角色「源千代（爆发·暗）」。") +
      p("● 全新活动") +
      p("「刃鸣！狩猎盛典！」") +
      p("星临者将协助源千代完成心眼、居合、返技、制敌四项技能的修行。") +
      p("「祖灵战歌」") +
      p("通过活动关卡即可领取【流光棱片】。") +
      p("「栗栗花的大计划」") +
      p("将指定道具提交给栗栗花，即可获得活动奖励！") +
      p("● 全新角色装扮") +
      p("「源千代·绯夜潜行」、「夏儿·星夜巡礼」")
  ),
};

test("Azur Promilia: update notices list version activities until the next update", () => {
  const events = buildAzurPromiliaEvents([UPDATE_NOTICE]);
  assert.deepEqual(
    events.map((e) => [e.id, e.title, e.start_time, e.end_time, e.is_gacha ?? false]),
    [
      ["920725774150012928#刃鸣！狩猎盛典！", "刃鸣！狩猎盛典！", "2026-12-17T11:00:00+08:00", "2027-01-05T03:59:00+08:00", false],
      ["920725774150012928#祖灵战歌", "祖灵战歌", "2026-12-17T11:00:00+08:00", "2027-01-05T03:59:00+08:00", false],
      ["920725774150012928#栗栗花的大计划", "栗栗花的大计划", "2026-12-17T11:00:00+08:00", "2027-01-05T03:59:00+08:00", false],
    ]
  );
  assert.equal(events[1]!.content, "<p>通过活动关卡即可领取【流光棱片】。</p>");
  assert.equal(events[1]!.linkUrl, "https://azurpromilia.manjuu.com/home/news/detail/920725774150012928/");
});

test("Azur Promilia: an activity notice with its own times replaces the update-list entry", () => {
  const own: AzurPromiliaNotice = {
    id: "3",
    title: "「祖灵战歌」活动说明",
    type: "notice",
    startTime: Date.parse("2026-12-16T12:00:00+08:00"),
    html: page("x", p("活动时间：12月17日更新后 - 12月31日 03:59")),
  };
  const events = buildAzurPromiliaEvents([UPDATE_NOTICE, own]);
  const zuling = events.filter((e) => e.title.includes("祖灵战歌"));
  assert.equal(zuling.length, 1);
  assert.equal(zuling[0]!.end_time, "2026-12-31T03:59:00+08:00");
});

test("Azur Promilia: no next-update date means no guessed activities", () => {
  const html = UPDATE_NOTICE.html.replace("2027年1月5日更新维护前", "另行通知");
  assert.deepEqual(buildAzurPromiliaEvents([{ ...UPDATE_NOTICE, html }]), []);
});

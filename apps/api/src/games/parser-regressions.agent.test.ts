import { strict as assert } from "node:assert";
import test from "node:test";

import {
  compareEndfieldVersionNoticeOrder,
  fetchEndfieldEvents,
  getEndfieldVersionNoticePriority,
  isEndfieldVersionNoticeCandidate,
  parseEndfieldWindowText,
} from "./endfield.js";
import { fetchGenshinEvents } from "./genshin.js";
import {
  extractStarRailTimeRangeFromContent,
  fetchStarRailEvents,
  isStarRailVersionMaintenanceAnchorText,
  shouldIncludeStarRailAnnouncement,
} from "./starrail.js";
import {
  extractZzzTimeRangeFromContent,
  extractZzzVersionEndIsoFromContent,
  fetchZzzEvents,
  isZzzSupplementalActivityNotice,
} from "./zzz.js";
import { fetchWwEvents } from "./ww.js";

test("WW includes bounded category-one web activities without admitting other notices", async () => {
  const originalFetch = globalThis.fetch;
  const title = "「索拉里斯回归邀约」网页活动开启，参与最高可得530星声等奖励！";
  const content = [
    "召集昔日同伴回归索拉里斯，共同完成任务可领取星声、贝币等奖励。",
    "✦开放时间✦ 3.7版本更新后～2026年11月11日 23:59（UTC+8）",
    "✦开放条件✦ 联觉等级达到8级。",
    "✦活动说明✦ 活动期间，通过分享邀请码邀约回归漂泊者参与回归活动。",
  ].join(" ");
  const notice = {
    id: "50833",
    tabTitle: title,
    category: "1",
    tag: "1",
    permanent: "0",
    startTimeMs: Date.parse("2026-09-30T04:00:00+08:00"),
    endTimeMs: Date.parse("2026-11-11T23:59:59+08:00"),
    content,
  };
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "https://fixture.invalid/ww");
    return new Response(JSON.stringify({
      game: [
        notice,
        { ...notice, id: "no-window", content: "活动说明：完成任务可得奖励。" },
        { ...notice, id: "promotion", tabTitle: "限时特惠网页活动礼包" },
        { ...notice, id: "permanent", permanent: "1" },
        { ...notice, id: "other-category", category: "5" },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const events = await fetchWwEvents({ WW_NOTICE_API_URL: "https://fixture.invalid/ww" });
    assert.deepEqual(events.map(({ id, title, start_time, end_time }) => ({
      id, title, start_time, end_time,
    })), [{
      id: "50833",
      title,
      start_time: "2026-09-30T04:00:00+08:00",
      end_time: "2026-11-11T23:59:00+08:00",
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WW keeps challenge-cycle version ends relative when the notice window closes earlier", async () => {
  const originalFetch = globalThis.fetch;
  const notice = {
    id: "50751",
    tabTitle: "【终焉矩阵】 全新挑战周期开启",
    category: "2",
    tag: "5",
    permanent: "0",
    startTimeMs: Date.parse("2026-07-10T04:00:00+08:00"),
    endTimeMs: Date.parse("2026-11-12T03:59:59+08:00"),
    content: [
      "✦开放时间✦ 终焉矩阵将以挑战周期的形式进行更新，每个挑战周期包含若干个挑战阶段，挑战阶段会在版本更新时随之更新。",
      "挑战周期与挑战阶段都拥有独立的奖励。 【终焉矩阵】开放时间：2026年7月17日04:00（服务器时间）",
      "※【终焉矩阵】第二周期「险境强袭」的持续时间为：3.5版本 ~ 3.8版本。",
    ].join(" "),
  };
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "https://fixture.invalid/ww-cycle");
    return new Response(JSON.stringify({ game: [notice] }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const events = await fetchWwEvents({ WW_NOTICE_API_URL: "https://fixture.invalid/ww-cycle" });
    assert.deepEqual(events.map(({ id, start_time, end_time, end_time_kind, end_time_text }) => ({
      id, start_time, end_time, end_time_kind, end_time_text,
    })), [
      {
        id: "50751",
        start_time: "2026-07-17T04:00:00+08:00",
        end_time: null,
        end_time_kind: "relative",
        end_time_text: "3.5版本 ~ 3.8版本",
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Genshin excludes first-purchase bonus reset notices from events", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url === "https://fixture.invalid/list" || url === "https://fixture.invalid/content");
    if (url.endsWith("/content")) throw new Error("Content unavailable");
    return new Response(JSON.stringify({
      retcode: 0,
      message: "OK",
      data: { list: [{
        type_id: 1,
        type_label: "活动公告",
        list: [{
          ann_id: 3802,
          title: "《原神》首充双倍返利重置说明",
          subtitle: "首充重置",
          start_time: "2026-09-12 22:00:00",
          end_time: "2026-11-04 07:00:00",
        }],
      }] },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const events = await fetchGenshinEvents({
      GENSHIN_API_URL: "https://fixture.invalid/list",
      GENSHIN_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    assert.deepEqual(events, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Genshin excludes world-quest explanation notices from events", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url === "https://fixture.invalid/list" || url === "https://fixture.invalid/content");
    if (url.endsWith("/content")) throw new Error("Content unavailable");
    return new Response(JSON.stringify({
      retcode: 0,
      message: "OK",
      data: { list: [{
        type_id: 1,
        type_label: "活动公告",
        list: [
          {
            ann_id: 21882,
            title: "「溯流的变奏曲」世界任务说明",
            subtitle: "「溯流的变奏曲」",
            start_time: "2026-09-21 12:00:00",
            end_time: "2026-11-04 07:00:00",
          },
          {
            ann_id: 21881,
            title: "「风仙亦是仙，古剑通幽玄！」世界任务说明",
            subtitle: "「风仙亦是仙，古剑通幽玄！」",
            start_time: "2026-09-21 12:00:00",
            end_time: "2026-11-04 07:00:00",
          },
        ],
      }] },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const events = await fetchGenshinEvents({
      GENSHIN_API_URL: "https://fixture.invalid/list",
      GENSHIN_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    assert.deepEqual(events, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail preserves permanent version-relative activity windows", () => {
  const range = extractStarRailTimeRangeFromContent(
    "<p>活动时间</p><p>4.6版本更新后永久开放</p><p>参与条件</p>",
    {
      title: "「星际碰碰好搭档！」：派出你的随宠搭档，获取命运的足迹、星琼等奖励",
      versionMaintenanceEndByLabel: new Map([["4.6", "2026-09-28T11:00:00+08:00"]]),
      singleVersionMaintenanceEndIso: null,
      listEndIso: "2026-11-11T06:00:00+08:00",
    }
  );

  assert.deepEqual(range, {
    startIso: "2026-09-28T11:00:00+08:00",
    endIso: null,
    endText: "永久开放",
  });
});

test("Star Rail uses the version notice's stated end for a version-long web activity", async () => {
  const originalFetch = globalThis.fetch;
  const title = "「乐子神智取米哈游」网页活动上线";
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url === "https://fixture.invalid/list" || url === "https://fixture.invalid/content");
    const list = url.endsWith("/list")
      ? [
          {
            type_id: 4,
            type_label: "公告",
            list: [{
              ann_id: 1426,
              title: "4.6版本「月升之前，与兽共舞」版本更新说明",
              start_time: "2026-09-28 07:00:00",
              end_time: "2026-11-11 07:00:00",
            }],
          },
          {
            type_id: 3,
            type_label: "资讯",
            list: [{
              ann_id: 1397,
              title,
              start_time: "2026-09-28 10:00:00",
              end_time: "2026-10-05 10:00:00",
            }],
          },
        ]
      : [
          {
            ann_id: 1426,
            title: "4.6版本「月升之前，与兽共舞」版本更新说明",
            content: [
              "<p>4.6版本的持续时间为 4.6版本更新后 - <t class=\"t_gl\">2026/11/11 06:00:00</t>。</p>",
              "<p>■更新时间 <t class=\"t_gl\">2026/09/28 06:00:00</t>开始，预计5个小时完成。</p>",
              "<p>■补偿说明 <t class=\"t_gl\">2026/10/28 23:59:00</t>前领取。</p>",
            ].join(""),
          },
          { ann_id: 1397, title, content: "<p>活动时间</p><p>4.6版本期间</p><p>活动介绍</p>" },
        ];
    return new Response(JSON.stringify({ retcode: 0, message: "OK", data: { list } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchStarRailEvents({
      STARRAIL_API_URL: "https://fixture.invalid/list",
      STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    const event = events.find((item) => item.title === title);
    assert.ok(event);
    assert.equal(event.start_time, "2026-09-28T11:00:00+08:00");
    assert.equal(event.end_time, "2026-11-11T06:00:00+08:00");
    assert.equal(event.end_time_kind, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail includes shop outfit discounts with the body deadline instead of the list window", async () => {
  const title = "4.6版本商店上新";
  const content = [
    "<p>绯英时装「月待花时」特惠上架</p>",
    "<p>4.6版本更新后，时装「月待花时」上架，限时售价星琼*2680。</p>",
    "<p>■特惠时间</p>",
    '<p>4.6版本更新后 - <t class="t_gl">2026/11/11 03:59:00</t></p>',
    "<p>■时装说明</p>",
  ].join("");
  let shopContent = content;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url === "https://fixture.invalid/list" || url === "https://fixture.invalid/content");
    const list = url.endsWith("/list")
      ? [
          {
            type_id: 4,
            type_label: "公告",
            list: [{
              ann_id: 1426,
              title: "4.6版本「月升之前，与兽共舞」版本更新说明",
              start_time: "2026-09-28 07:00:00",
              end_time: "2026-11-11 07:00:00",
            }],
          },
          {
            type_id: 3,
            type_label: "资讯",
            list: [{
              ann_id: 1365,
              title,
              start_time: "2026-09-20 20:15:00",
              end_time: "2026-11-11 06:00:00",
            }],
          },
        ]
      : [
          {
            ann_id: 1426,
            title: "4.6版本「月升之前，与兽共舞」版本更新说明",
            content: "<p>■更新时间 2026/09/28 06:00:00开始，预计5个小时完成。</p>",
          },
          { ann_id: 1365, title, content: shopContent },
        ];
    return new Response(JSON.stringify({ retcode: 0, message: "OK", data: { list } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchStarRailEvents({
      STARRAIL_API_URL: "https://fixture.invalid/list",
      STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    assert.deepEqual(events.map(({ title: eventTitle, start_time, end_time }) => ({
      title: eventTitle, start_time, end_time,
    })), [{
      title,
      start_time: "2026-09-28T11:00:00+08:00",
      end_time: "2026-11-11T03:59:00+08:00",
    }]);
    for (const deadline of ["", "2026/09/28 06:00:00"]) {
      shopContent = content.replace("2026/11/11 03:59:00", deadline);
      assert.deepEqual(await fetchStarRailEvents({
        STARRAIL_API_URL: "https://fixture.invalid/list",
        STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
      }), []);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail keeps generic shop arrivals and merchandise arrivals excluded", () => {
  assert.equal(shouldIncludeStarRailAnnouncement("4.6版本商店上新", undefined), false);
  for (const deadline of ["", "2026/13/11 03:59:00"]) {
    assert.equal(shouldIncludeStarRailAnnouncement(
      "4.6版本商店上新",
      `<p>时装「月待花时」特惠上架，限时售价星琼*2680。</p><p>■特惠时间</p><p>4.6版本更新后 - ${deadline}</p><p>■时装说明</p>`
    ), false);
  }
  assert.equal(shouldIncludeStarRailAnnouncement(
    "4.6版本商店上新",
    "<p>全新时装上架，礼包限购次数刷新。</p><p>■特惠时间</p><p>4.6版本更新后 - 2026/11/11 03:59:00</p>"
  ), false);
  assert.equal(shouldIncludeStarRailAnnouncement(
    "周边上新",
    "<p>时装「月待花时」特惠上架，限时售价星琼*2680。</p><p>■特惠时间</p><p>4.6版本更新后 - 2026/11/11 03:59:00</p>"
  ), false);
});

test("Star Rail keeps activity time ahead of discount time outside qualifying shop outfit notices", () => {
  const content = [
    "<p>时装「月待花时」特惠上架，限时售价星琼*2680。</p>",
    "<p>■活动时间</p>",
    "<p>2026/09/28 11:00:00 - 2026/11/11 06:00:00</p>",
    "<p>■特惠时间</p>",
    "<p>2026/09/28 11:00:00 - 2026/11/11 03:59:00</p>",
    "<p>■活动说明</p>",
  ].join("");
  const opts = {
    versionMaintenanceEndByLabel: new Map<string, string>(),
    singleVersionMaintenanceEndIso: null,
    listEndIso: "2026-11-11T06:00:00+08:00",
  };

  assert.deepEqual(extractStarRailTimeRangeFromContent(content, {
    ...opts,
    title: "时装活动说明",
  }), {
    startIso: "2026-09-28T11:00:00+08:00",
    endIso: "2026-11-11T06:00:00+08:00",
  });
  assert.deepEqual(extractStarRailTimeRangeFromContent(content, {
    ...opts,
    title: "4.6版本商店上新",
  }), {
    startIso: "2026-09-28T11:00:00+08:00",
    endIso: "2026-11-11T03:59:00+08:00",
  });
});

test("Star Rail limits version end overrides to matching version-long sections", () => {
  const opts = {
    title: "网页活动",
    versionMaintenanceEndByLabel: new Map([["4.6", "2026-09-28T11:00:00+08:00"]]),
    versionEndByLabel: new Map([["4.6", "2026-11-11T06:00:00+08:00"]]),
    singleVersionMaintenanceEndIso: "2026-09-28T11:00:00+08:00",
    listEndIso: "2026-10-05T10:00:00+08:00",
  };
  assert.deepEqual(extractStarRailTimeRangeFromContent(
    "<p>活动时间</p><p>4.6版本更新后</p><p>活动介绍</p>", opts
  ), { startIso: "2026-09-28T11:00:00+08:00", endIso: opts.listEndIso });
  assert.deepEqual(extractStarRailTimeRangeFromContent(
    "<p>活动时间</p><p>4.5版本更新后 - 4.6版本期间</p><p>活动介绍</p>", opts
  ), { startIso: "2026-08-17T11:00:00+08:00", endIso: "2026-11-11T06:00:00+08:00" });
  assert.deepEqual(extractStarRailTimeRangeFromContent(
    "<p>活动时间</p><p>4.5版本期间</p><p>活动介绍</p>", opts
  ), { startIso: "2026-08-17T11:00:00+08:00", endIso: opts.listEndIso });
});

test("Star Rail prefers the body sharing deadline while retaining the list start", async () => {
  const title = "4.6版本「月升之前，与兽共舞」专题展示页现已上线";
  const content = '<p>浏览版本专题展示页，分享页面即可领取信用点*20000奖励。</p><p>※<t class="t_gl">2026/10/09 04:00:00</t>前，首次进行网页分享可获得信用点*20000。</p>';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url === "https://fixture.invalid/list" || url === "https://fixture.invalid/content");
    const list = url.endsWith("/list")
      ? [{
          type_id: 3,
          type_label: "资讯",
          list: [{
            ann_id: 1390,
            title,
            start_time: "2026-09-20 20:35:00",
            end_time: "2026-09-28 00:00:00",
          }],
        }]
      : [{ ann_id: 1390, title, content }];
    return new Response(JSON.stringify({ retcode: 0, message: "OK", data: { list } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchStarRailEvents({
      STARRAIL_API_URL: "https://fixture.invalid/list",
      STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    assert.equal(events.length, 1);
    assert.equal(events[0]!.title, title);
    assert.equal(events[0]!.start_time, "2026-09-20T20:35:00+08:00");
    assert.equal(events[0]!.end_time, "2026-10-09T04:00:00+08:00");
    assert.equal(events[0]!.end_time_kind, undefined);
    assert.equal(events[0]!.is_gacha, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail limits sharing deadlines to unambiguous reward cutoffs without a time section", () => {
  const opts = {
    title: "专题展示页现已上线",
    versionMaintenanceEndByLabel: new Map<string, string>(),
    singleVersionMaintenanceEndIso: null,
    listStartIso: "2026-09-20T20:35:00+08:00",
    listEndIso: "2026-09-28T00:00:00+08:00",
  };
  for (const content of [
    "2026/10/09 04:00:00前，首次进行网页分享可获得信用点*20000。",
    "2026-10-09 04:00前，页面分享即可领取奖励。",
  ]) {
    assert.deepEqual(extractStarRailTimeRangeFromContent(content, opts), {
      startIso: null,
      endIso: "2026-10-09T04:00:00+08:00",
    });
  }
  for (const content of [
    "2026/10/09 04:00:00前，达到等级要求。网页分享可获得奖励。",
    "2026/10/09 04:00:00后，首次进行网页分享可获得奖励。",
    "2026/10/09 04:00:00前，首次进行网页分享。",
    "2026/09/31 04:00:00前，首次进行网页分享可获得奖励。",
    "2026/09/28 00:00:00前，网页分享可获得奖励。2026/10/09 04:00:00前，网页分享可获得奖励。",
  ]) {
    assert.deepEqual(extractStarRailTimeRangeFromContent(content, opts), {
      startIso: null,
      endIso: null,
    });
  }
  assert.deepEqual(extractStarRailTimeRangeFromContent(
    "<p>活动时间</p><p>2026/09/20 20:35:00 - 2026/09/28 00:00:00</p><p>活动奖励</p><p>2026/10/09 04:00:00前，网页分享可获得奖励。</p>",
    opts
  ), {
    startIso: "2026-09-20T20:35:00+08:00",
    endIso: "2026-09-28T00:00:00+08:00",
  });
});

test("Star Rail uses a prose collaboration launch instead of the list publication time", async () => {
  const title = "大白兔联名 | 那刻夏风堇联名开启！";
  const content = "<p>亲爱的开拓者，《崩坏：星穹铁道》× 大白兔 联名将于9月10日10:00正式上线！与那刻夏、风堇一起分享奶糖，让甜意盈满树庭~ 点击链接查看更多联动信息</p>";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url === "https://fixture.invalid/list" || url === "https://fixture.invalid/content");
    const list = url.endsWith("/list")
      ? [{
          type_id: 4,
          type_label: "公告",
          list: [{
            ann_id: 1425,
            title,
            subtitle: "「大白兔联名」现已开启",
            start_time: "2026-09-07 19:00:00",
            end_time: "2026-09-15 12:00:00",
          }],
        }]
      : [{ ann_id: 1425, title, content }];
    return new Response(JSON.stringify({ retcode: 0, message: "OK", data: { list } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchStarRailEvents({
      STARRAIL_API_URL: "https://fixture.invalid/list",
      STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    assert.equal(events.length, 1);
    assert.equal(events[0]!.title, title);
    assert.equal(events[0]!.start_time, "2026-09-10T10:00:00+08:00");
    assert.equal(events[0]!.end_time, "2026-09-15T12:00:00+08:00");
    assert.equal(events[0]!.end_time_kind, undefined);
    assert.equal(events[0]!.end_time_text, undefined);
    assert.equal(events[0]!.is_gacha, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail confines prose launch inference to unambiguous dated event openings", () => {
  const opts = {
    title: "联名活动",
    versionMaintenanceEndByLabel: new Map<string, string>(),
    singleVersionMaintenanceEndIso: null,
    listStartIso: "2026-09-07T19:00:00+08:00",
    listEndIso: "2026-09-15T12:00:00+08:00",
  };
  for (const content of [
    "联名将于9月10日10:00正式上线！",
    "联动将于2026年9月10日10:00正式开启！",
    "活动于9月10日10:00开放！",
  ]) {
    assert.deepEqual(extractStarRailTimeRangeFromContent(content, opts), {
      startIso: "2026-09-10T10:00:00+08:00",
      endIso: null,
    });
  }
  for (const content of [
    "视频将于9月10日10:00正式上线！",
    "联名预告于9月10日10:00发布！",
    "联名将于9月31日10:00正式上线！",
    "联名将于9月10日25:00正式上线！",
    "联名将于9月10日10:00正式上线！活动将于9月11日10:00开启！",
  ]) {
    assert.deepEqual(extractStarRailTimeRangeFromContent(content, opts), {
      startIso: null,
      endIso: null,
    });
  }
  assert.deepEqual(extractStarRailTimeRangeFromContent(
    "联名将于9月10日10:00正式上线！",
    { ...opts, listStartIso: undefined }
  ), { startIso: null, endIso: null });
  assert.deepEqual(extractStarRailTimeRangeFromContent(
    "联名将于1月2日10:00正式上线！",
    { ...opts, listStartIso: "2026-12-30T19:00:00+08:00" }
  ), { startIso: "2027-01-02T10:00:00+08:00", endIso: null });
  assert.deepEqual(extractStarRailTimeRangeFromContent(
    "<p>联名将于9月10日10:00正式上线！</p><p>活动时间</p><p>2026/09/11 10:00 - 2026/09/15 12:00</p><p>参与条件</p>",
    opts
  ), {
    startIso: "2026-09-11T10:00:00+08:00",
    endIso: "2026-09-15T12:00:00+08:00",
  });
});

test("Star Rail rejects unresolved version-relative starts instead of using list metadata", () => {
  const range = extractStarRailTimeRangeFromContent(
    "<p>活动时间</p><p>4.2版本更新后 - 4.4版本结束前</p><p>参与条件</p>",
    {
      title: "「千星旅伴」：登录领取旅伴金灵*1",
      versionMaintenanceEndByLabel: new Map(),
      singleVersionMaintenanceEndIso: null,
      listEndIso: "2026-08-26T06:00:00+08:00",
    }
  );

  assert.equal(range.startIso, null);
  assert.equal(range.unresolvedVersionStart, true);
});

test("Star Rail preserves an explicit long-term start alongside version wording", () => {
  const range = extractStarRailTimeRangeFromContent(
    "<p>活动时间</p><p>4.2版本更新后，2026/07/24 12:00:00 后长期开放</p><p>参与条件</p>",
    {
      title: "长期开放活动",
      versionMaintenanceEndByLabel: new Map(),
      singleVersionMaintenanceEndIso: null,
      listEndIso: "2036-07-03T00:00:00+08:00",
    }
  );

  assert.deepEqual(range, {
    startIso: "2026-07-24T12:00:00+08:00",
    endIso: null,
    endText: "长期开放",
  });
});

test("Star Rail does not infer version starts across a major boundary or beyond three versions", () => {
  const content =
    "<p>活动时间</p><p>4.2版本更新后 - 4.4版本结束前</p><p>参与条件</p>";
  const common = {
    title: "「千星旅伴」：登录领取旅伴金灵*1",
    singleVersionMaintenanceEndIso: null,
    listEndIso: "2026-08-26T06:00:00+08:00",
  };

  for (const versionMaintenanceEndByLabel of [
    new Map([["4.6", "2026-10-07T11:00:00+08:00"]]),
    new Map([["5.0", "2026-10-07T11:00:00+08:00"]]),
  ]) {
    const range = extractStarRailTimeRangeFromContent(content, {
      ...common,
      versionMaintenanceEndByLabel,
    });
    assert.equal(range.startIso, null);
    assert.equal(range.unresolvedVersionStart, true);
  }
});

test("Star Rail chooses the nearest eligible later version anchor", () => {
  const range = extractStarRailTimeRangeFromContent(
    "<p>活动时间</p><p>4.2版本更新后 - 4.4版本结束前</p><p>参与条件</p>",
    {
      title: "「千星旅伴」：登录领取旅伴金灵*1",
      versionMaintenanceEndByLabel: new Map([
        ["4.4", "2026-07-15T11:00:00+08:00"],
        ["4.6", "2026-10-07T11:00:00+08:00"],
      ]),
      singleVersionMaintenanceEndIso: null,
      listEndIso: "2026-08-26T06:00:00+08:00",
    }
  );

  assert.deepEqual(range, {
    startIso: "2026-04-22T11:00:00+08:00",
    endIso: "2026-08-26T06:00:00+08:00",
  });
});

test("Star Rail excludes maintenance previews regardless of body availability", () => {
  const title = "4.6版本更新维护预告";
  const content = [
    '<p>4.6版本预下载于<t class="t_gl">2026/09/24 14:00:00</t>开启，开拓者可提前下载部分资源，在版本更新维护结束后可更快进入游戏。</p>',
    '<p>此外，列车组预计于<t class="t_gl">2026/09/28 06:00:00</t>进行版本更新维护，维护完成后将更新至4.6版本「月升之前，与兽共舞」。</p>',
  ].join("");

  assert.equal(shouldIncludeStarRailAnnouncement(title, content), false);
  assert.equal(shouldIncludeStarRailAnnouncement(title, undefined), false);
  assert.equal(isStarRailVersionMaintenanceAnchorText(title), true);
  assert.equal(shouldIncludeStarRailAnnouncement("4.5版本活动跃迁（其一）", undefined), true);
  assert.equal(shouldIncludeStarRailAnnouncement("「超限：狂飙大奖赛」活动说明", undefined), true);
});

test("Star Rail resolves version starts without emitting maintenance previews", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const body = url.endsWith("/list")
      ? {
          retcode: 0,
          message: "OK",
          data: {
            list: [
              {
                type_id: 4,
                type_label: "公告",
                list: [
                  {
                    ann_id: 1403,
                    title: "4.5版本更新维护预告",
                    start_time: "2026-08-24 14:00:00",
                    end_time: "2026-08-26 06:00:00",
                  },
                ],
              },
              {
                type_id: 3,
                type_label: "资讯",
                list: [
                  {
                    ann_id: 1330,
                    title: "4.5版本活动跃迁（其一）",
                    start_time: "2026-08-25 14:00:00",
                    end_time: "2026-09-12 11:59:00",
                  },
                  {
                    ann_id: 1335,
                    title: "「超限：狂飙大奖赛」：夺得赛事冠军，获取自塑尘脂、命运的足迹、星琼等奖励！",
                    start_time: "2026-08-25 13:00:00",
                    end_time: "2026-09-28 03:59:00",
                  },
                ],
              },
            ],
          },
        }
      : {
          retcode: 0,
          message: "OK",
          data: {
            list: [
              {
                ann_id: 1403,
                title: "4.5版本更新维护预告",
                content: [
                  "<h1>更新时间</h1>",
                  "<p>2026/08/26 06:00:00 开始，预计需要<strong>5</strong>个小时。</p>",
                ].join(""),
              },
              {
                ann_id: 1330,
                title: "4.5版本活动跃迁（其一）",
                content: [
                  "<p>本期活动跃迁时间为</p>",
                  "<p>4.5版本更新后 - 2026/09/12 11:59:00</p>",
                  "<p>跃迁说明</p>",
                ].join(""),
              },
              {
                ann_id: 1335,
                title: "「超限：狂飙大奖赛」：夺得赛事冠军，获取自塑尘脂、命运的足迹、星琼等奖励！",
                content: [
                  "<p>限时活动期</p>",
                  "<p>4.5版本更新后 - 2026/09/28 03:59:00</p>",
                  "<p>参与条件</p>",
                ].join(""),
              },
            ],
          },
        };

    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    assert.equal(
      isStarRailVersionMaintenanceAnchorText("4.5版本更新维护预告"),
      true
    );
    const events = await fetchStarRailEvents({
      STARRAIL_API_URL: "https://fixture.invalid/list",
      STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    assert.deepEqual(
      events.map((event) => ({
        title: event.title,
        start_time: event.start_time,
        end_time: event.end_time,
      })),
      [
        {
          title: "4.5版本活动跃迁（其一）",
          start_time: "2026-08-26T11:00:00+08:00",
          end_time: "2026-09-12T11:59:00+08:00",
        },
        {
          title: "「超限：狂飙大奖赛」：夺得赛事冠军，获取自塑尘脂、命运的足迹、星琼等奖励！",
          start_time: "2026-08-26T11:00:00+08:00",
          end_time: "2026-09-28T03:59:00+08:00",
        },
      ]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Endfield uses maintenance previews to resolve version-relative returner events", () => {
  const window = parseEndfieldWindowText(
    "「向渊行」版本更新维护后，激活「协议重连」活动当天至激活起第14天的次日04:00（服务器时间）结束"
  );

  assert.equal(
    isEndfieldVersionNoticeCandidate("「向渊行」版本更新维护预告", undefined),
    true
  );
  assert.equal(window.start, null);
  assert.equal(
    window.endText,
    "激活「协议重连」活动当天至激活起第14天的次日04:00（服务器时间）结束"
  );
});

test("Endfield prefers a full version notice over its maintenance preview", () => {
  const notices = [
    {
      title: "「向渊行」版本更新维护预告",
      version: "「向渊行」",
      priority: getEndfieldVersionNoticePriority("「向渊行」版本更新维护预告", undefined),
      maintenanceEndOrder: 2,
    },
    {
      title: "「向渊行」版本更新说明",
      version: "「向渊行」",
      priority: getEndfieldVersionNoticePriority("「向渊行」版本更新说明", undefined),
      maintenanceEndOrder: 1,
    },
  ].sort(compareEndfieldVersionNoticeOrder);

  assert.equal(notices[0]?.title, "「向渊行」版本更新说明");
});

test("Endfield does not use a later stage opening as the overall activity start", () => {
  assert.deepEqual(
    parseEndfieldWindowText(
      "▼//活动时间 「丹青渡」版本更新后 - 版本更新维护前 · 活动阶段1开放时间：「丹青渡」版本更新后 · 活动阶段2开放时间：2026/10/22 04:00（服务器时间）"
    ),
    { start: null, end: null, endText: "版本更新维护前" }
  );
  assert.deepEqual(
    parseEndfieldWindowText("活动阶段2开放时间：2026/10/22 04:00（服务器时间）"),
    { start: "2026-10-22 04:00", end: null, endText: null }
  );
});

test("Endfield merges equivalent notices whose finite ends differ by one minute", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "version-update",
              tab: "notice",
              title: "「雪凇幽梦」版本更新说明",
              data: {
                html: [
                  "<p>维护时间</p>",
                  "<p>2026/09/02 06:00 - 2026/09/02 12:00</p>",
                  "<p>■ 全新活动</p>",
                  "<p>1. 「雪降深林」引入活动</p>",
                  "<p>· 活动时间：「雪凇幽梦」版本更新后 - 2026/09/30 12:00</p>",
                ].join(""),
              },
            },
            {
              cid: "0771",
              tab: "events",
              title: "雪降深林",
              header: "「雪降深林」引入活动说明",
              startAt: 1788303600,
              data: {
                html: [
                  "<p>▼//活动时间</p>",
                  "<p>「雪凇幽梦」版本更新后 - 2026/09/30 11:59（服务器时间）</p>",
                  "<p>▼//活动说明</p>",
                  "<p>完成活动任务可获得奖励。</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    assert.deepEqual(
      events
        .filter((event) => event.title.includes("雪降深林"))
        .map((event) => ({
          title: event.title,
          start_time: event.start_time,
          end_time: event.end_time,
        })),
      [
        {
          title: "雪降深林",
          start_time: "2026-09-02T12:00:00+08:00",
          end_time: "2026-09-30T11:59:00+08:00",
        },
      ]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Endfield ignores example dates outside the authoritative activity-time section", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "version-update",
              tab: "notice",
              title: "「向渊行」版本更新说明",
              data: {
                html: [
                  "<p>维护时间</p>",
                  "<p>2026/07/16 06:00 - 2026/07/16 12:00</p>",
                ].join(""),
              },
            },
            {
              cid: "protocol-reconnection",
              tab: "events",
              title: "协议重连",
              data: {
                html: [
                  "<p>▼//活动时间</p>",
                  "<p>「向渊行」版本更新维护后，激活「协议重连」活动当天至激活起第14天的次日04:00（服务器时间）结束</p>",
                  "<p>※ 例：若您在2026/01/01 04:00至2026/01/02 03:59（服务器时间）期间登录并激活了「协议重连」活动，则您的活动将开放至2026/01/15 04:00（服务器时间）。</p>",
                  "<p>▼//活动说明</p>",
                  "<p>回归管理员可参与本活动。</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    const event = events.find((item) => item.title === "协议重连");
    assert.ok(event);
    assert.deepEqual(
      {
        start_time: event.start_time,
        end_time: event.end_time,
        end_time_kind: event.end_time_kind,
        end_time_text: event.end_time_text,
      },
      {
        start_time: "2026-07-16T12:00:00+08:00",
        end_time: null,
        end_time_kind: "relative",
        end_time_text:
          "激活「协议重连」活动当天至激活起第14天的次日04:00（服务器时间）结束",
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Endfield fails closed when a labeled time section is unresolved instead of using an example", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "unresolved-window",
              tab: "events",
              title: "待定活动",
              data: {
                html: [
                  "<p>▼//活动时间</p>",
                  "<p>具体开放时间请关注后续公告。</p>",
                  "<p>※ 示例：2026/01/01 04:00至2026/01/02 03:59（服务器时间）。</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    assert.equal(
      events.some((item) => item.title === "待定活动"),
      false
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Endfield preserves permanent availability after an explicit start", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "version-update",
              tab: "notice",
              title: "「向渊行」版本更新说明",
              data: {
                html: [
                  "<p>维护时间</p>",
                  "<p>2026/07/16 06:00 - 2026/07/16 12:00</p>",
                  "<p>■ 活动及玩法更新</p>",
                  "<p>1. 「影拓丰碑」挑战玩法更新，开放「山中见犼」系列关卡</p>",
                  "<p>· 开放时间：2026/08/06 12:00 - 2026/08/20 04:00</p>",
                ].join(""),
              },
            },
            {
              cid: "permanent-challenge",
              tab: "events",
              title: "影拓丰碑 系列更新",
              header: "「影拓丰碑 - 山中见犼」系列更新说明",
              startAt: 1785902400,
              data: {
                html: [
                  "<p>▼//开放时间</p>",
                  "<p>2026/08/06 12:00（服务器时间）开启，系列开启后常驻开放</p>",
                  "<p>▼//玩法说明</p>",
                  "<p>· 本次「影拓丰碑」挑战玩法更新系列「山中见犼」，包含4个关卡。</p>",
                  "<p>▼//「丰碑留名·兽犼」限时挑战活动</p>",
                  "<p>· 活动时间：2026/08/06 12:00 - 2026/08/20 04:00（服务器时间）</p>",
                  "<p>· 活动说明：「影拓丰碑 - 山中见犼」系列开放后，将开启「丰碑留名·兽犼」限时活动。</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    const matchingEvents = events.filter((item) => item.title.includes("影拓丰碑"));
    assert.equal(matchingEvents.length, 1);
    const event = matchingEvents[0];
    assert.ok(event);
    assert.deepEqual(
      {
        title: event.title,
        start_time: event.start_time,
        end_time: event.end_time,
        end_time_kind: event.end_time_kind,
        end_time_text: event.end_time_text,
      },
      {
        title: "「影拓丰碑」挑战玩法更新，开放「山中见犼」系列关卡",
        start_time: "2026-08-06T12:00:00+08:00",
        end_time: null,
        end_time_kind: "relative",
        end_time_text: "系列开启后常驻开放",
      }
    );
    const limitedEvent = events.find((item) => item.title === "丰碑留名·兽犼");
    assert.ok(limitedEvent);
    assert.deepEqual(
      {
        start_time: limitedEvent.start_time,
        end_time: limitedEvent.end_time,
      },
      {
        start_time: "2026-08-06T12:00:00+08:00",
        end_time: "2026-08-20T04:00:00+08:00",
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Endfield keeps distinct same-name permanent and limited activities", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "version-update",
              tab: "notice",
              title: "「向渊行」版本更新说明",
              data: {
                html: [
                  "<p>维护时间</p>",
                  "<p>2026/07/16 06:00 - 2026/07/16 12:00</p>",
                  "<p>■ 活动及玩法更新</p>",
                  "<p>1. 「同名企划」限时挑战活动</p>",
                  "<p>· 开放时间：2026/08/06 12:00 - 2026/08/20 04:00</p>",
                ].join(""),
              },
            },
            {
              cid: "permanent-challenge",
              tab: "events",
              title: "同名企划 系列更新",
              startAt: 1785902400,
              data: {
                html: [
                  "<p>▼//开放时间</p>",
                  "<p>2026/08/06 12:00（服务器时间）开启，系列开启后常驻开放</p>",
                  "<p>▼//玩法说明</p>",
                  "<p>常驻玩法说明。</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    const matchingEvents = events.filter((item) => item.title.includes("同名企划"));
    assert.equal(matchingEvents.length, 2);
    const permanentEvent = matchingEvents.find((event) => event.end_time == null);
    const limitedEvent = matchingEvents.find((event) => event.end_time != null);
    assert.ok(permanentEvent);
    assert.ok(limitedEvent);
    assert.deepEqual(
      {
        title: permanentEvent.title,
        end_time: permanentEvent.end_time,
        end_time_text: permanentEvent.end_time_text,
      },
      {
        title: "同名企划 系列更新",
        end_time: null,
        end_time_text: "系列开启后常驻开放",
      }
    );
    assert.deepEqual(
      {
        title: limitedEvent.title,
        end_time: limitedEvent.end_time,
        end_time_text: limitedEvent.end_time_text,
      },
      {
        title: "「同名企划」限时挑战活动",
        end_time: "2026-08-20T04:00:00+08:00",
        end_time_text: undefined,
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Endfield inherits a standalone notice window for co-opened activities", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "4601",
              tab: "events",
              title: "晨星于此闪耀 特许寻访",
              startAt: 1786183200,
              data: {
                html: [
                  "<p>「晨星于此闪耀」特许寻访开放期间，6星干员获取概率提升！</p>",
                  "<p>「明耀晨星」限时签到活动同步开放，累计签到可获得【明耀晨星寻访凭证】×5等奖励。</p>",
                  "<p>同时，开放「作战演练」干员试用活动。</p>",
                  "<p>▼//「晨星于此闪耀」特许寻访说明</p>",
                  "<p>· 开放时间：2026/08/09 12:00（服务器时间） - 版本更新维护前</p>",
                  "<p>· 开放条件：完成主线任务「第一章 - 进程Ⅰ - 基地解围」</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    assert.deepEqual(
      events
        .filter((item) => item.title === "明耀晨星" || item.title === "作战演练")
        .map((event) => ({
          title: event.title,
          start_time: event.start_time,
          end_time: event.end_time,
          end_time_kind: event.end_time_kind,
          end_time_text: event.end_time_text,
          is_gacha: event.is_gacha,
        })),
      [
        {
          title: "明耀晨星",
          start_time: "2026-08-09T12:00:00+08:00",
          end_time: null,
          end_time_kind: "relative",
          end_time_text: "版本更新维护前",
          is_gacha: false,
        },
        {
          title: "作战演练",
          start_time: "2026-08-09T12:00:00+08:00",
          end_time: null,
          end_time_kind: "relative",
          end_time_text: "版本更新维护前",
          is_gacha: false,
        },
      ]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Endfield assigns a co-opened sign-in its named section window", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "4601",
              tab: "events",
              title: "晨星于此闪耀 特许寻访",
              startAt: 1786183200,
              data: {
                html: [
                  "<p>「晨星于此闪耀」特许寻访开放期间，6星干员获取概率提升！</p>",
                  "<p>「明耀晨星」限时签到活动同步开放，累计签到可获得活动奖励。</p>",
                  "<p>▼//「作战演练」活动说明</p>",
                  "<p>■活动时间</p>",
                  "<p>2026/08/09 10:00（服务器时间） - 2026/08/09 11:00（服务器时间）</p>",
                  "<p>▼//「晨星于此闪耀」特许寻访说明</p>",
                  "<p>■活动时间</p>",
                  "<p>2026/08/09 12:00（服务器时间） - 版本更新维护前</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    const event = events.find((item) => item.title === "明耀晨星");
    assert.ok(event);
    assert.deepEqual(
      {
        start_time: event.start_time,
        end_time: event.end_time,
        end_time_kind: event.end_time_kind,
        end_time_text: event.end_time_text,
        is_gacha: event.is_gacha,
      },
      {
        start_time: "2026-08-09T12:00:00+08:00",
        end_time: null,
        end_time_kind: "relative",
        end_time_text: "版本更新维护前",
        is_gacha: false,
      }
    );
    assert.equal(
      events.filter((item) => item.title === "作战演练" || item.title === "晨星于此闪耀")
        .length,
      2
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail derives a nearby same-major version start from an explicit maintenance boundary", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const body = url.endsWith("/list")
      ? {
          retcode: 0,
          message: "OK",
          data: {
            list: [
              {
                type_id: 4,
                type_label: "公告",
                list: [
                  {
                    ann_id: 1345,
                    title: "4.4版本「鸣笛于归寂之时」版本更新说明",
                    start_time: "2026-07-15 06:00:00",
                    end_time: "2026-08-26 06:00:00",
                  },
                ],
              },
              {
                type_id: 3,
                type_label: "活动公告",
                list: [
                  {
                    ann_id: 1232,
                    title: "「千星旅伴」：登录领取旅伴金灵*1",
                    start_time: "2026-04-10 20:55:00",
                    end_time: "2026-08-26 06:00:00",
                  },
                ],
              },
            ],
          },
        }
      : {
          retcode: 0,
          message: "OK",
          data: {
            list: [
              {
                ann_id: 1345,
                title: "4.4版本「鸣笛于归寂之时」版本更新说明",
                content: [
                  "<p>更新时间</p>",
                  "<p>2026/07/15 06:00:00 - 2026/07/15 11:00:00</p>",
                ].join(""),
              },
              {
                ann_id: 1232,
                title: "「千星旅伴」：登录领取旅伴金灵*1",
                content: [
                  "<p>活动时间</p>",
                  "<p>4.2版本更新后 - 4.4版本结束前</p>",
                  "<p>参与条件</p>",
                  "<p>开拓等级≥4级</p>",
                ].join(""),
              },
            ],
          },
        };

    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchStarRailEvents({
      STARRAIL_API_URL: "https://fixture.invalid/list",
      STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    const event = events.find((item) => item.title.includes("千星旅伴"));
    assert.ok(event);
    assert.deepEqual(
      {
        start_time: event.start_time,
        end_time: event.end_time,
      },
      {
        start_time: "2026-04-22T11:00:00+08:00",
        end_time: "2026-08-26T06:00:00+08:00",
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ keeps a version-relative gacha end ahead of later phase dates", () => {
  const range = extractZzzTimeRangeFromContent(
    [
      "<p>活动时间：3.1版本更新后 ~ 2026/09/08 14:59（服务器时间）</p>",
      "<p>2026/08/19 11:59</p>",
    ].join("")
  );

  assert.deepEqual(range, {
    startIso: null,
    endIso: "2026-09-08T14:59:00+08:00",
  });
});

test("ZZZ recognizes activity notices whose titles omit the activity suffix", () => {
  assert.equal(
    isZzzSupplementalActivityNotice(
      "3.1版本「丽都城募」说明",
      "亲爱的绳匠：活动期间，绳匠可以在「丽都城募」中，通过提升城募等级获取丰厚奖励！"
    ),
    true
  );
});

test("ZZZ uses the listing start for a date-only web activity announcement", async () => {
  const title = "「维尔乌姆假日相册」网页活动开启";
  const content = "亲爱的绳匠，「维尔乌姆假日相册」互动网站现已开启！为克拉蕾和洛克茜规划度假行程，解锁不同的旅途回忆吧！还有30菲林奖励等你领取哦~ 点击前往参与活动 【活动时间】 9月9日-10月10日 23:59 (UTC+8)";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok([
      "https://fixture.invalid/activity",
      "https://fixture.invalid/content",
      "https://fixture.invalid/list",
    ].includes(url));
    const data = url.endsWith("/activity")
      ? { activity_list: [] }
      : url.endsWith("/content")
        ? { list: [{ ann_id: 1322, title, subtitle: "「维尔乌姆假日相册」网页活动", content }] }
        : { list: [{ type_id: 3, type_label: "游戏公告", list: [{
            ann_id: 1322,
            title,
            subtitle: "「维尔乌姆假日相册」网页活动",
            start_time: "2026-09-09 12:00:00",
            end_time: "2026-10-10 23:59:59",
          }] }] };
    return new Response(JSON.stringify({ retcode: 0, message: "OK", data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchZzzEvents({
      ZZZ_ACTIVITY_API_URL: "https://fixture.invalid/activity",
      ZZZ_CONTENT_API_URL: "https://fixture.invalid/content",
      ZZZ_API_URL: "https://fixture.invalid/list",
    });
    assert.deepEqual(events.map((event) => ({
      id: event.id,
      title: event.title,
      start_time: event.start_time,
      end_time: event.end_time,
      is_gacha: event.is_gacha,
    })), [{
      id: "zzz-ann:1322",
      title: "「维尔乌姆假日相册」网页活动",
      start_time: "2026-09-09T12:00:00+08:00",
      end_time: "2026-10-10T23:59:59+08:00",
      is_gacha: false,
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ deduplicates prefixed activity notices against matching activity-list events", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const body = url.endsWith("/activity")
      ? {
          retcode: 0,
          message: "OK",
          data: {
            activity_list: [
              {
                activity_id: "1415",
                name: "见习邮差派件中",
                start_time: "1787882400",
                end_time: "1789329599",
              },
            ],
          },
        }
      : url.endsWith("/content")
        ? {
            retcode: 0,
            message: "OK",
            data: {
              list: [
                {
                  ann_id: 1277,
                  title: "「叮咚！见习邮差派件中」活动说明",
                  content:
                    "【活动时间】 2026/08/28 10:00（服务器时间） ~ 2026/09/14 03:59（服务器时间） 【活动奖励】",
                },
              ],
            },
          }
        : {
            retcode: 0,
            message: "OK",
            data: {
              list: [
                {
                  type_id: 3,
                  type_label: "游戏公告",
                  list: [
                    {
                      ann_id: 1277,
                      title: "「叮咚！见习邮差派件中」活动说明",
                    },
                  ],
                },
              ],
            },
          };

    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchZzzEvents({
      ZZZ_ACTIVITY_API_URL: "https://fixture.invalid/activity",
      ZZZ_CONTENT_API_URL: "https://fixture.invalid/content",
      ZZZ_API_URL: "https://fixture.invalid/list",
    });

    assert.deepEqual(
      events.map((event) => ({
        id: event.id,
        title: event.title,
        start_time: event.start_time,
        end_time: event.end_time,
      })),
      [
        {
          id: "1415",
          title: "见习邮差派件中",
          start_time: "2026-08-28T10:00:00+08:00",
          end_time: "2026-09-14T03:59:59+08:00",
        },
      ]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ resolves version-relative ends for supplemental activity notices", () => {
  const versionEndByLabel = new Map([["3.1", "2026-09-09T06:00:00+08:00"]]);
  const notices = [
    {
      title: "法厄同年度大揭秘",
      content: "【活动时间】 3.1版本更新后 ~ 3.1版本结束 【活动奖励】",
    },
    {
      title: "潜能预演·狩猎游戏",
      content: "【活动时间】 3.1版本更新后 ~ 3.1版本结束 【参与条件】",
    },
    {
      title: "点映返礼",
      content: "【活动时间】 3.1版本更新后 ~3.1版本结束 【活动奖励】",
    },
  ];

  for (const notice of notices) {
    const range = extractZzzTimeRangeFromContent(notice.content, {
      versionEndByLabel,
    });
    assert.deepEqual(
      range,
      {
        startIso: null,
        endIso: "2026-09-09T06:00:00+08:00",
      },
      notice.title
    );
  }

  assert.deepEqual(
    extractZzzTimeRangeFromContent(
      "【活动时间】 2026/07/17 20:30（UTC+8）~ 3.1版本结束 【活动奖励】",
      {
        versionEndByLabel: new Map([["3.1", "2026-09-09T05:59:59+08:00"]]),
      }
    ),
    {
      startIso: "2026-07-17T20:30:00+08:00",
      endIso: "2026-09-09T05:59:59+08:00",
    },
    "「回归丽都 羽落重逢」活动说明"
  );
});

test("ZZZ prefers an explicit version end from update content", () => {
  const endIso = extractZzzVersionEndIsoFromContent(
    [
      "<p>2026/07/29 06:00（UTC+8）前绳网等级达到要求。</p>",
      "<p>领取时间截至3.1版本结束前，3.1版本结束时间为 2026/09/09 06:00（UTC+8）。</p>",
      "<p>2026/08/28 23:59前完成其他任务。</p>",
    ].join("")
  );

  assert.equal(endIso, "2026-09-09T06:00:00+08:00");
});

test("Star Rail lists a banner shared by both version warp notices only once", async () => {
  const bannerHtml = (name: string, label: string, featured: string, window: string): string => {
    const noun = label === "角色活动跃迁" ? "角色" : "光锥";
    return [
      `<ul><li><p>「${name}」${label}期间，<strong>限定5星${noun}「${featured}」</strong>，4星${noun}「青雀（智识•量子）」跃迁成功概率限时提升。</p></li></ul>`,
      "<div class=\"table-wrapper\"><table><tbody>",
      `<tr><td><p>活动时间</p></td><td><p>概率提升-5星${noun}</p></td><td><p>概率提升-4星${noun}</p></td></tr>`,
      `<tr><td rowspan="3"><p>${window}</p></td><td rowspan="3"><p>${featured}</p></td><td><p>青雀（智识•量子）</p></td></tr>`,
      "</tbody></table></div>",
    ].join("");
  };
  const versionLong = "4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/11/10 15:00:00&lt;/t&gt;";
  // Both 4.6 warp notices (其一 1366, 其二 1360) repeat the version-long 「沧海萃珠」 section.
  const sharedSection = [
    "<h1>「沧海萃珠」「流光定影•献给明日的色彩」活动跃迁</h1>",
    bannerHtml("沧海萃珠", "角色活动跃迁", "真珠（欢愉•冰）", versionLong),
    bannerHtml("流光定影•献给明日的色彩", "光锥活动跃迁", "献给明日的色彩（欢愉）", versionLong),
  ].join("");
  const firstContent = [
    sharedSection,
    "<h1>「韶艾裁英」「溯回忆象•邂逅于下一个花季」活动跃迁</h1>",
    bannerHtml("韶艾裁英", "角色活动跃迁", "绯英（欢愉•物理）", "4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/10/21 11:59:00&lt;/t&gt;"),
    bannerHtml("溯回忆象•邂逅于下一个花季", "光锥活动跃迁", "邂逅于下一个花季（欢愉）", "4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/10/21 11:59:00&lt;/t&gt;"),
  ].join("");
  const secondWindow = "&lt;t class=\"t_lc\"&gt;2026/10/21 12:00:00&lt;/t&gt; - &lt;t class=\"t_lc\"&gt;2026/11/10 15:00:00&lt;/t&gt;";
  const secondContent = [
    sharedSection,
    "<h1>「我身即刃」「溯回忆象•灼尽炼狱的新骸」活动跃迁</h1>",
    bannerHtml("我身即刃", "角色活动跃迁", "刃（毁灭•风）", secondWindow),
    bannerHtml("溯回忆象•灼尽炼狱的新骸", "光锥活动跃迁", "灼尽炼狱的新骸（毁灭）", secondWindow),
  ].join("");

  const versionNotice = {
    ann_id: 1426,
    title: "4.6版本「月升之前，与兽共舞」版本更新说明",
    start_time: "2026-09-28 07:00:00",
    end_time: "2026-11-11 07:00:00",
  };
  const firstNotice = {
    ann_id: 1366,
    title: "4.6版本活动跃迁（其一）",
    start_time: "2026-09-27 14:00:00",
    end_time: "2026-10-21 11:59:00",
  };
  const secondNotice = {
    ann_id: 1360,
    title: "4.6版本活动跃迁（其二）",
    start_time: "2026-10-20 14:00:00",
    end_time: "2026-11-10 15:00:00",
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const body = String(input).endsWith("/list")
      ? {
          retcode: 0,
          message: "OK",
          data: { list: [{ type_id: 3, type_label: "资讯", list: [versionNotice, secondNotice, firstNotice] }] },
        }
      : {
          retcode: 0,
          message: "OK",
          data: {
            list: [
              {
                ann_id: 1426,
                title: versionNotice.title,
                content: "<h1>更新时间</h1><p>2026/09/28 06:00:00 开始，预计需要5个小时。</p>",
              },
              { ann_id: 1360, title: secondNotice.title, content: secondContent },
              { ann_id: 1366, title: firstNotice.title, content: firstContent },
            ],
          },
        };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchStarRailEvents({
      STARRAIL_API_URL: "https://fixture.invalid/list",
      STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    const gacha = events
      .filter((event) => event.is_gacha)
      .map((event) => ({ title: event.title, notice: String(event.id).split("|")[0], end_time: event.end_time }))
      .sort((a, b) => a.title.localeCompare(b.title));
    assert.deepEqual(
      gacha,
      [
        { title: "「我身即刃」角色活动跃迁", notice: "starrail:1360", end_time: "2026-11-10T15:00:00+08:00" },
        { title: "「沧海萃珠」角色活动跃迁", notice: "starrail:1366", end_time: "2026-11-10T15:00:00+08:00" },
        { title: "「流光定影•献给明日的色彩」光锥活动跃迁", notice: "starrail:1366", end_time: "2026-11-10T15:00:00+08:00" },
        { title: "「溯回忆象•灼尽炼狱的新骸」光锥活动跃迁", notice: "starrail:1360", end_time: "2026-11-10T15:00:00+08:00" },
        { title: "「溯回忆象•邂逅于下一个花季」光锥活动跃迁", notice: "starrail:1366", end_time: "2026-10-21T11:59:00+08:00" },
        { title: "「韶艾裁英」角色活动跃迁", notice: "starrail:1366", end_time: "2026-10-21T11:59:00+08:00" },
      ].sort((a, b) => a.title.localeCompare(b.title))
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Endfield ends a reward window at the maintenance of the version it names", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "6415",
              tab: "updates",
              title: "版本更新说明",
              data: {
                html: [
                  "<p>欢迎来到全新版本「丹青渡」！</p>",
                  "<p>■ 更新维护时间</p>",
                  "<p>2026/10/15 06:00 - 2026/10/15 12:00（UTC+8）</p>",
                ].join(""),
              },
            },
            {
              cid: "2183",
              tab: "events",
              title: "新版本导览",
              startAt: 1791288000,
              data: {
                html: [
                  "<p>▼//网页上线时间</p>",
                  "<p>· 新版本导览专题网页自2026/10/06 20:00（UTC+8）起长期可浏览，内容将随游戏版本替换。</p>",
                  "<p>▼//奖励领取说明</p>",
                  "<p>· 奖励领取期限：「丹青渡」新版本导览专题网页上线后，至「丹青渡」版本更新维护前，可在该页面点击领取奖励。</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    const event = events.find((item) => item.title === "新版本导览");
    assert.ok(event);
    assert.deepEqual(
      { start_time: event.start_time, end_time: event.end_time, end_time_text: event.end_time_text },
      { start_time: "2026-10-06T20:00:00+08:00", end_time: "2026-10-15T06:00:00+08:00", end_time_text: undefined }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ deduplicates activity notices whose punctuation differs only in width", async () => {
  const noticeTitle = "「赛博圣手，出诊!」活动说明";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const body = url.endsWith("/activity")
      ? {
          retcode: 0,
          message: "OK",
          data: {
            activity_list: [
              {
                activity_id: "1681",
                name: "赛博圣手，出诊！",
                start_time: "1793152800",
                end_time: "1794772799",
              },
            ],
          },
        }
      : url.endsWith("/content")
        ? {
            retcode: 0,
            message: "OK",
            data: {
              list: [
                {
                  ann_id: 1333,
                  title: noticeTitle,
                  content:
                    "【活动时间】 2026/10/28 10:00（服务器时间） ~ 2026/11/16 03:59（服务器时间） 【活动奖励】",
                },
              ],
            },
          }
        : {
            retcode: 0,
            message: "OK",
            data: {
              list: [{ type_id: 3, type_label: "游戏公告", list: [{ ann_id: 1333, title: noticeTitle }] }],
            },
          };

    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchZzzEvents({
      ZZZ_ACTIVITY_API_URL: "https://fixture.invalid/activity",
      ZZZ_CONTENT_API_URL: "https://fixture.invalid/content",
      ZZZ_API_URL: "https://fixture.invalid/list",
    });

    assert.deepEqual(
      events.map((event) => ({ id: event.id, title: event.title })),
      [{ id: "1681", title: "赛博圣手，出诊！" }]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail excludes topic pages that offer no reward", () => {
  assert.equal(
    shouldIncludeStarRailAnnouncement(
      "「货币战争•入画奇航」专题展示页现已上线",
      "<p>亲爱的开拓者，「货币战争•入画奇航」专题展示页现已上线。新赛季带来了超大型更新，访问网页即可查看全新赛季主题玩法介绍与各类信息。</p><p>点击前往</p>"
    ),
    false
  );
  assert.equal(
    shouldIncludeStarRailAnnouncement(
      "4.7版本「此刻，将群星付之一笑」专题展示页现已上线",
      '<p>浏览版本专题展示页，分享页面即可领取信用点*20000奖励。</p><p>※<t class="t_gl">2026/11/18 04:00:00</t>前，首次进行网页分享可获得信用点*20000。</p>'
    ),
    true
  );
});

test("Star Rail reads season-prefixed open-time labels as the activity window", () => {
  assert.deepEqual(
    extractStarRailTimeRangeFromContent(
      "<h1>新赛季开放时间</h1><p>4.7版本更新后</p><h1>参与条件</h1><p>开拓等级≥21级</p>",
      {
        title: "「货币战争•入画奇航」全新赛季来袭！",
        versionMaintenanceEndByLabel: new Map(),
        singleVersionMaintenanceEndIso: null,
        listStartIso: "2026-11-01T12:00:00+08:00",
        listEndIso: "2036-12-23T03:59:00+08:00",
      }
    ),
    { startIso: null, endIso: null, unresolvedVersionStart: true }
  );
});

test("Genshin resolves next-version starts from the maintenance preview before the update notes", async () => {
  const originalFetch = globalThis.fetch;
  const listBody = {
    retcode: 0,
    message: "OK",
    data: { list: [
      {
        type_id: 2,
        type_label: "游戏公告",
        list: [
          {
            ann_id: 22003,
            title: "7.2版本更新维护预告",
            subtitle: "7.2版本更新维护预告",
            start_time: "2026-11-02 11:10:00",
            end_time: "2026-11-04 06:00:00",
          },
          {
            ann_id: 21894,
            title: "「往冥府的安魂歌」7.1版本更新说明",
            subtitle: "7.1版本更新说明",
            start_time: "2026-09-23 07:00:00",
            end_time: "2026-11-04 06:00:00",
          },
        ],
      },
      {
        type_id: 1,
        type_label: "活动公告",
        list: [
          {
            ann_id: 21975,
            title: "「万序衍盈」祈愿：「列律名虚·米提亚(雷)」概率UP！",
            subtitle: "「万序衍盈」祈愿",
            start_time: "2026-11-02 12:00:00",
            end_time: "2026-11-24 17:59:00",
          },
          {
            ann_id: 21970,
            title: "「坏灭肇始之时」时限内完成魔神任务，可额外获得原石、角色突破素材等奖励",
            subtitle: "「坏灭肇始之时」",
            start_time: "2026-11-02 12:00:00",
            end_time: "2026-12-15 14:59:59",
          },
        ],
      },
    ] },
  };
  const contentBody = {
    retcode: 0,
    message: "OK",
    data: { list: [
      {
        ann_id: 22003,
        content: '<p>制作组预计将于<t class="t_gl">2026/11/04 06:00</t>进行版本更新维护，维护完成后，游戏将更新为全新7.2版本——「坏灭肇始之时」。</p><p>〓更新维护信息〓</p><p><t class="t_gl">2026/11/04 06:00</t>开始，预计5个小时完成。</p>',
      },
      {
        ann_id: 21894,
        content: '<p>〓更新时间〓</p><p><t class="t_gl">2026/09/23 06:00</t>开始，预计5个小时完成。</p>',
      },
      {
        ann_id: 21975,
        content: '<p>〓祈愿介绍〓</p><table><tr><td>祈愿时间</td><td>概率提升角色（5星）</td></tr><tr><td><p>7.2版本更新后</p><p>~</p><p><t class="t_lc">2026/11/24 17:59</t></p></td><td>「列律名虚·米提亚(雷)」</td></tr></table><p>●活动期间，限定5星角色「列律名虚·米提亚(雷)」的祈愿获取概率将大幅提升！</p>',
      },
      {
        ann_id: 21970,
        content: '<p>〓获取奖励时限〓</p><p>7.2版本更新后 ~ <t class="t_lc">2026/12/15 14:59</t></p><p>〓魔神任务前置条件〓</p><p>冒险等阶≥18级</p>',
      },
    ] },
  };
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url === "https://fixture.invalid/list" || url === "https://fixture.invalid/content");
    return new Response(JSON.stringify(url.endsWith("/content") ? contentBody : listBody), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchGenshinEvents({
      GENSHIN_API_URL: "https://fixture.invalid/list",
      GENSHIN_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    assert.deepEqual(
      events.map(({ id, start_time, end_time }) => ({ id: String(id), start_time, end_time })),
      [
        { id: "21975", start_time: "2026-11-04T11:00:00+08:00", end_time: "2026-11-24T17:59:00+08:00" },
        { id: "21970", start_time: "2026-11-04T11:00:00+08:00", end_time: "2026-12-15T14:59:59+08:00" },
      ]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Genshin dates previous-version starts after that version's update notes are gone", async () => {
  const originalFetch = globalThis.fetch;
  const listBody = {
    retcode: 0,
    message: "OK",
    data: { list: [
      {
        type_id: 2,
        type_label: "游戏公告",
        list: [
          {
            ann_id: 22057,
            title: "「她所眷爱的世界」7.3版本更新说明",
            subtitle: "7.3版本更新说明",
            start_time: "2026-12-16 07:00:00",
            end_time: "2027-01-27 06:00:00",
          },
        ],
      },
      {
        type_id: 1,
        type_label: "活动公告",
        list: [
          {
            ann_id: 21971,
            title: "「晶石如林生长之地」时限内完成探索任务，可额外获得原石*400奖励",
            subtitle: "「晶石如林生长之地」",
            start_time: "2026-11-02 12:00:00",
            end_time: "2027-01-26 14:59:59",
          },
        ],
      },
    ] },
  };
  const contentBody = {
    retcode: 0,
    message: "OK",
    data: { list: [
      {
        ann_id: 22057,
        content: '<p>〓更新时间〓</p><p><t class="t_gl">2026/12/16 06:00</t>开始，预计5个小时完成。</p>',
      },
      {
        ann_id: 21971,
        content: '<p>版本更新后将开启全新至冬区域：新基捷城、如翼之峰。</p><p>〓获取奖励时限〓</p><p>7.2版本更新后 ~ <t class="t_lc">2027/01/26 14:59</t></p>',
      },
    ] },
  };
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url === "https://fixture.invalid/list" || url === "https://fixture.invalid/content");
    return new Response(JSON.stringify(url.endsWith("/content") ? contentBody : listBody), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchGenshinEvents({
      GENSHIN_API_URL: "https://fixture.invalid/list",
      GENSHIN_CONTENT_API_URL: "https://fixture.invalid/content",
    });
    assert.deepEqual(
      events.map(({ id, start_time, end_time }) => ({ id: String(id), start_time, end_time })),
      [{ id: "21971", start_time: "2026-11-04T11:00:00+08:00", end_time: "2027-01-26T14:59:59+08:00" }]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail excludes notices that only link to a video", () => {
  assert.equal(
    shouldIncludeStarRailAnnouncement(
      "EP：「无中生有」",
      '<p>当第一声「阿哈」响起，「欢愉」将再度诞生。</p><p>在虚与实的边缘起舞吧，今夜，奇迹将由众生缔造！</p><p><a href="https://www.bilibili.com/">点击前往/打开哔哩哔哩观看</a></p>'
    ),
    false
  );
  assert.equal(
    shouldIncludeStarRailAnnouncement(
      "听歌领80星琼！歌曲「无中生有」音乐活动正式上线",
      '<p><a href="https://y.qq.com/">前往QQ音乐</a></p><p>活动时间</p><p>2026/11/12 12:00 - 2026/11/29 23:59</p><p>活动奖励</p><p>星琼*80（限量300万份，先到先得）</p>'
    ),
    true
  );
});

test("Endfield keeps a version-long window when a later phase has its own date", () => {
  assert.deepEqual(
    parseEndfieldWindowText(
      "▼//活动时间 · 「穿越甚大蘑境与你相逢」版本期间 · 建设提速开启时间：2026/12/31 06:00（服务器时间）"
    ),
    { start: null, end: null, endText: "「穿越甚大蘑境与你相逢」版本期间" }
  );
});

test("Endfield lists the trial a gacha notice opens alongside its own window", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "version-update",
              tab: "notice",
              title: "「穿越甚大蘑境与你相逢」版本更新说明",
              data: {
                html: [
                  "<p>维护时间</p>",
                  "<p>2026/11/25 06:00 - 2026/11/25 12:00</p>",
                ].join(""),
              },
            },
            {
              cid: "3926",
              tab: "events",
              title: "锻砧、行囊与蜜糖\\n特许寻访",
              header: "「锻砧、行囊与蜜糖」特许寻访",
              startAt: 1795561200,
              data: {
                html: [
                  "<p>「锻砧、行囊与蜜糖」特许寻访开放期间，6星干员【小刻】获取概率提升！</p>",
                  "<p>「漫野探奇」限时签到活动同步开放，累计签到可获得【漫野探奇寻访凭证】×5等奖励。同时，开放「作战演练」干员试用活动。</p>",
                  "<p>▼//「锻砧、行囊与蜜糖」特许寻访说明</p>",
                  "<p>· 开放时间：「穿越甚大蘑境与你相逢」版本更新后 - 2026/12/23 11:59（服务器时间）</p>",
                  "<p>▼//「作战演练」干员试用活动</p>",
                  "<p>开放6星干员【小刻】的「作战演练」干员试用活动。</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    const trial = events.find((event) => event.title === "作战演练");
    assert.deepEqual(
      trial && { start_time: trial.start_time, end_time: trial.end_time, is_gacha: trial.is_gacha },
      {
        start_time: "2026-11-25T12:00:00+08:00",
        end_time: "2026-12-23T11:59:00+08:00",
        is_gacha: false,
      }
    );
    assert.equal(events.find((event) => event.id === "3926")?.is_gacha, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail spans phased web activities from the first phase start to the last phase end", () => {
  const content = [
    "<p>活动规则</p>",
    "<p>活动分为预约阶段和游玩阶段。</p>",
    "<p>预约阶段</p>",
    '<p>预约时间：2026/12/23 4.8版本更新后 - <t class="t_lc">2026/12/27 10:00:00</t></p>',
    "<p>名单公布</p>",
    '<p>公布时间：<t class="t_lc">2026/12/27 19:00:00</t> - <t class="t_lc">2026/12/28 12:00:00</t></p>',
    "<p>游玩阶段</p>",
    '<p>游玩时间：<t class="t_lc">2026/12/28 12:00:00</t> - <t class="t_lc">2027/02/01 05:59:00</t></p>',
    '<p>「畅行券」生效时间为活动开启后首周：<t class="t_lc">2026/12/28 12:00:00</t> - <t class="t_lc">2027/01/04 12:00:00</t></p>',
  ].join("");

  assert.deepEqual(extractStarRailTimeRangeFromContent(content, {
    title: "「列车贪吃派对（测试版）」：边打牌边自由聊天！",
    versionMaintenanceEndByLabel: new Map([["4.8", "2026-12-23T11:00:00+08:00"]]),
    singleVersionMaintenanceEndIso: null,
    listStartIso: "2026-12-21T12:00:00+08:00",
    listEndIso: "2027-02-01T05:59:00+08:00",
  }), {
    startIso: "2026-12-23T11:00:00+08:00",
    endIso: "2027-02-01T05:59:00+08:00",
  });
});

test("WW starts a challenge cycle at its stated first-phase opening and drops feature guides", async () => {
  const originalFetch = globalThis.fetch;
  const cycle = {
    id: "50978",
    tabTitle: "【终焉矩阵】\n全新挑战周期开启",
    category: "2",
    tag: "3",
    permanent: "0",
    startTimeMs: Date.parse("2026-12-22T04:00:00+08:00"),
    endTimeMs: Date.parse("2027-06-01T03:59:59+08:00"),
    content: [
      "<div>✦开放时间✦</div>",
      "<div>终焉矩阵将以挑战周期的形式进行更新，每个挑战周期包含若干个挑战阶段，挑战阶段会在版本更新时随之更新。挑战周期与挑战阶段都拥有独立的奖励。</div>",
      "<div>【终焉矩阵】第三周期「心明魇灭」的持续时间为：4.0版本 ~ 4.4版本</div>",
      "<div>「心明魇灭」第一阶段开放时间为：2026年12月29日04:00（服务器时间） ~ 4.1版本更新维护前</div>",
      "<div>✦奖励内容✦</div>",
    ].join(""),
  };
  const featureGuide = {
    id: "50977",
    tabTitle: "【先行体验】功能说明",
    category: "2",
    tag: "3",
    permanent: "0",
    startTimeMs: Date.parse("2026-12-22T04:00:00+08:00"),
    endTimeMs: Date.parse("2027-06-22T03:59:59+08:00"),
    content: [
      "<div>4.0版本开启后，【先行体验】将新增【前往新联邦】功能。</div>",
      "<div>✦【先行体验】功能开放条件✦</div>",
      "<div>在【潮汐任务】第一章・第一幕「嘤鸣初相召」任务中，前往今州城中枢信标处登录终端后解锁。</div>",
      "<div>✦规则说明✦</div>",
      "<div>漂泊者可通过先行体验提前接取不同章节的主线潮汐任务。</div>",
    ].join(""),
  };
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "https://fixture.invalid/ww-cycle-phase");
    return new Response(JSON.stringify({ game: [cycle, featureGuide] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const events = await fetchWwEvents({ WW_NOTICE_API_URL: "https://fixture.invalid/ww-cycle-phase" });
    assert.deepEqual(events.map(({ id, start_time, end_time, end_time_kind, end_time_text }) => ({
      id, start_time, end_time, end_time_kind, end_time_text,
    })), [
      {
        id: "50978",
        start_time: "2026-12-29T04:00:00+08:00",
        end_time: null,
        end_time_kind: "relative",
        end_time_text: "4.0版本 ~ 4.4版本",
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail excludes music album release notices from events", () => {
  assert.equal(shouldIncludeStarRailAnnouncement(
    "活动音乐专辑《星空剧场4》正式上线",
    "<p>亲爱的开拓者：</p><p>「星空剧场4」——《崩坏：星穹铁道》全新活动音乐专辑《星空剧场4 Astral Theater Vol.4》现已正式上线！</p><p>专辑共收录了31首由HOYO-MiX音乐团队为《崩坏：星穹铁道》创作的原声音乐。欢迎各位开拓者前往QQ音乐、酷狗音乐、酷我音乐收听。</p>"
  ), false);
});

test("Endfield keeps activities whose window starts on a bare date", async () => {
  const originalFetch = globalThis.fetch;
  const startAt = Date.parse("2026-12-29T20:55:00+08:00") / 1000;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "0671",
              tab: "events",
              title: "周年庆典月卡",
              header: "「周年庆典月卡」赠礼活动",
              startAt,
              data: {
                html: [
                  "<p>▼//活动时间</p>",
                  "<p>2026/12/29 闪断更新后 - 2027/02/01 04:00（服务器时间）</p>",
                  "<p>▼//活动奖励</p>",
                  "<p>活动期间，累计最多可获得【嵌晶玉】×6000。</p>",
                ].join(""),
              },
            },
            {
              cid: "2006",
              tab: "events",
              title: "新版本导览",
              header: "「苍白的终结者」新版本导览上线丨预约并浏览即可领嵌晶玉×2000！",
              startAt,
              data: {
                html: [
                  "<p>「苍白的终结者」新版本导览专题网页已上线。预约并浏览新版本内容，共可领取【嵌晶玉】×2000。</p>",
                  "<p>预约及奖励领取时间：2026/12/29 - 2027/01/07 04:00（UTC+8）</p>",
                  "<p>▼//奖励领取说明</p>",
                  "<p>版本预约奖励：预约成功后发放【嵌晶玉】×500，「苍白的终结者」版本更新后发放剩余的【嵌晶玉】×500。</p>",
                ].join(""),
              },
            },
          ],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  try {
    const events = await fetchEndfieldEvents({
      ENDFIELD_CODE: "fixture",
      ENDFIELD_AGGREGATE_API_URL: "https://fixture.invalid/aggregate",
    });
    assert.deepEqual(
      events
        .map(({ id, start_time, end_time }) => ({ id, start_time, end_time }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id))),
      [
        { id: "0671", start_time: "2026-12-29T20:55:00+08:00", end_time: "2027-02-01T04:00:00+08:00" },
        { id: "2006", start_time: "2026-12-29T20:55:00+08:00", end_time: "2027-01-07T04:00:00+08:00" },
      ]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

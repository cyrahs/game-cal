import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { FetchError } from "../lib/fetch.js";
import type { CalendarEvent } from "../types.js";
import {
  classifyZzzSnapshotRelayError,
  getZzzSnapshotBundle,
  ZzzSnapshotTransportError,
  ZzzSnapshotValidationError,
  type ZzzSnapshotBundle,
} from "../lib/zzzSnapshot.js";
import {
  fetchEndfieldEvents,
  parseEndfieldWindowText,
} from "./endfield.js";
import { classifyGachaEvent, extractGachaFeatured, formatGachaFeaturedTitle } from "./gacha.js";
import {
  extractStarRailTimeRangeFromContent,
  fetchStarRailEvents,
  shouldIncludeStarRailAnnouncement,
  splitStarRailWarpBanners,
} from "./starrail.js";
import {
  fetchZzzCurrentVersion,
  fetchZzzEvents,
} from "./zzz.js";
import { fetchEventsForGame } from "./index.js";
import {
  buildSilverPalaceCalendarEvents,
  buildSilverPalaceEvents,
  buildSilverPalaceVersionInfo,
  buildSilverPalaceVersionWindows,
  parseSilverPalaceDateTime,
  parseSilverPalaceWindowText,
  type SilverPalaceNotice,
} from "./silverpalace.js";
import type { SilverPalaceCalendar } from "./silverpalaceCalendar.js";
import {
  eventCacheTtlMs,
  extractLivestreamStart,
  extractRedeemCodeExpiry,
  extractRedeemCodes,
  fetchLivestreamCodeEvents,
  fetchMiyousheLivestreamCodeEventsForGame,
  fetchWwLivestreamCodeEvents,
} from "./livestreamCodes.js";

function emptyZzzSnapshot(): ZzzSnapshotBundle {
  return {
    schema_version: 1,
    game: "zzz",
    activity: {
      retcode: 0,
      message: "OK",
      data: { activity_list: [] },
    },
    list: {
      retcode: 0,
      message: "OK",
      data: { list: [] },
    },
    content: {
      retcode: 0,
      message: "OK",
      data: { list: [], pic_list: [] },
    },
  };
}

const fateLongTermContent = [
  "<p>公告发布时间：2026/07/03 20:55:00</p>",
  "<p>活动时间</p>",
  "<p>2026/07/03 20:55:00 - 2036/07/03 00:00:00</p>",
  "<p>活动介绍</p>",
  "<p>角色及光锥将加入 Fate[UBW] 联动跃迁，并于 2026/07/24 12:00:00 后长期开放。</p>",
].join("\n");

const starRailCompositeActivityContent = [
  "<h1>「幻造：圣杯战争」活动说明</h1>",
  "<p>活动期间登录即可免费领取联动限定5星角色。</p>",
  "<h1>「命运赠礼」活动说明</h1>",
  "<p>参与条件：解锁「跃迁」</p>",
  "<p>在任意跃迁活动中累计消耗星轨专票，即可选择限定5星光锥领取。</p>",
].join("\n");

test("Star Rail does not classify a composite activity notice as a warp", () => {
  assert.equal(
    classifyGachaEvent(
      "starrail",
      "「幻造：圣杯战争」活动说明",
      starRailCompositeActivityContent
    ),
    "other"
  );
});

test("Star Rail emits composite activity notices as non-gacha events", async () => {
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
                type_id: 3,
                type_label: "资讯",
                list: [
                  {
                    ann_id: 1338,
                    title: "「幻造：圣杯战争」活动说明",
                    start_time: "2026-07-23 11:00:00",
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
                ann_id: 1338,
                title: "「幻造：圣杯战争」活动说明",
                content: starRailCompositeActivityContent,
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
    assert.equal(events.length, 1);
    assert.equal(events[0]!.is_gacha, false);
    assert.equal(events[0]!.gacha_kind, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail uses a title-scoped long-term window instead of the 2036 list fallback", () => {
  const range = extractStarRailTimeRangeFromContent(
    fateLongTermContent,
    {
      title: "「Fate[UBW]」联动跃迁说明",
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

test("Star Rail emits the title-scoped long-term window in the final event", async () => {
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
                type_id: 3,
                type_label: "活动公告",
                list: [
                  {
                    ann_id: 777,
                    title: "「Fate[UBW]」联动跃迁说明",
                    start_time: "2026-07-03 20:55:00",
                    end_time: "2036-07-03 00:00:00",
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
                ann_id: 777,
                title: "「Fate[UBW]」联动跃迁说明",
                content: fateLongTermContent,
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
    assert.equal(events.length, 1);
    assert.deepEqual(
      {
        start_time: events[0]!.start_time,
        end_time: events[0]!.end_time,
        end_time_kind: events[0]!.end_time_kind,
        end_time_text: events[0]!.end_time_text,
      },
      {
        start_time: "2026-07-24T12:00:00+08:00",
        end_time: null,
        end_time_kind: "relative",
        end_time_text: "长期开放",
      }
    );
    assert.equal(events[0]!.is_gacha, true);
    assert.equal(events[0]!.gacha_kind, "mixed");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// The 2026-11-11 Fate[UBW] notice dropped its time section and only says the warp
// never closes (its only 活动时间 belongs to a trial); the list end is a placeholder
// ten years out (2036-11-11).
const fateOpenEndedContent = [
  "<p>Fate[UBW] 联动跃迁包含以下内容：</p>",
  "<h1>「魔石赤染流光」角色联动跃迁</h1>",
  "<ul><li><p>「魔石赤染流光」角色联动跃迁期间，联动限定5星角色「远坂凛（智识•量子）」跃迁成功概率提升。</p></li></ul>",
  "<h1>「万华骄芒」光锥联动跃迁</h1>",
  "<ul><li><p>「万华骄芒」光锥联动跃迁期间，联动限定5星光锥「星火悄然闪耀（智识）」跃迁成功概率提升。</p></li></ul>",
  "<p>※「Fate[UBW]联动跃迁」为长期开放，无关闭时间。</p>",
  "<p>※以上内容若有变动，将提前另行通知。</p>",
  "<h1>角色试用活动更新</h1>",
  "<p>参与条件：开启「旅情事记」</p>",
  "<p>活动时间：<t class=\"t_lc\">2026/07/24 12:00:00</t> 后更新</p>",
  "<p>活动内容：新增角色「远坂凛（智识•量子）」体验关卡。</p>",
].join("");

test("Star Rail marks a warp notice that never closes as long-term instead of the 2036 list end", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const item = {
      ann_id: 1480,
      title: "Fate[UBW] 联动跃迁说明",
      start_time: "2026-11-11 07:00:00",
      end_time: "2036-11-11 07:00:00",
    };
    const body = url.endsWith("/list")
      ? { retcode: 0, message: "OK", data: { list: [{ type_id: 4, type_label: "公告", list: [item] }] } }
      : { retcode: 0, message: "OK", data: { list: [{ ann_id: 1480, title: item.title, content: fateOpenEndedContent }] } };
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
    assert.equal(events.length, 1);
    assert.deepEqual(
      {
        start_time: events[0]!.start_time,
        end_time: events[0]!.end_time,
        end_time_kind: events[0]!.end_time_kind,
        end_time_text: events[0]!.end_time_text,
      },
      {
        start_time: "2026-11-11T07:00:00+08:00",
        end_time: null,
        end_time_kind: "relative",
        end_time_text: "长期开放",
      }
    );
    assert.equal(events[0]!.is_gacha, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Star Rail excludes external mini-program and web-service launches", () => {
  assert.equal(
    shouldIncludeStarRailAnnouncement(
      "《崩坏：星穹铁道》小程序及网页服务正式上线",
      "<p>首次绑定游戏账号后即可领取奖励，每版本均可参与。</p>"
    ),
    false
  );
});

test("Endfield preserves Protocol Reconnection as a player-relative window", () => {
  const window = parseEndfieldWindowText(
    [
      "2026/07/16 12:00 -",
      "激活「协议重连」活动当天至激活起第14天的次日04:00（服务器时间）结束",
    ].join(" ")
  );

  assert.deepEqual(window, {
    start: "2026-07-16 12:00",
    end: null,
    endText:
      "激活「协议重连」活动当天至激活起第14天的次日04:00（服务器时间）结束",
  });
});

test("Endfield emits Protocol Reconnection as a relative final event", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              cid: "protocol-reconnection",
              tab: "events",
              title: "协议重连",
              data: {
                html: [
                  "<p>活动时间</p>",
                  "<p>2026/07/16 12:00 - 激活「协议重连」活动当天至激活起第14天的次日04:00（服务器时间）结束</p>",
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
    assert.equal(events.length, 1);
    assert.deepEqual(
      {
        start_time: events[0]!.start_time,
        end_time: events[0]!.end_time,
        end_time_kind: events[0]!.end_time_kind,
        end_time_text: events[0]!.end_time_text,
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

test("ZZZ defaults every announcement request to the official static host", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: URL[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requestedUrls.push(url);
    const data = url.pathname.endsWith("/getActivityList")
      ? { activity_list: [] }
      : { list: [], pic_list: [] };
    return new Response(
      JSON.stringify({ retcode: 0, message: "OK", data }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );
  };

  try {
    assert.deepEqual(await fetchZzzEvents(), []);
    assert.deepEqual(
      requestedUrls.map((url) => url.pathname).sort(),
      [
        "/common/nap_cn/announcement/api/getActivityList",
        "/common/nap_cn/announcement/api/getAnnContent",
        "/common/nap_cn/announcement/api/getAnnList",
      ]
    );
    assert.ok(
      requestedUrls.every(
        (url) => url.hostname === "announcement-static.mihoyo.com"
      )
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ uses one complete configured snapshot instead of individual endpoints", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    requestedUrls.push(String(input));
    const snapshot = emptyZzzSnapshot();
    snapshot.activity.data!.activity_list!.push({
      activity_id: "immutable-canonical",
      name: "original",
    });
    return new Response(
      JSON.stringify(snapshot),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );
  };

  try {
    const env = {
      ZZZ_SNAPSHOT_API_URL:
        "https://relay-cache.invalid/api/upstream/zzz/snapshot",
      ZZZ_API_URL: "https://should-not-run.invalid/list",
      ZZZ_ACTIVITY_API_URL: "https://should-not-run.invalid/activity",
      ZZZ_CONTENT_API_URL: "https://should-not-run.invalid/content",
    };
    const [first, second] = await Promise.all([
      getZzzSnapshotBundle(env),
      getZzzSnapshotBundle(env),
    ]);
    assert.notStrictEqual(first, second);
    assert.notStrictEqual(first.activity, second.activity);
    first.activity.data!.activity_list![0]!.name = "mutated";
    assert.equal(second.activity.data!.activity_list![0]!.name, "original");
    const third = await getZzzSnapshotBundle(env);
    assert.equal(third.activity.data!.activity_list![0]!.name, "original");
    assert.deepEqual(
      await fetchZzzEvents(env),
      []
    );
    assert.equal(await fetchZzzCurrentVersion(env), null);
    assert.deepEqual(requestedUrls, [
      "https://relay-cache.invalid/api/upstream/zzz/snapshot",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ rejects an incomplete configured snapshot without endpoint fallback", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    return new Response(
      JSON.stringify({
        schema_version: 1,
        game: "zzz",
        activity: {
          retcode: 0,
          message: "OK",
          data: { activity_list: [] },
        },
        list: {
          retcode: 0,
          message: "OK",
          data: { list: [] },
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );
  };

  try {
    const env = {
      ZZZ_SNAPSHOT_API_URL:
        "https://relay-incomplete.invalid/api/upstream/zzz/snapshot",
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assert.rejects(
        fetchZzzEvents(env),
        /Invalid ZZZ snapshot: content must be an object/
      );
    }
    assert.equal(requestCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ rejects a non-HTTP snapshot source before fetching", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    throw new Error("fetch should not run");
  };

  try {
    await assert.rejects(
      getZzzSnapshotBundle({
        ZZZ_SNAPSHOT_API_URL: "file:///tmp/zzz-snapshot.json",
      }),
      /Invalid ZZZ snapshot: configured source URL must be an absolute HTTP URL/
    );
    assert.equal(requestCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ snapshot fetch classifies malformed JSON as validation", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("{not-json", {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  try {
    await assert.rejects(
      getZzzSnapshotBundle({
        ZZZ_SNAPSHOT_API_URL:
          "https://relay-malformed.invalid/api/upstream/zzz/snapshot",
      }),
      (error: unknown) =>
        error instanceof ZzzSnapshotValidationError &&
        /malformed JSON/.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ snapshot fetch classifies network and timeout failures as transport", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    if (requestCount === 1) {
      throw new TypeError("fixture network failure");
    }
    throw { name: "AbortError" };
  };

  try {
    await assert.rejects(
      getZzzSnapshotBundle({
        ZZZ_SNAPSHOT_API_URL:
          "https://relay-transport.invalid/api/upstream/zzz/snapshot",
      }),
      ZzzSnapshotTransportError
    );
    await assert.rejects(
      getZzzSnapshotBundle({
        ZZZ_SNAPSHOT_API_URL:
          "https://relay-timeout.invalid/api/upstream/zzz/snapshot",
      }),
      ZzzSnapshotTransportError
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ snapshot fetch preserves HTTP FetchError semantics", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("upstream overloaded", { status: 503 });

  try {
    await assert.rejects(
      getZzzSnapshotBundle({
        ZZZ_SNAPSHOT_API_URL:
          "https://relay-http.invalid/api/upstream/zzz/snapshot",
      }),
      (error: unknown) =>
        error instanceof FetchError &&
        error.status === 503 &&
        classifyZzzSnapshotRelayError(error) === 502
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ snapshot relay classifier accepts only trusted error types", () => {
  assert.equal(
    classifyZzzSnapshotRelayError(
      new ZzzSnapshotValidationError("invalid fixture")
    ),
    422
  );
  assert.equal(
    classifyZzzSnapshotRelayError(
      new ZzzSnapshotTransportError("transport fixture")
    ),
    502
  );
  assert.equal(
    classifyZzzSnapshotRelayError(
      new FetchError({ url: "https://fixture.invalid", status: 429, message: "429" })
    ),
    429
  );
  assert.equal(
    classifyZzzSnapshotRelayError(
      new FetchError({ url: "https://fixture.invalid", status: 404, message: "404" })
    ),
    424
  );
  assert.equal(classifyZzzSnapshotRelayError(new TypeError("unknown")), 422);
});

test("Node and Worker relays import the trusted ZZZ snapshot module directly", () => {
  const nodeSource = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  const workerSource = readFileSync(
    new URL("../../../worker/src/index.ts", import.meta.url),
    "utf8"
  );

  assert.match(nodeSource, /from "\.\/lib\/zzzSnapshot\.js";/);
  assert.doesNotMatch(nodeSource, /from "\.\/games\/zzz\.js";/);
  assert.match(
    workerSource,
    /from "\.\.\/\.\.\/api\/src\/lib\/zzzSnapshot\.js";/
  );
  assert.doesNotMatch(workerSource, /api\/src\/games\/zzz\.js/);
});

test("ZZZ keeps unconfigured content and list requests tolerant", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.endsWith("/activity")) {
      return new Response(
        JSON.stringify({
          retcode: 0,
          message: "OK",
          data: { activity_list: [] },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      );
    }
    return new Response("temporarily unavailable", { status: 503 });
  };

  try {
    assert.deepEqual(
      await fetchZzzEvents({
        ZZZ_ACTIVITY_API_URL: "https://fixture.invalid/activity",
        ZZZ_API_URL: "https://fixture.invalid/list",
        ZZZ_CONTENT_API_URL: "https://fixture.invalid/content",
      }),
      []
    );
    assert.deepEqual(requestedUrls.sort(), [
      "https://fixture.invalid/activity",
      "https://fixture.invalid/content",
      "https://fixture.invalid/list",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ZZZ keeps unconfigured version lookup list-only", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    requestedUrls.push(String(input));
    return new Response(
      JSON.stringify({
        retcode: 0,
        message: "OK",
        data: { list: [] },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );
  };

  try {
    assert.equal(
      await fetchZzzCurrentVersion({
        ZZZ_API_URL: "https://fixture.invalid/list-only",
        ZZZ_ACTIVITY_API_URL: "https://should-not-run.invalid/activity",
        ZZZ_CONTENT_API_URL: "https://should-not-run.invalid/content",
      }),
      null
    );
    assert.deepEqual(requestedUrls, ["https://fixture.invalid/list-only"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------------------------
// Livestream (前瞻) redemption codes
// ---------------------------------------------------------------------------

// Captured from the official 米游社 post 78287359 (2026-09-20).
const starRailPostText = [
  "《崩坏：星穹铁道》4.6版本「月升之前，与兽共舞」将于2026年9月28日正式上线，快来看看都有哪些内容帕！",
  "",
  "本次前瞻特别节目兑换码（星琼*300）：",
  "KXHN8W7FGB6U",
  "XEZNQE6FZSNY",
  "ZXH68F7WYTN4",
  "*兑换码将于2026年9月21日23:59:59失效，记得尽快兑换哦~",
  "",
].join("\n");

// Captured from the official 库街区 publisher comment on post 1550916937441083392.
const wwCodeComment =
  " 《鸣潮》3.7版本前瞻通讯兑换码：【FALLINGSANCTUM】、【FINDSENTINEL】、【WAKINGMOON】请查收，漂泊者们可前往游戏内兑换领取，兑换码有效期至2026年9月21日23:59。";

const STARRAIL_POST_CREATED_AT = 1789908010; // 2026-09-20 20:40:10 +08:00
// 库街区 createTimestamp is the draft time; postTime is the publish time.
const WW_POST_CREATED_MS = 1789809012000; // 2026-09-19 17:10:12 +08:00
const WW_POST_TIME = "2026-09-19 20:05";
const NOW_MS = Date.UTC(2026, 8, 20, 12, 0, 0);

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

type MiyoushePostFixture = {
  post_id: string;
  subject: string;
  text: string;
  created_at: number;
  cover?: string;
  links?: string[];
};

function miyousheUserPostFixture(posts: MiyoushePostFixture[]): unknown {
  return {
    retcode: 0,
    message: "OK",
    data: {
      list: posts.map((post) => ({
        post: {
          post_id: post.post_id,
          subject: post.subject,
          // List responses truncate `content`; the full text lives in structured_content.
          content: post.text.slice(0, 40),
          structured_content: JSON.stringify([
            { insert: post.text },
            ...(post.links ?? []).map((link) => ({ insert: "点击前往", attributes: { link } })),
            { insert: { vod: { id: "1" } } },
          ]),
          cover: post.cover,
          created_at: post.created_at,
        },
      })),
      is_last: false,
      next_offset: "",
    },
  };
}

const STARRAIL_ACT_ID = "ea202609141754373603";
const STARRAIL_LIVE_PAGE = `https://webstatic.mihoyo.com/bbs/event/live/index.html?act_id=${STARRAIL_ACT_ID}&game_biz=hkrpg`;

function starRailPosts(): MiyoushePostFixture[] {
  return [
    {
      post_id: "78287359",
      subject: "4.6版本前瞻节目速览",
      text: starRailPostText,
      cover: "https://upload-bbs.miyoushe.com/upload/2026/09/20/288909600/cover.jpg",
      created_at: STARRAIL_POST_CREATED_AT,
    },
    {
      post_id: "78287085",
      subject: "4.6版本「月升之前，与兽共舞」前瞻特别节目",
      text: "亲爱的开拓者，本次特别节目中的兑换码将于2026年9月21日23:59:59失效，记得尽快兑换哦~",
      created_at: STARRAIL_POST_CREATED_AT - 600,
    },
    {
      post_id: "78164947",
      subject: "【转发抽奖】4.6版本「月升之前，与兽共舞」前瞻特别节目预告",
      text: "前瞻特别节目将于2026年9月20日19:30正式播出。节目播送期间，帕姆也会在直播间送上兑换码福利。\n2026年9月14日 - 2026年9月20日 18:00",
      created_at: STARRAIL_POST_CREATED_AT - 6 * 24 * 3600,
    },
  ];
}

function navigatorFixture(actIds: string[]): unknown {
  return {
    retcode: 0,
    message: "OK",
    data: {
      navigator: [
        { name: "签到福利", app_path: "https://act.mihoyo.com/bbs/event/signin/hkrpg/e202304121516551.html?act_id=e202304121516551" },
        ...actIds.map((actId) => ({
          name: "直播兑换码",
          app_path: `https://webstatic.mihoyo.com/bbs/event/live/index.html?act_id=${actId}&mhy_presentation_style=fullscreen&game_biz=hkrpg`,
        })),
        { name: "绘画征集", app_path: "https://act.mihoyo.com/bbs/event/doujin-collect/index.html?id=ea202608051830237663&act_id=ea202608051830237663" },
      ],
    },
  };
}

function miyoliveIndexFixture(opts: { title: string; aid: string; start: string; codeVer: string }): unknown {
  return {
    retcode: 0,
    message: "OK",
    data: {
      is_login: false,
      live: {
        act_type: "ActPGC",
        title: opts.title,
        start: opts.start,
        end: opts.start,
        is_end: true,
        code_ver: opts.codeVer,
      },
      streamer: { aid: opts.aid, nickname: "official" },
    },
  };
}

function miyoliveCodeFixture(codes: Array<{ code: string; reward: string; at: number }>): unknown {
  return {
    retcode: 0,
    message: "OK",
    data: {
      code_list: codes.map((entry) => ({
        title: `<p style="white-space: pre-wrap;">${entry.reward}</p>`,
        code: entry.code,
        img: "https://webstatic.mihoyo.com/upload/op-public/x.png",
        to_get_time: String(entry.at),
      })),
    },
  };
}

const STARRAIL_LIVE_CODES = [
  { code: "KXHN8W7FGB6U", reward: "星琼×<span>100</span>，信用点×50000", at: 1789903800 }, // 2026-09-20 19:30:00 +08:00
  { code: "XEZNQE6FZSNY", reward: "星琼×100，漫游指南×5", at: 1789905249 },
  { code: "ZXH68F7WYTN4", reward: "星琼×100，提纯以太×4", at: 1789905720 },
];

type MiyousheMock = {
  userPost: unknown;
  navigator?: unknown;
  index?: (actId: string) => unknown;
  codes?: (actId: string) => unknown;
};

function installMiyousheMock(mock: MiyousheMock): {
  requests: Array<{ url: string; actId: string | null; clientType: string | null }>;
  restore: () => void;
} {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; actId: string | null; clientType: string | null }> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const actId = headers.get("x-rpc-act_id");
    requests.push({ url, actId, clientType: headers.get("x-rpc-client_type") });
    if (url.includes("/post/wapi/userPost")) return jsonResponse(mock.userPost);
    if (url.includes("/apihub/api/home/new")) {
      if (mock.navigator === undefined) return new Response("Forbidden", { status: 403 });
      return jsonResponse(mock.navigator);
    }
    if (url.includes("/event/miyolive/index")) {
      const body = mock.index?.(actId ?? "");
      return body === undefined ? new Response("Forbidden", { status: 403 }) : jsonResponse(body);
    }
    if (url.includes("/event/miyolive/refreshCode")) {
      const body = mock.codes?.(actId ?? "");
      return body === undefined ? new Response("Forbidden", { status: 403 }) : jsonResponse(body);
    }
    return jsonResponse({ retcode: 0, message: "OK", data: { list: [] } });
  };
  return {
    requests,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

function wwSearchFixture(): unknown {
  return {
    code: 200,
    data: {
      postList: [
        {
          postId: "1550950781250834432",
          postTitle: "鸣潮兑换码 | 鸣潮3.7版本前瞻兑换码速领！",
          userId: "10525366",
          userName: "轩儿Xuaner",
          createTimestamp: String(WW_POST_CREATED_MS + 60_000),
        },
        {
          postId: "1550916937441083392",
          // Search results wrap keyword hits in <em>.
          postTitle: "《鸣潮》3.7版本<em>前瞻通讯</em> | 回顾影像",
          userId: "10012001",
          userName: "鸣潮",
          createTimestamp: String(WW_POST_CREATED_MS),
        },
        {
          postId: "1548053613414187008",
          postTitle: "《鸣潮》3.7版本前瞻通讯将于2026年9月19日19:00正式播出",
          userId: "10012001",
          userName: "鸣潮",
          createTimestamp: String(WW_POST_CREATED_MS - 7 * 24 * 3600 * 1000),
        },
      ],
      hasNext: 1,
    },
    msg: "请求成功",
    success: true,
  };
}

function wwDetailFixture(postId: string): unknown {
  if (postId === "1550916937441083392") {
    return {
      code: 200,
      data: {
        gameId: 3,
        postDetail: {
          postId,
          postTitle: "《鸣潮》3.7版本前瞻通讯 | 回顾影像",
          postUserId: "10012001",
          createTimestamp: WW_POST_CREATED_MS,
          postTime: WW_POST_TIME,
          coverImages: [
            { url: "https://prod-alicdn-community.kurobbs.com/forum/cover.png" },
          ],
          postContent: [
            { content: "《鸣潮》3.7版本前瞻通讯完整回顾影像已送达，欢迎漂泊者前往观看。", contentType: 1 },
          ],
        },
        comment: [
          {
            commentContent: [{ content: wwCodeComment, contentType: 1 }],
            floor: 1,
            isPublisher: 1,
            userId: "10012001",
            userName: "鸣潮",
          },
        ],
      },
    };
  }
  return {
    code: 200,
    data: {
      gameId: 3,
      postDetail: {
        postId,
        postTitle: "《鸣潮》3.7版本前瞻通讯将于2026年9月19日19:00正式播出",
        postUserId: "10012001",
        createTimestamp: WW_POST_CREATED_MS - 7 * 24 * 3600 * 1000,
        postContent: [
          { content: "《鸣潮》3.7版本前瞻通讯将于2026年9月19日19:00正式播出。", contentType: 1 },
        ],
      },
      comment: [],
    },
  };
}

test("livestream codes: Star Rail plain-text codes after the 兑换码 marker", () => {
  assert.deepEqual(extractRedeemCodes(starRailPostText), [
    "KXHN8W7FGB6U",
    "XEZNQE6FZSNY",
    "ZXH68F7WYTN4",
  ]);
});

test("livestream codes: Wuthering Waves bracketed codes", () => {
  assert.deepEqual(extractRedeemCodes(wwCodeComment), [
    "FALLINGSANCTUM",
    "FINDSENTINEL",
    "WAKINGMOON",
  ]);
});

test("livestream codes: no codes without a 兑换码 marker", () => {
  assert.deepEqual(extractRedeemCodes("前瞻特别节目将于2026年9月20日19:30正式播出 ABCDEFGH1234"), []);
});

test("livestream codes: Star Rail expiry keeps seconds", () => {
  const expiry = extractRedeemCodeExpiry(starRailPostText, { fallbackYear: 2026 });
  assert.equal(expiry.iso, "2026-09-21T23:59:59+08:00");
});

test("livestream codes: Wuthering Waves expiry from 有效期至", () => {
  const expiry = extractRedeemCodeExpiry(wwCodeComment, { fallbackYear: 2026 });
  assert.equal(expiry.iso, "2026-09-21T23:59:00+08:00");
});

test("livestream codes: 24:00 rolls over to the next day", () => {
  const expiry = extractRedeemCodeExpiry("兑换码有效期至9月21日24:00。", {
    fallbackYear: 2026,
    notBeforeMs: Date.UTC(2026, 8, 19, 12),
  });
  assert.equal(expiry.iso, "2026-09-22T00:00:00+08:00");
});

test("livestream codes: a missing year rolls forward past the post date", () => {
  const expiry = extractRedeemCodeExpiry("兑换码有效期至1月2日23:59。", {
    fallbackYear: 2026,
    notBeforeMs: Date.UTC(2026, 11, 30, 12),
  });
  assert.equal(expiry.iso, "2027-01-02T23:59:00+08:00");
});

test("livestream codes: unrelated timestamps are not treated as an expiry", () => {
  const expiry = extractRedeemCodeExpiry(
    "前瞻特别节目将于2026年9月20日19:30正式播出，4.6版本将于2026年9月28日正式上线。",
    { fallbackYear: 2026 }
  );
  assert.equal(expiry.iso, null);
});

test("livestream schedule: preview wording variants", () => {
  const at = (text: string, notBeforeMs?: number) => {
    const ms = extractLivestreamStart(text, { fallbackYear: 2026, notBeforeMs });
    return ms == null ? null : new Date(ms).toISOString();
  };
  assert.equal(at("前瞻特别节目将于9月12日（本周六）20:00正式开启。"), "2026-09-12T12:00:00.000Z");
  assert.equal(at("前瞻特别节目将在2026年9月20日19:30正式播出。"), "2026-09-20T11:30:00.000Z");
  assert.equal(at("《原神》2.6版本前瞻特别节目将于3月18日（本周五）晚8:00开启"), "2026-03-18T12:00:00.000Z");
  assert.equal(at("《鸣潮》3.7版本前瞻通讯将于2026年9月19日19:00正式播出"), "2026-09-19T11:00:00.000Z");
  // Late-December post announcing an early-January stream.
  assert.equal(at("前瞻特别节目将于1月2日（本周五）13:00开启", Date.UTC(2026, 11, 31)), "2027-01-02T05:00:00.000Z");
  // Activity windows next to the announcement are not the stream time.
  assert.equal(at("活动时间：2026年9月12日-2026年9月14日23:59"), null);
});

test("livestream refresh: a recently started stream shortens the event cache TTL", () => {
  const ttlMs = 8 * 60 * 60 * 1000;
  const stream = {
    id: "zzz:livestream-code:schedule:1",
    title: "3.3版本前瞻特别节目",
    start_time: "2026-10-09T19:30:00+08:00",
    end_time: "2026-10-09T21:30:00+08:00",
    is_livestream: true,
  };
  const at = (iso: string) => eventCacheTtlMs([stream], ttlMs, Date.parse(iso));
  assert.equal(at("2026-10-09T19:00:00+08:00"), ttlMs);
  assert.equal(at("2026-10-09T19:38:00+08:00"), 10 * 60 * 1000);
  assert.equal(at("2026-10-10T07:00:00+08:00"), 10 * 60 * 1000);
  assert.equal(at("2026-10-10T07:30:00+08:00"), ttlMs);
  assert.equal(eventCacheTtlMs([{ ...stream, is_livestream: undefined }], ttlMs, Date.parse("2026-10-09T20:00:00+08:00")), ttlMs);
});

test("livestream codes: Star Rail combines the livestream API codes with the post expiry", async () => {
  const mock = installMiyousheMock({
    userPost: miyousheUserPostFixture(starRailPosts()),
    navigator: navigatorFixture([STARRAIL_ACT_ID]),
    index: (actId) =>
      actId === STARRAIL_ACT_ID
        ? miyoliveIndexFixture({
            title: "《崩坏：星穹铁道》4.6版本前瞻",
            aid: "288909600",
            start: "2026-09-20 19:10:00",
            codeVer: "50aa2d",
          })
        : { retcode: -500012, message: "活动已结束" },
    codes: (actId) => (actId === STARRAIL_ACT_ID ? miyoliveCodeFixture(STARRAIL_LIVE_CODES) : undefined),
  });

  try {
    const allEvents = await fetchMiyousheLivestreamCodeEventsForGame("starrail", {}, NOW_MS);
    const events = allEvents.filter((event) => !event.is_livestream);
    assert.ok(mock.requests.some((r) => r.url.includes("/post/wapi/userPost?uid=288909600&size=50")));
    assert.ok(mock.requests.some((r) => r.url.includes("/apihub/api/home/new?gids=6") && r.clientType === "2"));
    // Only the livestream entry is queried; the sign-in and doujin act_ids are skipped.
    assert.deepEqual(
      mock.requests.filter((r) => r.url.includes("/event/miyolive/index")).map((r) => r.actId),
      [STARRAIL_ACT_ID]
    );
    assert.ok(
      mock.requests.some((r) => r.url.includes("/event/miyolive/refreshCode?version=50aa2d&time="))
    );

    assert.equal(events.length, 1);
    const event = events[0]!;
    assert.equal(event.id, `starrail:livestream-code:${STARRAIL_ACT_ID}`);
    assert.equal(event.title, "4.6版本前瞻兑换码");
    assert.equal(event.start_time, "2026-09-20T19:30:00+08:00");
    assert.equal(event.end_time, "2026-09-21T23:59:59+08:00");
    assert.equal(event.end_time_kind, "explicit");
    assert.deepEqual(event.redeem_codes, ["KXHN8W7FGB6U", "XEZNQE6FZSNY", "ZXH68F7WYTN4"]);
    assert.equal(event.linkUrl, "https://www.miyoushe.com/sr/article/78287359");
    assert.equal(event.banner, "https://upload-bbs.miyoushe.com/upload/2026/09/20/288909600/cover.jpg");
    assert.match(event.content ?? "", /^KXHN8W7FGB6U：星琼×100，信用点×50000\n/);
    assert.match(event.content ?? "", /兑换码将于2026年9月21日23:59:59失效/);
    assert.equal(event.is_gacha, false);

    const schedule = allEvents.filter((e) => e.is_livestream);
    assert.deepEqual(
      schedule.map((e) => [e.id, e.title, e.start_time, e.is_gacha]),
      [["starrail:livestream-code:schedule:78164947", "4.6版本前瞻特别节目", "2026-09-20T19:30:00+08:00", false]]
    );
  } finally {
    mock.restore();
  }
});

test("livestream codes: Star Rail falls back to the plain-text post when the livestream API is gone", async () => {
  const mock = installMiyousheMock({
    userPost: miyousheUserPostFixture(starRailPosts()),
    navigator: navigatorFixture([STARRAIL_ACT_ID]),
    index: () => ({ retcode: -500012, message: "活动已结束 (-500012)" }),
  });

  try {
    const events = (await fetchMiyousheLivestreamCodeEventsForGame("starrail", {}, NOW_MS)).filter(
      (event) => !event.is_livestream
    );
    assert.equal(events.length, 1);
    const event = events[0]!;
    assert.equal(event.id, "starrail:livestream-code:78287359");
    assert.equal(event.title, "4.6版本前瞻兑换码");
    assert.equal(event.start_time, "2026-09-20T20:40:10+08:00");
    assert.equal(event.end_time, "2026-09-21T23:59:59+08:00");
    assert.deepEqual(event.redeem_codes, ["KXHN8W7FGB6U", "XEZNQE6FZSNY", "ZXH68F7WYTN4"]);
  } finally {
    mock.restore();
  }
});

test("livestream codes: Star Rail ignores posts older than the retention window", async () => {
  const mock = installMiyousheMock({ userPost: miyousheUserPostFixture(starRailPosts()) });

  try {
    const events = await fetchMiyousheLivestreamCodeEventsForGame(
      "starrail",
      {},
      NOW_MS + 90 * 24 * 3600 * 1000
    );
    assert.equal(events.length, 0);
  } finally {
    mock.restore();
  }
});

test("livestream codes: Genshin discovers the act_id from the 预告 post link and reads Chinese codes", async () => {
  const actId = "ea202609041755176692";
  const mock = installMiyousheMock({
    userPost: miyousheUserPostFixture([
      {
        post_id: "78118185",
        subject: "《原神》7.1版本「往冥府的安魂歌」前瞻特别节目回顾长图",
        text: "《原神》7.1版本「往冥府的安魂歌」将于2026年9月23日上线。\n本次兑换码将于2026年9月15日12:00:00失效，记得尽快兑换哦~",
        cover: "https://upload-bbs.miyoushe.com/upload/2026/09/12/75276539/cover.jpg",
        created_at: 1789219629, // 2026-09-12 21:27:09 +08:00
      },
      {
        post_id: "78027438",
        subject: "《原神》7.1版本「往冥府的安魂歌」前瞻特别节目预告",
        text: "《原神》7.1版本「往冥府的安魂歌」前瞻特别节目将于9月12日（本周六）20:00正式开启。\n活动时间 ：2026年9月12日-2026年9月14日23:59",
        created_at: 1789219629 - 5 * 24 * 3600,
        links: [
          `https://webstatic.mihoyo.com/bbs/event/live/index.html?act_id=${actId}&mhy_presentation_style=fullscreen&game_biz=hk4e`,
          "https://live.bilibili.com/21987615",
        ],
      },
    ]),
    // The web navigator has no livestream entry once the stream is over.
    navigator: { retcode: 0, message: "OK", data: { navigator: [] } },
    index: (id) =>
      id === actId
        ? miyoliveIndexFixture({ title: "原神7.1前瞻", aid: "75276539", start: "2026-09-12 19:32:49", codeVer: "11cb71" })
        : undefined,
    codes: (id) =>
      id === actId
        ? miyoliveCodeFixture([
            { code: "往冥府的安魂歌", reward: "原石*100 精锻用魔矿*10", at: 1789214670 },
            { code: "风仙薇斯纳为你效劳", reward: "原石*100 大英雄的经验*5", at: 1789216290 },
            { code: "首席女高音沃雅妮莎", reward: "原石*100 摩拉*50000", at: 1789217130 },
          ])
        : undefined,
  });

  try {
    const allEvents = await fetchMiyousheLivestreamCodeEventsForGame("genshin", {}, NOW_MS);
    const events = allEvents.filter((event) => !event.is_livestream);
    assert.equal(events.length, 1);
    const event = events[0]!;
    assert.equal(event.id, `genshin:livestream-code:${actId}`);
    assert.equal(event.title, "7.1版本前瞻兑换码");
    assert.equal(event.start_time, "2026-09-12T20:04:30+08:00");
    assert.equal(event.end_time, "2026-09-15T12:00:00+08:00");
    assert.deepEqual(event.redeem_codes, ["往冥府的安魂歌", "风仙薇斯纳为你效劳", "首席女高音沃雅妮莎"]);
    assert.equal(event.linkUrl, "https://www.miyoushe.com/ys/article/78118185");

    // The 预告 post also announces the stream itself.
    const schedule = allEvents.filter((e) => e.is_livestream);
    assert.equal(schedule.length, 1);
    assert.equal(schedule[0]!.id, "genshin:livestream-code:schedule:78027438");
    assert.equal(schedule[0]!.title, "7.1版本前瞻特别节目");
    assert.equal(schedule[0]!.start_time, "2026-09-12T20:00:00+08:00");
    assert.equal(schedule[0]!.end_time, "2026-09-12T22:00:00+08:00");
    assert.equal(schedule[0]!.linkUrl, "https://www.miyoushe.com/ys/article/78027438");
    assert.equal(schedule[0]!.redeem_codes, undefined);
  } finally {
    mock.restore();
  }
});

test("livestream codes: ZZZ keeps an expiry-only reminder when codes are image-only and the stream is gone", async () => {
  const mock = installMiyousheMock({
    userPost: miyousheUserPostFixture([
      {
        post_id: "77827035",
        subject: "情报总览丨《绝区零》3.2 版本「她与她的隐秘往事」",
        text: "《绝区零》3.2 版本「她与她的隐秘往事」将于9月9日正式上线！\n本次特别节目中的兑换码将于8月30日  23:59:59失效，记得及时兑换哦~",
        created_at: 1787919312, // 2026-08-28 20:15:12 +08:00
      },
      {
        post_id: "77827033",
        subject: "《绝区零》3.2 版本「她与她的隐秘往事」前瞻特别节目",
        text: "本次特别节目中的兑换码将于8月30日 23:59:59失效，记得尽快兑换哦~",
        created_at: 1787919310,
      },
      {
        post_id: "77716261",
        subject: "3.2版本「她与她的隐秘往事」前瞻特别节目预告",
        text: "前瞻特别节目，将于8月28日 19:30正式开启！节目直播期间不仅会发放兑换码福利。",
        created_at: 1787919310 - 4 * 24 * 3600,
      },
    ]),
    navigator: { retcode: 0, message: "OK", data: { navigator: [] } },
  });

  try {
    const events = (await fetchMiyousheLivestreamCodeEventsForGame("zzz", {}, Date.UTC(2026, 7, 29, 12))).filter(
      (event) => !event.is_livestream
    );
    assert.equal(events.length, 1);
    const event = events[0]!;
    assert.equal(event.id, "zzz:livestream-code:77827033");
    assert.equal(event.title, "3.2版本前瞻兑换码");
    assert.equal(event.end_time, "2026-08-30T23:59:59+08:00");
    assert.equal(event.redeem_codes, undefined);
    assert.equal(event.linkUrl, "https://www.miyoushe.com/zzz/article/77827033");
  } finally {
    mock.restore();
  }
});

test("livestream codes: a livestream from another streamer is rejected", async () => {
  const mock = installMiyousheMock({
    userPost: miyousheUserPostFixture([]),
    navigator: navigatorFixture(["ea1"]),
    index: () => miyoliveIndexFixture({ title: "某主播直播", aid: "10", start: "2026-09-20 19:10:00", codeVer: "x" }),
    codes: () => miyoliveCodeFixture([{ code: "FAKE", reward: "", at: 1 }]),
  });

  try {
    assert.deepEqual(await fetchMiyousheLivestreamCodeEventsForGame("starrail", {}, NOW_MS), []);
  } finally {
    mock.restore();
  }
});

test("livestream codes: Wuthering Waves reads the official publisher comment", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; body: string; source: string | null }> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    requests.push({ url, body, source: headers.get("source") });
    if (url.endsWith("/forum/search/v2/post")) return jsonResponse(wwSearchFixture());
    const postId = new URLSearchParams(body).get("postId") ?? "";
    return jsonResponse(wwDetailFixture(postId));
  };

  try {
    const allEvents = await fetchWwLivestreamCodeEvents({}, NOW_MS);
    const events = allEvents.filter((event) => !event.is_livestream);
    const listRequests = requests.filter((r) => r.url.endsWith("/forum/search/v2/post"));
    const detailRequests = requests.filter((r) => r.url.endsWith("/forum/getPostDetail"));
    assert.equal(listRequests.length, 4);
    assert.ok(listRequests.every((r) => r.source === "android"));
    assert.ok(listRequests.every((r) => new URLSearchParams(r.body).get("gameId") === "3"));
    assert.deepEqual(
      listRequests.map((r) => new URLSearchParams(r.body).get("keyword")),
      ["前瞻通讯", "前瞻通讯", "前瞻通讯预告", "正式播出"]
    );
    // Only official "前瞻" posts are opened; the community repost is skipped.
    assert.deepEqual(
      detailRequests.map((r) => new URLSearchParams(r.body).get("postId")).sort(),
      ["1548053613414187008", "1550916937441083392"]
    );

    assert.equal(events.length, 1);
    const event = events[0]!;
    assert.equal(event.id, "ww:livestream-code:1550916937441083392");
    assert.equal(event.title, "3.7版本前瞻兑换码");
    assert.equal(event.start_time, "2026-09-19T20:05:00+08:00");
    assert.equal(event.end_time, "2026-09-21T23:59:00+08:00");
    assert.deepEqual(event.redeem_codes, ["FALLINGSANCTUM", "FINDSENTINEL", "WAKINGMOON"]);
    assert.equal(event.linkUrl, "https://www.kurobbs.com/mc/post/1550916937441083392");
    assert.equal(event.banner, "https://prod-alicdn-community.kurobbs.com/forum/cover.png");

    // The preview post's title carries the stream time.
    const schedule = allEvents.filter((e) => e.is_livestream);
    assert.equal(schedule.length, 1);
    assert.equal(schedule[0]!.id, "ww:livestream-code:schedule:1548053613414187008");
    assert.equal(schedule[0]!.title, "3.7版本前瞻特别节目");
    assert.equal(schedule[0]!.start_time, "2026-09-19T19:00:00+08:00");
    assert.equal(schedule[0]!.linkUrl, "https://www.kurobbs.com/mc/post/1548053613414187008");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("livestream codes: Wuthering Waves finds a preview only the narrower search ranks", async () => {
  // 4.0: "前瞻通讯" (2 pages) missed the preview post, whose title has no time;
  // after the stream, four newer official 前瞻 posts outrank it by date.
  const nowMs = Date.parse("2026-12-12T16:45:00+08:00");
  const at = (iso: string) => String(Date.parse(iso));
  const official = (postId: string, postTitle: string, iso: string) => ({
    postId,
    postTitle,
    userId: "10012001",
    userName: "鸣潮",
    createTimestamp: at(iso),
  });
  const previewId = "1577659770143674368";
  const generic = [
    official("1581018835974070272", "《鸣潮》4.0版本<em>前瞻通讯</em> | 回顾影像", "2026-12-11T18:44:24+08:00"),
    official("1581015403884138496", "《鸣潮》4.0版本内容<em>前瞻</em>", "2026-12-11T18:30:46+08:00"),
    official("1580965852647227392", "《鸣潮》版本<em>前瞻</em> | 4.0版本内容<em>前瞻</em>", "2026-12-11T15:13:52+08:00"),
    official("1580952784528535552", "《鸣潮》4.0版本场景<em>前瞻</em>", "2026-12-11T14:21:56+08:00"),
  ];
  const preview = official(
    previewId,
    "《鸣潮：永明的烬焰》年度篇章启幕，4.0版本<em>前瞻通讯预告</em>",
    "2026-12-02T12:16:40+08:00"
  );
  const originalFetch = globalThis.fetch;
  const detailIds: string[] = [];
  globalThis.fetch = async (_input, init) => {
    const url = String(_input);
    const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    if (url.endsWith("/forum/search/v2/post")) {
      const postList = form.get("keyword") === "前瞻通讯预告" ? [generic[0], preview] : generic;
      return jsonResponse({ code: 200, data: { postList, hasNext: 1 }, msg: "请求成功", success: true });
    }
    const postId = form.get("postId") ?? "";
    detailIds.push(postId);
    const postContent =
      postId === previewId
        ? [
            { content: "《鸣潮：永明的烬焰》年度篇章启幕，4.0版本前瞻通讯将于2026年12月11日19:00正式播出。", contentType: 1 },
            { content: "本次通讯将在《鸣潮》官方直播间播出，欢迎漂泊者准时收看！", contentType: 1 },
          ]
        : [{ content: "欢迎漂泊者前往观看。", contentType: 1 }];
    return jsonResponse({
      code: 200,
      data: { gameId: 3, postDetail: { postId, postTitle: "", postTime: "2026-12-04 11:00", postContent }, comment: [] },
    });
  };

  try {
    const schedule = (await fetchWwLivestreamCodeEvents({}, nowMs)).filter((e) => e.is_livestream);
    assert.ok(detailIds.includes(previewId));
    assert.equal(schedule.length, 1);
    assert.equal(schedule[0]!.id, `ww:livestream-code:schedule:${previewId}`);
    assert.equal(schedule[0]!.title, "4.0版本前瞻特别节目");
    assert.equal(schedule[0]!.start_time, "2026-12-11T19:00:00+08:00");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("livestream codes: upstream failures degrade to an empty list", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("Forbidden", { status: 403 });

  try {
    assert.deepEqual(await fetchLivestreamCodeEvents("starrail"), []);
    assert.deepEqual(await fetchLivestreamCodeEvents("ww"), []);
    assert.deepEqual(await fetchLivestreamCodeEvents("genshin"), []);
    assert.deepEqual(await fetchLivestreamCodeEvents("zzz"), []);
    assert.deepEqual(await fetchLivestreamCodeEvents("snowbreak"), []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("livestream codes: fetchEventsForGame appends code events to the notice feed", async (t) => {
  // fetchEventsForGame reads the clock; the fixture posts must stay inside the
  // 60-day retention window whenever this suite runs.
  t.mock.method(Date, "now", () => NOW_MS);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/post/wapi/userPost")) return jsonResponse(miyousheUserPostFixture(starRailPosts()));
    if (url.includes("/apihub/") || url.includes("/miyolive/")) return new Response("Forbidden", { status: 403 });
    return jsonResponse({ retcode: 0, message: "OK", data: { list: [] } });
  };

  try {
    const events = await fetchEventsForGame("starrail");
    assert.deepEqual(
      events.map((event) => event.title),
      ["4.6版本前瞻兑换码", "4.6版本前瞻特别节目"]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function previousCodeEvent(game: string, sourceId: string, title: string): CalendarEvent {
  return {
    id: `${game}:livestream-code:${sourceId}`,
    title,
    start_time: "2026-09-20T19:30:00+08:00",
    end_time: "2026-09-21T23:59:59+08:00",
    end_time_kind: "explicit",
    is_gacha: false,
    redeem_codes: ["KXHN8W7FGB6U"],
  };
}

const PREVIOUS_NOTICE_EVENT: CalendarEvent = {
  id: 1001,
  title: "「星芒战幕」活动说明",
  start_time: "2026-09-10T10:00:00+08:00",
  end_time: "2026-09-30T03:59:59+08:00",
  is_gacha: false,
};

test("livestream codes: a failed refresh keeps the previous code events", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("Bad Gateway", { status: 502 });
  const starRailCodes = previousCodeEvent("starrail", STARRAIL_ACT_ID, "4.6版本前瞻兑换码");
  const wwCodes = previousCodeEvent("ww", "1550916937441083392", "3.7版本前瞻兑换码");

  try {
    assert.deepEqual(
      await fetchLivestreamCodeEvents("starrail", {}, [PREVIOUS_NOTICE_EVENT, starRailCodes]),
      [starRailCodes]
    );
    assert.deepEqual(await fetchLivestreamCodeEvents("ww", {}, [PREVIOUS_NOTICE_EVENT, wwCodes]), [wwCodes]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("livestream codes: a rejected 米游社 post page is a failure, not an empty feed", async () => {
  const previous = previousCodeEvent("starrail", STARRAIL_ACT_ID, "4.6版本前瞻兑换码");
  const mock = installMiyousheMock({
    userPost: { retcode: -1, message: "请求过于频繁", data: null },
  });

  try {
    assert.deepEqual(await fetchLivestreamCodeEvents("starrail", {}, [previous]), [previous]);
  } finally {
    mock.restore();
  }
});

test("livestream codes: a livestream API outage keeps the previous codes over the post-only fallback", async (t) => {
  t.mock.method(Date, "now", () => NOW_MS);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/post/wapi/userPost")) return jsonResponse(miyousheUserPostFixture(starRailPosts()));
    if (url.includes("/apihub/api/home/new")) return jsonResponse(navigatorFixture([STARRAIL_ACT_ID]));
    return new Response("Service Unavailable", { status: 503 });
  };
  const previous = previousCodeEvent("starrail", STARRAIL_ACT_ID, "4.6版本前瞻兑换码");
  const older = previousCodeEvent("starrail", "ea202608011754373603", "4.5版本前瞻兑换码");

  try {
    // Same version already cached: keep it instead of the post-derived event.
    // The stream announcement only needs the posts, so it is still added.
    const kept = await fetchLivestreamCodeEvents("starrail", {}, [previous]);
    assert.deepEqual(
      kept.map((event) => event.id),
      [previous.id, "starrail:livestream-code:schedule:78164947"]
    );

    // Only an older version cached: keep it and add the new post-derived event.
    const merged = await fetchLivestreamCodeEvents("starrail", {}, [older]);
    assert.deepEqual(
      merged.map((event) => event.id),
      [older.id, "starrail:livestream-code:78287359", "starrail:livestream-code:schedule:78164947"]
    );
    assert.deepEqual(merged[1]!.redeem_codes, ["KXHN8W7FGB6U", "XEZNQE6FZSNY", "ZXH68F7WYTN4"]);

    // Nothing cached: the post-derived event still reaches the calendar.
    assert.deepEqual(
      (await fetchLivestreamCodeEvents("starrail")).map((event) => event.id),
      ["starrail:livestream-code:78287359", "starrail:livestream-code:schedule:78164947"]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("livestream codes: LIVESTREAM_CODES_DISABLED skips every code source", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return jsonResponse({ retcode: 0, message: "OK", data: { list: [] } });
  };
  const previous = previousCodeEvent("starrail", STARRAIL_ACT_ID, "4.6版本前瞻兑换码");

  try {
    for (const value of ["1", "true", " TRUE "]) {
      const env = { LIVESTREAM_CODES_DISABLED: value };
      assert.deepEqual(await fetchLivestreamCodeEvents("starrail", env, [previous]), []);
      assert.deepEqual(await fetchLivestreamCodeEvents("ww", env), []);
    }
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function featuredTitle(game: Parameters<typeof extractGachaFeatured>[0], title: string, content?: string) {
  const featured = extractGachaFeatured(game, title, content);
  return { featured, label: formatGachaFeaturedTitle(game, featured) };
}

test("Genshin banner labels use the featured 5-star character or weapons", () => {
  const character = featuredTitle(
    "genshin",
    "「煦风欢舞时」祈愿：「雪宴之锋·薇斯纳(风)」概率UP！",
    [
      "<p>●活动期间，限定5星角色<span>「雪宴之锋·薇斯纳(风)」</span>的祈愿获取概率将大幅提升！</p>",
      "<p>●活动期间，4星角色「猫尾特调·迪奥娜(冰)」「机逐封秘·珐露珊(风)」「雪融有踪·重云(冰)」的祈愿获取概率将大幅提升！</p>",
    ].join("")
  );
  assert.deepEqual(character.featured, { characters: ["薇斯纳"], weapons: [] });
  assert.equal(character.label, "薇斯纳");

  const weapon = featuredTitle(
    "genshin",
    "「神铸赋形」祈愿：「单手剑·蝶变」「法器·漩流颂歌」概率UP！",
    [
      "<p>●活动期间，限定5星武器「单手剑·蝶变」「法器·漩流颂歌」的祈愿获取概率将大幅提升！</p>",
      "<p>●活动期间，限定4星武器「单手剑·新枝」「法器·凝雪沉心」的祈愿获取概率将大幅提升！</p>",
    ].join("")
  );
  assert.deepEqual(weapon.featured, { characters: [], weapons: ["蝶变", "漩流颂歌"] });
  assert.equal(weapon.label, "武器：蝶变、漩流颂歌");

  // Without body text the wish title itself still names the featured character.
  assert.equal(featuredTitle("genshin", "「涌浪叙歌」祈愿：「幽歌萦渊·沃雅妮莎(水)」概率UP！").label, "沃雅妮莎");
});

test("Star Rail banner labels list each limited 5-star character of a warp notice", () => {
  const { featured, label } = featuredTitle(
    "starrail",
    "4.6版本活动跃迁（其一）",
    [
      "<p>限定5星角色「真珠（欢愉•冰）」与限定5星光锥「献给明日的色彩（欢愉）」跃迁成功概率限时提升，",
      "4星角色「青雀（智识•量子）」「雪衣（毁灭•量子）」跃迁成功概率限时提升，跃迁时间为 4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/11/10 15:00:00&lt;/t&gt;。</p>",
      "<p>限定5星角色「绯英（欢愉•物理）」与限定5星光锥「邂逅于下一个花季（欢愉）」将会返场。</p>",
      "<p>※联动跃迁期间，限定5星角色</p><p>「真珠（欢愉•冰）」</p><p>仅可在「沧海萃珠」角色活动跃迁中获取。</p>",
    ].join("")
  );
  assert.deepEqual(featured, {
    characters: ["真珠", "绯英"],
    weapons: ["献给明日的色彩", "邂逅于下一个花季"],
  });
  assert.equal(label, "真珠、绯英");

  assert.equal(
    featuredTitle(
      "starrail",
      "Fate[UBW] 联动跃迁说明",
      "<p>「万华骄芒」光锥联动跃迁期间，联动限定5星光锥「星火悄然闪耀（智识）」跃迁成功概率提升。</p>"
    ).label,
    "光锥：星火悄然闪耀"
  );
});

function starRailWarpBannerHtml(opts: {
  name: string;
  label: "角色活动跃迁" | "光锥活动跃迁";
  featured: string;
  window: string;
}): string {
  const noun = opts.label === "角色活动跃迁" ? "角色" : "光锥";
  return [
    `<ul><li><p>「${opts.name}」${opts.label}期间，<strong>限定5星${noun}「${opts.featured}」</strong>，4星${noun}「青雀（智识•量子）」跃迁成功概率限时提升。</p></li></ul>`,
    "<div class=\"table-wrapper\"><table><tbody>",
    `<tr><td><p>活动时间</p></td><td><p>概率提升-5星${noun}</p></td><td><p>概率提升-4星${noun}</p></td></tr>`,
    `<tr><td rowspan="3"><p>${opts.window}</p></td><td rowspan="3"><p>${opts.featured}</p></td><td><p>青雀（智识•量子）</p></td></tr>`,
    "</tbody></table></div>",
  ].join("");
}

// Trimmed from the live 4.6版本活动跃迁（其一） notice (ann_id 1366): one notice, two
// character banners (and their light cone banners) that close on different days.
const starRail46WarpContent = [
  "<p>亲爱的开拓者：</p>",
  "<p>限定5星角色「真珠（欢愉•冰）」与限定5星光锥「献给明日的色彩（欢愉）」跃迁成功概率限时提升，跃迁时间为 4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/11/10 15:00:00&lt;/t&gt;。</p>",
  "<p>限定5星角色「绯英（欢愉•物理）」与限定5星光锥「邂逅于下一个花季（欢愉）」将会返场，跃迁时间为 4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/10/21 11:59:00&lt;/t&gt;。</p>",
  "<h1>「沧海萃珠」「流光定影•献给明日的色彩」活动跃迁</h1>",
  starRailWarpBannerHtml({
    name: "沧海萃珠",
    label: "角色活动跃迁",
    featured: "真珠（欢愉•冰）",
    window: "4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/11/10 15:00:00&lt;/t&gt;",
  }),
  starRailWarpBannerHtml({
    name: "流光定影•献给明日的色彩",
    label: "光锥活动跃迁",
    featured: "献给明日的色彩（欢愉）",
    window: "4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/11/10 15:00:00&lt;/t&gt;",
  }),
  "<h1>「韶艾裁英」「溯回忆象•邂逅于下一个花季」活动跃迁</h1>",
  starRailWarpBannerHtml({
    name: "韶艾裁英",
    label: "角色活动跃迁",
    featured: "绯英（欢愉•物理）",
    window: "4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/10/21 11:59:00&lt;/t&gt;",
  }),
  starRailWarpBannerHtml({
    name: "溯回忆象•邂逅于下一个花季",
    label: "光锥活动跃迁",
    featured: "邂逅于下一个花季（欢愉）",
    window: "4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/10/21 11:59:00&lt;/t&gt;",
  }),
  "<h1>活动跃迁详细规则</h1>",
  "<p>※活动跃迁期间，限定5星角色「真珠（欢愉•冰）」仅可在「沧海萃珠」角色活动跃迁中获取，限定5星角色「绯英（欢愉•物理）」仅可在「韶艾裁英」角色活动跃迁中获取。</p>",
  "<h1>「锋芒崭露」角色试用活动</h1>",
  "<p>活动内容：4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/11/10 15:00:00&lt;/t&gt;，可试用角色「真珠（欢愉•冰）」体验关卡。</p>",
].join("");

async function withStarRailFixture<T>(
  warp: { title: string; content: string },
  run: () => Promise<T>
): Promise<T> {
  const originalFetch = globalThis.fetch;
  const versionNotice = {
    ann_id: 1426,
    title: "4.6版本「月升之前，与兽共舞」版本更新说明",
    start_time: "2026-09-28 07:00:00",
    end_time: "2026-11-11 07:00:00",
  };
  const warpItem = {
    ann_id: 1366,
    title: warp.title,
    start_time: "2026-09-27 14:00:00",
    end_time: "2026-10-21 11:59:00",
  };
  globalThis.fetch = async (input) => {
    const body = String(input).endsWith("/list")
      ? {
          retcode: 0,
          message: "OK",
          data: { list: [{ type_id: 3, type_label: "资讯", list: [versionNotice, warpItem] }] },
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
              { ann_id: 1366, title: warp.title, content: warp.content },
            ],
          },
        };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const STARRAIL_FIXTURE_ENV = {
  STARRAIL_API_URL: "https://fixture.invalid/list",
  STARRAIL_CONTENT_API_URL: "https://fixture.invalid/content",
};

test("Star Rail splits a multi-banner warp notice into banners with their own windows", async () => {
  assert.deepEqual(
    splitStarRailWarpBanners(starRail46WarpContent).map(({ name, label, kind }) => ({ name, label, kind })),
    [
      { name: "沧海萃珠", label: "角色活动跃迁", kind: "character" },
      { name: "流光定影•献给明日的色彩", label: "光锥活动跃迁", kind: "weapon" },
      { name: "韶艾裁英", label: "角色活动跃迁", kind: "character" },
      { name: "溯回忆象•邂逅于下一个花季", label: "光锥活动跃迁", kind: "weapon" },
    ]
  );

  const events = await withStarRailFixture(
    { title: "4.6版本活动跃迁（其一）", content: starRail46WarpContent },
    () => fetchStarRailEvents(STARRAIL_FIXTURE_ENV)
  );
  const gacha = events.filter((event) => event.is_gacha);
  assert.deepEqual(
    gacha.map((event) => ({
      title: event.title,
      start_time: event.start_time,
      end_time: event.end_time,
      gacha_kind: event.gacha_kind,
      gacha_featured: event.gacha_featured,
    })),
    [
      {
        title: "「沧海萃珠」角色活动跃迁",
        start_time: "2026-09-28T11:00:00+08:00",
        end_time: "2026-11-10T15:00:00+08:00",
        gacha_kind: "character",
        gacha_featured: { characters: ["真珠"], weapons: [] },
      },
      {
        title: "「流光定影•献给明日的色彩」光锥活动跃迁",
        start_time: "2026-09-28T11:00:00+08:00",
        end_time: "2026-11-10T15:00:00+08:00",
        gacha_kind: "weapon",
        gacha_featured: { characters: [], weapons: ["献给明日的色彩"] },
      },
      {
        title: "「韶艾裁英」角色活动跃迁",
        start_time: "2026-09-28T11:00:00+08:00",
        end_time: "2026-10-21T11:59:00+08:00",
        gacha_kind: "character",
        gacha_featured: { characters: ["绯英"], weapons: [] },
      },
      {
        title: "「溯回忆象•邂逅于下一个花季」光锥活动跃迁",
        start_time: "2026-09-28T11:00:00+08:00",
        end_time: "2026-10-21T11:59:00+08:00",
        gacha_kind: "weapon",
        gacha_featured: { characters: [], weapons: ["邂逅于下一个花季"] },
      },
    ]
  );
  // Each banner keeps the whole notice for its detail view, under its own id.
  assert.equal(new Set(gacha.map((event) => event.id)).size, 4);
  assert.ok(gacha.every((event) => event.content === starRail46WarpContent));
});

test("Star Rail keeps one warp event when its banners carry no windows of their own", async () => {
  const content = [
    "<p>活动时间</p>",
    "<p>4.6版本更新后 - &lt;t class=\"t_lc\"&gt;2026/11/10 15:00:00&lt;/t&gt;</p>",
    "<p>「魔石赤染流光」角色联动跃迁期间，联动限定5星角色「远坂凛（智识•量子）」跃迁成功概率提升。</p>",
    "<p>「万华骄芒」光锥联动跃迁期间，联动限定5星光锥「星火悄然闪耀（智识）」跃迁成功概率提升。</p>",
  ].join("");
  const events = await withStarRailFixture(
    { title: "4.6版本活动跃迁（其二）", content },
    () => fetchStarRailEvents(STARRAIL_FIXTURE_ENV)
  );
  assert.deepEqual(
    events
      .filter((event) => event.is_gacha)
      .map((event) => ({
        title: event.title,
        end_time: event.end_time,
        gacha_kind: event.gacha_kind,
        gacha_featured: event.gacha_featured,
      })),
    [
      {
        title: "4.6版本活动跃迁（其二）",
        end_time: "2026-11-10T15:00:00+08:00",
        gacha_kind: "mixed",
        gacha_featured: undefined,
      },
    ]
  );
});

test("ZZZ banner labels use the limited S-rank agents of a phase notice", () => {
  const { featured, label } = featuredTitle(
    "zzz",
    "3.2版本限时频段（上期）",
    [
      "<p>活动期间，限定S级代理人[克拉蕾(电·锋御)]以及默认A级代理人[安东(电·强攻)]、[妮可(以太·支援)]的调频获取概率将大幅提升！</p>",
      "<p>活动期间，限定S级音擎[猩红渴望(锋御)]以及默认A级音擎[旋钻机-赤轴(强攻)]的调频获取概率将大幅提升！</p>",
      "<p>活动期间，限定S级代理人「南宫羽(以太·击破)」以及默认A级代理人[安东(电·强攻)]的调频获取概率将大幅提升！</p>",
      "<p>※ 以上信号中，限定S级代理人与限定S级音擎均不会进入「热门卡司」常驻频段。</p>",
    ].join("")
  );
  assert.deepEqual(featured, { characters: ["克拉蕾", "南宫羽"], weapons: ["猩红渴望"] });
  assert.equal(label, "克拉蕾、南宫羽");
});

test("Wuthering Waves banner labels ignore the shared 4-star rate-ups", () => {
  const character = featuredTitle(
    "ww",
    "[身赴三途]\n角色活动唤取",
    "<p>活动期间，5星角色「景燃」，4星角色「莫特斐」、「秋水」、「渊武」唤取概率限时提升！</p><p>- 所有归属于【角色活动唤取】的活动共享5星保底机制，漂泊者未获得5星角色的保底计数将合并计算。</p>"
  );
  assert.deepEqual(character.featured, { characters: ["景燃"], weapons: [] });
  assert.equal(character.label, "景燃");

  const weapon = featuredTitle(
    "ww",
    "「千般渡」武器活动唤取",
    "<p>活动期间，5星武器「千般渡」，4星武器「凋亡频移」、「异响空灵」、「飞逝」唤取概率限时提升！</p>"
  );
  assert.equal(weapon.label, "武器：千般渡");
});

test("Endfield banner labels use the rate-up 6-star operator or weapon", () => {
  const operator = featuredTitle(
    "endfield",
    "冬猎 特许寻访",
    [
      "<p>「冬猎」特许寻访开放期间，6星干员【提弗洛斯】获取概率提升！</p>",
      "<p>· 「冬猎」特许寻访中，全部可能出现的6星干员包括：提弗洛斯/梨诺/诀/余烬。</p>",
      "<p>· 在每次「特许寻访」中，每累计寻访240次，将额外获得【该寻访中概率提升的6星干员的信物】×1。</p>",
    ].join("")
  );
  assert.deepEqual(operator.featured, { characters: ["提弗洛斯"], weapons: [] });
  assert.equal(operator.label, "提弗洛斯");

  const mixed = featuredTitle(
    "endfield",
    "重构寻访 重构申领",
    [
      "<p>「绚丽异彩」重构寻访#1开放期间，6星干员【伊冯】获取概率提升！</p>",
      "<p>· 「点绘申领」重构申领中，概率提升的6星武器为【艺术暴君（手铳）】。</p>",
    ].join("")
  );
  assert.deepEqual(mixed.featured, { characters: ["伊冯"], weapons: ["艺术暴君"] });
  assert.equal(mixed.label, "伊冯");

  assert.equal(
    featuredTitle("endfield", "幽寒申领", "<p>「幽寒申领」开放期间，6星武器【寒夜幽影（施术单元）】获取概率提升！</p>").label,
    "武器：寒夜幽影"
  );
});

test("Banner labels fall back to the notice title when nothing is featured", () => {
  assert.equal(featuredTitle("starrail", "4.6版本活动跃迁（其一）").label, null);
  assert.equal(
    featuredTitle(
      "genshin",
      "「巡历雪境，凝铸锋锐」活动：自选邀请「奔行世间」常驻祈愿5星角色",
      "<p>活动期间，旅行者可通过活动界面自选邀请一名「奔行世间」常驻祈愿5星角色加入队伍！</p>"
    ).label,
    null
  );
  assert.equal(featuredTitle("snowbreak", "「竹影」共鸣开启", "<p>限定角色「芬妮」</p>").label, null);
});

// 白银之城 1.0 launch notices (silverpalace.cn news feed, 2026-12-14), trimmed.
const silverPalaceNotices: SilverPalaceNotice[] = [
  {
    id: "28",
    title: "《白银之城》公测常见问题",
    desc: "《白银之城》现已开启PC、iOS、安卓预下载，并将于2026年12月14日11:00正式开服。",
    category: "announcements",
    show_time: 1796954400,
  },
  {
    id: "33",
    title: "「蝼蚁的复仇」限时剧目开场",
    category: "events",
    show_time: 1797213600,
    banner_img: "https://example.invalid/33.png",
    content: [
      "<p>限定5星角色「灰姑娘」限时登场！「蝼蚁的复仇」开放期间，指定4星角色的获取概率同步提升。</p>",
      "<h1>◇【开放时间】</h1>",
      "<p>◆ 服务器开放后 ~ 2027年1月4日 11:59:59（服务器时间）</p>",
      "<h1>◇【概率提升角色】</h1>",
      "<p>◆ 限定5星角色「灰姑娘」，4星角色「边沁」「尔阁」「法索」</p>",
    ].join("\n"),
  },
  {
    id: "35",
    title: "「她心、炉芯」限时独白开场",
    category: "events",
    show_time: 1797213600,
    content: [
      "<p>限定5星动机「石中流火之谜」限时登场！「她心、炉芯」开放期间，指定4星动机的获取概率同步提升。</p>",
      "<h1>◇【开放时间】</h1>",
      "<p>◆ 服务器开放后 ~ 2027年1月4日 11:59:59（服务器时间）</p>",
      "<h1>◇【概率提升动机】</h1>",
      "<p>◆ 限定5星动机「石中流火之谜」，4星动机「办公室之谜」「假真心之谜」「心跳率之谜」</p>",
    ].join("\n"),
  },
  {
    id: "36",
    title: "「拾星入夜」活动说明",
    category: "events",
    show_time: 1797048000,
    content: "<h1>◇【活动时间】</h1>\n<p>◆ 1.0版本更新后 ~ 2027年1月25日5:59:59（UTC+8）</p>",
  },
  {
    id: "32",
    title: "特惠礼包上新一览",
    category: "events",
    show_time: 1796979600,
    content: "<h1>◇【上架时间】</h1>\n<p>◆ 1.0版本更新后 ~ 2027年1月25日 05:59:59（UTC+8）</p>",
  },
  {
    id: "34",
    title: "「侦探行令」说明",
    category: "events",
    show_time: 1796961600,
    content: "<h1>◇【开启时间】</h1>\n<p>◆ 1.0版本更新后 ~ 2027/2/17 3:59:59(服务器时间)</p>",
  },
  {
    id: "26",
    title: "版本日历",
    category: "events",
    show_time: 1797046200,
    content: "<p>以下为版本日历，请各位侦探查收。</p><img src=\"https://example.invalid/cal.png\">",
  },
];

test("Silver Palace: banners and activities take their windows from the notice body", () => {
  const events = buildSilverPalaceEvents(silverPalaceNotices, []);
  assert.deepEqual(
    events.map((event) => ({
      id: event.id,
      title: event.title,
      start_time: event.start_time,
      end_time: event.end_time,
      is_gacha: event.is_gacha,
      gacha_kind: event.gacha_kind,
    })),
    [
      {
        id: "silverpalace:33",
        title: "「蝼蚁的复仇」限时剧目开场",
        start_time: "2026-12-14T11:00:00+08:00",
        end_time: "2027-01-04T11:59:59+08:00",
        is_gacha: true,
        gacha_kind: "character",
      },
      {
        id: "silverpalace:35",
        title: "「她心、炉芯」限时独白开场",
        start_time: "2026-12-14T11:00:00+08:00",
        end_time: "2027-01-04T11:59:59+08:00",
        is_gacha: true,
        gacha_kind: "weapon",
      },
      {
        id: "silverpalace:36",
        title: "「拾星入夜」活动说明",
        start_time: "2026-12-14T11:00:00+08:00",
        end_time: "2027-01-25T05:59:59+08:00",
        is_gacha: false,
        gacha_kind: undefined,
      },
    ].sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"))
  );
});

test("Silver Palace: the version runs from launch to the shared end of its 版本更新后 activities", () => {
  assert.deepEqual(buildSilverPalaceVersionInfo(silverPalaceNotices, Date.parse("2026-12-20T00:00:00+08:00")), {
    game: "silverpalace",
    version: "1.0",
    start_time: "2026-12-14T11:00:00+08:00",
    end_time: "2027-01-25T06:00:00+08:00",
    title: "1.0版本「焚尽灰姑娘」",
  });
});

test("Silver Palace: a version maintenance notice sets both version boundaries", () => {
  const notices: SilverPalaceNotice[] = [
    ...silverPalaceNotices,
    {
      id: "50",
      title: "1.1版本更新维护公告",
      category: "announcements",
      show_time: 1800000000,
      content: "<p>◇【维护时间】</p><p>◆ 2027年1月25日 06:00 ~ 12:00（UTC+8）</p>",
    },
  ];
  const windows = buildSilverPalaceVersionWindows(notices).map((w) => ({
    version: w.version,
    start: new Date(w.startSeconds * 1000).toISOString(),
    end: new Date(w.endSeconds * 1000).toISOString(),
  }));
  assert.deepEqual(windows, [{ version: "1.0", start: "2026-12-14T03:00:00.000Z", end: "2027-01-24T22:00:00.000Z" }]);
});

test("Silver Palace: window lines with relative ends and other date styles", () => {
  assert.deepEqual(parseSilverPalaceWindowText("◆ 1.1版本更新后 ~ 1.1版本结束"), {
    start: { kind: "version", version: "1.1" },
    end: { kind: "relative", text: "1.1版本结束" },
  });
  assert.equal(parseSilverPalaceDateTime("2027/2/17 3:59:59(服务器时间)"), Date.parse("2027-02-17T03:59:59+08:00") / 1000);
  assert.equal(parseSilverPalaceWindowText("◆ 不同地区的具体时间请以游戏内显示为准。"), null);
});

test("Silver Palace banner labels use the limited 5-star character or 动机", () => {
  const character = silverPalaceNotices.find((n) => n.id === "33")!;
  const motive = silverPalaceNotices.find((n) => n.id === "35")!;
  assert.equal(
    formatGachaFeaturedTitle("silverpalace", extractGachaFeatured("silverpalace", character.title!, character.content)),
    "灰姑娘"
  );
  assert.equal(
    formatGachaFeaturedTitle("silverpalace", extractGachaFeatured("silverpalace", motive.title!, motive.content)),
    "动机：石中流火之谜"
  );
});

const silverPalaceTestCalendar: SilverPalaceCalendar = {
  version: "1.0",
  name: "焚尽灰姑娘",
  noticeId: "26",
  entries: [
    { slug: "checkin", title: "开幕签到", start: "2026-12-14T11:00:00+08:00", end: "2027-01-25T06:00:00+08:00" },
    { slug: "trip", title: "短途旅行指南", start: "2026-12-31T04:00:00+08:00", end: "2027-01-14T04:00:00+08:00", estimatedEnd: true },
    {
      slug: "rose",
      title: "「血色圣像·枝头的玫瑰」限时剧目",
      start: "2027-01-04T12:00:00+08:00",
      end: "2027-01-25T06:00:00+08:00",
      gacha: { kind: "character", featured: { characters: ["红蔷薇"], weapons: [] } },
    },
  ],
};

test("Silver Palace: activities only on the 版本日历 image come from the transcribed calendar", () => {
  const events = buildSilverPalaceEvents(silverPalaceNotices, [silverPalaceTestCalendar]);
  const calendarEvents = events.filter((event) => String(event.id).startsWith("silverpalace:calendar:"));
  assert.deepEqual(
    calendarEvents.map((event) => [event.title, event.start_time, event.end_time, event.is_gacha]),
    [
      ["开幕签到", "2026-12-14T11:00:00+08:00", "2027-01-25T06:00:00+08:00", false],
      ["短途旅行指南", "2026-12-31T04:00:00+08:00", "2027-01-14T04:00:00+08:00", false],
      ["「血色圣像·枝头的玫瑰」限时剧目", "2027-01-04T12:00:00+08:00", "2027-01-25T06:00:00+08:00", true],
    ]
  );
  const rose = calendarEvents.find((event) => event.title.includes("血色圣像"))!;
  assert.deepEqual(rose.gacha_featured, { characters: ["红蔷薇"], weapons: [] });
  assert.match(calendarEvents.find((event) => event.title === "短途旅行指南")!.content ?? "", /估算/);
});

test("Silver Palace: an official notice replaces its transcribed calendar entry", () => {
  const official = buildSilverPalaceEvents(
    [
      ...silverPalaceNotices,
      {
        id: "40",
        title: "「短途旅行指南」活动说明",
        category: "events",
        show_time: 1798600000,
        content: "<h1>◇【活动时间】</h1>\n<p>◆ 2026年12月31日 10:00 ~ 2027年1月15日 03:59:59（服务器时间）</p>",
      },
      {
        id: "41",
        title: "「血色圣像，枝头的玫瑰」限时剧目开场",
        category: "events",
        show_time: 1798950000,
        content:
          "<p>限定5星角色「红蔷薇」限时登场！</p><h1>◇【开放时间】</h1><p>◆ 2027年1月4日 12:00:00 ~ 2027年1月25日 05:59:59（服务器时间）</p>",
      },
    ],
    [silverPalaceTestCalendar]
  );
  const titles = official.map((event) => event.title);
  assert.ok(titles.includes("「短途旅行指南」活动说明"));
  assert.ok(!titles.includes("短途旅行指南"));
  assert.ok(titles.includes("「血色圣像，枝头的玫瑰」限时剧目开场"));
  assert.ok(!titles.includes("「血色圣像·枝头的玫瑰」限时剧目"));
  assert.ok(titles.includes("开幕签到"));
  assert.equal(buildSilverPalaceCalendarEvents([], []).length, 0);
});

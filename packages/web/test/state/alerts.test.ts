// 页面顶上的通知只有一个框，几条在框里轮播——每隔 ALERT_SLIDE_MS 换下一条、标"第几条 / 共几条"；
// 每条都露完过一段、且总共露了不少于 8 秒之后收起，新来一条排进去、8 秒从头算；手指、鼠标停在上面时不换不收，离开后接着。
// 收起只是不在顶上显示：待办里那一项和红点照旧。
// 对应的事项处理了（在哪处理的都算），框里那一条马上拿掉：露着的换下一条、没有了整个收起，停在上面也一样（480）。
import { describe, expect, test } from "vitest";
import {
  ALERT_AUTO_HIDE_MS,
  ALERT_CAROUSEL_IDLE,
  ALERT_SLIDE_MS,
  type AlertCarousel,
  type AlertCarouselInput,
  alertCarousel,
  alertCountText,
  alertShown,
  alertsChanged,
  alertWait,
  inboxBadge,
  type NotifyEventPayload,
  replay,
} from "../../src/state/index.ts";
import { card, cardInboxItem, frame, inboxItem } from "./events.ts";

const alert = (id: string): NotifyEventPayload => ({ id, title: `提醒 ${id}`, itemId: `i-${id}` });

/** 一串事件之后的轮播 */
const run = (inputs: AlertCarouselInput[], from: AlertCarousel = ALERT_CAROUSEL_IDLE): AlertCarousel => inputs.reduce(alertCarousel, from);
/** 顶上的几条变成 ids（新来的、拿掉的） */
const alerts = (at: number, ...ids: string[]): AlertCarouselInput => ({ kind: "alerts", ids, at });
/** 页面上的计时器到了：在 alertWait 给的那一刻送 due */
const tick = (state: AlertCarousel): AlertCarousel => {
  const wait = alertWait(state);
  expect(wait).toBeDefined();
  return alertCarousel(state, { kind: "due", at: state.since! + wait! });
};
/** 框里露的：收起了是"收起" */
const showing = (state: AlertCarousel): string | undefined => (state.hidden ? "收起" : state.shownId);

test("每条露 3–4 秒换下一条，总共至少露 8 秒", () => {
  expect(ALERT_SLIDE_MS).toBeGreaterThanOrEqual(3000);
  expect(ALERT_SLIDE_MS).toBeLessThanOrEqual(4000);
  expect(ALERT_AUTO_HIDE_MS).toBe(8000);
});

describe("框里露哪一条、标第几条", () => {
  test("没有通知：什么都不露，不计时", () => {
    expect(alertShown(ALERT_CAROUSEL_IDLE, [])).toBeUndefined();
    expect(alertWait(ALERT_CAROUSEL_IDLE)).toBeUndefined();
  });

  test("露的是框里此刻那一条（\"查看\"去它），标第几条、共几条", () => {
    const list = [alert("a"), alert("b"), alert("c")];
    const t = tick(run([alerts(0, "a", "b", "c")]));
    expect(alertShown(t, list)).toEqual({ alert: alert("b"), index: 1, total: 3 });
    expect(alertCountText(1, 3)).toBe("2/3");
  });

  test("只有一条：不标几条", () => {
    expect(alertCountText(0, 1)).toBeUndefined();
  });

  test("该收起了：什么都不露", () => {
    const t = tick(tick(run([alerts(0, "a")])));
    expect(t.hidden).toBe(true);
    expect(alertShown(t, [alert("a")])).toBeUndefined();
  });

  test("顶上的几条变了才要重新排（同样几条再报一次不算）", () => {
    const t = run([alerts(0, "a", "b")]);
    expect(alertsChanged(t, [alert("a"), alert("b")])).toBe(false);
    expect(alertsChanged(t, [alert("a"), alert("b"), alert("c")])).toBe(true);
    expect(alertsChanged(t, [alert("b")])).toBe(true);
    expect(alertsChanged(ALERT_CAROUSEL_IDLE, [])).toBe(false);
  });
});

describe("轮播和自动收起（界面在 alertWait 给的时候送 due）", () => {
  test("一条：露出来就数，8 秒收起", () => {
    const t0 = run([alerts(0, "a")]);
    expect(showing(t0)).toBe("a");
    expect(alertWait(t0)).toBe(ALERT_SLIDE_MS);
    // 露完一段还不够 8 秒：接着露它
    const t1 = tick(t0);
    expect(showing(t1)).toBe("a");
    expect(t1.since).toBe(ALERT_SLIDE_MS);
    expect(alertWait(t1)).toBe(ALERT_AUTO_HIDE_MS - ALERT_SLIDE_MS);
    const t2 = tick(t1);
    expect(showing(t2)).toBe("收起");
    expect(alertWait(t2)).toBeUndefined();
  });

  test("三条：从先到的那条起，每段换下一条；每条都露完过一段、总共不少于 8 秒才收起", () => {
    const t0 = run([alerts(0, "a", "b", "c")]);
    const t1 = tick(t0);
    const t2 = tick(t1);
    const t3 = tick(t2);
    expect([t0, t1, t2, t3].map(showing)).toEqual(["a", "b", "c", "收起"]);
    // 到 8 秒时 c 才露了一会儿：等它露完这一段
    expect(t3.since).toBe(3 * ALERT_SLIDE_MS);
  });

  test("两条：都露过了还不够 8 秒，停在最后一条等够了再收", () => {
    const t1 = tick(run([alerts(0, "a", "b")]));
    const t2 = tick(t1);
    expect(showing(t2)).toBe("b");
    expect(alertWait(t2)).toBe(ALERT_AUTO_HIDE_MS - 2 * ALERT_SLIDE_MS);
    const t3 = tick(t2);
    expect(showing(t3)).toBe("收起");
    expect(t3.since).toBe(ALERT_AUTO_HIDE_MS);
  });

  test("陆续到：新来的排在后面，不打断正在露的那条；8 秒从新来的那一刻重新数", () => {
    const t0 = run([alerts(0, "a"), alerts(1000, "a", "b")]);
    expect(showing(t0)).toBe("a");
    expect(alertWait(t0)).toBe(ALERT_SLIDE_MS - 1000);
    const t1 = tick(t0);
    expect(showing(t1)).toBe("b");
    const t2 = tick(t1);
    expect(showing(t2)).toBe("b");
    // b 是 1000 到的：数到 9000
    const t3 = tick(t2);
    expect(showing(t3)).toBe("收起");
    expect(t3.since).toBe(1000 + ALERT_AUTO_HIDE_MS);
  });

  test("停在最后一条等够 8 秒的时候新来一条：马上换到新的，8 秒从头数", () => {
    const waiting = tick(run([alerts(0, "a")]));
    const t0 = alertCarousel(waiting, alerts(5000, "a", "b"));
    expect(alertWait(t0)).toBe(0);
    const t1 = tick(t0);
    expect(showing(t1)).toBe("b");
    expect(alertWait(t1)).toBe(ALERT_SLIDE_MS);
    const t2 = tick(t1);
    expect(showing(t2)).toBe("b");
    const t3 = tick(t2);
    expect(showing(t3)).toBe("收起");
    expect(t3.since).toBe(5000 + ALERT_AUTO_HIDE_MS);
  });

  test("收起之后顶上拿掉了：回到空的，再来一条照样露、照样数", () => {
    const hidden = tick(tick(run([alerts(0, "a")])));
    const empty = alertCarousel(hidden, alerts(8100));
    expect(empty).toMatchObject({ shownId: undefined, hidden: false, held: false });
    const t = alertCarousel(empty, alerts(20_000, "c"));
    expect(showing(t)).toBe("c");
    expect(alertWait(t)).toBe(ALERT_SLIDE_MS);
  });

  test("钟不是整数时照样换、照样收（浮点相减剩一点点不能卡在一条上）", () => {
    // 评审复现的那组数：since=6389.8，在 since+3500 送 due，相减后这一段还剩 9e-13 毫秒
    const t0 = run([alerts(6389.8, "a", "b", "c")]);
    const t1 = tick(t0);
    expect(showing(t1)).toBe("b");
    const t2 = tick(t1);
    expect(showing(t2)).toBe("c");
    expect(showing(tick(t2))).toBe("收起");
    // 一条：停着等够 8 秒的那一下也一样
    const one = tick(run([alerts(6389.8, "a")]));
    expect(showing(one)).toBe("a");
    expect(showing(tick(one))).toBe("收起");
  });

  test("剩不到 1 毫秒的算到点", () => {
    const t = run([alerts(0, "a", "b")]);
    expect(showing(alertCarousel(t, { kind: "due", at: ALERT_SLIDE_MS - 0.5 }))).toBe("b");
    expect(showing(alertCarousel(t, { kind: "due", at: ALERT_SLIDE_MS - 5 }))).toBe("a");
    const waiting = tick(run([alerts(0, "a")]));
    expect(showing(alertCarousel(waiting, { kind: "due", at: ALERT_AUTO_HIDE_MS - 0.5 }))).toBe("收起");
    // 还剩不到 1 毫秒时也不再让界面等那一点点
    expect(alertWait(alertCarousel(t, { kind: "hold", at: ALERT_SLIDE_MS - 0.5 }))).toBeUndefined();
    expect(alertWait(alertCarousel(t, { kind: "release", at: ALERT_SLIDE_MS - 0.5 }))).toBe(0);
  });

  test("露着的那条被拿掉了（比如在浏览器通知上点开了）：换后面没露过的那条，从头露一段", () => {
    const t1 = tick(run([alerts(0, "a", "b", "c")]));
    expect(showing(t1)).toBe("b");
    const t2 = alertCarousel(t1, alerts(4000, "a", "c"));
    expect(showing(t2)).toBe("c");
    expect(alertWait(t2)).toBe(ALERT_SLIDE_MS);
    // 拿掉不算新来：8 秒照旧从 0 数，c 露完这一段（7500）还差一点，接着露它到 8 秒
    const t3 = tick(t2);
    expect(showing(t3)).toBe("c");
    expect(alertWait(t3)).toBe(ALERT_AUTO_HIDE_MS - 4000 - ALERT_SLIDE_MS);
    const t4 = tick(t3);
    expect(showing(t4)).toBe("收起");
    expect(t4.since).toBe(ALERT_AUTO_HIDE_MS);
  });
});

describe("停在上面不换、不收，离开后接着", () => {
  test("停住时不数；离开后接着数这一条剩下的", () => {
    const held = run([alerts(0, "a", "b"), { kind: "hold", at: 1000 }]);
    expect(held.held).toBe(true);
    expect(alertWait(held)).toBeUndefined();
    // 停多久都不换
    const still = alertCarousel(held, { kind: "due", at: 60_000 });
    expect(showing(still)).toBe("a");
    const released = alertCarousel(still, { kind: "release", at: 60_000 });
    expect(alertWait(released)).toBe(ALERT_SLIDE_MS - 1000);
    expect(showing(tick(released))).toBe("b");
  });

  test("等够 8 秒的时候停住：不收，离开后把剩下的数完", () => {
    const waiting = tick(run([alerts(0, "a")]));
    const held = alertCarousel(waiting, { kind: "hold", at: 5000 });
    const released = alertCarousel(held, { kind: "release", at: 30_000 });
    expect(showing(released)).toBe("a");
    expect(alertWait(released)).toBe(ALERT_AUTO_HIDE_MS - 5000);
    expect(showing(tick(released))).toBe("收起");
  });

  test("停在上面时新来一条：照样不换、不收，离开后才换过去", () => {
    const waiting = tick(run([alerts(0, "a")]));
    const t = run([{ kind: "hold", at: 4000 }, alerts(5000, "a", "b")], waiting);
    expect(showing(t)).toBe("a");
    expect(alertWait(t)).toBeUndefined();
    const released = alertCarousel(t, { kind: "release", at: 9000 });
    expect(alertWait(released)).toBe(0);
    expect(showing(tick(released))).toBe("b");
  });

  test("停在上面时点了关闭（框拿掉了，离开的事件不来）：下一条照样换、照样数", () => {
    const t = run([alerts(0, "a", "b"), { kind: "hold", at: 1000 }, alerts(2000), alerts(30_000, "c", "d")]);
    expect(t.held).toBe(false);
    expect(showing(t)).toBe("c");
    expect(alertWait(t)).toBe(ALERT_SLIDE_MS);
    expect(showing(tick(t))).toBe("d");
  });

  test("没停在上面时离开不算：还是在原来那一刻换", () => {
    const t = alertCarousel(run([alerts(0, "a", "b")]), { kind: "release", at: 1000 });
    expect(t.held).toBe(false);
    expect(t.since! + alertWait(t)!).toBe(ALERT_SLIDE_MS);
  });
});

test("收起只是不在顶上显示：待办里那一项和红点照旧", () => {
  const shown = replay([frame("inbox", 1, "inbox_item", { item: inboxItem("i-a", { notice: "reminder_due", pinned: true }) }), frame("inbox", 1, "notify", alert("a"))]);
  expect(shown.alerts).toHaveLength(1);
  const collapsed = replay([{ kind: "alert_seen", id: "a" }], shown);
  expect(collapsed.alerts).toEqual([]);
  expect(collapsed.inbox["i-a"]).toBeDefined();
  expect(inboxBadge(collapsed)).toEqual({ unread: 1, seenPending: 0 });
});

describe("框里的一条拿掉了（对应的事项处理了，480）：排着的直接拿掉，露着的马上换或收", () => {
  test("排着还没露的拿掉：直接拿掉，第几条 / 共几条跟着变；露着的照旧露、照旧数", () => {
    const t = alertCarousel(run([alerts(0, "a", "b", "c")]), alerts(1000, "a", "c"));
    expect(showing(t)).toBe("a");
    expect(alertWait(t)).toBe(ALERT_SLIDE_MS - 1000);
    expect(alertShown(t, [alert("a"), alert("c")])).toEqual({ alert: alert("a"), index: 0, total: 2 });
    expect(showing(tick(t))).toBe("c");
  });

  test("露着的拿掉了、停在上面：照样马上换下一条没露过的（还停着，不数）", () => {
    const held = run([alerts(0, "a", "b"), { kind: "hold", at: 1000 }]);
    const t = alertCarousel(held, alerts(2000, "b"));
    expect(showing(t)).toBe("b");
    expect(t.held).toBe(true);
    expect(alertWait(t)).toBeUndefined();
    expect(alertShown(t, [alert("b")])).toEqual({ alert: alert("b"), index: 0, total: 1 });
  });

  test("框里只剩它、它拿掉了：整个马上收起，不等计时，停在上面也收", () => {
    const held = run([alerts(0, "a"), { kind: "hold", at: 1000 }]);
    const t = alertCarousel(held, alerts(1500));
    expect(t).toEqual(ALERT_CAROUSEL_IDLE);
    expect(alertShown(t, [])).toBeUndefined();
    expect(alertWait(t)).toBeUndefined();
  });

  test("露着的拿掉了、剩下的都露过了：够 8 秒马上收起；不够接着露剩下的那条到够；停在上面时不收", () => {
    // c 从 7000 起露，8000 时总时长已经够了
    const t = tick(tick(run([alerts(0, "a", "b", "c")])));
    expect(showing(t)).toBe("c");
    expect(showing(alertCarousel(t, alerts(9000, "a", "b")))).toBe("收起");
    // 还不够 8 秒：接着露剩下的那条，露完这一段收起
    const early = alertCarousel(t, alerts(7500, "a", "b"));
    expect(showing(early)).toBe("a");
    expect(alertWait(early)).toBe(ALERT_SLIDE_MS);
    expect(showing(tick(early))).toBe("收起");
    // 停在上面：露着剩下的那条，离开后数完这一段再收
    const held = alertCarousel(alertCarousel(t, { kind: "hold", at: 8500 }), alerts(9000, "a", "b"));
    expect(showing(held)).toBe("a");
    expect(alertWait(held)).toBeUndefined();
    const released = alertCarousel(held, { kind: "release", at: 12_000 });
    expect(alertWait(released)).toBe(ALERT_SLIDE_MS);
    expect(showing(tick(released))).toBe("收起");
  });
});

/** 到点的提醒：待办里置顶一条（480 用） */
const due = (id: string, seq: number, overrides: Parameters<typeof inboxItem>[1] = {}) =>
  frame("inbox", seq, "inbox_item", { item: inboxItem(id, { notice: "reminder_due", pinned: true, ...overrides }) });
/** 推一条 notify（id、itemId 照守护进程的 n-<事项>、<事项>） */
const notify = (itemId: string, seq: number) => frame("inbox", seq, "notify", { id: `n-${itemId}`, title: `提醒 ${itemId}`, itemId });
/** 顶上两条：i-a、i-b 的提醒 */
const twoShown = () => replay([due("i-a", 1), notify("i-a", 1), due("i-b", 2), notify("i-b", 2)]);
const ids = (state: ReturnType<typeof replay>) => state.alerts.map((a) => a.id);

describe("对应的事项不再等你处理了，顶上那一条马上拿掉（480）", () => {
  test("点了知道了（推来的事项处理过了，哪台设备上点的都一样）：那一条拿掉，别的留着", () => {
    expect(ids(twoShown())).toEqual(["n-i-a", "n-i-b"]);
    const after = replay([due("i-a", 3, { version: 2, read: true, handled: "知道了", handledAt: "2026-10-07T09:01:00+08:00" })], twoShown());
    expect(ids(after)).toEqual(["n-i-b"]);
    // 待办里那一项照旧在（记成处理过）
    expect(after.inbox["i-a"]?.kind === "notice" && after.inbox["i-a"].handled).toBe("知道了");
  });

  test("删掉、归档了也拿掉；只是标了已读的留着", () => {
    expect(ids(replay([due("i-a", 3, { version: 2, deleted: true })], twoShown()))).toEqual(["n-i-b"]);
    expect(ids(replay([due("i-b", 3, { version: 2, archived: true, read: true })], twoShown()))).toEqual(["n-i-a"]);
    expect(ids(replay([due("i-a", 3, { version: 2, read: true })], twoShown()))).toEqual(["n-i-a", "n-i-b"]);
  });

  test("卡片事项：卡片不再是待处理就拿掉（在卡片上、聊天里、语音里、别的设备上处理的都一样推来卡片的新状态）", () => {
    const base = replay([
      frame("cards", 1, "card", { card: card("c-plan", 1) }),
      frame("inbox", 1, "inbox_item", { item: cardInboxItem("i-plan", "c-plan", { urgency: "blocking" }) }),
      notify("i-plan", 1),
      due("i-a", 2),
      notify("i-a", 2),
    ]);
    expect(ids(base)).toEqual(["n-i-plan", "n-i-a"]);
    // 自己刚点、守护进程还没确认：先不动
    expect(ids(replay([{ kind: "card_action", cardId: "c-plan", action: "approve", idempotencyKey: "k-1" }], base))).toEqual(["n-i-plan", "n-i-a"]);
    // 卡片的新版本到了：处理过了
    expect(ids(replay([frame("cards", 2, "card", { card: card("c-plan", 2, { status: "handled" }) })], base))).toEqual(["n-i-a"]);
    expect(ids(replay([frame("cards", 2, "card", { card: card("c-plan", 2, { status: "expired" }) })], base))).toEqual(["n-i-a"]);
    // 卡片别的变化（还待处理）：留着
    expect(ids(replay([frame("cards", 2, "card", { card: card("c-plan", 2, { text: "改了说明" }) })], base))).toEqual(["n-i-plan", "n-i-a"]);
  });

  test("对应的事项还没收到（或者卡片还没到）的留着；没有对应事项的（秘书新消息）不受影响", () => {
    const state = replay([
      notify("i-unknown", 0),
      frame("inbox", 1, "inbox_item", { item: cardInboxItem("i-q", "c-missing") }),
      notify("i-q", 1),
      { kind: "alert", alert: { id: "secretary:m-1", title: "秘书说了一句", secretary: { at: "m-1", through: 5 } } },
      due("i-a", 2),
      notify("i-a", 2),
      due("i-a", 3, { version: 2, handled: "知道了" }),
    ]);
    expect(ids(state)).toEqual(["n-i-unknown", "n-i-q", "secretary:m-1"]);
  });

  test("通知来晚了、对应的事项已经处理过了：不出", () => {
    const state = replay([due("i-a", 1, { handled: "知道了" }), notify("i-a", 1)]);
    expect(state.alerts).toEqual([]);
  });

  test("用户关了顶上的框（alert_seen）之后事项再处理：什么都不变", () => {
    const closed = replay([{ kind: "alert_seen", id: "n-i-a" }, { kind: "alert_seen", id: "n-i-b" }], twoShown());
    expect(closed.alerts).toEqual([]);
    const after = replay([due("i-a", 3, { version: 2, handled: "知道了" })], closed);
    expect(after.alerts).toBe(closed.alerts);
  });
});

// 远程接手那一页（488）的纯函数和发手势的节奏：
// - 画面上的一点换成这一帧画面上的比例：object-fit: contain 留的边（左右、上下）不算画面；按下在画面外不认，拖到外面贴着边；
// - 卡上的"去处理"：没结局、没过点才有；
// - 发手势：按下、抬起、敲字、按键马上发，拖的途中攒一会儿一起发；每一下带自己的时间；换了一帧先把攒着的发掉。
import { describe, expect, test } from "vitest";
import { createRelayGestures } from "../../src/app/relay-gestures.ts";
import { type PhoneRelayCardPayload, type PhoneRelayInput, phoneRelayOpen, relayDrawnRect, relayPointOf } from "../../src/state/index.ts";

describe("画面上的一点 → 这一帧画面上的比例", () => {
  test("手机竖着（框比画面高）：上下留边；整页（框比画面宽）：左右留边", () => {
    // 360×120 的那一块画在 358×500 的框里：缩到 358 宽、119.33 高，上下各留 190.33
    const box = { left: 16, top: 100, width: 358, height: 500 };
    const drawn = relayDrawnRect(box, { width: 360, height: 120 })!;
    expect(drawn.left).toBe(16);
    expect(drawn.width).toBe(358);
    expect(drawn.height).toBeCloseTo(119.333, 2);
    expect(drawn.top).toBeCloseTo(290.333, 2);
    const mid = 100 + 250;
    expect(relayPointOf(box, { width: 360, height: 120 }, 16 + 358 * 0.25, mid, false)).toEqual({ x: 0.25, y: 0.5 });
    // 点在留的边上：按下不认，拖的途中贴到边上
    expect(relayPointOf(box, { width: 360, height: 120 }, 100, 120, false)).toBeUndefined();
    expect(relayPointOf(box, { width: 360, height: 120 }, 100, 120, true)).toEqual({ x: 0.2346, y: 0 });
    // 720×960 的整页画在 900×500 的框里：缩到 375 宽，左右各留 262.5
    const wide = { left: 0, top: 0, width: 900, height: 500 };
    const page = relayDrawnRect(wide, { width: 720, height: 960 })!;
    expect([page.left, page.top, page.width, page.height].map((n) => Math.round(n * 1000) / 1000 + 0)).toEqual([262.5, 0, 375, 500]);
    expect(relayPointOf(wide, { width: 720, height: 960 }, 262.5 + 375 * 0.5, 125, false)).toEqual({ x: 0.5, y: 0.25 });
    expect(relayPointOf(wide, { width: 720, height: 960 }, 100, 125, false)).toBeUndefined();
    expect(relayPointOf(wide, { width: 720, height: 960 }, 1000, 600, true)).toEqual({ x: 1, y: 1 });
  });

  test("框、画面没有大小：不认", () => {
    expect(relayPointOf({ left: 0, top: 0, width: 0, height: 0 }, { width: 10, height: 10 }, 0, 0, true)).toBeUndefined();
    expect(relayPointOf({ left: 0, top: 0, width: 100, height: 100 }, { width: 0, height: 0 }, 0, 0, true)).toBeUndefined();
  });
});

describe("卡上的去处理", () => {
  const card: PhoneRelayCardPayload = { relayId: "r-1", agentName: "小助手", site: "a.example.com", ask: "拖动滑块", focus: true, expiresAt: "2026-11-28T10:10:00.000+08:00" };
  test("没结局、没过点才有", () => {
    const before = Date.parse("2026-11-28T10:05:00+08:00");
    expect(phoneRelayOpen(card, before)).toBe(true);
    expect(phoneRelayOpen(card, Date.parse("2026-11-28T10:11:00+08:00"))).toBe(false);
    expect(phoneRelayOpen({ ...card, outcome: "done" }, before)).toBe(false);
  });
});

describe("发手势", () => {
  function harness() {
    let clock = 1000;
    const sent: Array<{ frame: number; events: PhoneRelayInput[] }> = [];
    const timers: Array<{ fn: () => void; cancelled: boolean }> = [];
    const gestures = createRelayGestures({
      send: (frame, events) => void sent.push({ frame, events }),
      now: () => clock,
      schedule: (fn) => {
        const timer = { fn, cancelled: false };
        timers.push(timer);
        return () => void (timer.cancelled = true);
      },
    });
    const fire = () => {
      for (const timer of timers.splice(0)) if (!timer.cancelled) timer.fn();
    };
    return { gestures, sent, fire, tick: (ms: number) => void (clock += ms) };
  }

  test("按下马上发；拖的途中攒着、到点一起发；抬起连同攒着的马上发；每一下带自己的时间", () => {
    const h = harness();
    h.gestures.pointer("down", { x: 0.1, y: 0.5 }, 7, 1000);
    expect(h.sent).toEqual([{ frame: 7, events: [{ kind: "down", x: 0.1, y: 0.5, t: 1000 }] }]);
    h.gestures.pointer("move", { x: 0.2, y: 0.5 }, 7, 1016.4);
    h.gestures.pointer("move", { x: 0.3, y: 0.5 }, 7, 1032.8);
    expect(h.sent).toHaveLength(1);
    h.fire();
    expect(h.sent[1]).toEqual({
      frame: 7,
      events: [
        { kind: "move", x: 0.2, y: 0.5, t: 1016.4 },
        { kind: "move", x: 0.3, y: 0.5, t: 1032.8 },
      ],
    });
    h.gestures.pointer("move", { x: 0.4, y: 0.5 }, 7, 1049);
    h.gestures.pointer("up", { x: 0.4, y: 0.5 }, 7, 1065);
    expect(h.sent[2]?.events.map((e) => e.kind)).toEqual(["move", "up"]);
    // 攒着的已经发了：到点的那个定时器不再多发一次
    h.fire();
    expect(h.sent).toHaveLength(3);
  });

  test("敲字、退格、回车马上发（用现在的时间）；空的字不发；换了一帧先把攒着的发掉", () => {
    const h = harness();
    h.gestures.text("", 3);
    expect(h.sent).toEqual([]);
    h.gestures.text("123456", 3);
    h.tick(50);
    h.gestures.key("Backspace", 3);
    h.gestures.key("Enter", 3);
    expect(h.sent.map((s) => s.events)).toEqual([[{ kind: "text", text: "123456", t: 1000 }], [{ kind: "key", key: "Backspace", t: 1050 }], [{ kind: "key", key: "Enter", t: 1050 }]]);
    h.gestures.pointer("move", { x: 0.5, y: 0.5 }, 3, 1060);
    h.gestures.pointer("move", { x: 0.6, y: 0.5 }, 4, 1070);
    expect(h.sent.at(-1)).toEqual({ frame: 3, events: [{ kind: "move", x: 0.5, y: 0.5, t: 1060 }] });
  });
});

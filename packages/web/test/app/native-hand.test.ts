// 智感握姿在网页这一侧的原生那一半（486）：新版鸿蒙 App 的原生桥上有 holdingHand、holdingHandFollow 时 NativeApp.hand 是它的包装——
// 开场取一次样子，App 推过来（window.__ergoHand）的跟着换，拨开关交给 App、用它回的样子；只有支持、开着、左手握时按钮在左下角。
// 安卓 App、旧版鸿蒙 App 没有这两个方法：没有 hand（按钮在右下角、设置里没有开关）。原生桥换成假的。设置里那一行在 test/pages/hand-setting.test.ts。
import { describe, expect, test } from "vitest";
import { detectNativeApp } from "../../src/app/native-app.ts";
import { fabSideOf, type HoldingHandScope, NATIVE_HAND_METHODS, NATIVE_HAND_PUSH, parseHoldingHand, wrapNativeHand } from "../../src/app/native-hand.ts";

const json = (supported: boolean, enabled: boolean, hand: string) => JSON.stringify({ supported, enabled, hand });

/** 假的原生桥：样子记在 state 里，拨开关改 enabled（开着时报 hand，关着报 none），记下交过去的参数 */
function fakeBridge(start = { supported: true, enabled: true, hand: "left" }) {
  const state = { ...start };
  const follows: unknown[] = [];
  const bridge = {
    holdingHand: () => json(state.supported, state.enabled, state.enabled ? state.hand : "none"),
    holdingHandFollow: (on: unknown) => {
      follows.push(on);
      if (state.supported) state.enabled = on === true;
      return json(state.supported, state.enabled, state.enabled ? state.hand : "none");
    },
  };
  return { bridge, state, follows };
}

describe("App 报的样子", () => {
  test("认得的样子；不认得的手当 none；缺了、类型不对、不是 JSON、空串都是 undefined", () => {
    expect(parseHoldingHand(json(true, true, "left"))).toEqual({ supported: true, enabled: true, hand: "left" });
    expect(parseHoldingHand(json(false, true, "none"))).toEqual({ supported: false, enabled: true, hand: "none" });
    expect(parseHoldingHand(json(true, false, "both"))).toEqual({ supported: true, enabled: false, hand: "none" });
    expect(parseHoldingHand(JSON.stringify({ supported: true, hand: "left" }))).toBeUndefined();
    expect(parseHoldingHand(JSON.stringify({ supported: "yes", enabled: true, hand: "left" }))).toBeUndefined();
    expect(parseHoldingHand("{")).toBeUndefined();
    expect(parseHoldingHand("null")).toBeUndefined();
    expect(parseHoldingHand("")).toBeUndefined();
    expect(parseHoldingHand(undefined)).toBeUndefined();
  });

  test("按钮在哪一边：只有支持、开着、左手握是左下角；右手握、没握着、关着、不支持、不知道都是右下角", () => {
    expect(fabSideOf({ supported: true, enabled: true, hand: "left" })).toBe("left");
    expect(fabSideOf({ supported: true, enabled: true, hand: "right" })).toBe("right");
    expect(fabSideOf({ supported: true, enabled: true, hand: "none" })).toBe("right");
    expect(fabSideOf({ supported: true, enabled: false, hand: "left" })).toBe("right");
    expect(fabSideOf({ supported: false, enabled: true, hand: "left" })).toBe("right");
    expect(fabSideOf(undefined)).toBe("right");
  });
});

describe("原生桥上的 holdingHand、holdingHandFollow", () => {
  test("开场取一次；App 推过来的跟着换（一样的、不对的不通知）；登记的是 window.__ergoHand", () => {
    const { bridge } = fakeBridge();
    const scope: HoldingHandScope = {};
    const hand = wrapNativeHand(bridge, scope)!;
    expect(NATIVE_HAND_METHODS).toEqual(["holdingHand", "holdingHandFollow"]);
    expect(NATIVE_HAND_PUSH).toBe("__ergoHand");
    expect(hand.snapshot()).toEqual({ supported: true, enabled: true, hand: "left" });
    let told = 0;
    const off = hand.subscribe(() => told++);
    scope.__ergoHand!(json(true, true, "right"));
    expect(hand.snapshot()).toEqual({ supported: true, enabled: true, hand: "right" });
    expect(told).toBe(1);
    scope.__ergoHand!(json(true, true, "right"));
    scope.__ergoHand!("{bad");
    expect(told).toBe(1);
    scope.__ergoHand!(json(false, true, "none"));
    expect(hand.snapshot()?.supported).toBe(false);
    expect(told).toBe(2);
    off();
    scope.__ergoHand!(json(true, true, "left"));
    expect(told).toBe(2);
  });

  test("拨开关：交给 App 的是布尔，用它回的样子（关掉之后是 none）；App 拒绝了这个页面（回空串）不变", () => {
    const { bridge, follows } = fakeBridge();
    const hand = wrapNativeHand(bridge, {})!;
    let told = 0;
    hand.subscribe(() => told++);
    hand.setEnabled(false);
    expect(follows).toEqual([false]);
    expect(hand.snapshot()).toEqual({ supported: true, enabled: false, hand: "none" });
    expect(fabSideOf(hand.snapshot())).toBe("right");
    hand.setEnabled(true);
    expect(hand.snapshot()).toEqual({ supported: true, enabled: true, hand: "left" });
    expect(told).toBe(2);
    const refused = wrapNativeHand({ holdingHand: () => json(true, true, "left"), holdingHandFollow: () => "" }, {})!;
    refused.setEnabled(false);
    expect(refused.snapshot()).toEqual({ supported: true, enabled: true, hand: "left" });
  });

  test("App 回的不对、出错：样子是 undefined（不显示开关，按钮在右下角）；推过来对的再换上", () => {
    const scope: HoldingHandScope = {};
    const hand = wrapNativeHand(
      {
        holdingHand: () => {
          throw new Error("boom");
        },
        holdingHandFollow: () => "",
      },
      scope,
    )!;
    expect(hand.snapshot()).toBeUndefined();
    scope.__ergoHand!(json(true, true, "left"));
    expect(hand.snapshot()?.hand).toBe("left");
  });

  test("认出新旧 App：两个方法都在才有 hand；旧版鸿蒙 App、安卓 App（没有这两个）、只有一个的都没有", () => {
    const base = { appVersion: () => "0.4.6" };
    const { bridge } = fakeBridge();
    const scope: { ergoNative: unknown } & HoldingHandScope = { ergoNative: { ...base, ...bridge } };
    expect(detectNativeApp(scope)?.hand?.snapshot()).toEqual({ supported: true, enabled: true, hand: "left" });
    expect(typeof scope.__ergoHand).toBe("function");
    expect(detectNativeApp({ ergoNative: base })?.hand).toBeUndefined();
    expect(detectNativeApp({ ergoNative: { ...base, holdingHand: bridge.holdingHand } })?.hand).toBeUndefined();
    expect(wrapNativeHand({}, {})).toBeUndefined();
  });
});

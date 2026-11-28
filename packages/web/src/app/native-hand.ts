// 智感握姿（486："浏览器和地图的那个二狗的圆形小图标在鸿蒙 App 上要支持智感握持改变位置"）在网页这一侧的原生那一半：
// 新版鸿蒙 App 的原生桥 ergoNative 上多两个方法（App 那边在 frontend/harmony/entry/src/main/ets/motion/）：
// - holdingHand()：现在的样子 {"supported", "enabled", "hand"}——这台手机支不支持、开关开没开、握手机的是哪只手
//   （left 左手握；right 右手握；none 双手握、没握着、不知道，或者开关关着、App 在后台）；
// - holdingHandFollow(on)：开关拨到开 / 关（存在 App 的偏好里，默认开），回拨完之后的样子。
// 样子变了（换手了、开关拨了、发现这台手机不支持）App 调网页登记的 window.__ergoHand(json) 推过来。
// 网页据此把地图右下角的二狗按钮（plugins/map/MapFab.tsx）、"浏览"里网页右下角常驻的按钮（随页面桥的 fab 交过去）
// 在左手握时摆到左下角，别的时候都在右下角（fabSideOf）。
// 安卓 App、旧版鸿蒙 App 没有这两个方法：NativeApp.hand 是 undefined，按钮照旧在右下角，设置里也没有这个开关。
// 这里不碰浏览器的全局变量，测试在 Node 里用假的原生桥跑。
import type { CornerSide } from "../page-bridge/rules.ts";
import { exposeToApp } from "./app-names.ts";

/** 原生桥上的两个方法名（鸿蒙 NativeBridge.ets 的 NATIVE_BRIDGE_METHODS 里也叫它们）；App 推过来时调的函数名 */
export const NATIVE_HAND_METHODS = ["holdingHand", "holdingHandFollow"] as const;
export const NATIVE_HAND_PUSH = "__ergoHand";

/** 握手机的是哪只手：left 左手、right 右手、none 双手握、没握着、不知道（开关关着、App 在后台时也是 none） */
export type HeldBy = "left" | "right" | "none";

/** App 报的样子 */
export interface HoldingHandState {
  /** 这台手机支不支持（不支持时开关灰着） */
  readonly supported: boolean;
  /** 开关开没开 */
  readonly enabled: boolean;
  readonly hand: HeldBy;
}

/** App 推过来时调的函数挂在页面的全局对象上 */
export interface HoldingHandScope {
  __ergoHand?: (json: string) => void;
}

/** 网页这一侧的握持手：现在的样子（App 回的不对是 undefined），变了通知，拨开关 */
export interface HoldingHand {
  snapshot(): HoldingHandState | undefined;
  subscribe(fn: () => void): () => void;
  setEnabled(on: boolean): void;
}

const HANDS: readonly HeldBy[] = ["left", "right", "none"];

/** App 回的、推过来的样子（JSON 字符串）；不对就是 undefined */
export function parseHoldingHand(json: unknown): HoldingHandState | undefined {
  if (typeof json !== "string" || json === "") return undefined;
  try {
    const v = JSON.parse(json) as Record<string, unknown> | null;
    if (typeof v !== "object" || v === null || typeof v.supported !== "boolean" || typeof v.enabled !== "boolean") return undefined;
    const hand = HANDS.includes(v.hand as HeldBy) ? (v.hand as HeldBy) : "none";
    return { supported: v.supported, enabled: v.enabled, hand };
  } catch {
    return undefined;
  }
}

/** 按钮摆在哪一边：只有支持、开关开着、左手握时是左下角，别的都是右下角（不在 App 里、旧版 App 也是右下角） */
export function fabSideOf(state: HoldingHandState | undefined): CornerSide {
  return state !== undefined && state.supported && state.enabled && state.hand === "left" ? "left" : "right";
}

/** 两个样子一样不一样（一样的推过来不通知） */
function same(a: HoldingHandState | undefined, b: HoldingHandState | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.supported === b.supported && a.enabled === b.enabled && a.hand === b.hand);
}

/**
 * 原生桥上两个方法都在（新版鸿蒙 App）就包一层：马上取一次，登记 window.__ergoHand 等 App 推；拨开关后用 App 回的样子。
 * 没有是 undefined
 */
export function wrapNativeHand(bridge: Record<string, unknown>, scope: HoldingHandScope): HoldingHand | undefined {
  const [stateMethod, followMethod] = NATIVE_HAND_METHODS;
  const read = bridge[stateMethod];
  const follow = bridge[followMethod];
  if (typeof read !== "function" || typeof follow !== "function") return undefined;
  const call = (fn: unknown, ...args: boolean[]): unknown => {
    try {
      return (fn as (...a: boolean[]) => unknown).apply(bridge, args);
    } catch {
      return undefined;
    }
  };
  let current = parseHoldingHand(call(read));
  const listeners = new Set<() => void>();
  const update = (next: HoldingHandState | undefined) => {
    if (next === undefined || same(next, current)) return;
    current = next;
    for (const fn of listeners) fn();
  };
  exposeToApp(scope, NATIVE_HAND_PUSH, (json: string) => update(parseHoldingHand(json)));
  return {
    snapshot: () => current,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setEnabled(on) {
      update(parseHoldingHand(call(follow, on)));
    },
  };
}

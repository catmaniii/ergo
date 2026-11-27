// 握手机的是哪只手（486，鸿蒙的智感握姿）接到这个页面上：在新版鸿蒙 App 里是 App 的原生桥（native-hand.ts）；
// 演示页里没有原生桥时是 ?demo-hand 扮的（prototype/demo-hand.ts，安装版这个分支摇掉：字面的 MODE 比较）；
// 别的地方（浏览器、电脑、安卓 App、旧版鸿蒙 App）没有：按钮照旧在右下角、设置里没有开关。
// 地图的二狗按钮（plugins/map/MapFab.tsx）用 useFabSide；"浏览"里网页上常驻的按钮由 plugins/browsing/page-browse.ts 订着，
// 变了随页面桥的 fab 交过去；设置里的开关（pages/more/NativeAppInfo.tsx）用 useHoldingHand。
import { useSyncExternalStore } from "react";
import type { CornerSide } from "../page-bridge/rules.ts";
import { demoHoldingHand } from "../prototype/demo-hand.ts";
import { fabSideOf, type HoldingHand, type HoldingHandScope, type HoldingHandState } from "./native-hand.ts";
import { pageNativeApp } from "./page-native.ts";

let picked: { hand: HoldingHand | undefined } | undefined;

/** 这个页面的握持手（只取一次）；没有是 undefined */
export function pageHoldingHand(): HoldingHand | undefined {
  if (typeof window === "undefined") return undefined;
  picked ??= { hand: pageNativeApp()?.hand ?? (import.meta.env.MODE === "demo" ? demoHoldingHand(window as HoldingHandScope) : undefined) };
  return picked.hand;
}

const none = { snapshot: (): HoldingHandState | undefined => undefined, subscribe: () => () => {} };

/** 现在的样子（没有、App 回的不对是 undefined），变了跟着变 */
export function useHoldingHand(): HoldingHandState | undefined {
  const hand = pageHoldingHand() ?? none;
  return useSyncExternalStore(hand.subscribe, hand.snapshot);
}

/** 常驻的二狗按钮要在哪一边：左手握手机时 left，别的时候 right */
export function useFabSide(): CornerSide {
  return fabSideOf(useHoldingHand());
}

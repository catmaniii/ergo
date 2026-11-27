// 演示页里扮鸿蒙 App 的智感握姿（486）：地址带 ?demo-hand=<样子> 时设置顶上有"按钮跟着握手机的手换边"那一行，
// 地图、"浏览"里的二狗按钮照它摆（不在 App 里，"浏览"页签没有网页，只有地图看得出来）：
// - left 左手握（按钮在左下角）、right 右手握、both 双手握、none 没握着（这三种都在右下角）；
// - unsupported 这台手机不支持（开关灰着，按钮在右下角）；
// - 再加 ?demo-hand-off 开关关着。
// 扮的是 App 的原生桥那两个方法（交给 app/native-hand.ts 包一层，和真的同一套），App 推的 window.__ergoHand(json) 也照样认；
// 设置里拨开关只改这一页里记着的（刷新回到地址给的样子）。不给 ?demo-hand 时演示页里没有这个（和浏览器、电脑上一样）。
// 只有 app/page-hand.ts 里 import.meta.env.MODE === "demo" 的分支、测试引它（安装版的产物里没有）。
import { type HeldBy, type HoldingHand, type HoldingHandScope, NATIVE_HAND_METHODS, wrapNativeHand } from "../app/native-hand.ts";

/** 地址里的演示参数；没有是 null（不引 fake-connection.ts：地图、浏览的模块在测试里也引到这里，那边要构建时才有的东西） */
function demoParam(name: string): string | null {
  return typeof location === "undefined" ? null : new URLSearchParams(location.search).get(name);
}

/** ?demo-hand 的值 → 握的是哪只手（双手、没握着都报 none，和 App 一样） */
const DEMO_HANDS: Readonly<Record<string, HeldBy>> = { left: "left", right: "right", both: "none", none: "none" };

/** 演示页的握持手；地址里没有 ?demo-hand 是 undefined */
export function demoHoldingHand(scope: HoldingHandScope): HoldingHand | undefined {
  const scene = demoParam("demo-hand");
  if (scene === null) return undefined;
  const supported = scene !== "unsupported";
  const held: HeldBy = DEMO_HANDS[scene] ?? "none";
  let enabled = demoParam("demo-hand-off") === null;
  // 开关关着时 App 报 none（退订了），和真的一样
  const state = () => JSON.stringify({ supported, enabled, hand: supported && enabled ? held : "none" });
  const [read, follow] = NATIVE_HAND_METHODS;
  const bridge: Record<string, unknown> = {
    [read]: state,
    [follow]: (on: boolean) => {
      if (supported) enabled = on;
      return state();
    },
  };
  return wrapNativeHand(bridge, scope);
}

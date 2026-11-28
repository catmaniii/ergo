// 远程接手的工具 ego_ask_user（488）：agent 用 ego 浏览器办事时遇到验证码、滑块、短信验证码、要用户自己登录的页面，
// 调它请用户在手机上亲手处理——不 handOff（交出去以后 ego 把空间停下，二狗也操作不了那一页），二狗在 agent 还掌着控制权时
// 把那一页的画面转到用户手机上、把用户的手势转回来，agent 这次调用一直挂着等（relays.ts）。
// 配给谁和联网工具里 ego 浏览器的口径一样：这个 agent 有 bash、这台电脑找得到 ego-browser（组合根的 sessionTools.web 一起配）。
// 在守卫的工具注册表里的登记是它自己带的（来源 host）：不落入任何类别、不联网（画面只经本机给用户自己的设备）、不是只读也不幂等
// （重做一次就是再请用户一次，被杀后不自动重做）。
// @i18n-ignore-file model：工具说明、参数说明、结果都是给模型看的
import { t, Type } from "@ergo/protocol";
import { defineHostTool, type HostTool } from "../agent-manager/host-tools.ts";
import { PHONE_RELAY_DEFAULT_MINUTES, PHONE_RELAY_MAX_MINUTES, type PhoneRelayResult, type PhoneRelays } from "./relays.ts";

export const EGO_ASK_USER_TOOL = "ego_ask_user";

/** handOff 的老办法（不成时都这样接着） */
const HAND_OFF = "按老办法：在 bash 里跑 ego-browser，进同一个空间调 task.handOff()，告诉用户去电脑上的 ego 里弄，好了回你一句，再 takeOverTaskSpace 接着";

const Params = Type.Object({
  space: Type.Integer({ minimum: 1, description: "TaskSpace 的编号（ego-browser 脚本里打印的 taskSpaceId）" }),
  page: Type.String({ minLength: 1, maxLength: 32, description: "要用户处理的那一页的标签（p1 这类，脚本里打印的 page.label）" }),
  ask: Type.String({ minLength: 1, maxLength: 200, description: "一句话告诉用户要做什么，用户在手机上看得到：比如「拖动滑块完成验证」「输入手机收到的短信验证码，再点登录」" }),
  element: Type.Optional(
    Type.String({ minLength: 1, maxLength: 300, description: "要放大的那一块（验证码的框、滑块所在的 iframe、验证码输入框）的 CSS 选择器；手机上默认放大到这一块，用户也能切到整页。snapshot 的 ref（@12）拿不到位置，写 CSS 选择器或者 box" }),
  ),
  box: Type.Optional(
    Type.Object(
      { x: Type.Number(), y: Type.Number(), width: Type.Number({ exclusiveMinimum: 0 }), height: Type.Number({ exclusiveMinimum: 0 }) },
      { description: "要放大的那一块在视口里的位置（CSS 像素，比如 getBoundingClientRect 的 left、top、width、height）；给了就不看 element" },
    ),
  ),
  minutes: Type.Optional(Type.Integer({ minimum: 1, maximum: PHONE_RELAY_MAX_MINUTES, description: `最多等用户几分钟，默认 ${PHONE_RELAY_DEFAULT_MINUTES}` })),
});

const DESCRIPTION = [
  "请用户在手机上亲手处理 ego 浏览器里的一页：验证码、滑块、短信验证码、要用户自己登录（你没有密码）的页面，或者别的只能由用户动手的一步。",
  "二狗把这一页的实时画面发到用户手机上的二狗 App（默认放大到 element 那一块），用户在画面上点、拖、输字，二狗把手势原样转到电脑上 ego 里的这一页；用户点「好了」「弄不了」、到点（默认 10 分钟）或者这一轮被取消时才返回。",
  "先用它，不行再 handOff：调之前别 task.handOff()（交出去以后二狗也操作不了这一页）、别 finish()；先跑完手头的 ego-browser 脚本（打印出 taskSpaceId 和页面标签），等的时候别再跑 ego-browser 操作这个空间。",
  "返回「处理好了」就在同一个空间、同一页接着做（先截图或 snapshot 看看现在的样子）；返回别的照结果里说的做。不猜密码、不绕过验证，验证码只由用户亲手过。",
].join("");

/** 交给 agent 的结果 */
export function egoAskUserText(result: PhoneRelayResult, space: number, page: string): string {
  switch (result.outcome) {
    case "done":
      return `用户在手机上处理好了。这一页还在 TaskSpace ${space} 的 ${page}，控制权还在你这里：在同一个空间、同一页接着做（先截图或 snapshot 看看现在的样子）。`;
    case "cannot":
      return `用户说在手机上弄不了。${HAND_OFF}。`;
    case "timeout":
      return `等了 ${result.minutes} 分钟用户没在手机上处理。${HAND_OFF}；或者先问用户一句现在方不方便。`;
    case "cancelled":
      return "这一轮被取消了，远程接手已经结束，没动这一页。";
    case "user":
      return `用户在电脑上的 ego 里接手了这一页（ego 已经把这个空间停下）。别自己拿回控制权：等用户回你一句，再 takeOverTaskSpace(${space}) 接着。`;
    case "failed":
      return `没能把这一页转到用户手机上${result.detail ? `（${result.detail}）` : ""}。${HAND_OFF}。`;
  }
}

/** CSS 选择器去掉 ego 的 loc=css: 前缀；ref（@12、ref=12）拿不到位置，回 undefined */
export function cssSelectorOf(element: string): string | undefined {
  const trimmed = element.trim();
  if (/^(@|ref=)/.test(trimmed)) return undefined;
  return trimmed.replace(/^loc=css:/, "").replace(/^css=/, "").trim() || undefined;
}

export function egoAskUserTool(relays: Pick<PhoneRelays, "ask">): HostTool {
  return defineHostTool({
    name: EGO_ASK_USER_TOOL,
    title: t("phoneRelay.tool"),
    description: DESCRIPTION,
    parameters: Params,
    readOnlyOrIdempotent: false,
    // 最多等 30 分钟，再加上起中转进程、收尾的时间
    timeoutMs: (PHONE_RELAY_MAX_MINUTES + 2) * 60_000,
    async run(args, call) {
      const element = args.element === undefined ? undefined : cssSelectorOf(args.element);
      if (args.element !== undefined && element === undefined && args.box === undefined) {
        return { text: "element 写的是 snapshot 的 ref，拿不到它在页面上的位置：改写成 CSS 选择器，或者给 box（getBoundingClientRect 的位置），也可以都不给（用户看整页）。", isError: true };
      }
      const result = await relays.ask(
        {
          agentId: call.agentId ?? "unknown",
          space: args.space,
          page: args.page,
          ask: args.ask,
          ...(args.box ? { box: args.box } : element ? { element } : {}),
          minutes: args.minutes ?? PHONE_RELAY_DEFAULT_MINUTES,
        },
        { signal: call.signal, postCards: call.postCards },
      );
      return { text: egoAskUserText(result, args.space, args.page), ...(result.outcome === "done" ? {} : { isError: result.outcome === "failed" }) };
    },
  });
}

// 远程接手（488）在协议里的那一半：agent 在 ego 浏览器里遇到验证码、滑块、短信验证码、要用户自己登录的页面时，不交给电脑前的
// 用户，而是请用户在手机上（二狗 App 里的二狗网页，电脑浏览器也行）看着那一页的实时画面亲手点、拖、输字，守护进程把手势转到
// 电脑上 ego 里的那一页，agent 那次工具调用一直挂着等。
// - 网页打开那一页（#/relay/<编号>）时发 phone_relay_watch（看哪一块：要处理的那块 focus，或者整页 page）：这条连接成了唯一在看、
//   在点的那一处，前一处收到 elsewhere；回这次接手的样子（PhoneRelayInfo）；
// - 守护进程只往在看的那条连接推临时事件 phone_relay（PhoneRelayEvent，不广播、不落盘）：画面一帧（JPEG 的 base64）、
//   "已在另一台设备上处理"、结束了（结局）；
// - 手势 phone_relay_input：点、拖（down / move / up，坐标是这一帧画面上的比例 0–1，守护进程按这一帧截的那块换算成页面的坐标）、
//   敲字（text）、退格和回车（key）；t 是网页这边的时间（毫秒），守护进程按它算间隔、原样的节奏重放；
// - 「好了，接着做」「弄不了」：phone_relay_finish；离开这一页：phone_relay_leave（不再截图）。
// 这几种都不带幂等键（只对"现在在看的那一处"有效，重发没有意义）。画面、敲的字只经这条连接走，不存盘、不写事件、不进日志。
// 对话里的那张卡是 phone_relay（PhoneRelayCardPayload）：谁、哪个网站、要你做什么，结束后写明结局。
import { type Static, Type } from "typebox";

/** 看哪一块：要处理的那一块（agent 给了元素时才有）、整页 */
export const PHONE_RELAY_VIEWS = ["focus", "page"] as const;
export type PhoneRelayView = (typeof PHONE_RELAY_VIEWS)[number];

/**
 * 远程接手的结局：用户点了"好了"（done）、"弄不了"（cannot）、等到点了（timeout）、agent 那一轮被取消（cancelled）、
 * 用户在电脑上的 ego 里接手了（user：ego 把这个空间停下了）、接不上那一页（failed：中转起不来、进不了空间、画面一直截不到）
 */
export const PHONE_RELAY_OUTCOMES = ["done", "cannot", "timeout", "cancelled", "user", "failed"] as const;
export type PhoneRelayOutcome = (typeof PHONE_RELAY_OUTCOMES)[number];

/** 能转的按键：退格、回车 */
export const PHONE_RELAY_KEYS = ["Backspace", "Enter"] as const;
export type PhoneRelayKey = (typeof PHONE_RELAY_KEYS)[number];

/** 一次 phone_relay_input 最多几个手势 */
export const PHONE_RELAY_INPUT_MAX = 200;
/** 一次敲的字最多多长 */
export const PHONE_RELAY_TEXT_MAX = 500;
/** 远程接手的编号最长多少 */
const ID_MAX = 64;

const RelayId = Type.String({ minLength: 1, maxLength: ID_MAX });
const Ratio = Type.Number({ minimum: 0, maximum: 1 });
const At = Type.Number({ minimum: 0 });

/** 点、拖的一步：按下、移动、抬起；x、y 是这一帧画面上的比例 */
export const PhoneRelayPointer = Type.Object({ kind: Type.Union([Type.Literal("down"), Type.Literal("move"), Type.Literal("up")]), x: Ratio, y: Ratio, t: At });
/** 敲的一段字（Input.insertText） */
export const PhoneRelayText = Type.Object({ kind: Type.Literal("text"), text: Type.String({ minLength: 1, maxLength: PHONE_RELAY_TEXT_MAX }), t: At });
/** 退格、回车 */
export const PhoneRelayKeyPress = Type.Object({ kind: Type.Literal("key"), key: Type.Enum(PHONE_RELAY_KEYS), t: At });
export const PhoneRelayInput = Type.Union([PhoneRelayPointer, PhoneRelayText, PhoneRelayKeyPress]);
export type PhoneRelayInput = Static<typeof PhoneRelayInput>;

const View = Type.Enum(PHONE_RELAY_VIEWS);

/** phone_relay_watch：这条连接开始看这次接手（看哪一块） */
export const PhoneRelayWatchParams = Type.Object({ relayId: RelayId, view: View });
export type PhoneRelayWatchParams = Static<typeof PhoneRelayWatchParams>;

/** phone_relay_input：几个手势，frame 是用户点的时候看着的那一帧（坐标按它截的那块换算） */
export const PhoneRelayInputParams = Type.Object({ relayId: RelayId, frame: Type.Integer({ minimum: 0 }), events: Type.Array(PhoneRelayInput, { minItems: 1, maxItems: PHONE_RELAY_INPUT_MAX }) });
export type PhoneRelayInputParams = Static<typeof PhoneRelayInputParams>;

/** phone_relay_finish：「好了，接着做」（done）或「弄不了」（cannot） */
export const PhoneRelayFinishParams = Type.Object({ relayId: RelayId, outcome: Type.Union([Type.Literal("done"), Type.Literal("cannot")]) });
export type PhoneRelayFinishParams = Static<typeof PhoneRelayFinishParams>;

/** phone_relay_leave：这条连接不看了（离开那一页、切到后台） */
export const PhoneRelayLeaveParams = Type.Object({ relayId: RelayId });
export type PhoneRelayLeaveParams = Static<typeof PhoneRelayLeaveParams>;

/** phone_relay_watch 回的：谁、在哪个网站、要你做什么、有没有要处理的那一块、到什么时候，现在还开着还是结束了（结局） */
export interface PhoneRelayInfo {
  readonly relayId: string;
  readonly agentName: string;
  readonly site: string;
  readonly ask: string;
  readonly focus: boolean;
  readonly expiresAt: string;
  readonly state: "open" | "ended";
  readonly outcome?: PhoneRelayOutcome;
}

/** 临时事件 phone_relay 的负载：只推给正在看的那条连接 */
export type PhoneRelayEvent =
  /** 画面的一帧：seq 递增（手势带着它），data 是 JPEG 的 base64 */
  | { readonly kind: "frame"; readonly relayId: string; readonly seq: number; readonly view: PhoneRelayView; readonly data: string }
  /** 别的设备打开了这一页：这里不再收画面、发的手势不认 */
  | { readonly kind: "elsewhere"; readonly relayId: string }
  /** 结束了 */
  | { readonly kind: "ended"; readonly relayId: string; readonly outcome: PhoneRelayOutcome };

/**
 * 远程接手卡（phone_relay）：谁（agent 的名字）、哪个网站、要你做什么、有没有要处理的那一块、到什么时候；结束后带结局。
 * 卡上"去处理"打开 #/relay/<relayId>
 */
export const PhoneRelayCardPayload = Type.Object({
  relayId: RelayId,
  agentName: Type.String({ maxLength: 200 }),
  site: Type.String({ maxLength: 300 }),
  ask: Type.String({ maxLength: 500 }),
  focus: Type.Boolean(),
  expiresAt: Type.String(),
  outcome: Type.Optional(Type.Enum(PHONE_RELAY_OUTCOMES)),
});
export type PhoneRelayCardPayload = Static<typeof PhoneRelayCardPayload>;

/** 远程接手那一页的地址 */
export function phoneRelayRoute(relayId: string): string {
  return `#/relay/${encodeURIComponent(relayId)}`;
}

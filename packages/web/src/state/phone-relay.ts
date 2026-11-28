// 远程接手那一页（488，pages/PhoneRelayPage.tsx）的纯函数：
// - 画面上的一点换成这一帧画面上的比例（0–1）：画面按 object-fit: contain 画在框里（按比例缩到放得下、居中，两边或上下留空），
//   留空的那几条不算画面；守护进程再按这一帧截的那块换算成页面的 CSS 坐标。拖到画面外面时贴着边走（不丢这一下），按下要在画面里；
// - 结局的说法、卡上"去处理"还能不能点。
import { type PhoneRelayCardPayload, type PhoneRelayOutcome, tTable } from "./protocol.ts";

/** 一块（页面上的 CSS 像素） */
export interface RelayRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** 一帧画面本来多大（像素） */
export interface RelaySize {
  readonly width: number;
  readonly height: number;
}

/** 画面实际画在框里的哪一块（object-fit: contain）；框、画面没有大小时是 undefined */
export function relayDrawnRect(box: RelayRect, natural: RelaySize): RelayRect | undefined {
  if (box.width <= 0 || box.height <= 0 || natural.width <= 0 || natural.height <= 0) return undefined;
  const scale = Math.min(box.width / natural.width, box.height / natural.height);
  const width = natural.width * scale;
  const height = natural.height * scale;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

/**
 * 页面上的一点（clientX、clientY）→ 这一帧画面上的比例。在画面外面：clamp 为真（拖的途中）贴到边上，否则（按下）是 undefined。
 * 保留四位小数（够分清 1/10000，手势帧不至于太长）
 */
export function relayPointOf(box: RelayRect, natural: RelaySize, clientX: number, clientY: number, clamp: boolean): { x: number; y: number } | undefined {
  const drawn = relayDrawnRect(box, natural);
  if (!drawn) return undefined;
  const fx = (clientX - drawn.left) / drawn.width;
  const fy = (clientY - drawn.top) / drawn.height;
  const inside = fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1;
  if (!inside && !clamp) return undefined;
  return { x: keep(fx), y: keep(fy) };
}

/** 夹到 0–1、留四位小数 */
function keep(n: number): number {
  return Math.round(Math.min(1, Math.max(0, n)) * 10_000) / 10_000;
}

/** 结局的说法（卡上、那一页上） */
export const PHONE_RELAY_OUTCOME_LABEL: Readonly<Record<PhoneRelayOutcome, string>> = tTable({
  done: "state.phoneRelay.outcome.done",
  cannot: "state.phoneRelay.outcome.cannot",
  timeout: "state.phoneRelay.outcome.timeout",
  cancelled: "state.phoneRelay.outcome.cancelled",
  user: "state.phoneRelay.outcome.user",
  failed: "state.phoneRelay.outcome.failed",
});

/** 卡上的"去处理"还能不能点：没结局、没过点 */
export function phoneRelayOpen(payload: PhoneRelayCardPayload, nowMs: number): boolean {
  return payload.outcome === undefined && Date.parse(payload.expiresAt) > nowMs;
}

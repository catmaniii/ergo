// 远程接手那一页（488）的手势怎么发：每一下记下这边的时间（毫秒，performance.now），守护进程按它算间隔、照原来的节奏重放，
// 所以这里只管别一下一帧地发、也别攒太久——
// - 按下、抬起、敲字、按键马上发（连同攒着的）；拖的途中攒最多 BATCH_MS 一起发；
// - 一批里的点都按同一帧画面换算（按下时看着的那一帧）：换了一帧的先把攒着的发掉；
// - 一批最多 PHONE_RELAY_INPUT_MAX 个。
// 不碰浏览器的全局变量（时间、定时器由调用方给），测试在 Node 里直接用。
import { PHONE_RELAY_INPUT_MAX, type PhoneRelayInput, type PhoneRelayKey } from "../state/index.ts";

/** 拖的途中最多攒多久（毫秒） */
export const RELAY_BATCH_MS = 40;

export interface RelayGestures {
  /**
   * 按下、移动、抬起（x、y 是这一帧画面上的比例），frame 是按下时看着的那一帧；at 是这一下发生的时间（指针事件的 timeStamp，
   * 和 performance.now 同一个起点；合并过来的几下各有各的），不给用现在
   */
  pointer(kind: "down" | "move" | "up", point: { x: number; y: number }, frame: number, at?: number): void;
  /** 敲的一段字 */
  text(text: string, frame: number): void;
  /** 退格、回车 */
  key(key: PhoneRelayKey, frame: number): void;
  /** 攒着的马上发 */
  flush(): void;
}

export function createRelayGestures(options: {
  send(frame: number, events: PhoneRelayInput[]): void;
  now(): number;
  schedule(fn: () => void, ms: number): () => void;
  batchMs?: number;
}): RelayGestures {
  let queue: PhoneRelayInput[] = [];
  let queueFrame = 0;
  let cancel: (() => void) | undefined;
  const flush = () => {
    cancel?.();
    cancel = undefined;
    if (queue.length === 0) return;
    const events = queue;
    queue = [];
    options.send(queueFrame, events);
  };
  const push = (event: PhoneRelayInput, frame: number, now: boolean) => {
    if (queue.length > 0 && frame !== queueFrame) flush();
    queueFrame = frame;
    queue.push(event);
    if (now || queue.length >= PHONE_RELAY_INPUT_MAX) return flush();
    cancel ??= options.schedule(flush, options.batchMs ?? RELAY_BATCH_MS);
  };
  const at = (when?: number) => Math.max(0, Math.round((when ?? options.now()) * 10) / 10);
  return {
    pointer(kind, point, frame, when) {
      push({ kind, x: point.x, y: point.y, t: at(when) }, frame, kind !== "move");
    },
    text(text, frame) {
      if (text !== "") push({ kind: "text", text, t: at() }, frame, true);
    },
    key(key, frame) {
      push({ kind: "key", key, t: at() }, frame, true);
    },
    flush,
  };
}

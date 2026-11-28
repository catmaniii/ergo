// 原型里的一次远程接手（488）：#/relay/r-demo-relay 打开就是它——助理在一个编的值机网站上遇到滑块验证，请你来一下。
// 假画面是浏览器里现画的（canvas 画一个滑块验证，转成 JPEG，和守护进程推来的一样是 base64）：看要处理的那块是只画滑块那一条，
// 看整页是一整页编的网页、滑块在中间；在画面上拖，滑块跟着走（演一遍"转过去了"）。没有浏览器（Node 里的测试）时不出画面。
// 发过来的手势记在 window.__ergoDemoRelayInputs（页面测试读它核对坐标换算）；「好了」「弄不了」过一会儿推"结束了"。
import { ASSISTANT_NAME_MARK, nowIso, type PhoneRelayEvent, type PhoneRelayFinishParams, type PhoneRelayInfo, type PhoneRelayInputParams, type PhoneRelayView } from "../state/index.ts";

export const FAKE_RELAY_ID = "r-demo-relay";
/** 这一次等到几点（打开原型之后九分钟）：页面、对话里那张卡都用它 */
export const FAKE_RELAY_EXPIRES = nowIso(new Date(Date.now() + 9 * 60_000));
/** 在哪个网站、要你做什么 */
export const FAKE_RELAY_SITE = "checkin.example-air.com";
export const FAKE_RELAY_ASK = "拖动滑块完成验证，再点「下一步」";

/** 假画面多大（像素）：要处理的那块、整页 */
const FOCUS = { width: 360, height: 120 };
const PAGE = { width: 720, height: 960 };
/** 整页里滑块那块在哪（像素） */
const SLIDER_IN_PAGE = { x: 180, y: 440, width: 360, height: 120 };
/** 滑块的轨道在那块里从哪到哪（比例） */
const TRACK = { from: 0.08, to: 0.92 };

/** 页面测试读的：发过来的手势 */
interface DemoRelayWindow {
  __ergoDemoRelayInputs?: Array<{ frame: number; view: PhoneRelayView; events: PhoneRelayInputParams["events"] }>;
}

export class FakePhoneRelay {
  private readonly listeners = new Set<(event: PhoneRelayEvent) => void>();
  private view: PhoneRelayView | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private seq = 0;
  /** 每一帧是哪一种 */
  private readonly views = new Map<number, PhoneRelayView>();
  /** 滑块拖到哪了（轨道上的比例） */
  private knob = 0;
  private outcome: PhoneRelayInfo["outcome"];

  info(): PhoneRelayInfo {
    return {
      relayId: FAKE_RELAY_ID,
      agentName: ASSISTANT_NAME_MARK,
      site: FAKE_RELAY_SITE,
      ask: FAKE_RELAY_ASK,
      focus: true,
      expiresAt: FAKE_RELAY_EXPIRES,
      state: this.outcome ? "ended" : "open",
      ...(this.outcome ? { outcome: this.outcome } : {}),
    };
  }

  watch(relayId: string, view: PhoneRelayView): Promise<PhoneRelayInfo> {
    if (relayId !== FAKE_RELAY_ID) return Promise.reject(new Error("这次远程接手已经结束了"));
    if (!this.outcome) {
      this.view = view;
      this.timer ??= setInterval(() => this.push(), 250);
      setTimeout(() => this.push(), 60);
    }
    return Promise.resolve(this.info());
  }

  input(params: PhoneRelayInputParams): void {
    const view = this.views.get(params.frame) ?? "focus";
    const w = window as DemoRelayWindow;
    (w.__ergoDemoRelayInputs ??= []).push({ frame: params.frame, view, events: params.events });
    for (const e of params.events) {
      if (e.kind !== "down" && e.kind !== "move" && e.kind !== "up") continue;
      // 画面上的比例 → 滑块那块里的比例
      const x = view === "focus" ? e.x : (e.x * PAGE.width - SLIDER_IN_PAGE.x) / SLIDER_IN_PAGE.width;
      this.knob = Math.min(1, Math.max(0, (x - TRACK.from) / (TRACK.to - TRACK.from)));
    }
    this.push();
  }

  finish(params: PhoneRelayFinishParams): Promise<void> {
    this.stop();
    this.outcome = params.outcome;
    setTimeout(() => this.emit({ kind: "ended", relayId: params.relayId, outcome: params.outcome }), 50);
    return Promise.resolve();
  }

  leave(): void {
    this.stop();
  }

  on(listener: (event: PhoneRelayEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.view = undefined;
  }

  private emit(event: PhoneRelayEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private push(): void {
    const view = this.view;
    if (!view) return;
    const data = drawFrame(view, this.knob);
    if (data === undefined) return;
    const seq = ++this.seq;
    this.views.set(seq, view);
    this.emit({ kind: "frame", relayId: FAKE_RELAY_ID, seq, view, data });
  }
}

/** 画一帧（JPEG 的 base64）；没有 canvas 时是 undefined */
function drawFrame(view: PhoneRelayView, knob: number): string | undefined {
  if (typeof document === "undefined") return undefined;
  const size = view === "focus" ? FOCUS : PAGE;
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const g = canvas.getContext("2d");
  if (!g) return undefined;
  // 这是"电脑上那一页"的样子（别人的网页），颜色是编的网页自己的，不跟二狗的风格走
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, size.width, size.height);
  if (view === "page") {
    // 一整页编的网页：顶上一条、几行字（灰条）、中间一个验证框
    g.fillStyle = "#1e3a8a";
    g.fillRect(0, 0, size.width, 84);
    g.fillStyle = "#e5e7eb";
    for (let i = 0; i < 6; i += 1) g.fillRect(64, 140 + i * 40, i % 2 === 0 ? 520 : 380, 16);
    g.fillStyle = "#f3f4f6";
    g.fillRect(SLIDER_IN_PAGE.x - 24, SLIDER_IN_PAGE.y - 60, SLIDER_IN_PAGE.width + 48, SLIDER_IN_PAGE.height + 84);
    g.save();
    g.translate(SLIDER_IN_PAGE.x, SLIDER_IN_PAGE.y);
    drawSlider(g, SLIDER_IN_PAGE.width, SLIDER_IN_PAGE.height, knob);
    g.restore();
    g.fillStyle = "#2563eb";
    g.fillRect(size.width / 2 - 90, 700, 180, 48);
  } else {
    drawSlider(g, size.width, size.height, knob);
  }
  return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
}

/** 滑块验证：轨道、拖过的那段、圆钮 */
function drawSlider(g: CanvasRenderingContext2D, width: number, height: number, knob: number): void {
  const left = width * TRACK.from;
  const right = width * TRACK.to;
  const mid = height / 2;
  const r = height * 0.22;
  g.fillStyle = "#e5e7eb";
  g.beginPath();
  g.roundRect(left - r, mid - r, right - left + 2 * r, 2 * r, r);
  g.fill();
  const x = left + (right - left) * knob;
  g.fillStyle = "#93c5fd";
  g.beginPath();
  g.roundRect(left - r, mid - r, x - left + 2 * r, 2 * r, r);
  g.fill();
  g.fillStyle = "#2563eb";
  g.beginPath();
  g.arc(x, mid, r, 0, Math.PI * 2);
  g.fill();
}

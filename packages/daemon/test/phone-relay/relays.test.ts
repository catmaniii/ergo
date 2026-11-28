// 远程接手（488）的守护进程一侧（phone-relay/relays.ts），中转进程用假的 ego-browser（fixtures/fake-ego-browser.mjs，本机 node 跑，
// 跑的是真的中转脚本；不碰真的 ego lite）：
// - 接手：起中转、ready 之后放卡、发通知（点了去那一页，通知里不显示内容时的那句）；有人看才截图，截的是要处理的那块（加了边）；
//   点、拖、敲字、退格、回车按顺序到假 ego，坐标按那一帧截的那块换算，间隔照网页那边的时间；「好了」工具回 done、中转退出、卡写结局；
// - 「弄不了」、到点、这一轮被取消、用户在电脑上接手了（假 ego 抛 control is with the user）：各自的结局，中转都退出；
// - 第二处打开：前一处收到 elsewhere，它的手势、「好了」不认；画面只推给后一处；
// - 进不了空间：当场回 failed（带 ego 的原话），不放卡、不发通知；脚本被截断：重新进同一个空间接着来；
// - 日志、事件里没有敲的字和画面。
import { Buffer } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import type { Card, NotifyEventPayload, PhoneRelayEvent, PhoneRelayInfo } from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import { RequestRejected } from "../../src/errors.ts";
import { createPhoneRelays, type PhoneRelayAsk, type PhoneRelayPeer, type PhoneRelayResult } from "../../src/phone-relay/index.ts";
import { controlFakeEgo, type FakeEgoControl, fakeEgoBrowserCommand, fakeEgoInputs, readFakeEgoLog } from "../helpers/fake-ego-browser.ts";
import { waitUntil } from "../helpers/process.ts";
import { makeTempDir } from "../helpers/temp-dir.ts";

/** 一处在看的（网页的一条连接） */
class FakePeer implements PhoneRelayPeer {
  readonly events: PhoneRelayEvent[] = [];
  backlog = 0;
  sendPhoneRelay(event: PhoneRelayEvent): void {
    this.events.push(event);
  }
  phoneRelayBacklog(): number {
    return this.backlog;
  }
  frames() {
    return this.events.filter((e): e is Extract<PhoneRelayEvent, { kind: "frame" }> => e.kind === "frame");
  }
}

const TYPED = "246810";

function setup(options: { control?: FakeEgoControl; minuteMs?: number } = {}) {
  const dir = makeTempDir("ergo-relay-");
  const log = path.join(dir, "fake-ego.jsonl");
  if (options.control) controlFakeEgo(log, options.control);
  const lines: string[] = [];
  const notices: NotifyEventPayload[] = [];
  const cards = new Map<string, Card>();
  const appended: unknown[] = [];
  let n = 0;
  const relays = createPhoneRelays({
    dir: path.join(dir, "scripts"),
    launcher: { prepare: async () => ({ command: fakeEgoBrowserCommand(log) }) },
    cards: {
      create: (input) => {
        const card = { id: `c-${++n}`, type: input.type, typeVersion: 1, version: 1, status: "pending", payload: input.payload, text: "", createdAt: "2026-11-28T10:00:00.000+08:00" } as Card;
        cards.set(card.id, card);
        return card;
      },
      get: (id) => cards.get(id),
      buildUpdate: (id, change) => {
        const before = cards.get(id)!;
        const card = { ...before, ...change, version: before.version + 1 } as Card;
        cards.set(id, card);
        return { card, event: { channel: "cards", type: "card", payload: { card } } };
      },
    },
    store: { append: (event) => void appended.push(event) as never },
    notify: (payload) => void notices.push(payload),
    agentName: () => "小助手",
    ...(options.minuteMs === undefined ? {} : { minuteMs: options.minuteMs }),
    log: (line) => void lines.push(line),
  });
  const posted: string[][] = [];
  const ask = (extra: Partial<PhoneRelayAsk> = {}, signal?: AbortSignal): Promise<PhoneRelayResult> =>
    relays.ask({ agentId: "secretary", space: 7, page: "p1", ask: "拖动滑块完成验证", element: "#captcha", minutes: 10, ...extra }, { signal, postCards: (ids) => void posted.push(ids) });
  /** 通知到了（ready 之后才发）：回这次接手的编号 */
  const opened = async (): Promise<string> => {
    await waitUntil(() => notices.length > 0, { timeoutMs: 20_000, describe: () => `等通知；假 ego 记的：${JSON.stringify(readFakeEgoLog(log).map((e) => e.op))}` });
    return decodeURIComponent(notices[0]!.route!.replace("#/relay/", ""));
  };
  const ended = () => readFakeEgoLog(log).some((e) => e.op === "end");
  return { dir, log, lines, notices, cards, appended, relays, posted, ask, opened, ended };
}

/** 等到在看的那一处收到一帧 */
async function firstFrame(peer: FakePeer) {
  await waitUntil(() => peer.frames().length > 0, { timeoutMs: 10_000, describe: () => "等第一帧画面" });
  return peer.frames()[0]!;
}

describe("远程接手：接手、看、点、好了", () => {
  it("ready 之后放卡、发通知；截要处理的那块；手势按顺序、按换算后的坐标、按原来的节奏到假 ego；好了 → done、中转退出、卡写结局；日志事件里没有敲的字和画面", async () => {
    const t = setup();
    const result = t.ask();
    const relayId = await t.opened();
    // 通知：谁、哪个网站，点了去那一页；通知里不显示内容时的那句
    expect(t.notices[0]).toMatchObject({ id: `relay-${relayId}`, title: "小助手 在 shop.example.com 要你来一下", body: "拖动滑块完成验证", route: `#/relay/${relayId}`, hiddenBody: "有个网页要你来一下" });
    // 卡：工具调用还没完就放进对话
    expect(t.posted).toEqual([["c-1"]]);
    expect(t.cards.get("c-1")?.payload).toMatchObject({ relayId, agentName: "小助手", site: "shop.example.com", ask: "拖动滑块完成验证", focus: true });
    // 没人看：不截图
    expect(readFakeEgoLog(t.log).filter((e) => e.op === "shot")).toEqual([]);

    const peer = new FakePeer();
    const info: PhoneRelayInfo = t.relays.watch(peer, { relayId, view: "focus" });
    expect(info).toMatchObject({ relayId, state: "open", focus: true, site: "shop.example.com", ask: "拖动滑块完成验证" });
    const frame = await firstFrame(peer);
    expect(Buffer.from(frame.data, "base64").toString()).toMatch(/^FAKE-FRAME-\d+$/);
    expect(frame.view).toBe("focus");
    // 截的是要处理的那块（#captcha 在 100,200 300×50，四边各加 16），放大两倍
    expect(readFakeEgoLog(t.log).find((e) => e.op === "shot")?.clip).toEqual({ x: 84, y: 184, width: 332, height: 82, scale: 2 });

    // 一次拖动（按下、两步移动、抬起）、敲字、退格、回车，网页那边每步隔 100 毫秒
    t.relays.input(peer, {
      relayId,
      frame: frame.seq,
      events: [
        { kind: "down", x: 0.5, y: 0.5, t: 1000 },
        { kind: "move", x: 0.75, y: 0.5, t: 1100 },
        { kind: "move", x: 1, y: 0.5, t: 1200 },
        { kind: "up", x: 1, y: 0.5, t: 1300 },
        { kind: "text", text: TYPED, t: 1400 },
        { kind: "key", key: "Backspace", t: 1500 },
        { kind: "key", key: "Enter", t: 1600 },
      ],
    });
    await waitUntil(() => fakeEgoInputs(t.log).length >= 10, { timeoutMs: 10_000, describe: () => `等手势到假 ego：${fakeEgoInputs(t.log).length}` });
    const inputs = fakeEgoInputs(t.log);
    expect(inputs.map((e) => [e.method, e.params?.type, e.params?.x, e.params?.y])).toEqual([
      ["Input.dispatchMouseEvent", "mouseMoved", 250, 225],
      ["Input.dispatchMouseEvent", "mousePressed", 250, 225],
      ["Input.dispatchMouseEvent", "mouseMoved", 333, 225],
      ["Input.dispatchMouseEvent", "mouseMoved", 416, 225],
      ["Input.dispatchMouseEvent", "mouseReleased", 416, 225],
      ["Input.insertText", undefined, undefined, undefined],
      ["Input.dispatchKeyEvent", "rawKeyDown", undefined, undefined],
      ["Input.dispatchKeyEvent", "keyUp", undefined, undefined],
      ["Input.dispatchKeyEvent", "keyDown", undefined, undefined],
      ["Input.dispatchKeyEvent", "keyUp", undefined, undefined],
    ]);
    expect(inputs[1]?.params).toMatchObject({ button: "left", buttons: 1, clickCount: 1 });
    expect(inputs[2]?.params).toMatchObject({ button: "left", buttons: 1 });
    expect(inputs[5]?.params).toEqual({ text: TYPED });
    expect(inputs[6]?.params).toMatchObject({ key: "Backspace", windowsVirtualKeyCode: 8 });
    expect(inputs[8]?.params).toMatchObject({ key: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    // 节奏：按下、两次移动、抬起、敲字、退格、回车各隔约 100 毫秒（不是攒成一批一下子发的）
    const at = (i: number) => inputs[i]!.at;
    for (const [a, b] of [
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [7, 8],
    ] as const) {
      const gap = at(b) - at(a);
      expect(gap, `第 ${a} 到第 ${b} 下隔了 ${gap} 毫秒`).toBeGreaterThan(60);
      expect(gap, `第 ${a} 到第 ${b} 下隔了 ${gap} 毫秒`).toBeLessThan(250);
    }

    t.relays.finish(peer, { relayId, outcome: "done" });
    await expect(result).resolves.toMatchObject({ outcome: "done", site: "shop.example.com" });
    expect(peer.events.at(-1)).toEqual({ kind: "ended", relayId, outcome: "done" });
    await waitUntil(t.ended, { describe: () => "等中转进程退出" });
    // 中转进程没调 finish、handOff（空间还是 agent 的）
    expect(readFakeEgoLog(t.log).filter((e) => e.op === "finish" || e.op === "handOff")).toEqual([]);
    // 卡写明结局；结束了再打开那一页看到结局
    expect(t.cards.get("c-1")).toMatchObject({ status: "handled", payload: { outcome: "done" } });
    expect(t.relays.watch(new FakePeer(), { relayId, view: "focus" })).toMatchObject({ state: "ended", outcome: "done" });
    // 脚本文件删了（口令跟着没了）
    expect(fs.readdirSync(path.join(t.dir, "scripts"))).toEqual([]);
    // 日志、事件里没有敲的字、没有画面
    const everything = JSON.stringify([t.lines, t.appended, t.notices]);
    expect(everything).not.toContain(TYPED);
    expect(everything).not.toContain(frame.data);
    expect(everything).not.toContain("FAKE-FRAME");
  }, 60_000);

  it("整页：截整个视口；点的坐标按整页换算", async () => {
    const t = setup();
    const result = t.ask({ element: undefined });
    const relayId = await t.opened();
    const peer = new FakePeer();
    // 没给要处理的那块：只有整页（要 focus 也给整页）
    expect(t.relays.watch(peer, { relayId, view: "focus" }).focus).toBe(false);
    const frame = await firstFrame(peer);
    expect(frame.view).toBe("page");
    expect(readFakeEgoLog(t.log).find((e) => e.op === "shot")?.clip).toEqual({ x: 0, y: 0, width: 1280, height: 800, scale: 1 });
    t.relays.input(peer, { relayId, frame: frame.seq, events: [{ kind: "down", x: 0.25, y: 0.5, t: 10 }, { kind: "up", x: 0.25, y: 0.5, t: 60 }] });
    await waitUntil(() => fakeEgoInputs(t.log).length >= 3);
    expect(fakeEgoInputs(t.log).map((e) => [e.params?.type, e.params?.x, e.params?.y])).toEqual([
      ["mouseMoved", 320, 400],
      ["mousePressed", 320, 400],
      ["mouseReleased", 320, 400],
    ]);
    t.relays.finish(peer, { relayId, outcome: "done" });
    await expect(result).resolves.toMatchObject({ outcome: "done" });
  }, 60_000);

  it("高分屏上整页按设备像素缩到不超过 1280 宽；点的坐标照旧按 CSS 像素换算", async () => {
    const t = setup({ control: { dpr: 2 } });
    const result = t.ask({ element: undefined });
    const relayId = await t.opened();
    const peer = new FakePeer();
    t.relays.watch(peer, { relayId, view: "page" });
    const frame = await firstFrame(peer);
    // 1280 CSS 像素 × 2 = 2560 设备像素：缩一半
    expect(readFakeEgoLog(t.log).find((e) => e.op === "shot")?.clip).toEqual({ x: 0, y: 0, width: 1280, height: 800, scale: 0.5 });
    t.relays.input(peer, { relayId, frame: frame.seq, events: [{ kind: "down", x: 0.25, y: 0.5, t: 10 }, { kind: "up", x: 0.25, y: 0.5, t: 60 }] });
    await waitUntil(() => fakeEgoInputs(t.log).length >= 3);
    expect(fakeEgoInputs(t.log).map((e) => [e.params?.type, e.params?.x, e.params?.y])).toEqual([
      ["mouseMoved", 320, 400],
      ["mousePressed", 320, 400],
      ["mouseReleased", 320, 400],
    ]);
    t.relays.finish(peer, { relayId, outcome: "done" });
    await expect(result).resolves.toMatchObject({ outcome: "done" });
  }, 60_000);

  it("跟不上手指（一下鼠标事件要 40 毫秒）：跳过过时的移动，按下、抬起、抬起前最后一下照发，不越拖越慢", async () => {
    const t = setup({ control: { inputMs: 40 } });
    const result = t.ask();
    const relayId = await t.opened();
    const peer = new FakePeer();
    t.relays.watch(peer, { relayId, view: "focus" });
    const frame = await firstFrame(peer);
    // 120Hz 的手机：1 秒里 120 下移动（每 8 毫秒一下），从左拖到右
    const events: { kind: "down" | "move" | "up"; x: number; y: number; t: number }[] = [{ kind: "down", x: 0, y: 0.5, t: 1000 }];
    for (let i = 1; i <= 120; i++) events.push({ kind: "move", x: i / 120, y: 0.5, t: 1000 + i * 8 });
    events.push({ kind: "up", x: 1, y: 0.5, t: 1000 + 121 * 8 });
    const sentAt = Date.now();
    t.relays.input(peer, { relayId, frame: frame.seq, events });
    await waitUntil(() => fakeEgoInputs(t.log).some((e) => e.params?.type === "mouseReleased"), { timeoutMs: 15_000, describe: () => `等抬起：${fakeEgoInputs(t.log).length}` });
    const inputs = fakeEgoInputs(t.log);
    const types = inputs.map((e) => e.params?.type);
    // 都发的话 122 下 × 40 毫秒要 5 秒；跳过过时的，抬起不会比手指晚太多（1 秒的拖动加余量）
    const releasedAt = inputs.at(-1)!.at;
    expect(releasedAt - sentAt, `抬起晚了 ${releasedAt - sentAt} 毫秒`).toBeLessThan(2500);
    expect(types.filter((x) => x === "mouseMoved").length).toBeLessThan(60);
    expect(types[0]).toBe("mouseMoved");
    expect(types[1]).toBe("mousePressed");
    expect(types.at(-1)).toBe("mouseReleased");
    // 抬起前最后一下移动到了最右边，抬起也在最右边（#captcha 在 100,200 300×50，加边以后 84..416）
    expect(inputs.at(-2)?.params).toMatchObject({ type: "mouseMoved", x: 416 });
    expect(inputs.at(-1)?.params).toMatchObject({ type: "mouseReleased", x: 416 });
    // 移动的位置一路往右，没有往回跳的
    const xs = inputs.filter((e) => e.params?.type === "mouseMoved").slice(1).map((e) => e.params!.x as number);
    expect(xs).toEqual(xs.toSorted((a, b) => a - b));
    t.relays.finish(peer, { relayId, outcome: "done" });
    await expect(result).resolves.toMatchObject({ outcome: "done" });
  }, 60_000);
});

describe("远程接手：别的结局", () => {
  it("「弄不了」：cannot，中转退出，卡作废写明", async () => {
    const t = setup();
    const result = t.ask();
    const relayId = await t.opened();
    const peer = new FakePeer();
    t.relays.watch(peer, { relayId, view: "focus" });
    t.relays.finish(peer, { relayId, outcome: "cannot" });
    await expect(result).resolves.toMatchObject({ outcome: "cannot" });
    await waitUntil(t.ended, { describe: () => "等中转进程退出" });
    expect(t.cards.get("c-1")).toMatchObject({ status: "expired", payload: { outcome: "cannot" } });
  }, 60_000);

  it("到点：timeout，中转退出", async () => {
    const t = setup({ minuteMs: 400 });
    const result = t.ask({ minutes: 1 });
    await t.opened();
    await expect(result).resolves.toMatchObject({ outcome: "timeout", minutes: 1 });
    await waitUntil(t.ended, { describe: () => "等中转进程退出" });
    expect(t.cards.get("c-1")).toMatchObject({ status: "expired", payload: { outcome: "timeout" } });
  }, 60_000);

  it("这一轮被取消：cancelled，中转退出；在看的那一处收到结束了", async () => {
    const t = setup();
    const abort = new AbortController();
    const result = t.ask({}, abort.signal);
    const relayId = await t.opened();
    const peer = new FakePeer();
    t.relays.watch(peer, { relayId, view: "focus" });
    abort.abort();
    await expect(result).resolves.toMatchObject({ outcome: "cancelled" });
    expect(peer.events.at(-1)).toEqual({ kind: "ended", relayId, outcome: "cancelled" });
    await waitUntil(t.ended, { describe: () => "等中转进程退出" });
  }, 60_000);

  it("用户在电脑上的 ego 里接手了（control is with the user）：user，中转自己退出（没人在看时也认得出）", async () => {
    const t = setup();
    const result = t.ask();
    await t.opened();
    controlFakeEgo(t.log, { user: true });
    await expect(result).resolves.toMatchObject({ outcome: "user" });
    await waitUntil(t.ended, { describe: () => "等中转进程退出" });
    expect(t.cards.get("c-1")).toMatchObject({ status: "expired", payload: { outcome: "user" } });
  }, 60_000);

  it("进不了空间：当场 failed（带 ego 的原话），不放卡、不发通知", async () => {
    const t = setup({ control: { noSpace: true } });
    const result = await t.ask();
    expect(result.outcome).toBe("failed");
    expect(result.detail).toContain("EGO_TASK_SPACE_NOT_FOUND");
    expect(t.posted).toEqual([]);
    expect(t.notices).toEqual([]);
  }, 60_000);

  it("起不来 ego-browser：failed，说清起不来", async () => {
    const dir = makeTempDir("ergo-relay-");
    const relays = createPhoneRelays({
      dir,
      launcher: { prepare: async () => ({ command: [path.join(dir, "no-such-ego-browser.exe")] }) },
      cards: { create: () => ({}) as Card, get: () => undefined, buildUpdate: () => ({}) as never },
      store: { append: () => ({}) as never },
      notify: () => {},
      agentName: () => "小助手",
      log: () => {},
    });
    const result = await relays.ask({ agentId: "secretary", space: 7, page: "p1", ask: "登录", minutes: 10 }, {});
    expect(result.outcome).toBe("failed");
    expect(result.detail).toMatch(/起不来 ego-browser|中转进程退出了/);
  }, 30_000);

  it("找不到 ego-browser：不起中转，直接 failed", async () => {
    const relays = createPhoneRelays({
      dir: makeTempDir("ergo-relay-"),
      launcher: { prepare: async () => ({ error: "这台电脑找不到 ego-browser" }) },
      cards: { create: () => ({}) as Card, get: () => undefined, buildUpdate: () => ({}) as never },
      store: { append: () => ({}) as never },
      notify: () => {},
      agentName: () => "小助手",
      log: () => {},
    });
    await expect(relays.ask({ agentId: "secretary", space: 7, page: "p1", ask: "登录", minutes: 10 }, {})).resolves.toEqual({ outcome: "failed", minutes: 10, detail: "这台电脑找不到 ego-browser" });
  });
});

describe("远程接手：同一时间只有一处", () => {
  it("第二处打开：前一处收到 elsewhere，它的手势和「好了」不认；画面只推给后一处", async () => {
    const t = setup();
    const result = t.ask();
    const relayId = await t.opened();
    const first = new FakePeer();
    const second = new FakePeer();
    t.relays.watch(first, { relayId, view: "focus" });
    await firstFrame(first);
    t.relays.watch(second, { relayId, view: "page" });
    expect(first.events.at(-1)).toEqual({ kind: "elsewhere", relayId });
    const before = first.frames().length;
    const frame = await waitUntil(() => second.frames().some((f) => f.view === "page")).then(() => second.frames().find((f) => f.view === "page")!);
    expect(() => t.relays.input(first, { relayId, frame: frame.seq, events: [{ kind: "text", text: "x", t: 1 }] })).toThrow(RequestRejected);
    expect(() => t.relays.finish(first, { relayId, outcome: "done" })).toThrow("已在另一台设备上处理");
    // 前一处不再收画面
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(first.frames().length).toBe(before);
    t.relays.finish(second, { relayId, outcome: "done" });
    await expect(result).resolves.toMatchObject({ outcome: "done" });
  }, 60_000);

  it("这条连接写不出去时这一帧不推（截图跟着慢下来），写得出去了接着推", async () => {
    const t = setup();
    const result = t.ask();
    const relayId = await t.opened();
    const peer = new FakePeer();
    peer.backlog = 10 * 1024 * 1024;
    t.relays.watch(peer, { relayId, view: "focus" });
    await waitUntil(() => readFakeEgoLog(t.log).filter((e) => e.op === "shot").length >= 3);
    expect(peer.frames()).toEqual([]);
    peer.backlog = 0;
    await firstFrame(peer);
    // 离开了：不再截图
    t.relays.leave(peer, { relayId });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const shots = readFakeEgoLog(t.log).filter((e) => e.op === "shot").length;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(readFakeEgoLog(t.log).filter((e) => e.op === "shot").length).toBe(shots);
    t.relays.watch(peer, { relayId, view: "focus" });
    t.relays.finish(peer, { relayId, outcome: "done" });
    await expect(result).resolves.toMatchObject({ outcome: "done" });
  }, 60_000);

  it("脚本被截断（第一段跑了一会儿自己退了）：重新进同一个空间接着来，在看的照样收画面", async () => {
    const t = setup({ control: { truncate: { ms: 1500, times: 1 } } });
    const result = t.ask();
    const relayId = await t.opened();
    const peer = new FakePeer();
    t.relays.watch(peer, { relayId, view: "focus" });
    await waitUntil(() => readFakeEgoLog(t.log).filter((e) => e.op === "taskSpace").length >= 2, { timeoutMs: 15_000, describe: () => "等第二段进空间" });
    expect(readFakeEgoLog(t.log).filter((e) => e.op === "taskSpace").map((e) => e.id)).toEqual([7, 7]);
    const seen = peer.frames().length;
    await waitUntil(() => peer.frames().length > seen, { timeoutMs: 10_000, describe: () => "等第二段的画面" });
    t.relays.finish(peer, { relayId, outcome: "done" });
    await expect(result).resolves.toMatchObject({ outcome: "done" });
    expect(t.lines.some((l) => l.includes("重新进同一个空间"))).toBe(true);
  }, 60_000);
});

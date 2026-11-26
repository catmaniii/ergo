// 前端的 WebSocket 连接：订阅时带上每个频道最后收到的序号，断线自动重连，没得到响应的请求重连后带同一个幂等键重发。
// 用一个假的 socket 驱动（真的守护进程那一侧由主切面测）。
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type SocketLike, WebSocketConnection, type WebSocketConnectionOptions } from "../../src/app/ws-connection.ts";
import { type AccessInfo, FRONTEND_PROTOCOL_VERSION, type UiInput } from "../../src/state/index.ts";

class FakeSocket implements SocketLike {
  readyState = 0;
  readonly sent: Array<{ id: string; method: string; params: unknown; idempotencyKey?: string }> = [];
  private readonly listeners: Record<string, Array<(ev: { data: unknown; code?: number; reason?: string }) => void>> = {};
  addEventListener(type: string, listener: (ev: { data: unknown; code?: number; reason?: string }) => void) {
    (this.listeners[type] ??= []).push(listener);
  }
  private emit(type: string, data: unknown = undefined) {
    for (const listener of this.listeners[type] ?? []) listener({ data });
  }
  /** 半开：对面早没了，断开的消息没到这边。发出去的石沉大海，关它也迟迟不报 close */
  halfOpen = false;
  closeCalled = false;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closeCalled = true;
    if (!this.halfOpen) this.drop();
  }
  // ── 测试里扮演服务端 ──
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  push(frame: unknown) {
    this.emit("message", JSON.stringify(frame));
  }
  reply(id: string, result: unknown = {}) {
    this.push({ id, ok: true, result });
  }
  fail(id: string, code: string, message: string) {
    this.push({ id, ok: false, error: { code, message } });
  }
  drop() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close");
  }
  /** 断开，带关闭码和原因（浏览器的 CloseEvent） */
  dropWith(code: number, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    for (const listener of this.listeners.close ?? []) (listener as (ev: unknown) => void)({ code, reason });
  }
  last(method: string) {
    const frame = this.sent.filter((f) => f.method === method).at(-1);
    if (!frame) throw new Error(`没发过 ${method}`);
    return frame;
  }
  /** 最后一次真的订阅（带频道的 subscribe） */
  subscription() {
    const frame = this.subscribes().filter((f) => !isReceipt(f)).at(-1);
    if (!frame) throw new Error("没订阅过");
    return frame;
  }
  /** 最后一个"补发推完了"的回执（cursors 为空的 subscribe，紧跟着订阅发出去） */
  receipt() {
    const frame = this.subscribes().filter(isReceipt).at(-1);
    if (!frame) throw new Error("没发过回执");
    return frame;
  }
  subscribes() {
    return this.sent.filter((f) => f.method === "subscribe");
  }
}

/** "补发推完了"的回执：cursors 为空的订阅 */
const isReceipt = (f: { params: unknown }) => Object.keys((f.params as { cursors: object }).cursors).length === 0;

let sockets: FakeSocket[];
let inputs: UiInput[];

function connect(cursors: Record<string, number> = {}, options: Partial<WebSocketConnectionOptions> = {}) {
  const connection = new WebSocketConnection({
    url: "ws://127.0.0.1:8810/ws",
    channels: ["secretary", "cards"],
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    retryDelaysMs: [500, 2000],
    ...options,
  });
  const disconnect = connection.connect(cursors, (input) => inputs.push(input));
  return { connection, disconnect };
}

/** 打开最新的 socket 并答应订阅，补发也推完了（答应订阅之后紧跟着的那个回执，见"补发"那几条） */
function openAndSubscribe(): FakeSocket {
  const socket = sockets.at(-1)!;
  socket.open();
  socket.reply(socket.subscription().id, { protocolVersion: FRONTEND_PROTOCOL_VERSION });
  socket.reply(socket.receipt().id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: [] });
  return socket;
}

const event = (channel: string, seq: number, type = "message") => ({ channel, seq, type, payload: {} });

/** 攒着一次交的（batch）摊开，按先后 */
const flat = (xs: readonly UiInput[]): UiInput[] => xs.flatMap((x) => (x.kind === "batch" ? flat(x.inputs) : [x]));

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  inputs = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("WebSocket 连接", () => {
  test("连上就订阅：带协议版本和每个频道最后收到的序号；订阅成功后报在线", () => {
    connect({ secretary: 4 });
    const socket = sockets[0]!;
    socket.open();
    expect(socket.subscription().params).toEqual({ protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: { secretary: 4, cards: 0 } });
    socket.reply(socket.subscription().id);
    expect(inputs).toEqual([{ kind: "connection", status: "online" }]);
  });

  test("事件帧原样交给状态层", () => {
    connect();
    const socket = openAndSubscribe();
    socket.push(event("secretary", 1));
    expect(inputs.at(-1)).toEqual({ kind: "frame", frame: event("secretary", 1) });
  });

  test("发消息带幂等键；失败的响应变成 request_failed", () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    connection.sendMessage({ conversation: "secretary", idempotencyKey: "k1", parts: [{ type: "text", text: "在吗" }] });
    const sent = socket.last("send_message");
    expect(sent).toMatchObject({ method: "send_message", params: { conversation: "secretary", parts: [{ type: "text", text: "在吗" }] }, idempotencyKey: "k1" });
    socket.fail(sent.id, "bad_params", "消息是空的");
    expect(inputs.at(-1)).toEqual({ kind: "request_failed", idempotencyKey: "k1", error: "消息是空的" });
  });

  test("卡片动作带期望版本和输入；待我处理的动作被拒（卡着任务不能删）变成 request_failed", () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    connection.cardAction({ cardId: "c1", action: "save", expectedVersion: 2, idempotencyKey: "k-c", input: { schedule: { kind: "daily", time: "09:00" } } });
    expect(socket.last("card_action")).toMatchObject({ params: { cardId: "c1", action: "save", expectedVersion: 2, input: { schedule: { kind: "daily", time: "09:00" } } }, idempotencyKey: "k-c" });
    connection.inboxAction({ itemIds: ["i1"], action: "delete", idempotencyKey: "k-i" });
    const sent = socket.last("inbox_action");
    expect(sent).toMatchObject({ params: { itemIds: ["i1"], action: "delete" }, idempotencyKey: "k-i" });
    socket.fail(sent.id, "not_allowed", "「计划」卡着任务，处理之前不能删除");
    expect(inputs.at(-1)).toEqual({ kind: "request_failed", idempotencyKey: "k-i", error: "「计划」卡着任务，处理之前不能删除" });
  });

  test("断线：报断开，等一会儿重连，订阅带上断线前收到的最后序号（临时事件不算）", () => {
    connect();
    const first = openAndSubscribe();
    first.push(event("secretary", 1));
    first.push(event("secretary", 2));
    first.push(event("secretary", 2, "stream"));
    first.push(event("secretary", 7, "stream")); // 临时事件的序号再大也不推进游标
    first.drop();
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "offline" });
    expect(sockets).toHaveLength(1);

    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(sockets[1]!.subscription().params).toEqual({ protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: { secretary: 2, cards: 0 } });
  });

  test("没得到响应的请求（包括断线时发的）重连订阅之后带同一个幂等键重发；已经有响应的不再发", () => {
    const { connection } = connect();
    const first = openAndSubscribe();
    connection.sendMessage({ conversation: "secretary", idempotencyKey: "k-done", parts: [{ type: "text", text: "一" }] });
    first.reply(first.last("send_message").id, { messageId: "m1", seq: 1 });
    connection.sendMessage({ conversation: "secretary", idempotencyKey: "k-lost", parts: [{ type: "text", text: "二" }] });
    first.drop();
    connection.sendMessage({ conversation: "secretary", idempotencyKey: "k-offline", parts: [{ type: "text", text: "三" }] });

    vi.advanceTimersByTime(500);
    const second = sockets[1]!;
    second.open();
    // 只有订阅和紧跟着的回执，没得到响应的请求等订阅成功了再发
    expect(second.sent.map((f) => f.method)).toEqual(["subscribe", "subscribe"]);
    second.reply(second.subscription().id);
    expect(second.sent.filter((f) => f.method === "send_message").map((f) => f.idempotencyKey)).toEqual(["k-lost", "k-offline"]);
  });

  test("一直连不上：重连间隔按给定的序列拉长，之后停在最后一个", () => {
    connect();
    sockets[0]!.drop();
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.drop();
    vi.advanceTimersByTime(1999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    sockets[2]!.drop();
    vi.advanceTimersByTime(2000);
    expect(sockets).toHaveLength(4);
  });

  test("订阅响应里点名重新同步的频道：交给状态层清掉，游标归零（服务端接着从头补发）", () => {
    connect();
    const first = openAndSubscribe();
    first.push(event("secretary", 1));
    first.push(event("secretary", 2));
    first.drop();
    vi.advanceTimersByTime(500);
    const second = sockets[1]!;
    second.open();
    expect(second.subscription().params).toMatchObject({ cursors: { secretary: 2 } });
    second.reply(second.subscription().id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: ["secretary"] });
    // 要重新同步的频道和接着从头补发的帧攒在一起，补发推完时一次交（界面不先画一遍清空了的样子）
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "online" });
    second.push(event("secretary", 1));
    second.reply(second.receipt().id);
    expect(inputs.at(-1)).toEqual({
      kind: "batch",
      inputs: [{ kind: "resync", channel: "secretary" }, { kind: "frame", frame: event("secretary", 1), catchUp: true }, { kind: "synced" }],
    });
    second.drop();
    vi.advanceTimersByTime(500);
    sockets[2]!.open();
    expect(sockets[2]!.subscription().params).toMatchObject({ cursors: { secretary: 1 } });
  });

  test("协议版本不一致：报页面过旧，不再重连", () => {
    connect();
    const socket = sockets[0]!;
    socket.open();
    socket.fail(socket.subscription().id, "protocol_mismatch", "请刷新页面");
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "outdated" });
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  test("控制任务带幂等键（暂停、返工哪个阶段、退回的原因）；被拒变成 request_failed", () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    connection.taskAction({ taskId: "t-1", action: "rework", stageId: "s2", note: "缺一段对比", idempotencyKey: "k-t" });
    const sent = socket.last("task_action");
    expect(sent).toMatchObject({ params: { taskId: "t-1", action: "rework", stageId: "s2", note: "缺一段对比" }, idempotencyKey: "k-t" });
    socket.fail(sent.id, "not_allowed", "任务现在是执行中，只有已完成的任务能返工");
    expect(inputs.at(-1)).toEqual({ kind: "request_failed", idempotencyKey: "k-t", error: "任务现在是执行中，只有已完成的任务能返工" });
  });

  test("一次处理多个任务：带幂等键，逐条的结果交回来；整个被拒时变成 request_failed，等结果的也知道没成", async () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    const done = connection.taskBatchAction({ taskIds: ["t-1", "t-2"], action: "pause", idempotencyKey: "k-b" });
    const sent = socket.last("task_batch_action");
    expect(sent).toMatchObject({ params: { taskIds: ["t-1", "t-2"], action: "pause" }, idempotencyKey: "k-b" });
    const results = [
      { taskId: "t-1", ok: true, state: "paused" },
      { taskId: "t-2", ok: false, code: "not_allowed", message: "任务现在是已完成，不能暂停" },
    ];
    socket.reply(sent.id, { results });
    await expect(done).resolves.toEqual({ results });

    const rejected = connection.taskBatchAction({ taskIds: ["t-1"], action: "archive", idempotencyKey: "k-c" });
    socket.fail(socket.last("task_batch_action").id, "not_implemented", "这个版本还不能一次处理多个任务");
    await expect(rejected).rejects.toThrow("这个版本还不能一次处理多个任务");
    expect(inputs.at(-1)).toEqual({ kind: "request_failed", idempotencyKey: "k-c", error: "这个版本还不能一次处理多个任务" });
  });

  test("一次处理多个任务时断线：重连之后带同一个幂等键重发，结果照样交回来", async () => {
    const { connection } = connect();
    const first = openAndSubscribe();
    const done = connection.taskBatchAction({ taskIds: ["t-1"], action: "cancel", idempotencyKey: "k-d" });
    first.drop();
    vi.advanceTimersByTime(500);
    const second = openAndSubscribe();
    const resent = second.last("task_batch_action");
    expect(resent.idempotencyKey).toBe("k-d");
    second.reply(resent.id, { results: [{ taskId: "t-1", ok: true, state: "cancelled" }] });
    await expect(done).resolves.toEqual({ results: [{ taskId: "t-1", ok: true, state: "cancelled" }] });
  });

  test("设备多选：延期带天数和幂等键，逐台的结果交回来；吊销、删除不带天数；整个被拒时变成 request_failed", async () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    const done = connection.deviceBatchAction({ action: "extend", deviceIds: ["d-1", "d-2"], days: 90, idempotencyKey: "k-e" });
    const sent = socket.last("device_batch_action");
    expect(sent).toMatchObject({ params: { action: "extend", deviceIds: ["d-1", "d-2"], days: 90 }, idempotencyKey: "k-e" });
    const results = [{ deviceId: "d-2", ok: false, skip: "revoked", message: "这台设备已经吊销了，不能延期" }];
    socket.reply(sent.id, { results });
    await expect(done).resolves.toEqual({ results });

    const revoked = connection.deviceBatchAction({ action: "revoke", deviceIds: ["d-1"], idempotencyKey: "k-r" });
    const sentRevoke = socket.last("device_batch_action");
    expect(sentRevoke.params).toEqual({ action: "revoke", deviceIds: ["d-1"] });
    socket.fail(sentRevoke.id, "unknown_method", "不认识的方法：device_batch_action");
    await expect(revoked).rejects.toThrow("二狗还没换上新版本，等它重启后再试");
    expect(inputs.at(-1)).toEqual({ kind: "request_failed", idempotencyKey: "k-r", error: "二狗还没换上新版本，等它重启后再试" });
  });

  test("网页和守护进程不是同一版（484）：不认识的方法、参数不对这几种显示成人话，不出方法名和 schema 的原话；别的原因原样", async () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    // 新网页的「改名」发给了旧守护进程
    const renamed = connection.renameProject({ projectId: "p-1", name: "旅行攻略本", idempotencyKey: "k-rn" });
    socket.fail(socket.last("rename_project").id, "unknown_method", "不认识的方法：rename_project");
    const daemonBehind = "二狗还没换上新版本，等它重启后再试";
    await expect(renamed).rejects.toThrow(daemonBehind);
    expect(inputs.at(-1)).toEqual({ kind: "request_failed", idempotencyKey: "k-rn", error: daemonBehind });
    // 参数的形状对不上（哪边新哪边旧说不准）、要幂等键、帧不对、协议版本对不上：刷新或等重启
    const mismatch = "这个页面和二狗的版本对不上，刷新页面或等二狗重启后再试";
    for (const [code, message] of [
      ["bad_params", "rename_project 的参数不对：/name must NOT have fewer than 1 characters"],
      ["idempotency_key_required", "rename_project 有副作用，请求必须带幂等键"],
      ["bad_frame", "请求帧格式不对：/ must have required property 'params'"],
      ["protocol_mismatch", "前端协议版本 1 和守护进程的 2 不一致"],
    ] as const) {
      const sent = connection.renameProject({ projectId: "p-1", name: "旅行攻略本", idempotencyKey: `k-${code}` });
      socket.fail(socket.last("rename_project").id, code, message);
      await expect(sent).rejects.toThrow(mismatch);
      expect(inputs.at(-1)).toEqual({ kind: "request_failed", idempotencyKey: `k-${code}`, error: mismatch });
    }
    for (const input of inputs) expect(JSON.stringify(input)).not.toContain("rename_project");
    // 守护进程写给人看的原因照原样：重名，处理请求的模块拒绝时也用的 bad_params（不是参数没过 schema 的原话）
    const dup = connection.renameProject({ projectId: "p-1", name: "相册库", idempotencyKey: "k-dup" });
    socket.fail(socket.last("rename_project").id, "not_allowed", "已经有叫「相册库」的项目了：换个名字");
    await expect(dup).rejects.toThrow("已经有叫「相册库」的项目了：换个名字");
    const empty = connection.renameProject({ projectId: "p-1", name: " ", idempotencyKey: "k-empty" });
    socket.fail(socket.last("rename_project").id, "bad_params", "项目名不能是空的");
    await expect(empty).rejects.toThrow("项目名不能是空的");
    expect(inputs.at(-1)).toEqual({ kind: "request_failed", idempotencyKey: "k-empty", error: "项目名不能是空的" });
  });

  test("断线后先问一下这台设备还被信任吗：凭证失效了（被吊销、过期）就报 unpaired 和原因，不再重连", async () => {
    let access: AccessInfo = { access: "device", device: { id: "d1", name: "我的手机" } };
    connect({}, { checkAccess: async () => access });
    openAndSubscribe().drop();
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(2);
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "offline" });

    access = { access: "none", reason: "revoked" };
    openAndSubscribe().drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(2);
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "unpaired", reason: "revoked" });
  });

  test("不知道原因（凭证已经删了）也报 unpaired，不带原因", async () => {
    connect({}, { checkAccess: async () => ({ access: "none" }) });
    openAndSubscribe().drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "unpaired" });
  });

  test("问不到（网断了）：照常重连", async () => {
    connect({}, { checkAccess: () => Promise.reject(new Error("网断了")) });
    openAndSubscribe().drop();
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(2);
  });

  test("多订阅几个频道（打开项目的负责人会话）：连着就马上只订阅它们；它的响应不影响别的请求；断线重连时一起订阅、带上游标", () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    connection.projectAction({ projectId: "p-1", action: "retire", idempotencyKey: "k-p" });
    connection.watchChannels(["maintainer:pm-1", "secretary"]);
    const watch = socket.subscription();
    expect(watch.params).toEqual({ protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: { "maintainer:pm-1": 0 } });
    // 已经订阅的不重复订阅（第一次订阅和它的回执、这次的多订阅和它的回执）
    connection.watchChannels(["maintainer:pm-1"]);
    expect(socket.subscribes()).toHaveLength(4);
    socket.reply(watch.id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: ["maintainer:pm-1"] });
    socket.reply(socket.receipt().id);
    expect(inputs.at(-1)).toEqual({ kind: "resync", channel: "maintainer:pm-1" });
    // 项目页上的动作照常（没有因为多出来的订阅响应被重发）
    expect(socket.sent.filter((f) => f.method === "project_action")).toHaveLength(1);
    expect(socket.last("project_action")).toMatchObject({ params: { projectId: "p-1", action: "retire" }, idempotencyKey: "k-p" });
    // 项目卡片、项目页上的"启动""关闭"
    connection.projectServicesAction({ projectId: "p-1", action: "stop", idempotencyKey: "k-s" });
    expect(socket.last("project_services_action")).toMatchObject({ params: { projectId: "p-1", action: "stop" }, idempotencyKey: "k-s" });
    // 转为项目带用户定的项目名
    connection.convertTaskToProject({ taskId: "t-1", name: "家庭记账", idempotencyKey: "k-c" });
    expect(socket.last("convert_task_to_project")).toMatchObject({ params: { taskId: "t-1", name: "家庭记账" }, idempotencyKey: "k-c" });

    socket.push(event("maintainer:pm-1", 3));
    socket.drop();
    vi.advanceTimersByTime(500);
    sockets[1]!.open();
    expect(sockets[1]!.subscription().params).toEqual({ protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: { secretary: 0, cards: 0, "maintainer:pm-1": 3 } });
  });

  test("没连上时多订阅：等连上时和别的频道一起订阅", () => {
    const { connection } = connect();
    connection.watchChannels(["maintainer:pm-1"]);
    const socket = sockets[0]!;
    socket.open();
    // 只订阅一次（加上紧跟着的回执）
    expect(socket.subscribes()).toHaveLength(2);
    expect(socket.subscription().params).toMatchObject({ cursors: { secretary: 0, cards: 0, "maintainer:pm-1": 0 } });
  });

  test("补发：订阅发出去就紧跟着发一个空订阅当回执（不等订阅的响应）；回执的响应到之前收到的帧标成补发的（catchUp）、攒着，回执到了一次交；之后的是实时推来的，逐帧交", () => {
    connect({ secretary: 1 });
    const socket = sockets[0]!;
    socket.open();
    // 服务端按顺序处理同一条连接上的请求、补发在处理订阅时一口气推完：空订阅的响应一定在补发的帧后面
    expect(socket.subscribes().map((f) => f.params)).toEqual([
      { protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: { secretary: 1, cards: 0 } },
      { protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: {} },
    ]);
    const receipt = socket.receipt();
    socket.reply(socket.subscription().id);
    socket.push(event("secretary", 2, "agent_voice"));
    socket.push(event("cards", 1));
    // 补发推完之前一帧都不交（界面不一帧帧画中间状态）
    expect(inputs).toEqual([{ kind: "connection", status: "online" }]);
    socket.reply(receipt.id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: [] });
    expect(inputs.at(-1)).toEqual({
      kind: "batch",
      inputs: [{ kind: "frame", frame: event("secretary", 2, "agent_voice"), catchUp: true }, { kind: "frame", frame: event("cards", 1), catchUp: true }, { kind: "synced" }],
    });
    socket.push(event("secretary", 3, "agent_voice"));
    expect(inputs.at(-1)).toEqual({ kind: "frame", frame: event("secretary", 3, "agent_voice") });
    // 回执的响应不是别的请求的响应，也不再报一次在线
    expect(inputs.filter((i) => i.kind === "connection")).toEqual([{ kind: "connection", status: "online" }]);
  });

  test("断线重连：重新订阅之后的补发同样标成补发的，回执到了才算实时", () => {
    connect();
    const first = openAndSubscribe();
    first.push(event("secretary", 1));
    expect(inputs.at(-1)).toEqual({ kind: "frame", frame: event("secretary", 1) });
    first.drop();
    vi.advanceTimersByTime(500);
    const second = sockets[1]!;
    second.open();
    second.reply(second.subscription().id);
    second.push(event("secretary", 2));
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "online" });
    second.reply(second.receipt().id);
    expect(inputs.at(-1)).toEqual({ kind: "batch", inputs: [{ kind: "frame", frame: event("secretary", 2), catchUp: true }, { kind: "synced" }] });
    second.push(event("secretary", 3));
    expect(inputs.at(-1)).toEqual({ kind: "frame", frame: event("secretary", 3) });
  });

  test("回执还没到就断了：新连接上不沿用旧的回执", () => {
    connect();
    const first = sockets[0]!;
    first.open();
    first.reply(first.subscription().id);
    const staleReceipt = first.receipt();
    first.drop();
    vi.advanceTimersByTime(500);
    const second = sockets[1]!;
    second.open();
    second.reply(second.subscription().id);
    // 旧连接的回执 id 在新连接上不算数：还在补发
    second.reply(staleReceipt.id);
    second.push(event("secretary", 1));
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "online" });
    second.reply(second.receipt().id);
    expect(inputs.at(-1)).toEqual({ kind: "batch", inputs: [{ kind: "frame", frame: event("secretary", 1), catchUp: true }, { kind: "synced" }] });
  });

  test("多订阅一个频道（打开负责人会话）：它的补发标成补发的，别的频道照常是实时的（中间到的一起攒着、保持先后）；它的回执到了一次交，之后逐帧交", () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    connection.watchChannels(["maintainer:pm-1"]);
    // 多订阅发出去就紧跟着它的回执
    expect(socket.sent.slice(-2).map((f) => f.params)).toEqual([
      { protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: { "maintainer:pm-1": 0 } },
      { protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: {} },
    ]);
    const receipt = socket.receipt();
    socket.reply(socket.subscription().id);
    socket.push(event("maintainer:pm-1", 1, "agent_voice"));
    socket.push(event("secretary", 1, "agent_voice"));
    socket.reply(receipt.id);
    // 不是主订阅：后面不接 synced
    expect(inputs.at(-1)).toEqual({
      kind: "batch",
      inputs: [
        { kind: "frame", frame: event("maintainer:pm-1", 1, "agent_voice"), catchUp: true },
        { kind: "frame", frame: event("secretary", 1, "agent_voice") },
      ],
    });
    socket.push(event("maintainer:pm-1", 2, "agent_voice"));
    expect(inputs.at(-1)).toEqual({ kind: "frame", frame: event("maintainer:pm-1", 2, "agent_voice") });
  });

  test("补发推完了：主订阅的回执到了报 synced，断线重连之后再报一次；多订阅频道的回执不报", () => {
    const { connection } = connect();
    const first = sockets[0]!;
    first.open();
    first.reply(first.subscription().id);
    first.push(event("secretary", 1));
    expect(flat(inputs).filter((i) => i.kind === "synced")).toEqual([]);
    first.reply(first.receipt().id);
    expect(flat(inputs).slice(-2)).toEqual([{ kind: "frame", frame: event("secretary", 1), catchUp: true }, { kind: "synced" }]);
    connection.watchChannels(["maintainer:pm-1"]);
    first.reply(first.subscription().id);
    first.reply(first.receipt().id);
    expect(flat(inputs).filter((i) => i.kind === "synced")).toHaveLength(1);
    first.drop();
    vi.advanceTimersByTime(500);
    openAndSubscribe();
    expect(flat(inputs).filter((i) => i.kind === "synced")).toHaveLength(2);
  });

  test("补发到一半断了：攒着的先交掉（游标已经推过去了），再报断开；重连订阅带上推过去的游标", () => {
    connect();
    const first = sockets[0]!;
    first.open();
    first.reply(first.subscription().id);
    first.push(event("secretary", 1));
    first.push(event("cards", 4));
    first.drop();
    expect(inputs.slice(-2)).toEqual([
      { kind: "batch", inputs: [{ kind: "frame", frame: event("secretary", 1), catchUp: true }, { kind: "frame", frame: event("cards", 4), catchUp: true }] },
      { kind: "connection", status: "offline" },
    ]);
    expect(flat(inputs).filter((i) => i.kind === "synced")).toEqual([]);
    vi.advanceTimersByTime(500);
    sockets[1]!.open();
    expect(sockets[1]!.subscription().params).toMatchObject({ cursors: { secretary: 1, cards: 4 } });
  });

  test("攒了 10 秒回执还没到（网很慢）：先把攒着的交一次（不报补完），接着攒，回执到了再交剩下的", () => {
    connect();
    const socket = sockets[0]!;
    socket.open();
    socket.reply(socket.subscription().id);
    socket.push(event("secretary", 1));
    vi.advanceTimersByTime(9999);
    expect(inputs).toEqual([{ kind: "connection", status: "online" }]);
    vi.advanceTimersByTime(1);
    expect(inputs.at(-1)).toEqual({ kind: "frame", frame: event("secretary", 1), catchUp: true });
    socket.push(event("secretary", 2));
    socket.push(event("cards", 1));
    socket.reply(socket.receipt().id);
    expect(inputs.at(-1)).toEqual({
      kind: "batch",
      inputs: [{ kind: "frame", frame: event("secretary", 2), catchUp: true }, { kind: "frame", frame: event("cards", 1), catchUp: true }, { kind: "synced" }],
    });
    // 补完之后不再有攒着的定时器
    vi.advanceTimersByTime(60_000);
    expect(flat(inputs).filter((i) => i.kind === "synced")).toHaveLength(1);
  });

  test("补发推完之前被拒的请求：和攒着的帧一起按先后交", () => {
    const { connection } = connect();
    const socket = sockets[0]!;
    socket.open();
    socket.reply(socket.subscription().id);
    connection.sendMessage({ conversation: "secretary", idempotencyKey: "k1", parts: [{ type: "text", text: "在吗" }] });
    socket.push(event("secretary", 1));
    socket.fail(socket.last("send_message").id, "bad_params", "消息是空的");
    socket.reply(socket.receipt().id);
    expect(inputs.at(-1)).toEqual({
      kind: "batch",
      inputs: [{ kind: "frame", frame: event("secretary", 1), catchUp: true }, { kind: "request_failed", idempotencyKey: "k1", error: "消息是空的" }, { kind: "synced" }],
    });
  });

  test("补发收了多少：主订阅这次补发的帧数、字节数（UTF-8）、花了多久，推完了记在 stats 里；多订阅频道的不算", () => {
    const { connection } = connect();
    const socket = sockets[0]!;
    socket.open();
    expect(connection.stats().catchUp).toBeUndefined();
    socket.reply(socket.subscription().id);
    const frames = [event("secretary", 1), { channel: "cards", seq: 1, type: "card", payload: { title: "中文𠀀" } }];
    for (const f of frames) socket.push(f);
    vi.advanceTimersByTime(250);
    socket.reply(socket.receipt().id);
    const bytes = frames.reduce((n, f) => n + Buffer.byteLength(JSON.stringify(f), "utf8"), 0);
    expect(connection.stats().catchUp).toMatchObject({ frames: 2, bytes, ms: 250 });
    connection.watchChannels(["maintainer:pm-1"]);
    socket.reply(socket.subscription().id);
    socket.push(event("maintainer:pm-1", 1));
    socket.reply(socket.receipt().id);
    expect(connection.stats().catchUp).toMatchObject({ frames: 2, bytes });
  });

  test("网页是哪一版：订阅的响应里带着就告诉状态层（连上、重连各一次）；没带（旧版守护进程、页面没有版本号）不报", () => {
    connect();
    const first = sockets[0]!;
    first.open();
    first.reply(first.subscription().id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: [], webVersion: "9f8e7d6c5b4a3210" });
    expect(inputs).toEqual([
      { kind: "connection", status: "online" },
      { kind: "web_version", version: "9f8e7d6c5b4a3210" },
    ]);
    // 回执（空订阅）的响应里也带着，不重复报
    first.reply(first.receipt().id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: [], webVersion: "9f8e7d6c5b4a3210" });
    expect(inputs.filter((i) => i.kind === "web_version")).toHaveLength(1);
    first.drop();
    vi.advanceTimersByTime(500);
    const second = sockets[1]!;
    second.open();
    second.reply(second.subscription().id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: [], webVersion: "0123456789abcdef" });
    expect(inputs.filter((i) => i.kind === "web_version").at(-1)).toEqual({ kind: "web_version", version: "0123456789abcdef" });
    second.drop();
    vi.advanceTimersByTime(2000);
    const third = sockets[2]!;
    third.open();
    third.reply(third.subscription().id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: [] });
    expect(inputs.filter((i) => i.kind === "web_version")).toHaveLength(2);
  });

  test("记已读位置：带幂等键；没连上时先记着，连上后发", () => {
    const { connection } = connect();
    connection.markRead({ conversation: "secretary", seq: 12, idempotencyKey: "k-read" });
    const socket = openAndSubscribe();
    expect(socket.last("mark_read")).toMatchObject({ method: "mark_read", params: { conversation: "secretary", seq: 12 }, idempotencyKey: "k-read" });
  });

  test("断开连接（页面卸载）之后不再重连，也不再往状态层送东西", () => {
    const { disconnect } = connect();
    const socket = openAndSubscribe();
    disconnect();
    const count = inputs.length;
    socket.push(event("secretary", 1));
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(inputs).toHaveLength(count);
  });
});

describe("关于页、Debug 工具集要的", () => {
  const INFO = { version: "0.1.0", startedAt: "2026-10-14T18:00:00.000+08:00", now: "2026-10-14T21:12:00.000+08:00" };

  test("守护进程的版本：发 daemon_info（不带幂等键），等到回的结果；没连上时直接说没连上，不排队", async () => {
    const { connection } = connect();
    await expect(connection.daemonInfo()).rejects.toThrow("没连上");
    const socket = openAndSubscribe();
    const pending = connection.daemonInfo();
    const frame = socket.last("daemon_info");
    expect(frame).toEqual({ id: frame.id, method: "daemon_info", params: {} });
    socket.reply(frame.id, INFO);
    await expect(pending).resolves.toEqual(INFO);
    // 不进状态层（不是带幂等键的请求）
    expect(inputs.filter((i) => i.kind === "request_failed")).toEqual([]);
  });

  test("旧版守护进程不认这个方法：拒绝、说二狗还没换上新版本（不出方法名）；问着的时候断了：拒绝，重连之后不重发；一直没回：10 秒后拒绝", async () => {
    const { connection } = connect();
    let socket = openAndSubscribe();
    const old = connection.daemonInfo();
    socket.fail(socket.last("daemon_info").id, "unknown_method", "不认识的方法：daemon_info");
    await expect(old).rejects.toThrow("二狗还没换上新版本，等它重启后再试");
    expect(inputs.filter((i) => i.kind === "request_failed")).toEqual([]);

    const cut = connection.daemonInfo();
    socket.drop();
    await expect(cut).rejects.toThrow("断");
    vi.advanceTimersByTime(500);
    socket = openAndSubscribe();
    expect(socket.sent.filter((f) => f.method === "daemon_info")).toEqual([]);

    const silent = connection.daemonInfo().then(
      () => "（回了）",
      (err: Error) => err.message,
    );
    vi.advanceTimersByTime(10_000);
    expect(await silent).toContain("10 秒");
  });

  test("这次打开以来断线、重连各几次，最近一次断线的时间和原因（关闭码）", () => {
    const { connection } = connect();
    expect(connection.stats()).toEqual({ drops: 0, reconnects: 0 });
    openAndSubscribe().dropWith(1006);
    vi.advanceTimersByTime(500);
    openAndSubscribe();
    expect(connection.stats()).toMatchObject({ drops: 1, reconnects: 1, lastDrop: { at: expect.any(String), reason: "1006 异常断开（没收到关闭帧：网断了、守护进程停了、隧道断了）" } });
    // 连不上的那几次不算断线（本来就没连上）
    sockets.at(-1)!.dropWith(1012);
    vi.advanceTimersByTime(500);
    sockets.at(-1)!.drop();
    vi.advanceTimersByTime(2000);
    openAndSubscribe();
    expect(connection.stats()).toMatchObject({ drops: 2, reconnects: 2, lastDrop: { reason: "1012 守护进程在重启" } });
  });

  test("断开重连：关掉现在的连接、马上重连（不等退避，不先问被不被信任），记一次断线，原因写明是手动的", async () => {
    const checkAccess = vi.fn<() => Promise<AccessInfo>>(async () => ({ access: "local" }));
    const { connection } = connect({}, { checkAccess });
    openAndSubscribe();
    connection.reconnect();
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "offline" });
    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(2);
    openAndSubscribe();
    expect(checkAccess).not.toHaveBeenCalled();
    expect(connection.stats()).toMatchObject({ drops: 1, reconnects: 1, lastDrop: { reason: "在 Debug 工具集里点了断开重连" } });
    // 正在等着重连（断着）时点：马上连
    sockets.at(-1)!.drop();
    await Promise.resolve();
    connection.reconnect();
    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(3);
  });
});

/** 页面回到前台的那一声（测试里手动叫） */
function foreground() {
  const wakes: Array<() => void> = [];
  let subscribed = 0;
  const onForeground = (wake: () => void) => {
    wakes.push(wake);
    subscribed += 1;
    return () => {
      subscribed -= 1;
    };
  };
  return { onForeground, wake: () => wakes.at(-1)!(), subscribed: () => subscribed };
}

/** 回到前台时发的探测：订阅回执之外又发的空订阅 */
const probes = (s: FakeSocket) => s.subscribes().filter(isReceipt).slice(1);

describe("回到前台（450：后台放久了切回来卡住）", () => {

  test("连着的：发一个空订阅探一下，有回应就照旧，不重连；已经在探的不重复探", () => {
    const fg = foreground();
    connect({}, { onForeground: fg.onForeground });
    const socket = openAndSubscribe();
    fg.wake();
    fg.wake();
    expect(probes(socket)).toHaveLength(1);
    expect(probes(socket)[0]!.params).toEqual({ protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: {} });
    socket.reply(probes(socket)[0]!.id, { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync: [] });
    vi.advanceTimersByTime(10_000);
    expect(sockets).toHaveLength(1);
    expect(inputs.filter((i) => i.kind === "connection").at(-1)).toEqual({ kind: "connection", status: "online" });
    // 探完了，下次回到前台再探
    fg.wake();
    expect(probes(socket)).toHaveLength(2);
  });

  test("连着的在推别的帧（补发很多、网慢，探测的回应还排在后面）：有动静就算活着", () => {
    const fg = foreground();
    connect({}, { onForeground: fg.onForeground });
    const socket = openAndSubscribe();
    fg.wake();
    vi.advanceTimersByTime(3000);
    socket.push(event("secretary", 1));
    vi.advanceTimersByTime(5000);
    expect(sockets).toHaveLength(1);
  });

  test("半开（看着连着、其实不通）：4 秒一点动静都没有就当场算断开、马上重连，不等它报 close、不退避、不先问被不被信任；没回的请求在新连接上重发", async () => {
    const fg = foreground();
    const checkAccess = vi.fn<() => Promise<AccessInfo>>(async () => ({ access: "local" }));
    const { connection } = connect({ secretary: 3 }, { onForeground: fg.onForeground, checkAccess });
    const first = openAndSubscribe();
    first.push(event("secretary", 4));
    first.halfOpen = true;
    connection.sendMessage({ conversation: "secretary", idempotencyKey: "k-stuck", parts: [{ type: "text", text: "在吗" }] });
    fg.wake();
    vi.advanceTimersByTime(3999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(first.closeCalled).toBe(true);
    expect(inputs.at(-1)).toEqual({ kind: "connection", status: "offline" });
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    const second = openAndSubscribe();
    expect(second.subscription().params).toEqual({ protocolVersion: FRONTEND_PROTOCOL_VERSION, cursors: { secretary: 4, cards: 0 } });
    expect(second.sent.filter((f) => f.method === "send_message").map((f) => f.idempotencyKey)).toEqual(["k-stuck"]);
    expect(checkAccess).not.toHaveBeenCalled();
    expect(connection.stats()).toMatchObject({ drops: 1, reconnects: 1, lastDrop: { reason: "回到前台时连接已经不通（4 秒没有动静），重新连上" } });
    // 旧的那条很久以后才报 close：已经不认它了
    const before = inputs.length;
    first.drop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(inputs).toHaveLength(before);
    expect(sockets).toHaveLength(2);
  });

  test("正在连的：4 秒还没订阅上就重来", () => {
    const fg = foreground();
    connect({}, { onForeground: fg.onForeground });
    const stuck = sockets[0]!;
    stuck.halfOpen = true;
    fg.wake();
    vi.advanceTimersByTime(4000);
    expect(stuck.closeCalled).toBe(true);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    openAndSubscribe();
    expect(inputs.filter((i) => i.kind === "connection").at(-1)).toEqual({ kind: "connection", status: "online" });
  });

  test("断着、正等着退避重连（间隔已经拉到最长）：不等了，马上连；连上之后间隔从头算", () => {
    const fg = foreground();
    connect({}, { onForeground: fg.onForeground });
    sockets[0]!.drop();
    vi.advanceTimersByTime(500);
    sockets[1]!.drop();
    vi.advanceTimersByTime(2000);
    sockets[2]!.drop();
    // 下一次要等 2 秒
    vi.advanceTimersByTime(100);
    expect(sockets).toHaveLength(3);
    fg.wake();
    expect(sockets).toHaveLength(4);
    // 原来那个退避的定时器不再多开一条
    vi.advanceTimersByTime(5000);
    expect(sockets).toHaveLength(4);
    openAndSubscribe().drop();
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(5);
  });

  test("断开连接（页面卸载）之后不再听回到前台，叫了也什么都不做", () => {
    const fg = foreground();
    const { disconnect } = connect({}, { onForeground: fg.onForeground });
    openAndSubscribe();
    expect(fg.subscribed()).toBe(1);
    disconnect();
    expect(fg.subscribed()).toBe(0);
    fg.wake();
    vi.advanceTimersByTime(10_000);
    expect(sockets).toHaveLength(1);
  });

  test("问还被信任吗一直没回（网半死，请求挂着）：5 秒后照常重连，晚到的答复不再算数", async () => {
    let answer: ((info: AccessInfo) => void) | undefined;
    connect({}, { checkAccess: () => new Promise<AccessInfo>((resolve) => (answer = resolve)) });
    openAndSubscribe().drop();
    await vi.advanceTimersByTimeAsync(4999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1 + 500);
    expect(sockets).toHaveLength(2);
    openAndSubscribe();
    answer?.({ access: "none", reason: "revoked" });
    await vi.advanceTimersByTimeAsync(0);
    expect(inputs.filter((i) => i.kind === "connection").at(-1)).toEqual({ kind: "connection", status: "online" });
  });

  test("回到前台时正问着还被信任吗：马上连，问到的答复不再算数", async () => {
    const fg = foreground();
    let answer: ((info: AccessInfo) => void) | undefined;
    connect({}, { onForeground: fg.onForeground, checkAccess: () => new Promise<AccessInfo>((resolve) => (answer = resolve)) });
    openAndSubscribe().drop();
    fg.wake();
    expect(sockets).toHaveLength(2);
    openAndSubscribe();
    answer?.({ access: "device", device: { id: "d1", name: "我的手机" } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets).toHaveLength(2);
  });
});

describe("浏览侧边栏", () => {
  const STATUS ={ browser: "b-0123456789abcdef", page: { title: "报名", url: "https://form.example.cn/apply" } };

  test("侧边栏发的消息带网页上下文", () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    connection.sendMessage({ conversation: "secretary", idempotencyKey: "k1", parts: [{ type: "text", text: "填上名字" }], browsing: { browser: STATUS.browser, page: STATUS.page } });
    expect(socket.last("send_message").params).toEqual({ conversation: "secretary", parts: [{ type: "text", text: "填上名字" }], browsing: { browser: STATUS.browser, page: STATUS.page } });
  });

  test("浏览器的样子：连着就报（不带幂等键）；没连上时先记着最后一次的，订阅上了再报；断线重连后再报一次", () => {
    const { connection } = connect();
    connection.browserStatus(STATUS);
    const socket = openAndSubscribe();
    expect(socket.last("browser_status")).toMatchObject({ params: STATUS });
    expect(socket.last("browser_status").idempotencyKey).toBeUndefined();
    const selected = { ...STATUS, selected: { id: "f2", kind: "text" as const, label: "姓名" } };
    connection.browserStatus(selected);
    expect(socket.sent.filter((f) => f.method === "browser_status")).toHaveLength(2);
    socket.drop();
    vi.advanceTimersByTime(500);
    const again = openAndSubscribe();
    expect(again.sent.filter((f) => f.method === "browser_status").map((f) => f.params)).toEqual([selected]);
  });

  test("App 的版本：没连上时先记着，订阅上了就报（不带幂等键）；断线重连后再报一次，升级了的守护进程才看得到", () => {
    const { connection } = connect();
    const report = { version: "0.4.2", platform: "android" as const };
    connection.reportAppVersion(report);
    const socket = openAndSubscribe();
    expect(socket.last("report_app_version")).toMatchObject({ params: report });
    expect(socket.last("report_app_version").idempotencyKey).toBeUndefined();
    expect(socket.sent.filter((f) => f.method === "report_app_version")).toHaveLength(1);
    socket.drop();
    vi.advanceTimersByTime(500);
    const again = openAndSubscribe();
    expect(again.sent.filter((f) => f.method === "report_app_version").map((f) => f.params)).toEqual([report]);
  });

  test("守护进程推来的 browser_request：不进状态层，交给登记的那一处；结果连着才发、断着不发也不重发", () => {
    const { connection } = connect();
    const socket = openAndSubscribe();
    const seen: unknown[] = [];
    const off = connection.onBrowserRequest((request) => seen.push(request));
    const before = inputs.length;
    socket.push({ channel: "secretary", seq: 3, type: "browser_request", payload: { id: "br-1", op: "read" } });
    expect(seen).toEqual([{ id: "br-1", op: "read" }]);
    expect(inputs).toHaveLength(before);
    connection.browserReply("br-1", { ok: true, text: "正文" });
    expect(socket.last("browser_reply").params).toEqual({ id: "br-1", result: { ok: true, text: "正文" } });
    socket.drop();
    connection.browserReply("br-2", { ok: false, reason: "断了" });
    vi.advanceTimersByTime(500);
    const again = openAndSubscribe();
    expect(again.sent.some((f) => f.method === "browser_reply")).toBe(false);
    off();
    again.push({ channel: "secretary", seq: 3, type: "browser_request", payload: { id: "br-3", op: "read" } });
    expect(seen).toHaveLength(1);
  });
});

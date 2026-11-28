// 远程接手（488）在守护进程这一侧：agent 调 ego_ask_user 时起一次接手，用户在手机上（二狗网页，电脑浏览器也行）看着 ego 里那一页、
// 亲手点、拖、输字，这里把手势转过去；agent 那次工具调用一直挂着，到用户点「好了」「弄不了」、到点、那一轮被取消、用户在电脑上的
// ego 里接手了（ego 把空间停下）才返回。
//
// 一次接手：
// 1. 起中转进程（relay-script.ts 的脚本，用 ego-browser nodejs 跑）：本机回环上开一个临时端口等它连回来，第一行对一次性口令
//    （每一段一个，对上就作废）；它进 agent 那个 TaskSpace、找到那一页、读一次要处理的那块的位置，报 ready（网址、标题）。
//    起不来、进不了空间、30 秒没报 ready：这次接手不成（failed），工具当场返回，agent 按老办法 handOff；
// 2. ready 之后：对话里放一张远程接手卡（工具调用还没完就放：HostToolCall.postCards），发一条通知（手机本地提醒的那条路：
//    inbox 频道的临时事件 notify，点了去 #/relay/<编号>；通知里不显示内容开着时正文换成"有个网页要你来一下"）；
// 3. 网页打开那一页时 watch：这条连接成了唯一在看、在点的那一处（前一处收到 elsewhere）。有人看时让中转进程截图，一帧帧只推给它
//    （临时事件 phone_relay，不广播、不落盘；这条连接写不出去时这一帧不推、晚一点回 ack，截图跟着慢下来）；
//    手势只认在看的那一处：点、拖的坐标是那一帧画面上的比例，按那一帧截的那块（视口里的 CSS 坐标）换算成页面的 CSS 坐标；
//    每一步离上一步多久（dt）按网页那边的时间算，停了超过 1 秒的从头算（start），中转进程照这个节奏重放；
// 4. 结束（done、cannot、timeout、cancelled、user、failed）：告诉在看的那一处，让中转进程退出（不调 finish、不 handOff：空间还是
//    agent 的），关掉端口（口令一起作废），删掉脚本文件，卡上写明结局，工具返回。
// 中转进程自己退了（ego 的脚本可能跑不满 10 分钟就被截断）而接手还没结束：重新起一段，进同一个空间接着来（最多 MAX_SEGMENTS 段；
// 起来不到 5 秒就退的连着 3 次算接不上）。
//
// 隐私（ADR-0026 的 488 那一条）：画面、用户敲的字只经网页连守护进程的那条连接走——不存盘、不写事件、不进日志、不给模型；
// 日志里只有编号、结局和原因。结束了的接手只留结局（给晚打开那一页的看），不留画面。
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  type NotifyEventPayload,
  type PhoneRelayCardPayload,
  type PhoneRelayEvent,
  type PhoneRelayFinishParams,
  type PhoneRelayInfo,
  type PhoneRelayInputParams,
  type PhoneRelayLeaveParams,
  type PhoneRelayOutcome,
  type PhoneRelayView,
  type PhoneRelayWatchParams,
  phoneRelayRoute,
  t,
} from "@ergo/protocol";
import type { CardService } from "../cards/cards.ts";
import { RequestRejected } from "../errors.ts";
import type { EventStore } from "../events/event-store.ts";
import { writeFileAtomic } from "../util/atomic-file.ts";
import { phoneRelayArgs, phoneRelayScript } from "./relay-script.ts";

/** 默认等用户多久（分钟） */
export const PHONE_RELAY_DEFAULT_MINUTES = 10;
/** 最多等多久（分钟） */
export const PHONE_RELAY_MAX_MINUTES = 30;
/** 中转进程起来、报 ready 最多等多久（毫秒） */
export const PHONE_RELAY_READY_MS = 30_000;
/** 一次接手最多起几段中转进程（ego 的脚本被截断就重起一段） */
export const PHONE_RELAY_MAX_SEGMENTS = 30;
/** 停了超过这么久（毫秒）的下一步从头算节奏 */
export const PHONE_RELAY_GAP_MS = 1000;
/** 这条连接上还没写出去的超过这么多（字节），这一帧不推 */
export const PHONE_RELAY_BACKLOG_BYTES = 512 * 1024;
/** 结束了的接手留多少个（给晚打开那一页的看结局） */
const ENDED_KEEP = 50;
/** 记着最近几帧截的是哪一块（手势按它换算） */
const CLIPS_KEEP = 32;
/** 起来不到这么久（毫秒）就退的算"马上就退" */
const QUICK_EXIT_MS = 5000;
/** 马上就退连着几次算接不上 */
const QUICK_EXITS_MAX = 3;
/** 让中转进程退出后最多等它多久（毫秒），不退就杀掉 */
const STOP_WAIT_MS = 3000;
/** 这条连接写不出去时 ack 晚多久回（毫秒） */
const CONGESTED_ACK_MS = 100;

/** 一块（CSS 像素，视口坐标） */
export interface PhoneRelayBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 一条连接（网关的 FrontendConnection）：能往它推一条 phone_relay、知道它写不写得出去 */
export interface PhoneRelayPeer {
  sendPhoneRelay(event: PhoneRelayEvent): void;
  /** 这条连接上还没写出去的字节数 */
  phoneRelayBacklog(): number;
}

/** 起中转进程用的：现在能不能起、ego-browser 怎么起（ego lite 没开着时先替用户打开）；起不了说清原因（给 agent 看的） */
export interface PhoneRelayLauncher {
  prepare(): Promise<{ command: readonly string[] } | { error: string }>;
}

/** agent 请用户接手：哪个 TaskSpace、哪一页、要用户做什么、要处理的那一块、最多等几分钟 */
export interface PhoneRelayAsk {
  agentId: string;
  space: number;
  page: string;
  ask: string;
  element?: string | undefined;
  box?: PhoneRelayBox | undefined;
  minutes: number;
}

/** 一次接手的结果：结局、等了几分钟，接不上时的原因（给 agent 看的）、网站 */
export interface PhoneRelayResult {
  outcome: PhoneRelayOutcome;
  minutes: number;
  detail?: string;
  site?: string;
}

export interface PhoneRelays {
  /** agent 请用户接手：一直等到结束（signal 置位算这一轮被取消）；postCards 是工具调用还没完就把卡放进对话的那个口子 */
  ask(request: PhoneRelayAsk, call: { signal?: AbortSignal | undefined; postCards?: ((cardIds: string[]) => void) | undefined }): Promise<PhoneRelayResult>;
  /** 网页打开那一页：成了唯一在看的那一处；回这次接手的样子。没有这次接手时拒绝 */
  watch(peer: PhoneRelayPeer, params: PhoneRelayWatchParams): PhoneRelayInfo;
  /** 用户的手势：只认在看的那一处 */
  input(peer: PhoneRelayPeer, params: PhoneRelayInputParams): void;
  /** 「好了」「弄不了」：只认在看的那一处 */
  finish(peer: PhoneRelayPeer, params: PhoneRelayFinishParams): void;
  /** 这条连接不看了 */
  leave(peer: PhoneRelayPeer, params: PhoneRelayLeaveParams): void;
  /** 连接断了：它在看的都当不看了 */
  drop(peer: PhoneRelayPeer): void;
  /** 守护进程停下：进行中的都按"这一轮被取消"收尾 */
  close(): Promise<void>;
}

export interface PhoneRelaysOptions {
  /** 写中转脚本的目录（缓存区） */
  dir: string;
  launcher: PhoneRelayLauncher;
  cards: Pick<CardService, "create" | "buildUpdate" | "get">;
  store: Pick<EventStore, "append">;
  /** 发一条通知（inbox 频道的临时事件 notify） */
  notify(payload: NotifyEventPayload): void;
  /** agent 在界面上叫什么（个人助理是用户起的名字） */
  agentName(agentId: string): string;
  /** 现在（毫秒）；测试换成假的 */
  now?: () => number;
  /** 一分钟多少毫秒（测试调小） */
  minuteMs?: number;
  readyTimeoutMs?: number;
  log: (line: string) => void;
}

/** 中转进程发来的 */
type FromRelay =
  | { type: "hello"; token: string }
  | { type: "ready"; url: string; title: string; focus: boolean }
  | { type: "frame"; view: PhoneRelayView; clip: PhoneRelayBox; data: string }
  | { type: "lost"; reason: "user" | "error"; message?: string }
  | { type: "fail"; reason: "user" | "error"; message?: string }
  | { type: "inputError"; kind: string };

/** 一段中转进程 */
interface Segment {
  n: number;
  token: string | undefined;
  file: string;
  proc: ChildProcess | undefined;
  socket: net.Socket | undefined;
  startedAt: number;
  /** 退出了 */
  exited: Promise<void>;
  /** 是这边让它停的 */
  stopping: boolean;
  /** 它报过 lost / fail（自己说了为什么停） */
  said: boolean;
  /** 错误输出最后一点（只在 ready 之前出错时交给 agent：那时还没有用户敲的字） */
  stderr: string;
}

/** 一次接手 */
interface Relay {
  id: string;
  ask: PhoneRelayAsk;
  agentName: string;
  site: string;
  focus: boolean;
  expiresAt: string;
  state: "starting" | "open" | "ended";
  outcome?: PhoneRelayOutcome;
  /** 结束时给 agent 看的原因 */
  detail?: string;
  server: net.Server | undefined;
  port: number;
  command: readonly string[];
  segment: Segment | undefined;
  segments: number;
  quickExits: number;
  watcher: { peer: PhoneRelayPeer; view: PhoneRelayView } | undefined;
  /** 最近几帧：编号 → 截的是哪一块、哪一种 */
  clips: Map<number, { view: PhoneRelayView; clip: PhoneRelayBox }>;
  frameSeq: number;
  /** 上一个手势在网页那边的时间 */
  lastT: number | undefined;
  cardId: string | undefined;
  /** ready 了 */
  ready(): void;
  /** 结束：只算第一次 */
  settle(outcome: PhoneRelayOutcome, detail?: string): void;
  ended: Promise<void>;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** 网址的站点（显示用）：主机名；不是网址的原样（截短） */
export function siteOf(url: string, title: string): string {
  try {
    const host = new URL(url).host;
    if (host) return host;
  } catch {
    // 不是网址
  }
  return (title || url).slice(0, 100);
}

/** 给这一段中转进程发一条（还没连上、已经断了就算了） */
function sendTo(segment: Segment | undefined, message: unknown): void {
  const socket = segment?.socket;
  if (!socket || socket.destroyed) return;
  socket.write(`${JSON.stringify(message)}\n`);
}

function removeFile(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // 删不掉：下次起来时清缓存区
  }
}

export function createPhoneRelays(options: PhoneRelaysOptions): PhoneRelays {
  const { log } = options;
  const now = options.now ?? Date.now;
  const minuteMs = options.minuteMs ?? 60_000;
  const readyMs = options.readyTimeoutMs ?? PHONE_RELAY_READY_MS;
  const open = new Map<string, Relay>();
  /** 还没返回的 ask（停下时等它们收完尾） */
  const asking = new Set<Promise<unknown>>();
  /** 结束了的：编号 → 这次接手的样子（先进先出，留 ENDED_KEEP 个） */
  const ended = new Map<string, PhoneRelayInfo>();

  const info = (relay: Relay): PhoneRelayInfo => ({
    relayId: relay.id,
    agentName: relay.agentName,
    site: relay.site,
    ask: relay.ask.ask,
    focus: relay.focus,
    expiresAt: relay.expiresAt,
    state: relay.state === "ended" ? "ended" : "open",
    ...(relay.outcome === undefined ? {} : { outcome: relay.outcome }),
  });

  /** 在看的那一处要哪一块：没有要处理的那块时只有整页 */
  const viewOf = (relay: Relay, view: PhoneRelayView): PhoneRelayView => (relay.focus ? view : "page");

  /** 中转进程发来的一条 */
  const onMessage = (relay: Relay, segment: Segment, message: FromRelay) => {
    switch (message.type) {
      case "ready": {
        relay.site = siteOf(message.url, message.title);
        relay.focus = message.focus === true;
        // 重起的一段：照旧接着截在看的那一处要的
        if (relay.watcher) sendTo(segment, { type: "watch", view: viewOf(relay, relay.watcher.view) });
        relay.ready();
        return;
      }
      case "frame": {
        const seq = ++relay.frameSeq;
        relay.clips.set(seq, { view: message.view, clip: message.clip });
        if (relay.clips.size > CLIPS_KEEP) relay.clips.delete(relay.clips.keys().next().value!);
        const watcher = relay.watcher;
        const congested = watcher !== undefined && watcher.peer.phoneRelayBacklog() > PHONE_RELAY_BACKLOG_BYTES;
        if (watcher && !congested && viewOf(relay, watcher.view) === message.view) {
          watcher.peer.sendPhoneRelay({ kind: "frame", relayId: relay.id, seq, view: message.view, data: message.data });
        }
        if (congested) setTimeout(() => sendTo(segment, { type: "ack" }), CONGESTED_ACK_MS).unref();
        else sendTo(segment, { type: "ack" });
        return;
      }
      case "lost":
      case "fail":
        segment.said = true;
        if (message.reason === "user") relay.settle("user");
        else relay.settle("failed", message.message ?? "");
        return;
      case "inputError":
        // 某一下没发成（不记内容）
        log(`远程接手 ${relay.id}：一下手势（${message.kind}）没发到页面上`); // @i18n-ignore log
        return;
      case "hello":
        return;
    }
  };

  /** 起一段中转进程 */
  const startSegment = (relay: Relay): void => {
    const n = ++relay.segments;
    const token = randomBytes(24).toString("hex");
    const file = path.join(options.dir, `${relay.id}-${n}.mjs`);
    let markExited: () => void = () => {};
    const segment: Segment = {
      n,
      token,
      file,
      proc: undefined,
      socket: undefined,
      startedAt: now(),
      exited: new Promise<void>((resolve) => {
        markExited = resolve;
      }),
      stopping: false,
      said: false,
      stderr: "",
    };
    relay.segment = segment;
    try {
      fs.mkdirSync(options.dir, { recursive: true });
      writeFileAtomic(file, phoneRelayScript({ port: relay.port, token, space: relay.ask.space, page: relay.ask.page, element: relay.ask.element, box: relay.ask.box }));
    } catch (err) {
      markExited();
      relay.settle("failed", `写不了中转脚本：${err instanceof Error ? err.message : String(err)}`); // @i18n-ignore model
      return;
    }
    const [exe, ...pre] = relay.command;
    let proc: ChildProcess;
    try {
      proc = spawn(exe!, [...pre, ...phoneRelayArgs(file)], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    } catch (err) {
      markExited();
      removeFile(file);
      relay.settle("failed", `起不来 ego-browser：${err instanceof Error ? err.message : String(err)}`); // @i18n-ignore model
      return;
    }
    segment.proc = proc;
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      segment.stderr = (segment.stderr + chunk).slice(-600);
    });
    proc.once("error", (err) => {
      // 起不来（找不到文件……）时不一定还有 exit
      markExited();
      removeFile(file);
      if (!segment.stopping && relay.state !== "ended") relay.settle("failed", `起不来 ego-browser：${err.message}`); // @i18n-ignore model
    });
    proc.once("exit", (code) => {
      markExited();
      removeFile(file);
      segment.socket?.destroy();
      if (segment.stopping || segment.said || relay.state === "ended") return;
      if (relay.state === "starting") {
        relay.settle("failed", `中转进程退出了（退出码 ${code ?? "无"}）${segment.stderr ? `：${segment.stderr.trim().slice(-300)}` : ""}`); // @i18n-ignore model
        return;
      }
      // 接手还开着：ego 的脚本被截断了，重新起一段接着来
      const quick = now() - segment.startedAt < QUICK_EXIT_MS;
      relay.quickExits = quick ? relay.quickExits + 1 : 0;
      if (relay.quickExits >= QUICK_EXITS_MAX || relay.segments >= PHONE_RELAY_MAX_SEGMENTS) {
        relay.settle("failed", `中转进程一直退出（第 ${relay.segments} 段，退出码 ${code ?? "无"}）`); // @i18n-ignore model
        return;
      }
      log(`远程接手 ${relay.id}：第 ${segment.n} 段中转进程退出了（退出码 ${code ?? "无"}），重新进同一个空间接着来`); // @i18n-ignore log
      startSegment(relay);
    });
  };

  /** 本机回环上等中转进程连回来：第一行对得上这一段的口令才认（对上就作废） */
  const listen = (relay: Relay): Promise<void> =>
    new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        socket.setEncoding("utf8");
        socket.setNoDelay(true);
        let buffer = "";
        let segment: Segment | undefined;
        const refuse = () => socket.destroy();
        const timer = setTimeout(refuse, 10_000);
        timer.unref();
        socket.on("data", (chunk: string) => {
          buffer += chunk;
          if (buffer.length > 4 * 1024 * 1024 && !segment) return refuse();
          for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
            const line = buffer.slice(0, at);
            buffer = buffer.slice(at + 1);
            let message: FromRelay;
            try {
              message = JSON.parse(line) as FromRelay;
            } catch {
              continue;
            }
            if (!segment) {
              const current = relay.segment;
              if (message.type !== "hello" || !current || current.token === undefined || message.token !== current.token || current.socket) return refuse();
              clearTimeout(timer);
              current.token = undefined;
              current.socket = socket;
              segment = current;
              continue;
            }
            onMessage(relay, segment, message);
          }
        });
        socket.on("error", () => {});
        socket.on("close", () => clearTimeout(timer));
      });
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        relay.server = server;
        relay.port = (server.address() as net.AddressInfo).port;
        resolve();
      });
    });

  /** 收尾：告诉在看的那一处、让中转进程退出、关端口、卡上写结局、记一笔 */
  const finishRelay = async (relay: Relay): Promise<void> => {
    open.delete(relay.id);
    const outcome = relay.outcome!;
    relay.watcher?.peer.sendPhoneRelay({ kind: "ended", relayId: relay.id, outcome });
    relay.watcher = undefined;
    const segment = relay.segment;
    if (segment) {
      segment.stopping = true;
      segment.token = undefined;
      sendTo(segment, { type: "stop" });
      segment.socket?.end();
      const proc = segment.proc;
      if (proc && proc.exitCode === null && proc.signalCode === null) {
        const timer = setTimeout(() => proc.kill(), STOP_WAIT_MS);
        timer.unref();
        await segment.exited;
        clearTimeout(timer);
      }
      removeFile(segment.file);
    }
    relay.server?.close();
    if (relay.cardId) {
      const card = options.cards.get(relay.cardId);
      if (card) {
        const payload: PhoneRelayCardPayload = { ...(card.payload as PhoneRelayCardPayload), site: relay.site, outcome };
        const change =
          outcome === "done"
            ? { payload, status: "handled" as const }
            : { payload, status: "expired" as const, expiredNote: t(`phoneRelay.outcome.${outcome}`) };
        options.store.append(options.cards.buildUpdate(relay.cardId, change).event);
      }
    }
    ended.set(relay.id, info(relay));
    if (ended.size > ENDED_KEEP) ended.delete(ended.keys().next().value!);
    log(`远程接手 ${relay.id} 结束：${outcome}${relay.detail ? `（${relay.detail.slice(0, 200)}）` : ""}`); // @i18n-ignore log
  };

  const current = (peer: PhoneRelayPeer, relayId: string): Relay => {
    const relay = open.get(relayId);
    if (!relay || relay.state !== "open") throw new RequestRejected("not_found", t("phoneRelay.gone"));
    if (relay.watcher?.peer !== peer) throw new RequestRejected("not_allowed", t("phoneRelay.elsewhere"));
    return relay;
  };

  const askOnce = async (request: PhoneRelayAsk, call: { signal?: AbortSignal | undefined; postCards?: ((cardIds: string[]) => void) | undefined }): Promise<PhoneRelayResult> => {
    const minutes = Math.min(PHONE_RELAY_MAX_MINUTES, Math.max(1, Math.round(request.minutes)));
    // 同一个空间同一页已经在等用户了（并排调了两次）：不再起一次
    if ([...open.values()].some((r) => r.ask.agentId === request.agentId && r.ask.space === request.space && r.ask.page === request.page)) {
      return { outcome: "failed", minutes, detail: "这一页已经在等用户处理了（上一次 ego_ask_user 还没返回）" }; // @i18n-ignore model
    }
    const prepared = await options.launcher.prepare();
    if ("error" in prepared) return { outcome: "failed", minutes, detail: prepared.error };
    const id = `r-${randomBytes(8).toString("hex")}`;
    let markReady: () => void = () => {};
    let markEnded: () => void = () => {};
    const readyNow = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const relay: Relay = {
      id,
      ask: { ...request, minutes },
      agentName: options.agentName(request.agentId),
      site: "",
      focus: false,
      expiresAt: new Date(now() + minutes * minuteMs).toISOString(),
      state: "starting",
      server: undefined,
      port: 0,
      command: prepared.command,
      segment: undefined,
      segments: 0,
      quickExits: 0,
      watcher: undefined,
      clips: new Map(),
      frameSeq: 0,
      lastT: undefined,
      cardId: undefined,
      ready: () => {
        if (relay.state === "starting") {
          relay.state = "open";
          markReady();
        }
      },
      settle: (outcome, detail) => {
        if (relay.state === "ended") return;
        relay.state = "ended";
        relay.outcome = outcome;
        if (detail) relay.detail = detail;
        markReady();
        markEnded();
      },
      ended: new Promise<void>((resolve) => {
        markEnded = resolve;
      }),
    };
    open.set(id, relay);
    const onAbort = () => relay.settle("cancelled");
    if (call.signal?.aborted) relay.settle("cancelled");
    call.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await listen(relay);
    } catch (err) {
      relay.settle("failed", `开不了本机的端口：${err instanceof Error ? err.message : String(err)}`); // @i18n-ignore model
    }
    if (relay.state === "starting") startSegment(relay);
    const readyTimer = setTimeout(() => relay.settle("failed", `中转进程 ${Math.round(readyMs / 1000)} 秒没接上那一页`), readyMs); // @i18n-ignore model
    readyTimer.unref();
    await readyNow;
    clearTimeout(readyTimer);
    if (relay.state === "open") {
      // ready 了：对话里放卡、发通知，开始计时
      const payload: PhoneRelayCardPayload = { relayId: id, agentName: relay.agentName, site: relay.site, ask: request.ask, focus: relay.focus, expiresAt: relay.expiresAt };
      if (call.postCards) {
        const card = options.cards.create({ type: "phone_relay", payload });
        relay.cardId = card.id;
        call.postCards([card.id]);
      }
      const site = relay.site || t("phoneRelay.siteUnknown");
      options.notify({
        id: `relay-${id}`,
        title: t("phoneRelay.notify.title", { agent: relay.agentName, site }),
        body: request.ask,
        route: phoneRelayRoute(id),
        hiddenBody: t("phoneRelay.notify.hidden"),
      });
      log(`远程接手 ${id}：${relay.agentName} 请用户处理（空间 ${request.space}、页面 ${request.page}、${site}），最多等 ${minutes} 分钟`); // @i18n-ignore log
      const timer = setTimeout(() => relay.settle("timeout"), minutes * minuteMs);
      timer.unref();
      await relay.ended;
      clearTimeout(timer);
    }
    call.signal?.removeEventListener("abort", onAbort);
    await finishRelay(relay);
    return { outcome: relay.outcome!, minutes, ...(relay.detail ? { detail: relay.detail } : {}), ...(relay.site ? { site: relay.site } : {}) };
  };

  return {
    ask(request, call) {
      const running = askOnce(request, call);
      asking.add(running);
      const forget = () => void asking.delete(running);
      running.then(forget, forget);
      return running;
    },

    watch(peer, params) {
      const relay = open.get(params.relayId);
      if (!relay || relay.state !== "open") {
        const done = ended.get(params.relayId);
        if (done) return done;
        throw new RequestRejected("not_found", t("phoneRelay.gone"));
      }
      const before = relay.watcher;
      if (before && before.peer !== peer) before.peer.sendPhoneRelay({ kind: "elsewhere", relayId: relay.id });
      const view = viewOf(relay, params.view);
      relay.watcher = { peer, view };
      sendTo(relay.segment, { type: "watch", view });
      return info(relay);
    },

    input(peer, params) {
      const relay = current(peer, params.relayId);
      const seen = relay.clips.get(params.frame) ?? [...relay.clips.values()].findLast((c) => c.view === viewOf(relay, relay.watcher!.view));
      const events: unknown[] = [];
      for (const e of params.events) {
        const last = relay.lastT;
        const start = last === undefined || e.t < last || e.t - last > PHONE_RELAY_GAP_MS;
        const dt = start ? 0 : e.t - last;
        relay.lastT = e.t;
        if (e.kind === "text" || e.kind === "key") {
          events.push({ ...e, dt, start });
          continue;
        }
        // 点、拖：画面上的比例 → 那一帧截的那块里的 CSS 坐标（视口）。还没收到过画面的不认
        if (!seen) continue;
        const { clip } = seen;
        events.push({ kind: e.kind, x: round(clip.x + e.x * clip.width), y: round(clip.y + e.y * clip.height), dt, start });
      }
      if (events.length > 0) sendTo(relay.segment, { type: "input", events });
    },

    finish(peer, params) {
      current(peer, params.relayId).settle(params.outcome);
    },

    leave(peer, params) {
      const relay = open.get(params.relayId);
      if (!relay || relay.watcher?.peer !== peer) return;
      relay.watcher = undefined;
      sendTo(relay.segment, { type: "unwatch" });
    },

    drop(peer) {
      for (const relay of open.values()) {
        if (relay.watcher?.peer !== peer) continue;
        relay.watcher = undefined;
        sendTo(relay.segment, { type: "unwatch" });
      }
    },

    async close() {
      for (const relay of open.values()) relay.settle("cancelled");
      await Promise.allSettled(asking);
    },
  };
}

/** 起来时清掉缓存区里上一次留下的中转脚本（守护进程崩了没删的） */
export function clearPhoneRelayScripts(dir: string): void {
  try {
    for (const name of fs.readdirSync(dir)) if (name.endsWith(".mjs")) fs.rmSync(path.join(dir, name), { force: true });
  } catch {
    // 目录还没有
  }
}

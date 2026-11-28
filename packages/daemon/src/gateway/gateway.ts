// 网关：两个监听端口，都只监听 127.0.0.1。
// - 本机端口：校验 Host 和 Origin（local-origin.ts）；默认自动信任；
// - 外网端口：隧道的唯一目标，永远不享受本机信任，每个 HTTP 请求和 WebSocket 握手都要带有效的设备凭证；
//   没有凭证只能拿到页面本身、查"我有没有被信任"、发配对请求（external.ts）。本机信任只看从哪个端口进来，不看来源 IP。
// - 本机来的也要配对（469，设置项，默认关；pairing/local-access.ts）：开着时本机端口和外网端口同一套规矩——没凭证的只能拿页面、
//   查状态、发配对请求；凭证 cookie 的名字带本机端口（同一台电脑上几份二狗互不覆盖）。不带浏览器的本机调用方照常能用：
//   带着本机程序令牌（LOCAL_TOKEN_HEADER，命令行、冒烟脚本、守护进程自己截服务首页）的当本机程序信任；服务管家的健康探针
//   只放 /healthz 这一个；项目的服务报事件、项目自动转的 MCP 自带 Bearer 凭证，交给接口自己认。打开的那一刻本机端口上没凭证的
//   连接都断开；本机端口上靠端口被信任的浏览器去打开它时，先替这个浏览器配上对（/api/local-pairing），不把自己关在外面。
// 两个端口提供同样的东西：
// - Web UI 的静态文件（单文件构建产物 index.html，每次请求看一眼换没换，重新构建后不用重启；原样发出，不往页面里塞任何密钥或令牌，
//   只有配置里写了 webUi.title 时换掉标签页上的标题，470）。发哪一份由 web-page.ts 定（484）：盘上的换了一版、协议的指纹和
//   守护进程自己的对不上（协议改了，还没重启）时，照旧发启动时那一版，重启后再用新版；
//   浏览器说收 gzip 的压缩了发（450：页面近 4 MB，压完 1 MB 左右；手机经隧道切回前台、页面换了一版要重新下的时候白屏的那几秒
//   主要花在下载上），页面没变就用上次压好的；
//   视觉风格的字体在构建产物的 fonts/ 下，按 /fonts/ 提供（fonts.ts）；报告页预览 PDF 用的 pdf.js 在 pdfjs/ 下，
//   按 /pdfjs/ 提供（pdfjs.ts，页面打开 PDF 时才取）；
// - 地图（429，map-routes.ts）：/tiles/<源>/<z>/<x>/<y> 转发 OpenStreetMap 的瓦片（带缓存），/_AMapService/… 是高德 JS API 的
//   安全密钥代理（拼上安全密钥再转给高德，安全密钥不进页面）；都是地图插件的服务现取，插件没启用时回"地图插件没启用"；
//   网页是哪一版（web-page.ts，发的那一份的）：订阅的响应里带着，发的那份换了一版时在活动状态频道上推一条临时的 web_version，
//   GET /api/web-version 现问；开着的页面和自己的对不上就提示刷新；
// - 健康探针 /healthz（LSM 用）：秘书和 Web UI 构建产物的状况，不健康时回 503 并写明原因；启用着的插件没装上算降级
//   （status 是 degraded、写明原因，照旧回 200）；
// - /api/access：这个请求被信任吗（本机、已配对设备、都不是）；
// - /api/：别的 HTTP 接口（媒体的分片续传上传、下载，会话历史分页），见 http-api.ts；
// - /apps/<应用名>/…（apps/proxy.ts）：按转发登记表把本机服务的页面转发过去（普通请求、流式、WebSocket 升级），
//   鉴权和二狗自己的页面一样（外网端口要设备凭证），没登记的 404；
// - /ws：每个前端一条 WebSocket，帧分请求、响应、事件三种（共享协议包定义）。服务端定时 ping，
//   一个心跳周期里没回 pong 的连接（半开的：对方已经没了、连接没正常关掉）直接断掉；
//   已配对设备的连接在心跳时复查凭证，被吊销时立即关掉（关闭码 WS_CLOSE_UNPAIRED）。
//   浏览侧边栏：连接报的浏览器（browser_status）、回的结果（browser_reply）交给 browsing/browser-links.ts，
//   秘书的网页工具要这台设备办的事（browser_request）只推给报过那个浏览器的连接；连接断了告诉它。
//   远程接手（488，phone-relay/）：网页看、点 agent 在 ego 里那一页（phone_relay_watch / input / finish / leave）交给 phone-relay 的那一份，
//   画面只推给在看的那条连接（临时事件 phone_relay，不广播）；连接断了它在看的都当不看了。
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import zlib from "node:zlib";
import {
  type AccessInfo,
  type BrowserRequest,
  CHANNELS,
  EVENT_TYPES,
  type CardActionParams,
  type CardActionResult,
  type ConversationId,
  type ConvertTaskParams,
  type ConvertTaskResult,
  type DeviceBatchActionParams,
  type DeviceBatchActionResult,
  type ErrorBody,
  type EventFrame,
  FRONTEND_PROTOCOL_VERSION,
  HTTP_API_PREFIX,
  HTTP_PATHS,
  type InboxActionParams,
  type InboxActionResult,
  isChannel,
  isEphemeralEventType,
  type MarkReadParams,
  type QueuedMessageActionResult,
  type RequestEffectUndoParams,
  type RequestEffectUndoResult,
  type RollbackSessionParams,
  type RollbackSessionResult,
  type SwitchBranchParams,
  type SwitchBranchResult,
  type StopReplyParams,
  type StopReplyResult,
  type MarkReadResult,
  METHODS,
  type NewProjectParams,
  type NewProjectResult,
  type PairedDevice,
  type ParsedRequest,
  parseRequest,
  type PhoneRelayEvent,
  type ProjectActionParams,
  type ProjectActionResult,
  type ProjectServicesActionParams,
  type ProjectServicesActionResult,
  type ResetMaintainerParams,
  type ResetMaintainerResult,
  type ResponseFrame,
  type RevokeDeviceParams,
  type RevokeDeviceResult,
  type StartTaskParams,
  type StartTaskResult,
  type UpdateWatchCategoriesParams,
  type UpdateWatchCategoriesResult,
  type SubscribeResult,
  type TaskActionParams,
  type TaskActionResult,
  type TaskBatchActionParams,
  type TaskBatchActionResult,
  type RetryVoiceParams,
  type RetryVoiceResult,
  type SetToolkitParams,
  type SetToolkitResult,
  type CreateReminderParams,
  type CreateReminderResult,
  type ReminderActionParams,
  type ReminderActionResult,
  type DaemonInfo,
  type ScheduledJobActionParams,
  type ScheduledJobActionResult,
  type RescheduleJobParams,
  type RescheduleJobResult,
  type RunJobNowParams,
  type RunJobNowResult,
  type SetProjectVoiceAnnounceParams,
  type SetProjectVoiceAnnounceResult,
  type RenameProjectParams,
  type RenameProjectResult,
  type SetVoiceAnnounceParams,
  type SetVoiceAnnounceResult,
  type ReportAppVersionParams,
  type WebVersionEventPayload,
  type WebVersionView,
  WS_CLOSE_UNPAIRED,
  compactChannel,
  checkHttpBody,
  LOCAL_TOKEN_HEADER,
  LocalPairingBody,
  type LocalPairingResult,
  type LocalPairingView,
  protocolFingerprint,
  t,
} from "@ergo/protocol";
import { type PerMessageDeflateOptions, WebSocket, WebSocketServer } from "ws";
import type { AppProxy, AppRequestContext } from "../apps/proxy.ts";
import { type BrowserLinks, type BrowserPeer, browsingOff } from "../browsing/api.ts";
import type { PhoneRelayPeer, PhoneRelays } from "../phone-relay/index.ts";
import type { MapService } from "../map/api.ts";
import { firstReplayAfter, isConversationChannel, replayPins } from "../conversation/history.ts";
import { type AttachmentLookup, type MessageScope, postUserMessage, type VoiceIntake } from "../conversation/messages.ts";
import { removeQueued, reorderQueued } from "../conversation/message-queue.ts";
import type { StreamHub } from "../conversation/stream-hub.ts";
import { RequestRejected } from "../errors.ts";
import type { EphemeralSource } from "../events/ephemeral.ts";
import type { EventStore, NewEvent, StoredEvent } from "../events/event-store.ts";
import { type CookieNames, EXTERNAL_COOKIES, localCookies, readCookie } from "../pairing/credentials.ts";
import type { LocalPairingSetting, LocalToken } from "../pairing/local-access.ts";
import { checkExternalOrigin, clearDeviceCookie, deviceCookie, type DevicePairing, handlePairingRoute, type PairingRouteOptions, readJson, requestSource } from "./external.ts";
import { FONTS_PREFIX, serveFont } from "./fonts.ts";
import { MAP_FRAME_PATH, serveMapFrame } from "./map-frame.ts";
import { isMapPath, serveMap } from "./map-routes.ts";
import { type HttpApi, sendError, sendJson } from "./http-api.ts";
import { checkLocalRequest } from "./local-origin.ts";
import { PDFJS_PREFIX, servePdfjs } from "./pdfjs.ts";
import { DEFAULT_WEB_VERSION_POLL_MS, openWebPage } from "./web-page.ts";

export const LOCAL_HOST = "127.0.0.1";
/** 单帧上限：文本消息足够；图片和文件走 HTTP 上传 */
const MAX_FRAME_BYTES = 1024 * 1024;
/**
 * 前端 WebSocket 的压缩（permessage-deflate，452）：冷打开、新设备第一次打开要把会话频道以外的历史全部补一遍（用户那台 2026-11-09
 * 数过：一打开就订阅的那几个频道约 1.7 万条、22 MB），经隧道到手机时字节少很多。同一条连接共用压缩上下文（一帧帧事件的 JSON 很像：
 * 合成的用户量级数据压到原来的 4%，内容换成随机汉字也有 32%）；每条连接压缩那头约 100 KB 内存（窗口 2^13、memLevel 7，比 zlib 默认的
 * 约 300 KB 小，压缩比只差几个百分点）。浏览器（Chromium 内核，鸿蒙 ArkWeb 也是）握手时会提；不提的客户端照常不压。
 * 注意 ws 的 threshold 只在不共用上下文时才管用，所以小帧不压是发的时候按帧挑（COMPRESS_MIN_CHARS）
 */
const PER_MESSAGE_DEFLATE: PerMessageDeflateOptions = { zlibDeflateOptions: { memLevel: 7 }, serverMaxWindowBits: 13 };
/** 短于这么多字（UTF-16 码元，汉字按字节只会更多）的帧不压：回执、空订阅的响应这类，压了省不下几个字节，白走一趟 zlib */
export const COMPRESS_MIN_CHARS = 128;
/** 停机时等已经交给连接的帧写出去最多多久（对方收得慢、写不进去时不一直挡着停机） */
const CLOSE_FLUSH_MS = 1000;
/** WebSocket 心跳的默认间隔（nginx 的 proxy_read_timeout 比它长得多，隧道上不会因为没流量被掐） */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

/** 守护进程其他部分报给 /healthz 的健康状况 */
export interface HealthReport {
  ok: boolean;
  /** 原样放进 /healthz 返回里的细节（比如秘书的状态） */
  details: Record<string, unknown>;
  /** 不健康的原因 */
  reasons: string[];
  /**
   * 降级的原因（启用着的插件没装上）：服务照常能用，只是有东西没起来。不空时整体状态是 degraded，
   * 原因并进 reasons；HTTP 照旧 200（LSM 的 health 档按状态码判死活，503 会被当成挂了）
   */
  degraded?: string[];
}

/** 网关交给别的模块处理的请求（不满足时抛 RequestRejected，网关回成错误响应） */
export interface RequestHandlers {
  /** 对卡片做动作（cards/cards.ts） */
  /** 要先等一件事的动作（归档清单上"继续"返工，先停稳负责人）结果晚一点才有（Promise） */
  cardAction(params: CardActionParams, idempotencyKey: string): CardActionResult | Promise<CardActionResult>;
  /** 对待我处理事项做动作（inbox/inbox.ts） */
  inboxAction(params: InboxActionParams, idempotencyKey: string): InboxActionResult;
  /** 吊销一台已配对设备（pairing/pairing.ts）；它开着的 WebSocket 由网关随后关掉 */
  revokeDevice(params: RevokeDeviceParams, idempotencyKey: string): RevokeDeviceResult;
  /** 设置里多选的延期、吊销、删除（pairing/pairing.ts）；吊销、删除的设备开着的 WebSocket 由网关随后关掉 */
  deviceBatchAction(params: DeviceBatchActionParams, idempotencyKey: string): DeviceBatchActionResult;
  /** 这台已配对设备上的手机 App 报版本（pairing/pairing.ts） */
  reportAppVersion(deviceId: string, params: ReportAppVersionParams): void;
  /** 点"发起任务"按钮（tasks/tasks.ts）：直接建出任务（规划中） */
  startTask(params: StartTaskParams, idempotencyKey: string): StartTaskResult;
  /** 设置页改关注类别（watch-categories/）：设置随后在关注类别频道推送 */
  updateWatchCategories(params: UpdateWatchCategoriesParams, idempotencyKey: string): UpdateWatchCategoriesResult;
  /** 用户对任务的控制（tasks/execution.ts）：暂停、继续、取消、重试、返工、由我验收的验收通过或退回 */
  /** 从某个阶段重做要先停稳负责人手头这一轮，结果晚一点才有（Promise） */
  taskAction?(params: TaskActionParams, idempotencyKey: string): TaskActionResult | Promise<TaskActionResult>;
  /** 一次对多个任务做同一个控制（tasks/batch.ts：看板多选）：各自成败、逐条回报 */
  taskBatchAction?(params: TaskBatchActionParams, idempotencyKey: string): Promise<TaskBatchActionResult>;
  /**
   * 发消息：秘书会话之外的会话（负责人会话）能不能发、消息属于哪个任务或项目（项目负责人的会话）。
   * 不认识的会话返回 undefined（这个版本还不能往那里发）；不让发就抛 RequestRejected（比如已归档的项目只读）
   */
  messageScope?(conversation: ConversationId, taskId?: string): MessageScope | undefined;
  /**
   * 用户的消息之前、同一事务先追加的事件（项目负责人手上没有在进行的会话段时开一个对话段，分隔线排在这句话之前）。
   * 事件要带由请求的幂等键派生的幂等键（重发不多开一段）
   */
  messagePrelude?(conversation: ConversationId, idempotencyKey: string, taskId?: string): NewEvent[];
  /** 点"新建项目"（projects/projects.ts）：秘书直接收口出"建议立项"卡 */
  newProject(params: NewProjectParams, idempotencyKey: string): NewProjectResult;
  /** 把任务转为项目（projects/projects.ts） */
  convertTaskToProject(params: ConvertTaskParams, idempotencyKey: string): ConvertTaskResult;
  /** 项目页上的动作（projects/projects.ts）：删除只放一条二次确认进待我处理 */
  projectAction(params: ProjectActionParams, idempotencyKey: string): ProjectActionResult;
  /**
   * 项目卡片、项目页上的"启动""关闭"（project-services/）：经 LSM 把使用中的项目的服务全部拉起、全部关掉；
   * 做不了的（LSM 没连上、项目不是使用中、没有服务）抛 RequestRejected 说清原因。不给就不能启停
   */
  projectServicesAction?(params: ProjectServicesActionParams, idempotencyKey: string): ProjectServicesActionResult;
  /** 项目页上的"重置负责人"（projects/projects.ts）：不改项目状态，负责人新开一段会话；不给就不能重置 */
  resetMaintainer?(params: ResetMaintainerParams, idempotencyKey: string): ResetMaintainerResult;
  /** 发消息时收下语音 part（voice/）；不给就不能发语音 */
  voiceIntake?: VoiceIntake;
  /** 气泡菜单里的"重新识别"（voice/） */
  retryVoice?(params: RetryVoiceParams, idempotencyKey: string): RetryVoiceResult;
  /** 项目页、任务详情里直接改工具包（toolkit/）；不给就不能改 */
  setToolkit?(params: SetToolkitParams, idempotencyKey: string): SetToolkitResult;
  /** 看板上对定时触发的任务的动作（scheduled-jobs/，定时作业）：暂停、恢复、取消 */
  scheduledJobAction?(params: ScheduledJobActionParams, idempotencyKey: string): ScheduledJobActionResult;
  /** 任务操作菜单里的"改时间"（scheduled-jobs/）：换定时触发的任务的时间表 */
  rescheduleJob?(params: RescheduleJobParams, idempotencyKey: string): RescheduleJobResult;
  /** 任务操作菜单里的"立即运行一次"（scheduled-jobs/）：定时 / 事件触发的任务等同被触发一次，触发记成手动 */
  runJobNow?(params: RunJobNowParams, idempotencyKey: string): RunJobNowResult;
  /** 任务操作菜单里的"跑完自动播报：开 / 关"（tasks/） */
  setVoiceAnnounce?(params: SetVoiceAnnounceParams, idempotencyKey: string): SetVoiceAnnounceResult;
  setProjectVoiceAnnounce?(params: SetProjectVoiceAnnounceParams, idempotencyKey: string): SetProjectVoiceAnnounceResult;
  /** 项目一览卡片的菜单、项目档案里的"改名"（projects/，482）：只改名字，马上生效 */
  renameProject?(params: RenameProjectParams, idempotencyKey: string): RenameProjectResult;
  /** 发起对话框里的"只提醒我"：建一条简单提醒 */
  createReminder?(params: CreateReminderParams, idempotencyKey: string): CreateReminderResult;
  /** 看板菜单、提醒卡上的按钮、看板多选：对一条或几条简单提醒取消、归档、删除，各自成败、逐条回报 */
  reminderAction?(params: ReminderActionParams, idempotencyKey: string): ReminderActionResult;
  /** 记下会话看到哪一条了（conversation/read-marks.ts）：秘书页上的已读位置，几台设备同步 */
  markRead?(params: MarkReadParams, idempotencyKey: string): MarkReadResult;
  /** 守护进程是哪一版、什么时候起来的、它此刻的时间（设置里的关于二狗、Debug 工具集）；只读 */
  daemonInfo?(): DaemonInfo;
  /** 输入框旁的"停止"：停下这个会话的 agent 正在回复的这一轮；不给就不能停 */
  stopReply?(params: StopReplyParams, idempotencyKey: string): StopReplyResult;
  /** 会话回退：缩小视图里点 ↶、确认之后回到某条之前；做完才回响应。不给就不能回退 */
  rollbackSession?(params: RollbackSessionParams, idempotencyKey: string): Promise<RollbackSessionResult>;
  /** 切换分支：展开的 ⑂ 预览上点"切换到这条分支"；做完才回响应。不给就不能切换 */
  switchBranch?(params: SwitchBranchParams, idempotencyKey: string): Promise<SwitchBranchResult>;
  /** 废弃分支详情里一件遗留效果的「申请撤回」：记一笔、调撤销接口。不给就不能申请 */
  requestEffectUndo?(params: RequestEffectUndoParams, idempotencyKey: string): Promise<RequestEffectUndoResult>;
}

export interface GatewayOptions {
  /** 本机端口；0 表示由系统挑一个空闲端口（测试用） */
  port: number;
  /** 外网端口（隧道的目标）；0 表示由系统挑一个空闲端口（测试用） */
  externalPort: number;
  /** 设备配对：外网端口上校验凭证、配对接口、吊销时关连接 */
  pairing: DevicePairing;
  /** WebSocket 心跳的间隔（毫秒），默认 30 秒 */
  heartbeatIntervalMs?: number;
  store: EventStore;
  streams: StreamHub;
  /** 别的临时事件（到点的提醒这类通知），和流式增量一样只推给正连着、订阅了那个频道的前端 */
  notifications: EphemeralSource;
  /**
   * 订阅某个频道时补推的临时状态（项目列表频道的 project_services，项目的服务现在的样子）：临时事件不补发，
   * 连上、重连时靠它拿到现在的全量；不给就没有
   */
  snapshot?: (channel: string) => EventFrame[];
  requests: RequestHandlers;
  /** Web UI 构建产物所在的目录（里面有 index.html） */
  webRoot: string;
  /** 浏览器标签页上的标题（470，配置里的 webUi.title）：发页面时换掉 <title>；不给照原样发 */
  pageTitle?: string;
  /** 多久看一眼 index.html 换没换（毫秒），默认 2 秒 */
  webVersionPollMs?: number;
  /** 守护进程其他部分的健康状况，合进 /healthz */
  health: () => HealthReport;
  /** /api/ 下的 HTTP 接口（媒体上传下载、历史分页） */
  api: HttpApi;
  /** 发消息时核对附件（媒体库） */
  attachments: AttachmentLookup;
  /** 转发本机服务的页面：/apps/<应用名>/… 交给它（apps/proxy.ts） */
  apps: AppProxy;
  /**
   * 浏览侧边栏：设备报的浏览器、秘书的网页工具转给设备的事；不给就不认 browser_status、browser_reply。
   * 是浏览插件的，现取：插件没启用时回 undefined，这两个请求回"内置浏览器插件没启用"
   */
  browsers?: () => BrowserLinks | undefined;
  /** 地图插件的服务：/tiles/、/_AMapService/ 交给它（现取，插件没启用时回 undefined）；不给就当没启用 */
  map?: () => MapService | undefined;
  /** 远程接手（488）：网页看、点 agent 在 ego 里那一页；不给就不认 phone_relay_* */
  phoneRelays?: Pick<PhoneRelays, "watch" | "input" | "finish" | "leave" | "drop">;
  /**
   * 本机来的也要配对（469）：设置（每个请求现取）和本机程序的令牌怎么认。不给就和以前一样：本机端口来的一律信任，
   * 没有 /api/local-pairing
   */
  localAccess?: { setting: LocalPairingSetting; token: Pick<LocalToken, "matches"> };
  log: (line: string) => void;
}

export interface Gateway {
  /** 本机端口实际监听的端口 */
  readonly port: number;
  /** 本机地址，如 http://127.0.0.1:8810 */
  readonly url: string;
  /** 外网端口实际监听的端口 */
  readonly externalPort: number;
  /** 外网端口的地址（隧道连这里），如 http://127.0.0.1:8811 */
  readonly externalUrl: string;
  close(): Promise<void>;
}

/** 外网端口上一条 WebSocket 背后的已配对设备：心跳时复查凭证，还有效就算用了一次 */
interface DeviceSession {
  deviceId: string;
  refresh(): boolean;
}

/**
 * 一个请求凭什么被信任：从本机端口进来（program：本机来的也要配对开着时，带着本机程序令牌的），
 * 或者带着有效凭证的已配对设备（local：从本机端口进来的，469）
 */
type Trust = { kind: "local"; program?: true } | { kind: "device"; device: PairedDevice; local?: true };

/** 没被本机信任的请求从哪个端口来：外网端口，或者本机来的也要配对开着时的本机端口（cookie 名带端口，来源按 TCP 对端） */
interface UntrustedSide {
  cookies: CookieNames;
  local: boolean;
  pairingRoute: PairingRouteOptions;
}

const pathnameOf = (req: http.IncomingMessage) => new URL(req.url ?? "/", `http://${LOCAL_HOST}`).pathname;
/** 本机端口上的来源：TCP 对端（本机端口上不信任客户端写的 X-Real-IP） */
const localSource = (req: http.IncomingMessage) => ({ source: req.socket.remoteAddress ?? LOCAL_HOST, viaTunnel: false, local: true });
/**
 * 转发给本机服务时写明的：浏览器连二狗用的协议（本机端口 http；外网端口按 nginx 覆盖写的 X-Forwarded-Proto，
 * 只在外网端口上信任它，没有就是直连的 http）、来源（外网端口同配对限频，以 X-Real-IP 为准）、哪台设备
 */
const appContext = (req: http.IncomingMessage, trust: Trust): AppRequestContext => {
  if (trust.kind === "local") return { proto: "http", source: req.socket.remoteAddress ?? LOCAL_HOST };
  if (trust.local) return { proto: "http", source: localSource(req).source, deviceId: trust.device.id };
  const proto = req.headers["x-forwarded-proto"];
  return { proto: proto === "https" ? "https" : "http", source: requestSource(req).source, deviceId: trust.device.id };
};
const isPage = (pathname: string) => pathname === "/" || pathname === "/index.html";
/** 页面里的 <title>…</title>（第一个） */
const TITLE_TAG = /<title>[^<]*<\/title>/i;
/** 页面里第一个 <title>…</title> 换成给的标题（转义成纯文字）；没有 <title> 的原样 */
export function withPageTitle(page: Buffer, title: string): Buffer {
  const html = page.toString("utf8");
  if (!TITLE_TAG.test(html)) return page;
  const escaped = title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return Buffer.from(html.replace(TITLE_TAG, () => `<title>${escaped}</title>`), "utf8");
}
/**
 * 这是不是浏览器的一次页面导航：Accept 里有 text/html，或者 Sec-Fetch-Dest 是 document / iframe / frame。
 * 外网端口上没凭证时，这类请求一律给页面（前端显示配对页），不回 JSON 错误——原来只认首页，手机主屏上的快捷方式、
 * 收藏的旧地址（前端用 hash 路由，地址本该是 /#/…）、项目服务的入口链接（/apps/…）都会撞上一个 JSON；
 * 认不出的地址在已信任的请求里也一样给页面（旧书签照样进得了二狗），脚本、程序发的请求（Accept 里没有 text/html、
 * 也没有 Sec-Fetch-Dest）照旧 404 / 401
 */
const isNavigation = (headers: http.IncomingHttpHeaders): boolean => {
  const dest = headers["sec-fetch-dest"];
  if (dest === "document" || dest === "iframe" || dest === "frame") return true;
  const accept = headers.accept;
  return typeof accept === "string" && accept.includes("text/html");
};
/** 拒绝一次 WebSocket 握手 */
const refuse = (socket: Duplex, status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

export async function startGateway(options: GatewayOptions): Promise<Gateway> {
  const { store, streams, log, pairing } = options;
  const indexFile = path.join(options.webRoot, "index.html");
  const connections = new Set<FrontendConnection>();
  let localPort = options.port;
  // 发哪一份网页（协议对不上的新版不发，484）；发的那份换了一版：推给订阅了活动状态频道的前端（临时事件，序号沿用这个频道最后一条落盘事件的）
  const webPage = openWebPage(indexFile, {
    fingerprint: protocolFingerprint(),
    pollMs: options.webVersionPollMs ?? DEFAULT_WEB_VERSION_POLL_MS,
    onChange: (version) => {
      const payload: WebVersionEventPayload = { version };
      for (const c of connections) c.pushEphemeral({ channel: CHANNELS.activity, seq: store.lastSeq(CHANNELS.activity), type: EVENT_TYPES.webVersion, payload });
    },
    log,
  });
  const webVersion = () => webPage.current()?.version;

  // 整体状态 status：不健康（回 503）是 unhealthy；健康但有降级的原因（启用着的插件没装上）是 degraded，照旧回 200；都没有是 ok
  const health = (): { status: number; body: Record<string, unknown> } => {
    const webUi = webPage.current() !== undefined;
    const rest = options.health();
    const degraded = rest.degraded ?? [];
    const reasons = [...rest.reasons, ...degraded, ...(webUi ? [] : ["Web UI 还没构建：在仓库根目录运行 npm run build:web"])]; // @i18n-ignore log：健康检查的说明（LSM 里看）
    const ok = rest.ok && webUi;
    const status = !ok ? "unhealthy" : degraded.length > 0 ? "degraded" : "ok";
    return { status: ok ? 200 : 503, body: { ok, status, ...rest.details, webUi, reasons } };
  };

  /** 上一次压好的页面：页面没变（逐字节比）就接着用 */
  let gzipped: { page: Buffer; body: Buffer } | undefined;
  const servePage = (res: http.ServerResponse) => {
    let page = webPage.current()?.page;
    if (page === undefined) return reply(res, 503, "text/plain; charset=utf-8", "Web UI 还没构建：在仓库根目录运行 npm run build:web\n"); // @i18n-ignore log：开发时才见得到
    if (options.pageTitle !== undefined) page = withPageTitle(page, options.pageTitle);
    if (!acceptsGzip(res.req.headers["accept-encoding"])) return reply(res, 200, "text/html; charset=utf-8", page, { Vary: "Accept-Encoding" });
    if (!gzipped || !gzipped.page.equals(page)) gzipped = { page, body: zlib.gzipSync(page) };
    reply(res, 200, "text/html; charset=utf-8", gzipped.body, { "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
  };

  const serveHealth = (res: http.ServerResponse) => {
    const { status, body } = health();
    return reply(res, status, "application/json; charset=utf-8", JSON.stringify(body));
  };

  // 本机来的也要配对（469）：设置每个请求现取；本机端口上的 cookie 名带端口（监听之后才知道实际端口）
  const localAccess = options.localAccess;
  const localNeedsPairing = () => localAccess?.setting.on() === true;
  const localSide = (): UntrustedSide => {
    const cookies = localCookies(localPort);
    return { cookies, local: true, pairingRoute: { cookies, source: localSource } };
  };
  const EXTERNAL_SIDE: UntrustedSide = { cookies: EXTERNAL_COOKIES, local: false, pairingRoute: {} };
  /** 带着本机程序的令牌（本机端口上才看） */
  const programToken = (req: http.IncomingMessage) => {
    const value = req.headers[LOCAL_TOKEN_HEADER];
    return localAccess !== undefined && typeof value === "string" && localAccess.token.matches(value);
  };

  /**
   * GET / PUT /api/local-pairing：开关"本机来的也要配对"。打开时，本机端口上靠端口被信任的浏览器（设置还关着）先替它配上对、
   * 发下凭证（还不打开），浏览器带着凭证、confirm 再来一次，网关看到凭证真的带回来了才打开——存不下 cookie 的浏览器不会把自己关在外面。
   * 已配对的设备、本机程序直接开关
   */
  const localPairingRoute = (req: http.IncomingMessage, res: http.ServerResponse, trust: Trust) => {
    if (!localAccess) {
      req.resume();
      return sendError(res, "not_found", t("gateway.localPairing.none"));
    }
    if (req.method === "GET" || req.method === "HEAD") {
      req.resume();
      return sendJson(res, 200, { on: localAccess.setting.on() } satisfies LocalPairingView);
    }
    if (req.method !== "PUT") {
      req.resume();
      res.setHeader("Allow", "GET, HEAD, PUT");
      return sendError(res, "method_not_allowed", t("gateway.methodNotAllowed", { method: req.method }));
    }
    readJson(req, res, (body) => {
      const checked = checkHttpBody(LocalPairingBody, body);
      if (!checked.ok) return sendError(res, "bad_request", t("gateway.badBody", { message: checked.message }));
      const { on, confirm } = checked.value;
      const done = (result: LocalPairingResult) => sendJson(res, 200, result);
      if (!on) {
        localAccess.setting.set(false);
        return done({ on: false });
      }
      if (trust.kind === "device" || trust.program === true) {
        localAccess.setting.set(true);
        return done({ on: true });
      }
      // 本机端口上靠端口被信任的浏览器：已经带着这一份本机端口上的有效凭证（以前配过）的直接打开；确认时凭证没带回来的不打开
      const cookies = localCookies(localPort);
      const credential = readCookie(req.headers.cookie, cookies.device);
      const device = pairing.authenticate(credential);
      if (device && credential !== undefined) {
        res.setHeader("Set-Cookie", deviceCookie(credential, pairing.cookieMaxAgeMs(device), cookies.device));
        localAccess.setting.set(true);
        return done({ on: true });
      }
      if (confirm === true) return sendError(res, "bad_request", t("gateway.localPairing.noCredential"));
      const paired = pairing.pairDirectly({ userAgent: req.headers["user-agent"] ?? "" });
      res.setHeader("Set-Cookie", deviceCookie(paired.credential, pairing.cookieMaxAgeMs(paired.device), cookies.device));
      return done({ on: localAccess.setting.on(), pairedThisBrowser: true });
    });
  };

  /** 已经被信任的请求（本机端口，或者带着有效凭证的设备） */
  const route = (req: http.IncomingMessage, res: http.ServerResponse, trust: Trust) => {
    const url = new URL(req.url ?? "/", `http://${LOCAL_HOST}`);
    const { pathname } = url;
    if (pathname === HTTP_PATHS.access) {
      const access: AccessInfo =
        trust.kind === "local" ? { access: "local" } : { access: "device", device: { id: trust.device.id, name: trust.device.name }, ...(trust.local ? { local: true as const } : {}) };
      return sendJson(res, 200, access);
    }
    if (pathname === HTTP_PATHS.pairing) {
      if (trust.kind === "local") {
        req.resume();
        return sendError(res, "not_found", t("gateway.noPairingLocal"));
      }
      return handlePairingRoute(req, res, pairing, log, trust.local ? localSide().pairingRoute : {});
    }
    if (pathname === HTTP_PATHS.localPairing) return localPairingRoute(req, res, trust);
    // 网页现在是哪一版：页面切回前台时问一次
    if (pathname === HTTP_PATHS.webVersion) {
      const version = webVersion();
      return sendJson(res, 200, (version === undefined ? {} : { version }) satisfies WebVersionView);
    }
    // 媒体上传下载、历史分页
    if (pathname.startsWith(HTTP_API_PREFIX)) return options.api(req, res, url);
    // 转发本机服务的页面：登记过的才转（任何方法都转），没登记的回 404 说明页
    if (options.apps.handles(pathname)) return options.apps.serve(req, res, appContext(req, trust));
    if (req.method !== "GET" && req.method !== "HEAD") return reply(res, 405, "text/plain; charset=utf-8", `${t("gateway.getOnly")}\n`);
    if (pathname === "/healthz") return serveHealth(res);
    if (isPage(pathname)) return servePage(res);
    // 地图：瓦片转发、高德安全密钥代理；地图页的隔离框（453：谷歌关在里面跑）
    if (isMapPath(pathname)) return serveMap(req, res, url, options.map?.(), log);
    if (pathname === MAP_FRAME_PATH) return serveMapFrame(req, res, options.webRoot);
    // 视觉风格的字体：构建产物 fonts/ 下的样式表、woff2、许可证
    if (pathname.startsWith(FONTS_PREFIX)) return serveFont(req, res, options.webRoot, pathname);
    // 报告页预览 PDF 用的 pdf.js：构建产物 pdfjs/ 下的脚本、cmap、字体、许可证
    if (pathname.startsWith(PDFJS_PREFIX)) return servePdfjs(req, res, options.webRoot, pathname);
    // 认不出的地址：浏览器打开的给页面（旧地址、主屏快捷方式照样进得了二狗，前端按 hash 显示默认页），
    // 脚本、程序发的请求照旧 404
    if (isNavigation(req.headers)) return servePage(res);
    return reply(res, 404, "text/plain; charset=utf-8", `${t("gateway.noSuchPath")}\n`);
  };

  /**
   * 没被本机信任的请求：只认设备凭证。外网端口上的一律走这里；本机来的也要配对开着时，本机端口上不带本机程序令牌的也走这里
   * （cookie 名带本机端口，来源按 TCP 对端）
   */
  const deviceGate = (req: http.IncomingMessage, res: http.ServerResponse, side: UntrustedSide) => {
    const credential = readCookie(req.headers.cookie, side.cookies.device);
    const device = pairing.authenticate(credential);
    if (device && credential !== undefined) {
      // 每次使用都续期：浏览器里的 cookie 跟着服务端一起延长（延期到更远的，活到那时）
      res.setHeader("Set-Cookie", deviceCookie(credential, pairing.cookieMaxAgeMs(device), side.cookies.device));
      return route(req, res, { kind: "device", device, ...(side.local ? { local: true as const } : {}) });
    }
    // 带着失效的凭证（吊销了、过期了）：让浏览器删掉它；查"我有没有被信任"时顺带告诉它为什么不认
    // （页面据此在浏览器里留个"本设备已被吊销"的记号，刷新后不会自动重新申请）
    const rejection = pairing.rejectionOf(credential);
    if (credential !== undefined) res.setHeader("Set-Cookie", clearDeviceCookie(side.cookies.device));
    const pathname = pathnameOf(req);
    if (pathname === HTTP_PATHS.pairing) return handlePairingRoute(req, res, pairing, log, side.pairingRoute);
    if (pathname === HTTP_PATHS.access) {
      return sendJson(res, 200, { access: "none", ...(rejection === undefined ? {} : { reason: rejection }), ...(side.local ? { local: true as const } : {}) } satisfies AccessInfo);
    }
    // 页面本身：前端看到自己没被信任，显示配对等待页（首页以外的地址也给，见 isNavigation）
    if ((req.method === "GET" || req.method === "HEAD") && (isPage(pathname) || isNavigation(req.headers))) return servePage(res);
    // 别的一律要凭证（健康探针、历史分页、媒体上传下载……）；没读的请求体丢掉
    req.resume();
    return sendError(res, "unauthorized", t("gateway.unpaired"));
  };

  const local = http.createServer((req, res) => {
    const check = checkLocalRequest(req.headers, localPort);
    if (!check.ok) {
      req.resume();
      return sendError(res, "forbidden", t("gateway.refused", { reason: check.reason }));
    }
    // 关着时本机端口来的一律信任；带着令牌的照样认出是本机程序（打开这项设置时不替它配对）
    if (!localNeedsPairing()) return route(req, res, programToken(req) ? { kind: "local", program: true } : { kind: "local" });
    // 本机来的也要配对：不带浏览器的本机调用方照常能用
    // - 带着本机程序令牌的（命令行、冒烟脚本、守护进程自己截服务首页）当本机程序信任；
    if (programToken(req)) return route(req, res, { kind: "local", program: true });
    const pathname = pathnameOf(req);
    // - 项目的服务报事件、项目自动转的 MCP 自带 Bearer 凭证，交给接口自己认（不带、带错的由接口回 401）；
    if (pathname === HTTP_PATHS.serviceEvents || pathname === HTTP_PATHS.projectOpsMcp) return options.api(req, res, new URL(req.url ?? "/", `http://${LOCAL_HOST}`));
    // - 服务管家的健康探针：只放 /healthz 这一个
    if (pathname === "/healthz" && (req.method === "GET" || req.method === "HEAD")) return serveHealth(res);
    deviceGate(req, res, localSide());
  });

  // 外网端口：不看来源 IP、不看 Host，只看凭证
  const external = http.createServer((req, res) => {
    // 项目的服务报事件只在本机端口开：带不带设备凭证都拒，说清楚
    if (pathnameOf(req) === HTTP_PATHS.serviceEvents) {
      req.resume();
      return sendError(res, "forbidden", t("gateway.serviceEvents.localOnly"));
    }
    // 项目自动转的 MCP 同样只在本机端口开（ADR-0045）
    if (pathnameOf(req) === HTTP_PATHS.projectOpsMcp) {
      req.resume();
      return sendError(res, "forbidden", t("gateway.projectOpsMcp.localOnly"));
    }
    const check = checkExternalOrigin(req.headers);
    if (!check.ok) {
      req.resume();
      return sendError(res, "forbidden", t("gateway.refused", { reason: check.reason }));
    }
    deviceGate(req, res, EXTERNAL_SIDE);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: PER_MESSAGE_DEFLATE });
  const accept = (req: http.IncomingMessage, socket: Duplex, head: Buffer, deviceId: string | undefined) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      const device: DeviceSession | undefined = deviceId === undefined ? undefined : { deviceId, refresh: () => pairing.refresh(deviceId) };
      const connection = new FrontendConnection(ws, store, options.requests, options.attachments, webVersion, options.snapshot ?? (() => []), log, device, options.browsers, options.phoneRelays);
      connections.add(connection);
      ws.on("close", () => {
        connections.delete(connection);
        // 它报过的浏览器都当关了，正等着它回的事回"断开了"
        options.browsers?.()?.drop(connection);
        // 它在看的远程接手都当不看了（不再截图）
        options.phoneRelays?.drop(connection);
      });
    });
  };
  // 握手：/ws 是前端协议；/apps/ 下面的是转发给本机服务的 WebSocket，校验和 /ws 一样
  /** 本机端口上的握手凭什么被信任（469：本机来的也要配对开着时要本机程序令牌或设备凭证）；都没有是 undefined */
  const localUpgradeTrust = (req: http.IncomingMessage): Trust | undefined => {
    if (!localNeedsPairing()) return { kind: "local" };
    if (programToken(req)) return { kind: "local", program: true };
    const device = pairing.authenticate(readCookie(req.headers.cookie, localCookies(localPort).device));
    return device ? { kind: "device", device, local: true } : undefined;
  };
  local.on("upgrade", (req, socket, head) => {
    if (!checkLocalRequest(req.headers, localPort).ok) return refuse(socket, "403 Forbidden");
    const trust = localUpgradeTrust(req);
    if (!trust) return refuse(socket, "401 Unauthorized");
    const pathname = pathnameOf(req);
    if (options.apps.handles(pathname)) return options.apps.upgrade(req, socket, head, appContext(req, trust));
    if (pathname !== "/ws") return refuse(socket, "404 Not Found");
    accept(req, socket, head, trust.kind === "device" ? trust.device.id : undefined);
  });
  external.on("upgrade", (req, socket, head) => {
    if (!checkExternalOrigin(req.headers).ok) return refuse(socket, "403 Forbidden");
    const device = pairing.authenticate(readCookie(req.headers.cookie, EXTERNAL_COOKIES.device));
    if (!device) return refuse(socket, "401 Unauthorized");
    const pathname = pathnameOf(req);
    if (options.apps.handles(pathname)) return options.apps.upgrade(req, socket, head, appContext(req, { kind: "device", device }));
    if (pathname !== "/ws") return refuse(socket, "404 Not Found");
    accept(req, socket, head, device.id);
  });

  // 落盘事件和临时事件都推给订阅了那个频道的前端
  const offAppend = store.onAppend((event) => {
    for (const c of connections) c.pushStored(event);
  });
  const offStream = streams.onFrame((frame) => {
    for (const c of connections) c.pushEphemeral(frame);
  });
  const offNotifications = options.notifications.onFrame((frame) => {
    for (const c of connections) c.pushEphemeral(frame);
  });
  // 吊销：这台设备开着的 WebSocket 立即关掉（连同转发给本机服务的）
  const offRevoked = pairing.onRevoked((deviceId) => {
    for (const c of connections) if (c.deviceId === deviceId) c.closeUnpaired(t("gateway.revoked"));
    options.apps.dropDevice(deviceId);
  });
  // 本机来的也要配对打开了：本机端口上没凭证（靠端口被信任）的连接立即关掉（连同转发给本机服务的）；前端据此重新问
  // 自己被不被信任，有凭证的（打开它的那个浏览器）接着连，没有的回到配对页。本机程序的连接一样断开，带着令牌重连照常
  const offLocalPairing = localAccess?.setting.onChange((on) => {
    if (!on) return;
    for (const c of connections) if (c.deviceId === undefined) c.closeUnpaired(t("gateway.localPairingOn"));
    options.apps.dropUnpaired();
  });
  // 心跳：上一轮 ping 没回 pong 的（半开连接）断掉
  const heartbeat = setInterval(() => {
    for (const c of connections) c.heartbeat();
  }, options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  const listening: http.Server[] = [];
  const close = async () => {
    clearInterval(heartbeat);
    webPage.close();
    offAppend();
    offStream();
    offNotifications();
    offRevoked();
    offLocalPairing?.();
    // 已经交给连接的帧先写出去再断开：长帧压了再发（452），压缩在别的线程上做完才写，当场断开会把它和排在它后面的丢在半路——
    // 停机前推的最后几条事件、刚办完的请求的响应（比如取消了最后一个在跑的任务，等空闲的重启随即开始）就到不了网页
    await Promise.all([...connections].map((c) => c.flush(CLOSE_FLUSH_MS)));
    for (const c of connections) c.terminate();
    // 转发给本机服务的管道和还在流的响应：不断开的话流式响应会一直挡着端口关不掉
    options.apps.close();
    wss.close();
    await Promise.all(listening.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  };
  try {
    localPort = await listen(local, options.port);
    listening.push(local);
    local.on("error", (err) => log(`本机端口出错：${err.message}`));
    const externalPort = await listen(external, options.externalPort);
    listening.push(external);
    external.on("error", (err) => log(`外网端口出错：${err.message}`));
    return { port: localPort, url: `http://${LOCAL_HOST}:${localPort}`, externalPort, externalUrl: `http://${LOCAL_HOST}:${externalPort}`, close };
  } catch (err) {
    await close();
    throw err;
  }
}

/** 在 127.0.0.1 上监听，返回实际的端口 */
async function listen(server: http.Server, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, LOCAL_HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
}

function reply(res: http.ServerResponse, status: number, contentType: string, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    ...headers,
  });
  res.end(res.req.method === "HEAD" ? undefined : body);
}

/** 请求说收 gzip：Accept-Encoding 里有 gzip（没写的看 *），q 不是 0 */
export function acceptsGzip(header: string | undefined): boolean {
  if (header === undefined) return false;
  let gzip: number | undefined;
  let any: number | undefined;
  for (const part of header.split(",")) {
    const [coding = "", ...params] = part.toLowerCase().split(";").map((p) => p.trim());
    const q = params.find((p) => p.startsWith("q="));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    if (coding === "gzip") gzip = weight;
    else if (coding === "*") any = weight;
  }
  return (gzip ?? any ?? 0) > 0;
}

/**
 * 一个前端的 WebSocket。订阅时补发每个频道缺的落盘事件，之后推送新事件；临时事件只推给正连着的。
 * 存储的接口是同步的（node:sqlite），读补发的事件和登记订阅在同一段同步代码里完成，中间不会插进新事件，
 * 所以补发和实时推送之间不重不漏。
 */
class FrontendConnection implements BrowserPeer, PhoneRelayPeer {
  /** 订阅的频道 → 已经推给这个前端的最后一个落盘事件序号 */
  private readonly subscriptions = new Map<string, number>();
  private readonly ws: WebSocket;
  private readonly store: EventStore;
  private readonly requests: RequestHandlers;
  private readonly attachments: AttachmentLookup;
  /** 网页现在是哪一版：订阅的响应里带上 */
  private readonly webVersion: () => string | undefined;
  /** 订阅某个频道时补推的临时状态 */
  private readonly snapshot: (channel: string) => EventFrame[];
  private readonly log: (line: string) => void;
  /** 外网端口上的已配对设备：心跳时复查凭证（吊销了、过期了就关掉），还有效就算用了一次 */
  private readonly device: DeviceSession | undefined;
  /** 浏览侧边栏：这条连接报的浏览器、回的结果交给它（现取，浏览插件没启用时是 undefined） */
  private readonly browsers: (() => BrowserLinks | undefined) | undefined;
  /** 远程接手：这条连接看、点的交给它 */
  private readonly phoneRelays: GatewayOptions["phoneRelays"];
  /** 上一次 ping 之后收到过 pong */
  private alive = true;
  /** 交给 ws、还没写出去的帧有几帧（压缩中的、排在它后面的） */
  private unsent = 0;
  /** 等它们都写出去的（停机时） */
  private flushed: Array<() => void> = [];
  /** 在停机：只把已经交出去的写完，新来的请求不再处理（连接马上断开，网页重连后照常重发） */
  private draining = false;

  constructor(
    ws: WebSocket,
    store: EventStore,
    requests: RequestHandlers,
    attachments: AttachmentLookup,
    webVersion: () => string | undefined,
    snapshot: (channel: string) => EventFrame[],
    log: (line: string) => void,
    device?: DeviceSession,
    browsers?: () => BrowserLinks | undefined,
    phoneRelays?: GatewayOptions["phoneRelays"],
  ) {
    this.ws = ws;
    this.store = store;
    this.requests = requests;
    this.attachments = attachments;
    this.webVersion = webVersion;
    this.snapshot = snapshot;
    this.log = log;
    this.device = device;
    this.browsers = browsers;
    this.phoneRelays = phoneRelays;
    ws.on("pong", () => {
      this.alive = true;
    });
    ws.on("message", (data, isBinary) => {
      if (this.draining) return;
      if (isBinary) return this.respond({ id: null, ok: false, error: { code: "bad_frame", message: t("gateway.textOnly") } });
      this.onRequest(String(data));
    });
    ws.on("error", (err) => log(`WebSocket 出错：${err.message}`));
  }

  /** 外网端口上的已配对设备的 id（本机端口的连接没有） */
  get deviceId(): string | undefined {
    return this.device?.deviceId;
  }

  pushStored(event: StoredEvent): void {
    const sent = this.subscriptions.get(event.channel);
    if (sent === undefined || event.seq <= sent) return;
    this.subscriptions.set(event.channel, event.seq);
    this.send({ channel: event.channel, seq: event.seq, type: event.type, payload: event.payload });
  }

  pushEphemeral(frame: EventFrame): void {
    if (this.subscriptions.has(frame.channel) && isEphemeralEventType(frame.type)) this.send(frame);
  }

  terminate(): void {
    this.ws.terminate();
  }

  /**
   * 停机：已经交给这条连接的帧都写出去（压缩中的压完、连同排在后面的交给系统）了再兑现；最多等 timeoutMs。
   * 等的时候又发的（还没办完的请求这时回了响应）一起等；新来的请求不再处理
   */
  flush(timeoutMs: number): Promise<void> {
    this.draining = true;
    if (this.unsent === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref();
      this.flushed.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** 秘书的网页工具要这台设备办的一件事：秘书会话频道上的临时事件，只推给这条连接（不看订阅、不广播） */
  sendBrowserRequest(request: BrowserRequest): void {
    this.send({ channel: CHANNELS.secretary, seq: this.store.lastSeq(CHANNELS.secretary), type: EVENT_TYPES.browserRequest, payload: request });
  }

  /** 远程接手的画面一帧、"已在另一台设备上处理"、结束了：活动状态频道上的临时事件，只推给这条连接（不看订阅、不广播） */
  sendPhoneRelay(event: PhoneRelayEvent): void {
    this.send({ channel: CHANNELS.activity, seq: this.store.lastSeq(CHANNELS.activity), type: EVENT_TYPES.phoneRelay, payload: event });
  }

  /** 交给这条连接、还没写出去的字节（远程接手据此不往写不出去的连接上堆画面） */
  phoneRelayBacklog(): number {
    return this.ws.bufferedAmount;
  }

  /** 心跳：上一轮没回 pong 的断掉；已配对设备复查凭证 */
  heartbeat(): void {
    if (!this.alive) return this.terminate();
    if (this.device && !this.device.refresh()) return this.closeUnpaired(t("gateway.credentialExpired"));
    this.alive = false;
    this.ws.ping();
  }

  /** 凭证失效（吊销、过期）：关掉连接，前端据此回到配对页。先让这一轮已经排着的响应发出去 */
  closeUnpaired(reason: string): void {
    setImmediate(() => {
      this.ws.close(WS_CLOSE_UNPAIRED, reason);
      setTimeout(() => this.ws.terminate(), 1000).unref();
    });
  }

  private onRequest(raw: string): void {
    const parsed = parseRequest(raw);
    if (!parsed.ok) return this.respond({ id: parsed.id, ok: false, error: parsed.error });
    const { request } = parsed;
    try {
      this.dispatch(request);
    } catch (err) {
      this.rejected(request, err);
    }
  }

  /** 回结果；晚一点才有的（Promise：从某个阶段重做要先停稳负责人）等到了再回，被拒、出错照常回 */
  private respondWhenDone(request: ParsedRequest, result: unknown): void {
    if (!(result instanceof Promise)) return this.respond({ id: request.id, ok: true, result });
    result.then(
      (done: unknown) => this.respond({ id: request.id, ok: true, result: done }),
      (err: unknown) => this.rejected(request, err),
    );
  }

  /** 请求没办成：被拒的回原因，别的记日志、回"内部出错"（晚一点才有结果的请求同样走这里） */
  private rejected(request: ParsedRequest, err: unknown): void {
    if (err instanceof RequestRejected) return this.fail(request.id, { code: err.code, message: err.message });
    this.log(`处理请求 ${request.method} 出错：${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    this.fail(request.id, { code: "internal", message: t("gateway.internal") });
  }

  private dispatch(request: ParsedRequest): void {
    switch (request.method) {
      case METHODS.subscribe: {
        const { protocolVersion, cursors } = request.params;
        if (protocolVersion !== FRONTEND_PROTOCOL_VERSION) {
          return this.fail(request.id, { code: "protocol_mismatch", message: t("gateway.protocolMismatch", { frontend: protocolVersion, daemon: FRONTEND_PROTOCOL_VERSION }) });
        }
        const unknown = Object.keys(cursors).filter((c) => !isChannel(c));
        if (unknown.length > 0) return this.fail(request.id, { code: "bad_params", message: t("gateway.unknownChannels", { channels: unknown.join(t("gateway.listSep")) }) });
        // 前端带来的序号比这个频道的最后序号还大（比如数据目录恢复成了旧快照）：让前端清掉这个频道，从头补发
        const resync = Object.entries(cursors)
          .filter(([channel, cursor]) => cursor > this.store.lastSeq(channel))
          .map(([channel]) => channel);
        // 网页现在是哪一版：连上、重连时页面据此看自己是不是旧的
        const webVersion = this.webVersion();
        const result: SubscribeResult = { protocolVersion: FRONTEND_PROTOCOL_VERSION, resync, ...(webVersion === undefined ? {} : { webVersion }) };
        this.respond({ id: request.id, ok: true, result });
        // 补发：每个频道序号大于前端游标的落盘事件；之后的新事件由 pushStored 接着推。
        // 前端手里什么都没有（游标为 0、或者要重新同步）时，会话频道只补发最近一页，更早的经 HTTP 往上翻；别的频道从头补，
        // 但同一件事被后来的事件整份盖掉的旧记录不补（只发最新的，协议包的 compactChannel；456：折出来和全补一样，最后一条总在，
        // 前端的游标照旧是最后一条）。游标大于 0 的增量照旧一条不少。存着的事件一条不动
        for (const [channel, cursor] of Object.entries(cursors)) {
          const known = resync.includes(channel) ? 0 : Math.max(cursor, this.subscriptions.get(channel) ?? 0);
          const from = known === 0 ? firstReplayAfter(this.store, channel) : known;
          const replay = known === 0 && !isConversationChannel(channel) ? compactChannel(this.store.read(channel, from)) : this.store.read(channel, from);
          // 只补发了最近一页的，这一页之前有几条要先补发（history.ts 的 replayPins）：会话回退过，最新那条 session_branch
          // （前端据此认出哪些在废弃分支上、分叉在哪）；这一页里的消息引用的语音对象最新那一版的事件（不然气泡一直"识别中…"）
          const pinned = known === 0 ? replayPins(this.store, channel, from, replay) : [];
          this.subscriptions.set(channel, pinned.length > 0 ? pinned[0]!.seq - 1 : from);
          for (const event of pinned) this.pushStored(event);
          this.subscriptions.set(channel, Math.max(from, this.subscriptions.get(channel) ?? from));
          for (const event of replay) this.pushStored(event);
          // 补发完了再补推这个频道现在的临时状态（序号是补发到的最后一条：前端不会当成迟到的丢掉）
          for (const frame of this.snapshot(channel)) this.pushEphemeral(frame);
        }
        return;
      }
      case METHODS.sendMessage: {
        const result = postUserMessage(
          this.store,
          // 从哪台设备发来的（运行时核实用户原话时写明）：本机端口的连接，或者外网端口上的已配对设备
          { ...request.params, idempotencyKey: request.idempotencyKey, sentFrom: this.deviceId === undefined ? { kind: "local" } : { kind: "device", deviceId: this.deviceId } },
          this.attachments,
          // 在哪个任务的详情里说的（项目内部的普通任务做完了接着说）：交给认会话的那几处
          (c) => this.requests.messageScope?.(c, request.params.taskId),
          this.requests.voiceIntake,
          (c) => this.requests.messagePrelude?.(c, request.idempotencyKey, request.params.taskId) ?? [],
        );
        return this.respond({ id: request.id, ok: true, result });
      }
      case METHODS.cardAction:
        return this.respondWhenDone(request, this.requests.cardAction(request.params, request.idempotencyKey));
      case METHODS.inboxAction:
        return this.respond({ id: request.id, ok: true, result: this.requests.inboxAction(request.params, request.idempotencyKey) });
      case METHODS.revokeDevice:
        return this.respond({ id: request.id, ok: true, result: this.requests.revokeDevice(request.params, request.idempotencyKey) });
      case METHODS.deviceBatchAction:
        return this.respond({ id: request.id, ok: true, result: this.requests.deviceBatchAction(request.params, request.idempotencyKey) });
      case METHODS.startTask:
        return this.respond({ id: request.id, ok: true, result: this.requests.startTask(request.params, request.idempotencyKey) });
      case METHODS.updateWatchCategories:
        return this.respond({ id: request.id, ok: true, result: this.requests.updateWatchCategories(request.params, request.idempotencyKey) });
      case METHODS.newProject:
        return this.respond({ id: request.id, ok: true, result: this.requests.newProject(request.params, request.idempotencyKey) });
      case METHODS.convertTaskToProject:
        return this.respond({ id: request.id, ok: true, result: this.requests.convertTaskToProject(request.params, request.idempotencyKey) });
      case METHODS.projectAction:
        return this.respond({ id: request.id, ok: true, result: this.requests.projectAction(request.params, request.idempotencyKey) });
      case METHODS.projectServicesAction:
        if (!this.requests.projectServicesAction) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.projectServicesAction") });
        return this.respond({ id: request.id, ok: true, result: this.requests.projectServicesAction(request.params, request.idempotencyKey) });
      case METHODS.resetMaintainer:
        if (!this.requests.resetMaintainer) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.resetMaintainer") });
        return this.respond({ id: request.id, ok: true, result: this.requests.resetMaintainer(request.params, request.idempotencyKey) });
      case METHODS.taskAction:
        if (!this.requests.taskAction) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.taskAction") });
        return this.respondWhenDone(request, this.requests.taskAction(request.params, request.idempotencyKey));
      case METHODS.taskBatchAction:
        if (!this.requests.taskBatchAction) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.taskBatchAction") });
        return this.respondWhenDone(request, this.requests.taskBatchAction(request.params, request.idempotencyKey));
      case METHODS.setToolkit:
        if (!this.requests.setToolkit) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.setToolkit") });
        return this.respond({ id: request.id, ok: true, result: this.requests.setToolkit(request.params, request.idempotencyKey) });
      case METHODS.retryVoice:
        if (!this.requests.retryVoice) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.retryVoice") });
        return this.respond({ id: request.id, ok: true, result: this.requests.retryVoice(request.params, request.idempotencyKey) });
      case METHODS.scheduledJobAction:
        if (!this.requests.scheduledJobAction) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.scheduledJobAction") });
        return this.respond({ id: request.id, ok: true, result: this.requests.scheduledJobAction(request.params, request.idempotencyKey) });
      case METHODS.rescheduleJob:
        if (!this.requests.rescheduleJob) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.rescheduleJob") });
        return this.respond({ id: request.id, ok: true, result: this.requests.rescheduleJob(request.params, request.idempotencyKey) });
      case METHODS.runJobNow:
        if (!this.requests.runJobNow) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.runJobNow") });
        return this.respond({ id: request.id, ok: true, result: this.requests.runJobNow(request.params, request.idempotencyKey) });
      case METHODS.setVoiceAnnounce:
        if (!this.requests.setVoiceAnnounce) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.setVoiceAnnounce") });
        return this.respond({ id: request.id, ok: true, result: this.requests.setVoiceAnnounce(request.params, request.idempotencyKey) });
      case METHODS.setProjectVoiceAnnounce:
        if (!this.requests.setProjectVoiceAnnounce) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.setProjectVoiceAnnounce") });
        return this.respond({ id: request.id, ok: true, result: this.requests.setProjectVoiceAnnounce(request.params, request.idempotencyKey) });
      case METHODS.renameProject:
        if (!this.requests.renameProject) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.renameProject") });
        return this.respond({ id: request.id, ok: true, result: this.requests.renameProject(request.params, request.idempotencyKey) });
      case METHODS.createReminder:
        if (!this.requests.createReminder) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.createReminder") });
        return this.respond({ id: request.id, ok: true, result: this.requests.createReminder(request.params, request.idempotencyKey) });
      case METHODS.reminderAction:
        if (!this.requests.reminderAction) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.reminderAction") });
        return this.respond({ id: request.id, ok: true, result: this.requests.reminderAction(request.params, request.idempotencyKey) });
      case METHODS.markRead:
        if (!this.requests.markRead) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.markRead") });
        return this.respond({ id: request.id, ok: true, result: this.requests.markRead(request.params, request.idempotencyKey) });
      case METHODS.rollbackSession:
        if (!this.requests.rollbackSession) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.rollbackSession") });
        return this.respondWhenDone(request, this.requests.rollbackSession(request.params, request.idempotencyKey));
      case METHODS.switchBranch:
        if (!this.requests.switchBranch) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.switchBranch") });
        return this.respondWhenDone(request, this.requests.switchBranch(request.params, request.idempotencyKey));
      case METHODS.requestEffectUndo:
        if (!this.requests.requestEffectUndo) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.requestEffectUndo") });
        return this.respondWhenDone(request, this.requests.requestEffectUndo(request.params, request.idempotencyKey));
      case METHODS.stopReply:
        if (!this.requests.stopReply) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.stopReply") });
        return this.respond({ id: request.id, ok: true, result: this.requests.stopReply(request.params, request.idempotencyKey) });
      case METHODS.queuedMessageAction: {
        // 聊天区里排队的消息：叉掉一条、拖完换个顺序，都只动这个会话的队列（message-queue.ts）
        const { params } = request;
        const result: QueuedMessageActionResult =
          params.action === "remove"
            ? removeQueued(this.store, params.conversation, params.messageId, request.idempotencyKey)
            : reorderQueued(this.store, params.conversation, params.messageIds, request.idempotencyKey);
        return this.respond({ id: request.id, ok: true, result });
      }
      case METHODS.browserStatus: {
        if (!this.browsers) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.browsers") });
        const links = this.browsers();
        if (!links) return this.fail(request.id, { code: "not_allowed", message: browsingOff() });
        links.report(this, request.params);
        return this.respond({ id: request.id, ok: true, result: {} });
      }
      case METHODS.browserReply: {
        if (!this.browsers) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.browsers") });
        const links = this.browsers();
        if (!links) return this.fail(request.id, { code: "not_allowed", message: browsingOff() });
        links.reply(this, request.params);
        return this.respond({ id: request.id, ok: true, result: {} });
      }
      case METHODS.phoneRelayWatch:
        if (!this.phoneRelays) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.phoneRelay") });
        return this.respond({ id: request.id, ok: true, result: this.phoneRelays.watch(this, request.params) });
      case METHODS.phoneRelayInput:
        if (!this.phoneRelays) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.phoneRelay") });
        this.phoneRelays.input(this, request.params);
        return this.respond({ id: request.id, ok: true, result: {} });
      case METHODS.phoneRelayFinish:
        if (!this.phoneRelays) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.phoneRelay") });
        this.phoneRelays.finish(this, request.params);
        return this.respond({ id: request.id, ok: true, result: {} });
      case METHODS.phoneRelayLeave:
        if (!this.phoneRelays) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.phoneRelay") });
        this.phoneRelays.leave(this, request.params);
        return this.respond({ id: request.id, ok: true, result: {} });
      case METHODS.reportAppVersion:
        // 本机端口的连接没有设备，没地方记：页面自己的提示条照常看本机版本
        if (this.deviceId !== undefined) this.requests.reportAppVersion(this.deviceId, request.params);
        return this.respond({ id: request.id, ok: true, result: {} });
      case METHODS.daemonInfo:
        if (!this.requests.daemonInfo) return this.fail(request.id, { code: "not_implemented", message: t("gateway.ws.daemonInfo") });
        return this.respond({ id: request.id, ok: true, result: this.requests.daemonInfo() });
    }
  }

  private fail(id: string, error: ErrorBody): void {
    this.respond({ id, ok: false, error });
  }

  private respond(frame: ResponseFrame): void {
    this.send(frame);
  }

  private send(frame: EventFrame | ResponseFrame): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    const text = JSON.stringify(frame);
    // 协商了压缩的连接上，短帧照原样发（没协商的 compress 不起作用）。写出去了（或者连接没了）回调一声，停机时据此等它们写完
    this.unsent += 1;
    this.ws.send(text, { compress: text.length >= COMPRESS_MIN_CHARS }, () => {
      this.unsent -= 1;
      if (this.unsent === 0) for (const wake of this.flushed.splice(0)) wake();
    });
  }
}

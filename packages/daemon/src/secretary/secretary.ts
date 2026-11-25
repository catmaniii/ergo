// 秘书：守护进程启动时拉起秘书的子进程，跑一条长期主线会话（重启后接着同一个会话）；
// 子进程意外退出就重新拉起。输入队列、回复、被打断的输入、重新拉起都由 conversation/agent-session.ts 的 AgentSession 做
// （和负责人共用），这里只配置秘书的差异：常驻、工具、草稿区、守卫看到的秘书，以及 /healthz 用的健康状态。
//
// 处理到一半被打断（子进程崩溃、守护进程重启）的那条输入不再自动重送：标成"中断"出队，
// 会话里追加一条系统说明请用户需要时重发。重新拉起时从会话文件最后一个完整回合续上（见 recovery/）。
//
// 交给模型的是用户消息的投影（conversation/model-projection.ts，带版本号的纯函数）：附件按规则内联或只给名字，
// 支持视觉的模型另外收到图片。
//
// 工具：秘书的工具都由守护进程代为执行（agent-manager/host-tools.ts）：读取附件、把草稿区里的文件作为附件发出，
// 插件经 agent 贡献缝给秘书的（提醒插件的建、改、取消简单提醒，排在两个附件工具之后，每次拉起现取），
// 以及拉起它的模块交进来的内核的那些（任务发起，素材检索、提议快速动作……，secretary/tool-list.ts）。工具产生的卡片以一条
// 只有卡片引用的消息出现在聊天里（消息里只放引用，卡片本身在卡片频道）。工具调用时带上秘书正在处理的那条输入。
// 秘书也经 agent 贡献模块（agent-host/contributions.ts）筛插件的贡献（给谁是"秘书、主线会话"），但不经 agent 宿主：它常驻、
// 起得比 agent 宿主的依赖（执行控制器、带类型的 bash 工具……）早。插件的上下文块、钩子订阅同样每次拉起现取；
// 插件运行中停用（只有测试用）时贡献撤掉，手头这一条处理完就按新的重新装配。
//
// 彻底删除：会话频道上来了 messages_purged，秘书会话文件里对应的原话也要改写（改写哪些由记忆模块从删除事件生成，
// sessionRewriteFor）；等手头这一条处理完停掉子进程、改写、再拉起，守护进程启动时把以前的再对一遍，都由 AgentSession 做。
//
// 草稿区：临时区里秘书专用的一格，也是秘书的工作目录。秘书有 pi 的文件工具（读、写、改、列目录、grep、find）和 bash
// （Git Bash，能用本机已有的 Node 和 Python）。每次工具调用（包括守护进程代为执行的）
// 都先经守卫判定（guard-runtime/）：草稿区里的写、改、删直接做只记录；草稿区外、受保护区域按守卫判。
//
// 联网（"先把功能跑通，安全机制后接"，ADR-0026）：秘书和别的 agent 一样能联网——工具包的联网开关开着，
// bash 起的进程不再设无效代理，守卫不再拒绝联网的工具和命令；另配联网搜索、读网页两个工具（web/）。联网关着时的那套
// （守卫拒绝、脚本扫描、无效代理）代码都还在，联网开关关着的负责人照旧用它。
// 运行时给秘书的通知（"某某已获批准，可以重试"、"交给我做"的事用户已完成）是会话里的系统消息，和用户消息一样排队交给秘书。
//
// 看板感知：秘书掌握任务靠看板，不靠对话记忆。看板自上次以来有变化时，交给秘书的用户消息后面跟一条"看板变化"
// 上下文消息（board/board-watch.ts），系统提示不动；重启、子进程意外退出后从事件日志对一遍"上次看到的样子"。
// 任务做完不等用户开口：任务做完、定时 / 事件触发的任务每运行完一次，马上给秘书一条"任务做完"的通知（task-done.ts：
// 几件差不多同时做完的并成一条，秘书闲着才交——忙时排在这一轮后面、没起来时起来后再交），秘书在主线里说一声、问要不要念出来。
// 负责人来信：负责人用 tell_secretary 发来的话（letters.ts）照同一套交给秘书（task-done.ts），秘书在主线里转告用户。
// 主线靠自动压缩控制长度，压缩时用秘书专用的压缩指令（system-prompt.ts 的 secretaryCompactionInstructions）；
// 压缩后还是同一条主线会话，看板变化照常追加。自动压缩的点（420）是设置 · 模型里的默认（70 万）或秘书的 ⚙ 里单独设的：
// 每轮回复交出去之后过了就压（AgentSession 的 autoCompact），pi 自己"窗口 − 16384"的那一道照旧兜底。
//
// 联网工具的说明跟着设置里的联网搜索队列写：设置改了，手头这一条处理完就按新的重新装配（秘书有 bash，说明里写 ego 浏览器的位置）。
//
// skill：秘书也能用 skill 库里的 skill（默认 ego-browser、yt-dlp，设置里的 skill 库页勾选，skills/secretary-skills.ts），
// 每次装配现取名单，经宿主协议的 skillPaths 交给子进程（秘书本来就有 read，读得了 SKILL.md）；在设置里改了，手头这一条处理完
// 就按新名单重新装配（接着同一条主线会话）。ego-browser 命令经子进程的 PATH 找到（拉起时把它的目录放在最前面，466）。
//
// 名字：系统提示里带着用户给秘书起的名字；改了名，手头这一条处理完就停掉子进程、按新的系统提示重新拉起
// （接着同一条主线会话），所以从下一轮起按新名字。会话里给人看的系统说明、待我处理事项的来源里提到秘书的，写名字占位
// （ASSISTANT_NAME_MARK），前端按当前的名字显示。
//
// 系统提示：文字在 md 文件里，每次拉起时现读（prompts/）。用户在设置里改了秘书的提示、压缩指令或前缀，
// 和改名一样：手头这一条处理完就按新的重新拉起，从下一轮起生效；直接改了数据目录里的文件也一样（按文件的修改时间，交下一条输入之前看一眼）。
// 换提示时接着同一条主线会话（pi 在会话中途记一条新的系统消息），不另起新会话：提示只在用户改的时候才变，
// 前缀缓存只失效这一次，对话的上下文也不丢。
//
// 模型：一个会话固定一个模型，主线会话照它开始时的模型。设置里改了秘书的模型或思考档位，用户的下一条消息之前
// 换：子进程用原来的模型写一份交接摘要（prompts/handoff-summary.md，秘书的那几句另加），新开一个主线会话、以摘要开头，
// 聊天里记一条"已换成 X 模型，接着之前的对话"（用户看到的还是同一个会话频道）；交接摘要没写成就照旧用原来的模型、记一条说明，
// 下一条消息再试。运行时给秘书的通知不触发换（AgentSession 的 modelSwitch）。写摘要的那段时间不算"秘书不在运行"。
//
// 秘书会话的 ⚙（agent-settings/）：单独的提示词（追加在秘书的通用模板后面，或整份自己写）和改了系统提示一样，
// 手头这一条处理完就按新的重新拉起（接着同一条主线会话），直接改了数据目录里那个文件也一样（revision 算上它）；
// 清空当前对话是新开一条主线会话（AgentSession.clear：旧的聊天不删，看板变化照常追加，秘书照常能查看板）；"现在压缩"照旧用秘书专用的压缩指令。
import { ASSISTANT_NAME_MARK, type AutoCompactSetting, CHANNELS, defaultAssistantName, type MessagesPurgedEventPayload, type SessionModelView, t } from "@ergo/protocol";
import type { AgentContributions, ContributionTarget } from "../agent-host/contributions.ts";
import type { AgentHandle } from "../agent-settings/index.ts";
import type { AgentManager } from "../agent-manager/agent-manager.ts";
import type { AssistantNameService } from "../assistant/index.ts";
import type { SecretarySkills } from "../skills/secretary-skills.ts";
import type { SkillCommand } from "../skills/skill-command.ts";
import { createBoardWatch } from "../board/board-watch.ts";
import type { BoardKinds } from "../board/kinds.ts";
import type { HostTool } from "../agent-manager/host-tools.ts";
import { AgentSession, type AgentSessionOptions, type AgentSessionStatus } from "../conversation/agent-session.ts";
import type { QueueDelivery } from "../conversation/message-queue.ts";
import { handoffInstructions } from "../conversation/model-switch.ts";
import { lastClearMarker } from "../conversation/views.ts";
import { conversationTools, type SessionTools, sessionVoice } from "../conversation/session-tools.ts";
import type { StreamHub } from "../conversation/stream-hub.ts";
import type { EventStore } from "../events/event-store.ts";
import { type ConversationApprovals, type GuardAgent, TOOL } from "../guard/index.ts";
import type { GuardRuntime } from "../guard-runtime/guard-runtime.ts";
import { readAttachmentTool, secretaryAttachmentTool } from "../media/attachment-tools.ts";
import type { MediaStore } from "../media/media-store.ts";
import type { ModelSpec, SessionRewriteRequest } from "../runtime/index.ts";
import type { PromptId, PromptLibrary } from "../prompts/index.ts";
import type { Clock } from "../scheduler/clock.ts";
import { secretaryCompactionInstructions, secretarySystemPrompt } from "./system-prompt.ts";
import { isRedeliveredNotice, startTaskDoneNotices, type TaskDoneNotices } from "./task-done.ts";

export const SECRETARY_AGENT_ID = "secretary";

/** 插件的贡献给秘书时的"给谁"：秘书、它的主线会话；秘书没有工具包 */
export const SECRETARY_TARGET: ContributionTarget = { agent: "secretary", agentId: SECRETARY_AGENT_ID, session: "secretary" };

/** 秘书只有一条长期主线会话：整条会话是一段（效果日志、时序规则按它划范围） */
export const SECRETARY_SEGMENT_ID = "secretary-main";

/** 秘书的 pi 内置工具：文件工具（读、写、改、列目录、grep、find）和 bash */
export const SECRETARY_PI_TOOLS: readonly string[] = [TOOL.read, TOOL.write, TOOL.edit, TOOL.ls, TOOL.grep, TOOL.find, TOOL.bash];

/**
 * 秘书的联网开关：开着（"先把功能跑通，安全机制后接"，ADR-0026；之前写死关着）。
 * 守卫、agent 管家都照它：关着时守卫拒绝联网的工具和命令、bash 起的进程设无效代理（那套代码还在，联网关着的负责人照旧用）
 */
export const SECRETARY_NETWORK = true;

/** 审批卡、"交给我做"事项上秘书对话的来源：名字写占位，前端按用户起的名字显示；按建卡时的语言 */
export const secretarySource = () => t("secretary.source", { name: ASSISTANT_NAME_MARK });

/** 秘书此刻的状态：拉起中、闲着、在处理一条输入、意外退出后等着重新拉起、已停止（常驻，没有"休眠"） */
export type SecretaryStatus = Exclude<AgentSessionStatus, "asleep">;

export interface SecretaryHealth {
  /** 秘书在运行（闲着或在干活），或者不在运行还没超过阈值 */
  ok: boolean;
  status: SecretaryStatus;
  /** 不健康的原因 */
  reason?: string;
  /** 不健康时已经多久没在运行（毫秒；体检写"掉线多久了"，410） */
  downMs?: number;
}

export interface Secretary {
  readonly status: SecretaryStatus;
  /** 当前子进程的 pid（还没拉起或已退出时没有） */
  readonly pid: number | undefined;
  /** 主线会话实际用的模型（子进程就绪时报的：主线会话一直照它开始时的）；还没就绪过是 undefined */
  readonly sessionModel: SessionModelView | undefined;
  health(): SecretaryHealth;
  /** 秘书会话的 ⚙：单独的提示词、清空当前对话、上下文用量和现在压缩 */
  agentHandle(): AgentHandle;
  stop(): Promise<void>;
}

export interface SecretaryOptions {
  agents: AgentManager;
  store: EventStore;
  streams: StreamHub;
  /**
   * 秘书的模型（每次拉起现取：设置里的"模型"）。秘书只有一条长期主线会话，接着它时子进程照会话开始时的模型；
   * 和这里的不一样时，用户的下一条消息之前新开主线会话、附交接摘要
   */
  model: () => ModelSpec;
  /** provider id → API key，经 stdin 交给子进程（不进子进程的环境变量） */
  credentials: Record<string, string>;
  /** 媒体库：用户消息里的附件在这里（发给模型前按投影读内容） */
  media: MediaStore;
  /**
   * 配置里写明的看图能力（设置页改的优先），键是「provider/模型 id」；没写的按模型目录（deepseek-flash 能看图）。
   * 拉起时现取；接着主线会话时子进程照会话开始时定下的。实际看不了图时，图片只投影成一行带附件引用的占位
   */
  configuredVision: () => Readonly<Record<string, boolean>>;
  /** 秘书的草稿区（它的工作目录）：send_attachment 只能发这里面的文件 */
  scratchDir: string;
  /** 彻底删除之后会话文件要改写哪些原话（记忆模块从删除事件生成） */
  sessionRewriteFor: (purges: readonly MessagesPurgedEventPayload[]) => Omit<SessionRewriteRequest, "sessionDir">;
  /** 清空当前对话就是彻底删除（479，conversation/clear-purge.ts）；不给就照旧只记分隔线 */
  clearPurge?: AgentSessionOptions["clearPurge"];
  /** 时区：发给模型的每条消息前面的本地时间标记按它换算（配置里的 timeZone） */
  timeZone: string;
  /** 秘书不在运行（拉起中、重新拉起中）超过这么久就算不健康，默认 30 秒 */
  downThresholdMs?: number;
  /** 拉起它的模块交进来的工具（守护进程代为执行；任务发起、素材检索和快速动作……） */
  tools?: readonly HostTool[];
  /** 测试加的工具（排在内核的工具和插件排在末尾的工具之后、联网工具之前）；不给就没有 */
  extraTools?: readonly HostTool[];
  /**
   * agent 贡献：插件给秘书的工具（排在两个附件工具之后；写了 at: "end" 的排在内核的工具之后——浏览插件的网页工具）、
   * 上下文块、钩子订阅、输入附注，每次拉起现取；登记、撤销了就在手头这一条处理完后重新装配。不给就没有插件的贡献
   */
  contributions?: Pick<AgentContributions, "toolsFor" | "inputContextFor" | "replyPartsFor" | "inputNoteFor" | "manifestFor" | "onChange">;
  /** 看板上有哪几种（看板变化按它算；是登记表，插件登记自己的那一种） */
  boardKinds: BoardKinds;
  /** 守卫：秘书的每次工具调用都先经它判定 */
  guards: GuardRuntime;
  /**
   * 每个会话都配的工具（conversation/session-tools.ts）：联网搜索、读网页，语音回复（装配里多一个口语总结工具，
   * 用户发语音时输入后面跟一条说明，回复长又没写总结时追问一句）
   */
  sessionTools?: SessionTools;
  /**
   * 对话审批的开关（配置 guard.conversationApprovals）：系统提示里草稿区外的说法跟着它；不给按默认（关着）。
   * 组合根交的是 getter（设置里能改）：变了以后交下一条输入之前按新的系统提示重新拉起
   */
  conversationApprovals?: ConversationApprovals;
  /** 用户给秘书起的名字：写进系统提示；改了名从下一轮起按新的；不给就用默认的名字 */
  assistantName?: Pick<AssistantNameService, "current" | "onChange">;
  /**
   * 秘书自己配的名字：在它的 ⚙ 里、设置 · 语音的"每个 agent 的名字和音色"里改的；没配是 undefined，
   * 这时用全局的名字。改了的时候组合根经 prompts.agentChanged 让它从下一轮起按新的系统提示重新拉起
   */
  profileName?: () => string | undefined;
  /**
   * 用户自己的名字：名字写进系统提示（前缀后面那句"用户叫「…」"），改了从下一轮起按新的
   * ——手头这一条处理完就按新的系统提示重新拉起（和改提示、改语言一样）。不给就不管
   */
  userName?: { onChange(fn: () => void): () => void };
  /**
   * 全局语言设置：实际在用的语言变了，手头这一条处理完按新的系统提示重新拉起（末尾那句"用 <语言> 回答用户"由 agent 管家拉起时加）；
   * 不给就不管
   */
  language?: { onChange(fn: () => void): () => void };
  /** 秘书用的 skill：每次装配现取目录；名单改了从下一轮起按新的；不给就没有 skill */
  skills?: Pick<SecretarySkills, "paths" | "onChange">;
  /** 系统提示的文件：每次拉起时现读；设置里改了秘书的提示、压缩指令或前缀，从下一轮起按新的 */
  prompts: Pick<PromptLibrary, "render" | "onChange" | "revision" | "onAgentChange">;
  /** 库里每个 skill 的斜杠命令：用户打 /目录名 时展开秘书装配了的那个 */
  skillCommands?: () => readonly SkillCommand[];
  /**
   * 任务做完告诉秘书（task-done.ts）：时钟（安静多久、等做它的 agent 说完按它算）、并成一条要安静多久（毫秒）、
   * 任务的产出区（交付的文件在那里找）。不给就不告诉
   */
  taskDone?: { clock: Clock; settleMs: number; outputsDir: string };
  /** 回复中用户发的话排的队（conversation/message-queue.ts）：这一轮结束时一起交出去；不给就没有 */
  queue?: QueueDelivery;
  /**
   * 秘书的自动压缩点（420，设置 · 模型里的默认、它的 ⚙ 里单独设的）：每轮结束时现取，过了就在回复交出去之后压缩（照带秘书的压缩指令）。
   * 不给就只有 pi 自己"窗口 − 16384"的那一道
   */
  autoCompact?: () => AutoCompactSetting;
  log: (line: string) => void;
}

const CONVERSATION = CHANNELS.secretary;
/** 改了哪几份系统提示秘书要重新拉起：它自己的、压缩指令、前缀 */
const SECRETARY_PROMPTS: readonly PromptId[] = ["secretary", "secretary-compaction", "prefix"];
const DEFAULT_DOWN_THRESHOLD_MS = 30_000;

export function startSecretary(options: SecretaryOptions): Secretary {
  const { store } = options;
  const downThresholdMs = options.downThresholdMs ?? DEFAULT_DOWN_THRESHOLD_MS;
  // 秘书叫什么：自己在 ⚙ 里配的优先，没配就是设置里的全局名字，都没有是默认的（跟当前语言走）
  const currentName = () => options.profileName?.() ?? options.assistantName?.current() ?? defaultAssistantName();
  /** 从什么时候起不在运行（闲着或干活时为 undefined） */
  let downSince: number | undefined = Date.now();
  const { contributions } = options;
  /** 两个附件工具：读取附件、把草稿区里的文件作为附件发出 */
  const attachmentTools: HostTool[] = [readAttachmentTool({ store, media: options.media, conversation: CONVERSATION }), secretaryAttachmentTool(options.media, options.scratchDir)];
  /**
   * 秘书此刻的工具（守护进程代为执行，拉起时现取）：两个附件工具，插件给秘书的（提醒、记忆），交进来的内核的（任务……），
   * 插件排在末尾的（浏览插件的网页工具，原来就排在这里），测试加的，联网搜索和读网页、口语总结和发语音
   */
  const hostTools = (): HostTool[] => [
    ...attachmentTools,
    ...(contributions?.toolsFor(SECRETARY_TARGET) ?? []),
    ...(options.tools ?? []),
    ...(contributions?.toolsFor(SECRETARY_TARGET, "end") ?? []),
    ...(options.extraTools ?? []),
    ...conversationTools(options.sessionTools, { bash: true, browse: true }),
  ];
  // 守卫看到的秘书：工作目录和围栏都是草稿区；联网开着；工具清单是拉起时的那一份
  const guardAgent = (tools: readonly HostTool[]): GuardAgent => ({
    kind: "secretary",
    agentId: SECRETARY_AGENT_ID,
    cwd: options.scratchDir,
    toolkit: { bash: true, network: SECRETARY_NETWORK, tools: [...SECRETARY_PI_TOOLS, ...tools.map((tool) => tool.spec.name)] },
    scratchDir: options.scratchDir,
  });
  // 看板变化：交给秘书的用户消息后面跟一条（运行时的通知不带，变化攒到下一条用户消息；任务做完另有通知，见 taskDone）
  const board = createBoardWatch({ store, conversation: CONVERSATION, kinds: options.boardKinds });
  /** 任务做完告诉秘书：秘书闲下来时看一眼攒着的 */
  let taskDone: TaskDoneNotices | undefined;
  /** 拉起时这几份系统提示文件的样子（连同秘书单独的提示词） */
  let promptRevision = "";
  /** 拉起时对话审批的开关（设置里改了，系统提示里草稿区外的说法跟着变，交下一条输入之前按新的重新拉起） */
  let approvalsAtSpawn = options.conversationApprovals;
  /** 拉起时那个模型服务商的 key（网页上填了 key，交下一条输入之前按新的重新拉起——子进程只在拉起时拿 key） */
  let providerAtSpawn: string | undefined;
  let keyAtSpawn: string | undefined;
  /**
   * 拉起之后那个模型的 key 换了（网页上刚填的、或者换了另一份）：按新的装配重新拉起才拿得到新 key。
   * 模型也换了的时候这里不算（那条路是换模型、附交接摘要）
   */
  const keyChanged = (): boolean => {
    const model = options.model();
    return model.kind === "catalog" && model.provider === providerAtSpawn && options.credentials[model.provider] !== keyAtSpawn;
  };
  /** 秘书现在的系统提示（不含前缀）：通用模板填好值，带上它单独的提示词 */
  const systemPrompt = () => secretarySystemPrompt(options.prompts, currentName(), options.conversationApprovals, SECRETARY_AGENT_ID);
  const session = new AgentSession({
    agents: options.agents,
    store,
    streams: options.streams,
    guards: options.guards,
    media: options.media,
    timeZone: options.timeZone,
    log: options.log,
    agentId: SECRETARY_AGENT_ID,
    conversation: CONVERSATION,
    // 日志、出错说明里的称呼（按拉起时的语言）；会话里给人看的说明用 displayName（名字占位）
    label: t("secretary.label"),
    displayName: ASSISTANT_NAME_MARK,
    // 秘书的用量没有归属：系统开销
    ledgerRole: "secretary",
    // 常驻：一开始就拉起，不闲置退出，占一个预留的名额（agent 管家）
    resident: true,
    spawn: () => {
      // 拉起时记下这几份提示文件的样子：直接改了文件（没经设置页），交下一条输入之前看出来、按新的重新拉起
      promptRevision = options.prompts.revision(SECRETARY_PROMPTS, SECRETARY_AGENT_ID);
      approvalsAtSpawn = options.conversationApprovals;
      const model = options.model();
      providerAtSpawn = model.kind === "catalog" ? model.provider : undefined;
      keyAtSpawn = providerAtSpawn === undefined ? undefined : options.credentials[providerAtSpawn];
      return {
        model,
        // pi 的内置工具：文件工具和 bash，工作目录是草稿区；联网开着（bash 起的进程不设无效代理）
        tools: [...SECRETARY_PI_TOOLS],
        // 设置里给秘书勾选的 skill：每次装配现取
        skillPaths: options.skills?.paths() ?? [],
        cwd: options.scratchDir,
        systemPrompt: systemPrompt(),
        continueSession: true,
        credentials: options.credentials,
        network: SECRETARY_NETWORK,
        compactionInstructions: secretaryCompactionInstructions(options.prompts),
      };
    },
    outdated: () => options.prompts.revision(SECRETARY_PROMPTS, SECRETARY_AGENT_ID) !== promptRevision || options.conversationApprovals !== approvalsAtSpawn || keyChanged(),
    hostTools,
    guard: () => ({ agent: guardAgent(hostTools()), source: secretarySource(), segmentId: SECRETARY_SEGMENT_ID }),
    configuredVision: options.configuredVision,
    interruptedNote: (quoted) => t(quoted ? "secretary.interruptedQuoted" : "secretary.interrupted", { quoted, name: ASSISTANT_NAME_MARK }),
    // 任务做完、负责人来信的通知被打断了不出上面那句（用户没法重发系统通知）：task-done.ts 等秘书起来后重新交一次
    redeliveredOnInterrupt: isRedeliveredNotice,
    sessionRewriteFor: options.sessionRewriteFor,
    ...(options.clearPurge ? { clearPurge: options.clearPurge } : {}),
    // 回复中用户发的话排的队：这一轮结束时一起交出去
    ...(options.queue ? { queue: options.queue } : {}),
    // 自动压缩点：每轮结束时现取，过了就在回复交出去之后压缩
    ...(options.autoCompact ? { autoCompact: options.autoCompact } : {}),
    // 语音回复、输入队列的挡板（语音插件在运行时由它回答）
    ...sessionVoice(options.sessionTools, true),
    inputContext: (message) => (message.speaker === "user" ? board.changesForInput() : undefined),
    // 插件给秘书的上下文块、钩子订阅、输入附注（浏览侧边栏、悬浮按钮那一轮的网页上下文，浏览插件给）
    ...(contributions
      ? {
          contributions: {
            manifest: () => contributions.manifestFor(SECRETARY_TARGET),
            inputContext: (message) => contributions.inputContextFor(SECRETARY_TARGET, message),
            // 记忆简报的结构化部分放进这一轮的第一条回话（网页画"回忆了 N 条记忆"）
            replyParts: (message) => contributions.replyPartsFor(SECRETARY_TARGET, message),
            inputNote: (message) => contributions.inputNoteFor(SECRETARY_TARGET, message),
          },
        }
      : {}),
    ...(options.skillCommands ? { skillCommands: options.skillCommands } : {}),
    // 秘书的会话里有 /workflow、/task（同名的 skill 写 /skill:目录名）
    slashConversation: "secretary",
    // 换模型就新开主线会话、附交接摘要：用户的下一条消息之前换，运行时的通知不触发
    modelSwitch: {
      instructions: () => handoffInstructions(options.prompts, { secretary: true }),
      allowed: (input) => input.payload.message?.speaker === "user",
      wanted: options.model,
    },
    onStatus(status) {
      if (status === "idle" || status === "busy") downSince = undefined;
      else downSince ??= Date.now();
      // 闲下来了（这一轮说完了、刚起来）：攒着的任务做完的通知这时交
      if (status === "idle") taskDone?.idle();
      // 重新拉起（意外退出后、改写会话文件时）：处理到一半被打断的那条没交到秘书手里，看板变化从事件日志重新对一遍
      if (status === "restarting") board.resync();
    },
  });
  // 语音插件运行中停用、启用了：口语总结、发语音工具跟着有没有，同样手头这一条处理完就按新的重新装配。
  // 在 start() 之前登记：排在会话自己"挡板变了再看一眼队首"的前面——停用时放开的那条输入交给按新的装配拉起的秘书
  const offVoice = options.sessionTools?.onVoiceChange?.(() => session.refresh());
  session.start();
  // start() 把上次被打断的输入标成了中断：再对"上次看到的样子"
  board.resync();
  // 任务做完的通知：秘书闲着才交（停机前攒着没交的，启动时从事件日志补上）
  if (options.taskDone) {
    const { clock, settleMs, outputsDir } = options.taskDone;
    // 交付的文件里能预览的作为附件放进主线：入的是秘书的媒体库
    // 语音插件没在运行时不问要不要念：秘书此刻有没有语音回复（每个会话都配的那一份）现取
    const sessionTools = options.sessionTools;
    taskDone = startTaskDoneNotices({
      store,
      clock,
      settleMs,
      outputsDir,
      secretaryIdle: () => session.status === "idle",
      media: options.media,
      ...(sessionTools ? { speaks: () => sessionTools.voiceReplies !== undefined, ownVoiceOf: (agentId: string) => sessionTools.voiceReplies?.ownVoiceOf?.(agentId) } : {}),
      log: options.log,
    });
  }
  // 改了名：手头这一条处理完就按新的系统提示重新拉起（接着同一条主线会话），下一轮起按新名字
  const offName = options.assistantName?.onChange(() => session.refresh());
  // 秘书用的 skill 在设置里改了：同样手头这一条处理完就按新名单重新装配
  const offSkills = options.skills?.onChange(() => session.refresh());
  // 设置里改了秘书的系统提示、压缩指令或前缀：同样手头这一条处理完就按新的重新拉起
  const offPrompts = options.prompts.onChange((id) => {
    if ((SECRETARY_PROMPTS as readonly string[]).includes(id)) session.refresh();
  });
  // 在秘书会话的 ⚙ 里改了它单独的提示词：一样从下一轮起
  const offOwnPrompt = options.prompts.onAgentChange((agentId) => {
    if (agentId === SECRETARY_AGENT_ID) session.refresh();
  });
  // 插件的贡献登记、撤销了（插件运行中停用，只有测试用）：同样手头这一条处理完就按新的重新装配
  const offContributions = contributions?.onChange(() => session.refresh());
  // 设置里的联网搜索队列改了：联网工具的说明跟着变，同样手头这一条处理完就按新的重新装配
  const offWeb = options.sessionTools?.onWebChange?.(() => session.refresh());
  // 换了语言：系统提示末尾那句"用 <语言> 回答用户"跟着变，同样手头这一条处理完就按新的重新拉起
  const offLanguage = options.language?.onChange(() => session.refresh());
  // 改了"我的名字"：系统提示最前面那句"用户叫「…」"跟着变，同样从下一轮起
  const offUserName = options.userName?.onChange(() => session.refresh());

  const status = (): SecretaryStatus => (session.status === "asleep" ? "starting" : session.status);
  return {
    get status() {
      return status();
    },
    get pid() {
      return session.pid;
    },
    get sessionModel() {
      return session.sessionModel;
    },
    health() {
      const now = status();
      if (downSince === undefined || now === "stopped") return { ok: now !== "stopped", status: now };
      // 换模型、正在写交接摘要：拉起中是在等原来的模型写摘要，不算不在运行
      if (session.switchingModel) return { ok: true, status: now };
      const downMs = Date.now() - downSince;
      if (downMs <= downThresholdMs) return { ok: true, status: now };
      return { ok: false, status: now, downMs, reason: `秘书子进程已经 ${Math.round(downMs / 1000)} 秒没在运行（${now === "restarting" ? "意外退出后等着重新拉起" : "拉起中"}）` }; // @i18n-ignore log：探活的原因（LSM 看）
    },
    agentHandle: () => ({
      agentId: SECRETARY_AGENT_ID,
      conversation: CONVERSATION,
      kind: "secretary",
      // 界面上说到秘书都用用户起的名字：名字占位，前端换成名字
      label: ASSISTANT_NAME_MARK,
      template: "secretary",
      readOnly: undefined,
      systemPrompt,
      clearKind: "new_session",
      clear: (key) => void session.clear(key),
      compact: () => session.compactNow(),
      cannotCompact: () => undefined,
      since: () => {
        const cleared = lastClearMarker(store.reader, CONVERSATION);
        return cleared ? { seq: cleared.globalSeq, clearedAt: cleared.time } : { seq: 0 };
      },
      panel: () => session.panel,
      stopReply: () => session.stopReply(),
      // 会话回退：秘书的主线会话先用
      rollback: {
        agentId: SECRETARY_AGENT_ID,
        navigate: (request, commit) => session.navigateSession(request, commit),
        effectTools: () => session.effectTools(),
      },
    }),
    stop: () => {
      taskDone?.stop();
      offName?.();
      offSkills?.();
      offWeb?.();
      offVoice?.();
      offLanguage?.();
      offUserName?.();
      offPrompts();
      offOwnPrompt();
      offContributions?.();
      return session.stop();
    },
  };
}

// 原型里每个 agent 的会话里的 ⚙：面板的数据是编的。通用模板取原型的系统提示（fake-system-prompts.ts，设置里改了这里跟着变），
// 单独的提示词、清空、压缩只记在内存里；"现在压缩"假装压一会儿（1.5 秒）就压好，用量等下一次调用。
// 占位符的检查和守护进程用同一个函数（状态层的 checkAgentPromptDraft），写错了照样拒收。
// 项目、任务的负责人的"模型"一块。编的：记账本的负责人单独配了 deepseek-v4-pro（思考高），最近一段会话已经换成它；
// 那一行（项目负责人 / 任务负责人）取原型的模型设置（fake-http.ts，设置 · 模型里改了这里跟着变）。
// 项目、任务的负责人的"运行时"一块。编的：个人博客的负责人用 Claude Code（选了 Opus、自动接受改文件、思考高）；
// 换运行时假装写一会儿交接摘要（1.5 秒）再换，只改选的值的马上记下。
// 自动压缩点（420）：默认取原型的模型设置（设置 · 模型里改了这里跟着变），记账本的负责人单独设了 30 万；
// 用 Claude Code 的个人博客的负责人这一项灰着（它自己管压缩）。范围照守护进程同一个函数查。
// 角色（设置 · 角色与语音）：471 起一个角色 = 名字 + 一段录音。和守护进程一样：默认角色的录音就是全局选中的那段；
// 给角色传一段录音 = 导入（内部名字取角色名）+ 用上；带录音新建角色一步做完；换掉、删掉角色时旧的那段录音留着（475），没人用就列在"没有角色在用的录音"里。
// 编的三个角色：二狗（默认，自己的录音"示例音色"）、小明（跟默认角色的声音）、小张（自己的录音"小张的声音"）；
// 另有一段以前导入、现在没有角色在用的（fake-http.ts）。语音插件停用了（?demo-plugins-off=voice）时角色表里没有录音、写"语音插件没启用"，传录音被拒。
import {
  type AgentCompactResult,
  type AgentIdentityView,
  type AgentModelBody,
  type AgentModelView,
  type AgentPromptBody,
  type AgentPromptMode,
  type AgentRoleAssignmentBody,
  type AgentRoleBody,
  type AgentRoleOption,
  type AgentRolesView,
  type AgentRoleUpdateBody,
  type AgentRoleView,
  type AgentRuntimeBody,
  type AgentRuntimeStateView,
  type AgentSettingsKind,
  type AgentSettingsView,
  ASSISTANT_NAME_MARK,
  CHANNELS,
  type ConversationId,
  autoCompactDefaultOf,
  autoCompactProblem,
  checkAgentPromptDraft,
  effectiveAutoCompact,
  checkAssistantName,
  defaultAssistantName,
  effectiveModelChoice,
  fillAssistantName,
  MAINTAINER_CHANNEL_PREFIX,
  type MaintainerModelView,
  maintainerChannel,
  type ModelChoice,
  type ModelSettings,
  normalizePromptSource,
  parsePromptTemplate,
  PI_COMPACTION_DEFAULTS,
  PI_RUNTIME_ID,
  type PromptNode,
  type ReferenceVoice,
  type ReferenceVoiceList,
  renderPromptTemplate,
  type RuntimeChoice,
  type SystemPromptDetail,
  systemPromptSpec,
  type TakeoverAction,
  TASK_KIND_LABEL,
} from "../state/index.ts";
import { nowIso } from "../util/time.ts";
import { fakeText } from "./fake-content.ts";
import { at, FAKE_REMOTE_TASK, FAKE_TAKEOVER_TASK } from "./fake-conversations.ts";
import { FAKE_BOARD, FAKE_PROJECTS, FAKE_TASK_DETAILS } from "./fake-data.ts";
import { FAKE_CLAUDE_CODE, fakeRuntimes } from "./fake-runtimes.ts";
import type { FakeSystemPrompts } from "./fake-system-prompts.ts";

/** 原型的语音那一边（fake-http.ts 的）：参考音色、选全局默认的那个、导入一段、删一段；语音插件停用了时 on 是 false */
export interface FakeVoiceSide {
  list(): ReferenceVoiceList;
  select(voiceId: string): void;
  on(): boolean;
  /** 导入一段录音（内部名字取角色名） */
  import(name: string, audio: Blob): Promise<ReferenceVoice>;
  remove(voiceId: string): void;
}

/** 编的：任务的负责人那段对话由你的话整理出的素材条数（秘书的写在 SEEDS 里） */
const FAKE_TASK_MATERIALS = 4;

/** 原型里模型的上下文窗口（编的：100 万，和 DeepSeek 的一样） */
const WINDOW = 1_000_000;

/** 编的：单独设了自动压缩点的（记账本的负责人设了 30 万） */
const SEEDED_AUTO_COMPACT: ReadonlyArray<[string, number]> = [["project-ledger", 300_000]];

interface FakeAgent {
  own?: { mode: AgentPromptMode; content: string };
  clearedAt?: string;
  /** 由你的话整理出的素材有几条（编的；清空就是彻底删除，清空之后是 0） */
  materials?: number;
  usedTokens?: number;
  measuredAt?: string;
  lastCompactedAt?: string;
  compacting: boolean;
  lastCompact?: AgentCompactResult;
}

/** 编的几个：秘书清空过一次（会话里那条分隔线）；记账本的负责人有一段追加的提示、自动压缩过一次（会话里那条记录） */
const SEEDS: Record<string, Omit<FakeAgent, "compacting">> = {
  secretary: { clearedAt: at("10-07", "08:30"), materials: 23, usedTokens: 82_000, measuredAt: at("10-07", "10:03") },
  "project-ledger": {
    own: { mode: "append", content: "金额一律保留两位小数；说到「{{项目名}}」的报表时先说本月合计，再和上个月比。" },
    usedTokens: 46_500,
    measuredAt: at("10-06", "21:36"),
    lastCompactedAt: at("10-06", "21:34"),
  },
};

/** 编的：单独配了模型的负责人（记账本的负责人配了 v4-pro、思考高） */
const SEEDED_MODELS: ReadonlyArray<[string, ModelChoice]> = [["project-ledger", { modelId: "deepseek-v4-pro", thinkingLevel: "high" }]];

/** 编的：用别的运行时的负责人（个人博客的负责人用 Claude Code），没写的是 pi */
const SEEDED_RUNTIMES: ReadonlyArray<[string, { id: string; options?: RuntimeChoice }]> = [
  ["project-blog", { id: FAKE_CLAUDE_CODE, options: { model: "opus", settings: { permission_mode: "acceptEdits", effort: "high" } } }],
  // 从 Claude Code 会话接管来的普通任务
  [FAKE_TAKEOVER_TASK.maintainerId, { id: FAKE_CLAUDE_CODE }],
  // 交给了官方 App 的普通任务
  [FAKE_REMOTE_TASK.maintainerId, { id: FAKE_CLAUDE_CODE }],
];

/** 原型的模型目录里有的（和 fake-http.ts 的模型设置一样） */
const FAKE_MODEL_IDS = ["deepseek-flash", "deepseek-v4-pro"];

/** 项目负责人这一段的固定上下文（原型里编的一小段，真的由守护进程从项目档案拼） */
const projectContext = (name: string, goal: string) => `【项目档案】（原型里的示例）\n立项书：${name}——${goal}\n进展：最近一次运行 10-06 21:00，甲银行接口 403，等用户重新授权。`;

/** 原型里负责人的工作文件夹：项目在外面的工作目录、接管来的任务的；别的不写 */
function fakeWorkdirOf(agentId: string): string | undefined {
  const project = FAKE_PROJECTS.find((p) => p.maintainerId === agentId);
  if (project) return project.workdir.external ? project.workdir.path : undefined;
  return agentId === FAKE_TAKEOVER_TASK.maintainerId ? FAKE_TAKEOVER_TASK.workdir : undefined;
}

export class FakeAgentSettings {
  private readonly agents = new Map<string, FakeAgent>();
  private readonly prompts: FakeSystemPrompts;
  /** 原型的模型设置（fake-http.ts 的，设置 · 模型里改了跟着变） */
  private readonly modelSettings: () => ModelSettings;
  /** 原型的参考音色（fake-http.ts 的，设置 · 角色与语音里导入、删除了跟着变） */
  private readonly voice: FakeVoiceSide;
  private readonly clearConversation: ((conversation: ConversationId) => void) | undefined;
  /** 单独配了模型的负责人，只在内存里 */
  private readonly ownModels = new Map<string, ModelChoice>(SEEDED_MODELS);
  /** 单独设了自动压缩点的 agent，只在内存里 */
  private readonly ownAutoCompact = new Map<string, number>(SEEDED_AUTO_COMPACT);
  /** 负责人用的运行时和选的值，只在内存里；没有的是 pi */
  private readonly runtimes = new Map<string, { id: string; options?: RuntimeChoice }>(SEEDED_RUNTIMES);
  /** 正在换运行时的：换成哪个 */
  private readonly switching = new Map<string, string>();
  /** 接管来的：接管自哪个会话、工作目录、交还了没有；在哪边、二狗自己开的、官方 App 里的链接。只在内存里 */
  private readonly takeovers = new Map<string, NonNullable<AgentRuntimeStateView["takeover"]>>([
    [FAKE_TAKEOVER_TASK.maintainerId, { sessionId: FAKE_TAKEOVER_TASK.takeover!.sessionId, title: FAKE_TAKEOVER_TASK.takeover!.title, cwd: FAKE_TAKEOVER_TASK.workdir!, returned: false, place: "ergo" }],
    [
      FAKE_REMOTE_TASK.maintainerId,
      { sessionId: FAKE_REMOTE_TASK.takeover!.sessionId, title: FAKE_REMOTE_TASK.takeover!.title, cwd: "D:\\code\\photo-tools", returned: true, place: "remote", own: true, url: FAKE_REMOTE_TASK.takeover!.remote!.url! },
    ],
  ]);
  /**
   * 角色，只在内存里：名字 + 一段录音，每个 agent 选一个；默认角色的名字是全局名字（原型里就是默认的"二狗"）、录音是全局选中的那段。
   * 小明没传录音（跟默认角色的声音），小张有自己的那段（会话里小张那段语音用的就是它）
   */
  private roles: { id: string; name: string; voiceId?: string }[] = [
    { id: "role-default", name: defaultAssistantName() },
    { id: "role-xiaoming", name: "小明" },
    { id: "role-xiaozhang", name: "小张", voiceId: "v-sample-2" },
  ];
  private defaultRoleId = "role-default";
  private readonly assignments = new Map<string, string>();
  private nextRoleSeq = 1;

  /** clearConversation：清空就是彻底删除（479），交给假连接在会话里记分隔线、推 messages_purged */
  constructor(prompts: FakeSystemPrompts, modelSettings: () => ModelSettings, voice: FakeVoiceSide, clearConversation?: (conversation: ConversationId) => void) {
    this.prompts = prompts;
    this.modelSettings = modelSettings;
    this.voice = voice;
    this.clearConversation = clearConversation;
  }

  /** 参考音色：语音插件停用了时一条都没有（和守护进程一样：没有清单、没有全局默认的那个） */
  private voices(): ReferenceVoiceList {
    return this.voice.on() ? this.voice.list() : { voices: [] };
  }

  /** 语音插件停用了时角色表、⚙ 面板里写的那一句（守护进程的 voiceUnavailable） */
  private voiceOff(): string | undefined {
    return this.voice.on() ? undefined : fakeText("语音插件没启用");
  }

  /** 这段录音有没有角色在用：默认角色用全局选中的那段，别的角色用自己指定的那段；withDefault 为 false 时不算默认角色那一份 */
  private recordingInUse(voiceId: string, withDefault = true): boolean {
    return (withDefault && this.voices().currentId === voiceId) || this.roles.some((role) => role.id !== this.defaultRoleId && role.voiceId === voiceId);
  }

  /** 撤回刚导入、没给成角色的那段录音（和守护进程一样）；换掉、删掉角色时的旧录音不走这里：留着（475） */
  private dropFreshImport(voiceId: string): void {
    if (this.voiceOff() !== undefined || !this.voices().voices.some((v) => v.id === voiceId)) return;
    if (!this.recordingInUse(voiceId, false)) this.voice.remove(voiceId);
  }

  /** 给角色传一段录音：导入（内部名字取角色名）、这个角色用上；旧的那段留着（475） */
  async setRoleRecording(roleId: string, audio: Blob): Promise<AgentRolesView> {
    const off = this.voiceOff();
    if (off !== undefined) throw new Error(off);
    const role = this.roles.find((item) => item.id === roleId);
    if (role === undefined) throw new Error(`没有这个角色：${roleId}`);
    const isDefault = role.id === this.defaultRoleId;
    const voice = await this.voice.import(isDefault ? defaultAssistantName() : role.name, audio);
    if (!this.roles.includes(role)) {
      this.dropFreshImport(voice.id);
      throw new Error(`没有这个角色：${roleId}`);
    }
    role.voiceId = voice.id;
    if (isDefault) this.voice.select(voice.id);
    return this.rolesView();
  }

  /** 带一段录音新建角色：名字先查，导入成了才建 */
  async createRoleWithRecording(name: string, audio: Blob): Promise<AgentRolesView> {
    const checked = checkAssistantName(name);
    if (!checked.ok) throw new Error(checked.error);
    const off = this.voiceOff();
    if (off !== undefined) throw new Error(off);
    const voice = await this.voice.import(checked.name, audio);
    this.roles.push({ id: `role-fake-${this.nextRoleSeq++}`, name: checked.name, voiceId: voice.id });
    return this.rolesView();
  }

  /** 写音色前查一下：语音插件停用了拒，没有这个参考音色拒 */
  private checkVoice(voiceId: string): void {
    const off = this.voiceOff();
    if (off !== undefined) throw new Error(off);
    if (!this.voices().voices.some((v) => v.id === voiceId)) throw new Error(`没有这个参考音色：${voiceId}`);
  }

  /** 设置 · 模型页上列出的单独配了模型的负责人 */
  maintainerModels(): MaintainerModelView[] {
    return [...this.ownModels].flatMap(([agentId, choice]) => {
      const who = this.who(agentId);
      if (who.kind === "secretary") return [];
      const project = FAKE_PROJECTS.find((p) => p.maintainerId === agentId);
      const owner = project ? { kind: "project" as const, id: project.id, title: project.name } : { kind: "task" as const, id: who.taskId ?? agentId, title: who.title ?? agentId };
      return [{ agentId, agent: who.kind === "project" ? ("project_maintainer" as const) : ("task_maintainer" as const), owner, choice: { ...choice } }];
    });
  }

  setModel(agentId: string, body: AgentModelBody): AgentSettingsView {
    const view = this.view(agentId);
    if (view.readOnly) throw new Error(view.readOnly);
    if (!view.model) throw new Error("个人助理的模型在设置 · 模型里改");
    if (!FAKE_MODEL_IDS.includes(body.modelId)) throw new Error(`单独配的模型：DeepSeek 的模型目录里没有 ${body.modelId}`);
    this.ownModels.set(agentId, { modelId: body.modelId, thinkingLevel: body.thinkingLevel });
    return this.view(agentId);
  }

  /** 用哪个运行时、选的值：换运行时的假装写 1.5 秒交接摘要再换；只改选的值的马上记下（值照运行时清单核对） */
  setRuntime(agentId: string, body: AgentRuntimeBody): AgentSettingsView {
    const view = this.view(agentId);
    if (view.readOnly) throw new Error(view.readOnly);
    if (!view.runtime) throw new Error("个人助理一直用 pi");
    const target = fakeRuntimes().find((r) => r.id === body.runtime);
    if (!target?.available) throw new Error(`没有运行时「${body.runtime}」`);
    if (body.model !== undefined && !target.models?.some((m) => m.id === body.model)) throw new Error(`${target.title}没有模型「${body.model}」`);
    const options: RuntimeChoice = { ...(body.model === undefined ? {} : { model: body.model }), ...(body.settings && Object.keys(body.settings).length > 0 ? { settings: { ...body.settings } } : {}) };
    if (body.runtime === view.runtime.id) {
      this.runtimes.set(agentId, { id: body.runtime, options });
      return this.view(agentId);
    }
    this.switching.set(agentId, body.runtime);
    setTimeout(() => {
      if (this.switching.get(agentId) !== body.runtime) return;
      this.switching.delete(agentId);
      this.runtimes.set(agentId, { id: body.runtime, options });
    }, 1500);
    return this.view(agentId);
  }

  /** 交还 / 收回、交给官方 App：不是接管来的 Claude Code 负责人交给官方 App 时才记下（二狗自己开的会话） */
  takeover(agentId: string, action: TakeoverAction): AgentSettingsView {
    const found = this.takeovers.get(agentId);
    if (action === "remote") {
      const runtime = this.runtimes.get(agentId);
      if (!found && runtime?.id !== FAKE_CLAUDE_CODE) throw new Error("它用的运行时不能交给官方 App");
      const base = found ?? { sessionId: "9a1c7e2b-0d3f-4b6a-8c5e-2f7d1b3a9e40", title: FAKE_PROJECTS.find((p) => p.maintainerId === agentId)?.name ?? this.who(agentId).title ?? agentId, cwd: fakeWorkdirOf(agentId) ?? "D:\\code", returned: false, place: "ergo" as const, own: true as const };
      this.takeovers.set(agentId, { ...base, returned: true, place: "remote", url: "https://claude.ai/code/session_01DemoHandedJustNow" });
      return this.view(agentId);
    }
    if (!found) throw new Error("它不是从已有的会话接管来的");
    const { url: _url, ...rest } = found;
    this.takeovers.set(agentId, action === "return" ? { ...rest, returned: true, place: "returned" } : { ...rest, returned: false, place: "ergo" });
    return this.view(agentId);
  }

  /** "运行时"一块：秘书没有 */
  private runtimeView(agentId: string, kind: AgentSettingsKind): AgentRuntimeStateView | undefined {
    if (kind === "secretary") return undefined;
    const list = fakeRuntimes();
    const title = (id: string) => list.find((r) => r.id === id)?.title ?? id;
    const current = this.runtimes.get(agentId) ?? { id: PI_RUNTIME_ID };
    const to = this.switching.get(agentId);
    return {
      id: current.id,
      title: title(current.id),
      ...(current.options?.model === undefined ? {} : { model: current.options.model }),
      settings: { ...current.options?.settings },
      ...(to === undefined ? {} : { switching: { to, title: title(to), state: "handoff" as const } }),
      ...(this.takeovers.has(agentId) ? { takeover: { ...this.takeovers.get(agentId)! } } : {}),
      // Claude Code 能交给官方 App
      ...(current.id === FAKE_CLAUDE_CODE ? { remoteControl: true as const } : {}),
      // 能选工作文件夹的运行时写出工作文件夹（原型里：项目在外面的工作目录、接管来的任务的）
      ...(current.id === FAKE_CLAUDE_CODE && fakeWorkdirOf(agentId) !== undefined ? { workdir: fakeWorkdirOf(agentId)! } : {}),
    };
  }

  followModel(agentId: string): AgentSettingsView {
    const view = this.view(agentId);
    if (view.readOnly) throw new Error(view.readOnly);
    this.ownModels.delete(agentId);
    return this.view(agentId);
  }

  /** 设置 · 模型页上"有几个 agent 单独设了自动压缩点" */
  autoCompactOwnCount(): number {
    return this.ownAutoCompact.size;
  }

  /** 单独设自动压缩点：只读的、自己管压缩的不行，范围照守护进程同一个函数查 */
  setAutoCompact(agentId: string, point: number): AgentSettingsView {
    const view = this.view(agentId);
    if (view.readOnly) throw new Error(view.readOnly);
    if (view.context.autoCompact?.managedBy !== undefined) throw new Error(`${view.context.autoCompact.managedBy}自己管压缩，这里设的压缩点对它不起作用`);
    const problem = autoCompactProblem(point, { window: WINDOW, reserveTokens: PI_COMPACTION_DEFAULTS.reserveTokens });
    if (problem !== undefined) throw new Error(problem);
    this.ownAutoCompact.set(agentId, point);
    return this.view(agentId);
  }

  followAutoCompact(agentId: string): AgentSettingsView {
    const view = this.view(agentId);
    if (view.readOnly) throw new Error(view.readOnly);
    this.ownAutoCompact.delete(agentId);
    return this.view(agentId);
  }

  /** "模型"一块：跟随那一行或者单独配的；记账本的负责人最近一段会话已经换成单独配的 */
  private modelView(agentId: string, kind: AgentSettingsKind): AgentModelView | undefined {
    if (kind === "secretary") return undefined;
    const agent = kind === "project" ? "project_maintainer" : "task_maintainer";
    const role = effectiveModelChoice(this.modelSettings(), agent);
    const own = this.ownModels.get(agentId);
    const next = own ?? role;
    const session = agentId === "project-ledger" ? { modelId: "deepseek-v4-pro", thinkingLevel: "high", vision: false } : undefined;
    return { agent, role, ...(own ? { own: { ...own } } : {}), next: { ...next }, ...(session ? { session } : {}), switchAt: kind === "project" ? "next_segment" : "new_session" };
  }

  /** 默认角色：名字是全局名字（原型里就是默认的"二狗"），音色是现在选中的参考音色 */
  private defaultRole(): { id: string; name: string; voiceId?: string } {
    return this.roles.find((role) => role.id === this.defaultRoleId) ?? { id: this.defaultRoleId, name: defaultAssistantName() };
  }

  /** 这个 agent 现在用哪个角色、名字和音色，和守护进程同一套算法：指定的角色优先，没指定跟默认角色 */
  private identityOf(agentId: string): AgentIdentityView {
    const assigned = this.assignments.get(agentId);
    const own = assigned === undefined ? undefined : this.roles.find((role) => role.id === assigned);
    const role = own ?? this.defaultRole();
    const isDefault = role.id === this.defaultRoleId;
    const list = this.voices();
    const pinned = isDefault || role.voiceId === undefined ? undefined : list.voices.find((v) => v.id === role.voiceId);
    const fallback = list.voices.find((v) => v.id === list.currentId);
    const voice = pinned ?? fallback;
    return {
      roleId: role.id,
      name: isDefault ? defaultAssistantName() : role.name,
      defaultName: defaultAssistantName(),
      nameSource: own === undefined || isDefault ? "default" : "own",
      ...(own === undefined || isDefault ? {} : { ownRoleId: role.id }),
      ...(voice ? { voiceId: voice.id, voiceName: voice.name } : {}),
      voiceSource: pinned !== undefined ? "own" : fallback !== undefined ? "default" : "none",
    };
  }

  /** 能配的 agent：秘书、原型里的每个项目的负责人、每个任务的负责人 */
  private configurableAgentIds(): string[] {
    return [
      ...new Set([
        "secretary",
        ...FAKE_PROJECTS.map((project) => project.maintainerId),
        ...Object.values(FAKE_TASK_DETAILS).flatMap((detail) => (detail.maintainer === undefined ? [] : [detail.maintainer.slice(MAINTAINER_CHANNEL_PREFIX.length)])),
      ]),
    ];
  }

  /** 无副作用（每次现取） */
  roleOptions(): AgentRoleOption[] {
    return this.roles.map((role) => ({ id: role.id, name: role.id === this.defaultRoleId ? defaultAssistantName() : role.name, isDefault: role.id === this.defaultRoleId }));
  }

  /** 设置 · 角色与语音那一页：编的，和守护进程的 GET /api/agent-roles 一个样子 */
  rolesView(): AgentRolesView {
    const agents = this.configurableAgentIds().map((agentId) => {
      const who = this.who(agentId);
      return { agentId, kind: who.kind, label: who.label, ...(who.readOnly ? { readOnly: who.readOnly } : {}), identity: this.identityOf(agentId) };
    });
    const list = this.voices();
    const fallback = list.voices.find((v) => v.id === list.currentId);
    const usedBy = new Map<string, string[]>();
    for (const entry of agents) usedBy.set(entry.identity.roleId, [...(usedBy.get(entry.identity.roleId) ?? []), entry.agentId]);
    const roles = this.roles.map((role) => {
      const isDefault = role.id === this.defaultRoleId;
      const pinned = isDefault || role.voiceId === undefined ? undefined : list.voices.find((v) => v.id === role.voiceId);
      const voice = pinned ?? fallback;
      // 声音从哪来：默认角色的录音就是全局选中的那段；别的角色有自己的那段是 own，没有跟默认角色的声音
      const voiceSource: AgentRoleView["voiceSource"] = isDefault ? (fallback ? "own" : "none") : pinned ? "own" : fallback ? "default" : "none";
      return {
        id: role.id,
        name: isDefault ? defaultAssistantName() : role.name,
        isDefault,
        ...(voice ? { voiceId: voice.id, voiceName: voice.name } : {}),
        voiceSource,
        usedBy: usedBy.get(role.id) ?? [],
      };
    });
    const off = this.voiceOff();
    return { defaultRoleId: this.defaultRoleId, roles, agents, ...(off === undefined ? { voices: list.voices } : { voiceUnavailable: off }), ...(fallback ? { defaultVoiceId: fallback.id } : {}) };
  }

  /** 新建一个角色：名字照起名的规矩查，音色要现在有的 */
  createRole(body: AgentRoleBody): AgentRolesView {
    const checked = checkAssistantName(body.name);
    if (!checked.ok) throw new Error(checked.error);
    const voiceId = body.voiceId === undefined || body.voiceId === null ? undefined : body.voiceId;
    if (voiceId !== undefined) this.checkVoice(voiceId);
    this.roles.push({ id: `role-fake-${this.nextRoleSeq++}`, name: checked.name, ...(voiceId === undefined ? {} : { voiceId }) });
    return this.rolesView();
  }

  /** 改名 / 换音色（默认角色会同时改全局名字 / 全局选中的音色） */
  updateRole(roleId: string, body: AgentRoleUpdateBody): AgentRolesView {
    const role = this.roles.find((item) => item.id === roleId);
    if (role === undefined) throw new Error(`没有这个角色：${roleId}`);
    if (body.name !== undefined) {
      const checked = checkAssistantName(body.name);
      if (!checked.ok) throw new Error(checked.error);
      role.name = checked.name;
    }
    if (body.voiceId !== undefined) {
      if (body.voiceId === null) delete role.voiceId;
      else {
        this.checkVoice(body.voiceId);
        role.voiceId = body.voiceId;
        // 默认角色的音色就是全局选中的那个：给它换音色等于换全局默认的那个
        if (role.id === this.defaultRoleId) this.voice.select(body.voiceId);
      }
    }
    return this.rolesView();
  }

  /** 删一个角色：默认角色、还有 agent 在用的不能删 */
  removeRole(roleId: string): AgentRolesView {
    const view = this.rolesView();
    const role = view.roles.find((item) => item.id === roleId);
    if (role === undefined) throw new Error(`没有这个角色：${roleId}`);
    if (role.isDefault) throw new Error("默认角色不能删：先把别的角色设成默认角色");
    // 和守护进程一样写 agent 的叫法：秘书的叫法是名字占位，这句话直接显示，换成名字
    if (role.usedBy.length > 0) throw new Error(`这个角色还有 agent 在用：${role.usedBy.map((agentId) => fillAssistantName(this.who(agentId).label, defaultAssistantName())).join("、")}`);
    // 它自己的录音留着（475）：没有别的角色在用时列在"没有角色在用的录音"里
    this.roles = this.roles.filter((item) => item.id !== roleId);
    return this.rolesView();
  }

  /** 设默认角色 */
  setDefaultRole(roleId: string): AgentRolesView {
    if (!this.roles.some((role) => role.id === roleId)) throw new Error(`没有这个角色：${roleId}`);
    this.defaultRoleId = roleId;
    return this.rolesView();
  }

  /** 给一个 agent 选角色：null = 跟默认 */
  assignRole(agentId: string, body: AgentRoleAssignmentBody): AgentRolesView {
    const who = this.who(agentId);
    if (who.readOnly) throw new Error(who.readOnly);
    if (body.roleId === null || body.roleId === this.defaultRoleId) this.assignments.delete(agentId);
    else if (!this.roles.some((role) => role.id === body.roleId)) throw new Error(`没有这个角色：${body.roleId}`);
    else this.assignments.set(agentId, body.roleId);
    return this.rolesView();
  }

  view(agentId: string): AgentSettingsView {
    const who = this.who(agentId);
    const state = this.state(agentId);
    const template = this.prompts.detail(who.template);
    const own = state.own;
    const base = renderFake(template, template.content, who.values, this.prompts);
    const effective = !own ? base : own.mode === "replace" ? renderFake(template, own.content, who.values, this.prompts) : `${base}\n\n${renderFake(template, own.content, who.values, this.prompts)}`;
    const model = this.modelView(agentId, who.kind);
    const runtime = this.runtimeView(agentId, who.kind);
    // 自动压缩点：跟随设置 · 模型里的默认或者单独设的，按窗口夹过；Claude Code 跑的它自己管（照旧是窗口减它的预留，原型里按 0）
    const ownAt = this.ownAutoCompact.get(agentId);
    const setting = { defaultAt: autoCompactDefaultOf(this.modelSettings()), ...(ownAt === undefined ? {} : { own: ownAt }) };
    const point = effectiveAutoCompact({ ...setting, window: WINDOW });
    const managedBy = runtime !== undefined && runtime.id !== PI_RUNTIME_ID ? runtime.title : undefined;
    const autoCompactAt = managedBy === undefined ? point.at : WINDOW;
    const list = this.voices();
    const fallback = list.voices.find((v) => v.id === list.currentId);
    return {
      agentId,
      kind: who.kind,
      label: who.label,
      ...(who.readOnly ? { readOnly: who.readOnly } : {}),
      identity: this.identityOf(agentId),
      roles: this.roleOptions(),
      ...(this.voiceOff() === undefined ? { voices: list.voices } : { voiceUnavailable: this.voiceOff()! }),
      ...(fallback ? { defaultVoiceId: fallback.id } : {}),
      prompt: {
        state: own?.mode ?? "template",
        content: own?.content ?? "",
        template: { id: template.id, title: template.title, content: template.content, placeholders: template.placeholders, allowEmpty: template.allowEmpty },
        effective: who.context ? `${effective}\n\n${who.context}` : effective,
      },
      clear: {
        how: who.kind === "project" ? "reset_maintainer" : "new_session",
        pending: false,
        ...(state.clearedAt ? { lastAt: state.clearedAt } : {}),
        // 清空就是彻底删除（479）：确认框里写会删几条素材（编的：秘书 23 条，任务的负责人 4 条）
        ...(who.kind === "project" ? {} : { materials: state.materials ?? FAKE_TASK_MATERIALS }),
      },
      context: {
        running: agentId === "secretary",
        busy: false,
        ...(state.usedTokens !== undefined ? { usedTokens: state.usedTokens } : {}),
        ...(state.measuredAt ? { measuredAt: state.measuredAt } : {}),
        window: WINDOW,
        autoCompactAt,
        autoCompact: {
          source: point.source,
          defaultAt: setting.defaultAt,
          ...(ownAt === undefined ? {} : { own: ownAt }),
          ...(managedBy === undefined ? { limit: point.limit! } : { managedBy }),
          ...(point.clamped && managedBy === undefined ? { clamped: true as const } : {}),
        },
        keepRecentTokens: PI_COMPACTION_DEFAULTS.keepRecentTokens,
        ...(state.lastCompactedAt ? { lastCompactedAt: state.lastCompactedAt } : {}),
        compaction: state.compacting ? "running" : "idle",
        ...(state.lastCompact ? { lastCompact: state.lastCompact } : {}),
      },
      ...(model ? { model } : {}),
      ...(runtime ? { runtime } : {}),
    };
  }

  savePrompt(agentId: string, body: AgentPromptBody): AgentSettingsView {
    const view = this.view(agentId);
    if (view.readOnly) throw new Error(view.readOnly);
    const check = checkAgentPromptDraft(view, body.mode, body.content);
    if (!check.ok) throw new Error(`没存：\n${check.problem}`);
    const content = normalizePromptSource(body.content);
    const state = this.state(agentId);
    if (body.mode === "append" && content.trim() === "") delete state.own;
    else state.own = { mode: body.mode, content };
    return this.view(agentId);
  }

  resetPrompt(agentId: string): AgentSettingsView {
    delete this.state(agentId).own;
    return this.view(agentId);
  }

  /**
   * 清空：记个时间，用量清掉；秘书、任务的负责人的清空就是彻底删除（479），假连接在会话里记分隔线、推 messages_purged，
   * 页面上只剩那一行，素材条数归零（项目负责人的重置负责人照旧只记时间）
   */
  clear(agentId: string): AgentSettingsView {
    const view = this.view(agentId);
    if (view.readOnly) throw new Error(view.readOnly);
    const state = this.state(agentId);
    state.clearedAt = nowIso();
    if (view.kind !== "project") {
      state.materials = 0;
      this.clearConversation?.(agentId === "secretary" ? CHANNELS.secretary : maintainerChannel(agentId));
    }
    delete state.usedTokens;
    delete state.measuredAt;
    delete state.lastCompactedAt;
    return this.view(agentId);
  }

  compact(agentId: string): AgentSettingsView {
    const view = this.view(agentId);
    if (view.readOnly) throw new Error(view.readOnly);
    const state = this.state(agentId);
    state.compacting = true;
    setTimeout(() => {
      state.compacting = false;
      const now = nowIso();
      if ((state.usedTokens ?? 0) <= PI_COMPACTION_DEFAULTS.keepRecentTokens) {
        state.lastCompact = { outcome: "nothing", at: now };
        return;
      }
      state.lastCompact = { outcome: "done", at: now };
      state.lastCompactedAt = now;
      delete state.usedTokens;
      delete state.measuredAt;
    }, 1500);
    return this.view(agentId);
  }

  private state(agentId: string): FakeAgent {
    let state = this.agents.get(agentId);
    if (!state) {
      state = { compacting: false, ...structuredClone(SEEDS[agentId] ?? {}) };
      this.agents.set(agentId, state);
    }
    return state;
  }

  /** 这个 agent 是谁：秘书、某个项目的负责人、某个任务的负责人（原型里的任务都用"长程任务的负责人"那份模板） */
  private who(agentId: string): { kind: AgentSettingsKind; label: string; template: string; values: Record<string, string>; readOnly?: string; context?: string; taskId?: string; title?: string } {
    if (agentId === "secretary") return { kind: "secretary", label: ASSISTANT_NAME_MARK, template: "secretary", values: {} };
    const project = FAKE_PROJECTS.find((p) => p.maintainerId === agentId);
    if (project) {
      return {
        kind: "project",
        label: `项目「${project.name}」的负责人`,
        template: "project-maintainer",
        values: { 项目名: project.name },
        ...(project.state === "archived" ? { readOnly: "项目已归档，这里只能看：取消归档后才能改提示词、重置或压缩" } : {}),
        context: projectContext(project.name, project.goal),
      };
    }
    // 接管来的普通任务（做完了也能接着说，不是只读）；交给了官方 App 的普通任务
    for (const task of [FAKE_TAKEOVER_TASK, FAKE_REMOTE_TASK]) {
      if (agentId !== task.maintainerId) continue;
      const { id, title } = task;
      return { kind: "task", taskId: id, title, label: `${TASK_KIND_LABEL.plain} ${id}「${title}」的负责人`, template: "task-maintainer", values: {} };
    }
    const channel = maintainerChannel(agentId);
    const taskId = Object.entries(FAKE_TASK_DETAILS).find(([, d]) => d.maintainer === channel)?.[0];
    const task = FAKE_BOARD.find((e) => e.kind === "task" && e.id === taskId);
    const title = task?.kind === "task" ? task.title : channel.slice(MAINTAINER_CHANNEL_PREFIX.length);
    const ended = task?.kind === "task" && (task.status === "done" || task.status === "cancelled" || task.status === "failed");
    return {
      kind: "task",
      ...(taskId ? { taskId } : {}),
      title,
      label: `${TASK_KIND_LABEL[task?.kind === "task" ? (task.taskKind ?? "long_running") : "long_running"]} ${taskId ?? agentId}「${title}」的负责人`,
      template: "task-maintainer",
      values: {},
      ...(ended ? { readOnly: "任务已经结束，这里只能看：不能改提示词、清空或压缩" } : {}),
    };
  }
}

/** 原型里填值：名字用默认的名字，项目名照项目，条件都不成立，工具名、标记写它自己的名字；写错的原样显示 */
function renderFake(template: SystemPromptDetail, source: string, values: Record<string, string>, prompts: FakeSystemPrompts): string {
  const spec = systemPromptSpec(template);
  const parsed = parsePromptTemplate(normalizePromptSource(source), spec);
  if (!parsed.ok) return source;
  const filled: Record<string, string | boolean> = { 名字: defaultAssistantName(), ...values };
  for (const p of template.placeholders) if (!(p.name in filled) && p.kind !== "partial") filled[p.name] = p.kind === "flag" ? false : p.name;
  const partial = (id: string): readonly PromptNode[] => {
    const detail = prompts.detail(id);
    const nodes = parsePromptTemplate(detail.content, systemPromptSpec(detail));
    return nodes.ok ? nodes.nodes : [];
  };
  try {
    return renderPromptTemplate(parsed.nodes, filled, partial, template.id);
  } catch {
    return source;
  }
}

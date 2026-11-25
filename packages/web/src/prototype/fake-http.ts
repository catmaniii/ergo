// 原型用的假 HTTP（演示页，没有守护进程）：上传只在浏览器里假装走一遍进度，
// 选的图片用本地的 object URL 显示；没有更早的历史。假历史里的图片、文件没有真媒体，界面画占位图。
// 改工作日历交给假连接（它在工作日历频道上推事件，和守护进程一样）。消耗页的汇总由假账本算（fake-data.ts 的 fakeUsageSummary）。
// 改个人助理的名字也交给假连接（它在名字频道上推事件）。
// 参考音色只记在内存里，导入的录音用本地的 object URL 试听。日历也交给假连接（它按自己的工作日历算）。
// 两个语音模型的状态是固定的一份：都已就绪。工具调用的完整内容（详情页）按假会话里的摘要编一份。
// 设置里工具调用的完整内容占了多大是编的一份，"现在就清理"把可清的清掉（只在内存里）。
// 设置里的系统提示是编的几份（fake-system-prompts.ts），改的只记在内存里。
// 输入框里打 / 弹出的候选：二狗自己的命令加一份编的 skill（FAKE_SLASH_SKILLS），任务详情里的会话不列命令；
// 记忆管理员的会话列 /interview、/consolidate；用 Claude Code 的负责人另列工具包里的 skill（/ergo:…）；说明、参数提示是守护进程换好的样子；
// 用 Claude Code 的负责人列 Claude Code 报的命令（fake-runtimes.ts）。
// 设置里的"模型"是编的一份（DeepSeek 两个模型、key 已配置），改了只记在内存里，连通测试回一个编的延迟。
// 每个 agent 的 ⚙是编的（fake-agent-settings.ts）：通用模板取上面那几份系统提示，单独的提示词、清空、压缩只记在内存里。
// 附件卡片和报告页：假会话里的附件见 fake-media.ts，下载给一段说明文字；报告页照真接口的规矩回内容（超过 1 MB 的截断）
// 或错误；原型里刚上传的文本文件也能预览（读选的那个文件）。
// 设置里的删除素材（能看每条的内容；在记忆 · 素材，能按时间段、种类、会话、关键词筛）：假素材照假会话编
// （fake-materials.ts），删了只在这一页的内存里。
import type { DaemonHttp, MapPreviewImage, NewAgentRole } from "../app/daemon-http.ts";
import type { BackgroundAgentList, BackgroundAgentTranscript } from "../state/index.ts";
import { fakeBackgroundAgents, fakeBackgroundTranscript } from "./fake-background-agents.ts";
import { fakeFormat, fakeText } from "./fake-content.ts";
import { FakePersonalFiles } from "./fake-personal-files.ts";
import type { UploadProgress } from "../app/uploader.ts";
import { wavOf } from "../app/voice-wav.ts";
import type {
  ManagedServiceAction,
  ManagedServiceActionResult,
  ManagedServiceLogsView,
  ManagedServicesView,
  ProjectStandardView,
  DebugRecognizeResult,
  DebugSpeakResult,
  AgentAutoCompactBody,
  AgentModelBody,
  AgentRuntimeBody,
  AgentRolesView,
  AgentRoleUpdateBody,
  AgentPromptBody,
  AgentSettingsView,
  AssistantNameResult,
  UserNameResult,
  UserNameView,
  AddPersonBody,
  PersonalFileChangeBody,
  PersonalFileDeleteBody,
  PersonalFileDeleteResult,
  PersonalFileLearnedView,
  PersonalFilesView,
  PersonalFileView,
  LanguageResult,
  PluginAction,
  PluginActionResult,
  PluginsView,
  RuntimesView,
  RuntimeSessionsView,
  TakeoverAction,
  TakeOverBody,
  TakeOverResult,
  WorkFolderCheckResult,
  DataSourceActionBody,
  DataSourceActionResult,
  DataSourcesView,
  ImportFolderActionBody,
  ImportFolderActionResult,
  DataSourceLiveBody,
  DataSourceLiveResult,
  DataSourcePushBody,
  DataSourcePushResult,
  DataSourceStoredBody,
  DataSourceStoredPage,
  ComponentAction,
  ComponentImportResult,
  ComponentsView,
  LocaleDictionaryView,
  LocaleListView,
  CalendarMonthView,
  MapBasemapEventBody,
  MapBasemapEventReply,
  MapCardPayload,
  MapPreviewQuery,
  MapConfigView,
  MapDayView,
  MapDrawing,
  MapFindResult,
  MapLatestView,
  DeleteMaterialsResult,
  FileTextResult,
  FramePreview,
  HistoryPage,
  ImportSkillBody,
  GithubSkillInstallBody,
  GithubSkillPreview,
  MediaTextResult,
  ImportSkillResult,
  SecretarySkillsView,
  SlashCommandList,
  MaterialDetailView,
  MaterialListFilter,
  MaterialListPage,
  MaterialScope,
  MaterialScopeSummary,
  SaveWebPageBody,
  SaveWebPageResult,
  MemoryDeleteMode,
  ModelSettings,
  ModelApiKeyStatus,
  ModelCustomModel,
  ModelCustomModelsResult,
  ModelOptionView,
  ModelProviderView,
  ModelTestBody,
  ModelSettingsBody,
  ModelSettingsView,
  ModelKeyView,
  ModelKeyWriteResult,
  WebSettings,
  WebSettingsBody,
  WebSettingsView,
  ModelTestResult,
  ReferenceVoice,
  ReferenceVoiceList,
  MessageEnvelope,
  MessagePart,
  SystemPromptDetail,
  SystemPromptList,
  TaskStageView,
  ToolCallCleanupResult,
  ToolCallDetail,
  ToolCallStorageView,
  BackupConfigBody,
  BackupFolderCheck,
  BackupOpenResult,
  BackupPlace,
  BackupSnapshotsView,
  BackupStatusView,
  ToolkitCatalog,
  UploadedMedia,
  UsageSummary,
  ProviderBalanceView,
  VoiceModelsView,
  WebVersionView,
  AppUpdateView,
  WorkdayChange,
  WorkdayChangeResult,
  LocalFoldersView,
  LocalFoldersChangeBody,
  FolderBrowseView,
  FolderEntry,
  FolderGrantAddBody,
  FolderGrantsClearBody,
  FolderGrantsView,
  FolderGrantUsesView,
  FolderGrantView,
  PageVoiceResult,
  ConversationId,
  RollbackPreview,
  BranchView,
  RollbackTarget,
  MemoryClaimDetailView,
  MemoryClaimListPage,
  MemoryClaimQuery,
  MemoryQuestionsView,
  MemoryStrategiesView,
  MemorySettingsBody,
  AutostartView,
  SafetySettingsBody,
  SafetySettingsView,
  NotifySettingsBody,
  NotifySettingsView,
  LocalPairingBody,
  LocalPairingResult,
  LocalPairingView,
  MemorySettingsView,
  InterviewStartResult,
  InterviewStatusView,
  MemorySummaryView,
  DoctorDeepView,
  DoctorView,
  DoctorWatchKey,
  DoctorWatchView,
} from "../state/index.ts";
import { AUTO_COMPACT_DEFAULT, AUTO_COMPACT_MAX, AUTO_COMPACT_MIN, autoCompactDefaultOf, autoCompactProblem, copyWebSettings, nowIso, CUSTOM_PROVIDER_ID, DEFAULT_MEMORY_SETTINGS, MEMORY_CURATOR_CONVERSATION, DEFAULT_SECRETARY_SKILLS, DEFAULT_WEB_SETTINGS, effectiveModelChoice, effectiveWebQueue, framePreviewOf, IMPORT_NAME_PATTERN, MEDIA_FRAME_MAX_BYTES, MEDIA_TEXT_MAX_BYTES, mediaPreviewOf, MODEL_AGENTS, modelKeyOf, pdfPreviewOf, REFERENCE_VOICE_MAX_MS, REFERENCE_VOICE_TRIM_TARGET_MS, reopenScope, t, textPreviewOf, webSettingsProblem } from "../state/index.ts";
import { demoParam, FAKE_NOTIFY_SETTINGS_START, FAKE_SAFETY_START, fakeServerWebVersion } from "./fake-connection.ts";
import { fakeMemoryClaim, fakeMemoryClaims, fakeMemoryQuestions, fakeMemoryStrategies, fakeMemorySummary } from "./fake-memory-graph.ts";
import { FakeDataSources } from "./fake-data-sources.ts";
import { FakeDoctorDeep, fakeDoctorView, FakeDoctorWatch } from "./fake-doctor.ts";
import { FakeBalance } from "./fake-balance.ts";
import { FakeManagedServices } from "./fake-managed-services.ts";
import { fakeAutostart, FakeComponents } from "./fake-components.ts";
import { FAKE_CARDS, FAKE_HISTORY, FAKE_TAKEOVER_TASK } from "./fake-conversations.ts";
import { FAKE_CURATOR_COMMANDS, FAKE_GRANT_USES, FAKE_PROJECTS, FAKE_SESSIONS, FAKE_SLASH_COMMANDS, FAKE_SLASH_SKILLS, FAKE_STAGE_EFFECTS, FAKE_TOOLKIT_CATALOG, fakeUsageSummary, taskDetailOf } from "./fake-data.ts";
import { longTaskStageView } from "./fake-long-tasks.ts";
import { FakeAgentSettings } from "./fake-agent-settings.ts";
import { FAKE_CLAUDE_CODE, FAKE_CLAUDE_COMMANDS, FAKE_CLAUDE_MAINTAINERS, FAKE_CLAUDE_SKILLS, FAKE_CODEX, fakeCodexSessions, fakeRuntimes, setFakeDefaultFolder } from "./fake-runtimes.ts";
import { fakeTakeoverSessions } from "./fake-takeover.ts";
import { fakeAppFileText } from "./fake-app-files.ts";
import { fakeMedia, fakeSoundUrl, fakeVideoUrl } from "./fake-media.ts";
import { FAKE_MATERIAL_IMAGES, fakeMaterialConversations, fakeMaterialDetail, fakeMaterialsIn, fakeSaveWebPage } from "./fake-materials.ts";
import { demoDrawnMapCard, demoMapDrawing, demoMapFind, demoMapProviders, demoStaticMap } from "./fake-map.ts";
import { demoMapDay, demoMapLatest } from "./fake-footprints.ts";
import { fakeServiceThumbnail } from "./fake-operations.ts";
import { fakeProjectStandard } from "./fake-standard.ts";
import { FakeSystemPrompts } from "./fake-system-prompts.ts";
import { fakeGithubPreview } from "./fake-github-skills.ts";

const DISPLAYABLE = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/**
 * 原型里刚上传的文本附件照守护进程的规矩解：先按 UTF-8，不合法再按 GB18030；只读了开头的（truncated）末尾可能是半个字，
 * 最多去掉三个字节再试。含 NUL、两种都不合法的是 undefined
 */
function decodeHead(bytes: Uint8Array, truncated: boolean): { text: string; encoding?: "gb18030" } | undefined {
  for (const encoding of ["utf-8", "gb18030"] as const) {
    for (let drop = 0; drop <= (truncated ? 3 : 0); drop++) {
      try {
        const text = new TextDecoder(encoding, { fatal: true }).decode(bytes.subarray(0, bytes.length - drop));
        if (text.includes("\u0000")) return undefined;
        return encoding === "gb18030" ? { text, encoding } : { text };
      } catch {
        // 去掉一个字节再试，或者换下一种编码
      }
    }
  }
  return undefined;
}

/** 原型里自定义（OpenAI 兼容）服务商"拉取列表"拉到的几个模型：编的 id，和谁家的都不对应（演示页不联网） */
const FAKE_CUSTOM_MODELS: readonly ModelCustomModel[] = [
  { id: "fake-chat-pro", name: "Fake Chat Pro", ownedBy: "fake" },
  { id: "fake-chat-mini", name: "Fake Chat Mini", ownedBy: "fake" },
  { id: "fake-reasoner", ownedBy: "fake" },
];

/** 原型里的服务商登记表（和守护进程的登记表一样两项：DeepSeek，和自定义的 OpenAI 兼容服务商）：名字照守护进程换好的样子 */
function fakeModelProviders(): ModelProviderView[] {
  return [
    { id: "deepseek", label: "DeepSeek" },
    { id: CUSTOM_PROVIDER_ID, label: t("ui.modelProvider.customLabel") },
  ];
}

/** 原型里两个服务商的 key 都配着：按服务商说它从哪个环境变量、哪个文件来（值都是编的） */
function fakeApiKey(provider: string): ModelApiKeyStatus {
  return provider === CUSTOM_PROVIDER_ID
    ? { configured: true, envVar: "CUSTOM_MODEL_API_KEY", secretFile: "secrets/custom-model-api-key.txt", lsm: true }
    : { configured: true, envVar: "DEEPSEEK_API_KEY", secretFile: "secrets/deepseek-api-key.txt", lsm: true };
}

/** 同步的假实现包成 Promise：抛的错变成被拒（和真接口回错误一样） */
function attempt<T>(fn: () => T): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (err) {
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

/** 假连接里改工作日历、按月看日历的那一半 */
export interface FakeWorkdayCalendar {
  changeWorkday(change: WorkdayChange): WorkdayChangeResult;
  calendarMonth(month: string): CalendarMonthView;
}

/** 原型的会话回退：回退前的确认由假连接按假会话编（fake-branches.ts） */
export interface FakeRollbacks {
  rollbackPreview(conversation: ConversationId, before: RollbackTarget): RollbackPreview;
  /** 一条分支的样子 */
  branchView(conversation: ConversationId, branchId: string, against?: string): BranchView;
}

/** 假连接里改个人助理的名字的那一半 */
export interface FakeAssistantName {
  setAssistantName(name: string): AssistantNameResult;
}

/** 假连接里"我的名字"那一半：用户自己的名字，null / 空串是清除 */
export interface FakeUserName {
  userNameView(): UserNameView;
  setUserName(name: string | null): UserNameResult;
}

/** 假连接里语言的那一半：原型里只有打包进去的几种语言，换了在语言频道上推事件 */
export interface FakeLanguage {
  localeList(): LocaleListView;
  localeView(): LocaleDictionaryView;
  setLanguage(language: string): LanguageResult;
}

/** 假连接里插件的那一半：清单、停用 / 启用 / 移除，变了在插件频道上推新的状况 */
/** 改了两个开关交给假连接，它和守护进程一样推给网页 */
export interface FakeSafetyPush {
  pushSafety(view: SafetySettingsView): void;
}

/** 改了"通知里不显示内容"交给假连接，它和守护进程一样在活动状态频道上推给网页（478） */
export interface FakeNotifyPush {
  pushNotifySettings(view: NotifySettingsView): void;
}

/** 假连接里清空一个会话的那一半（479：会话里记分隔线、推 messages_purged） */
export interface FakeConversationClear {
  clearConversation(conversation: ConversationId): void;
}

export interface FakePluginSettings {
  pluginList(): PluginsView;
  pluginAction(name: string, action: PluginAction, purgeData: boolean): PluginActionResult;
}

/** 原型里授权的文件夹：同一个文件夹（不分大小写） */
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 原型里选文件夹的框：常用位置、各个盘和一棵假的文件夹树 */
const FAKE_FOLDER_PLACES: FolderEntry[] = [
  { name: "图片", path: "C:\\Users\\me\\Pictures" },
  { name: "下载", path: "C:\\Users\\me\\Downloads" },
  { name: "桌面", path: "C:\\Users\\me\\Desktop" },
  { name: "文档", path: "C:\\Users\\me\\Documents" },
  { name: "用户目录", path: "C:\\Users\\me" },
];
const FAKE_FOLDER_DRIVES: FolderEntry[] = [
  { name: "C:", path: "C:\\" },
  { name: "D:", path: "D:\\" },
];
const FAKE_FOLDER_TREE: ReadonlyArray<{ path: string; parent?: string; children: readonly string[] }> = [
  { path: "C:\\", children: ["Program Files", "Users", "Windows"] },
  { path: "C:\\Users", parent: "C:\\", children: ["me", "Public"] },
  { path: "C:\\Users\\me", parent: "C:\\Users", children: ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Videos"] },
  { path: "C:\\Users\\me\\Pictures", parent: "C:\\Users\\me", children: ["2025 春节", "2026-10 杭州", "截图"] },
  { path: "C:\\Users\\me\\Downloads", parent: "C:\\Users\\me", children: [] },
  { path: "C:\\Users\\me\\Desktop", parent: "C:\\Users\\me", children: ["待整理"] },
  { path: "C:\\Users\\me\\Documents", parent: "C:\\Users\\me", children: ["发票", "合同"] },
  { path: "D:\\", children: ["照片", "文档", "笔记", "备份"] },
  { path: "D:\\照片", parent: "D:\\", children: ["2024", "2025", "2026"] },
  { path: "D:\\笔记", parent: "D:\\", children: ["2025", "2026"] },
];

/** 查到的那一份的预览图要看全的点（点和线上的点）；别家查的只画在自己地图上（own） */
async function previewOfDrawing(id: string): Promise<{ own?: string; bounds: { lat: number; lon: number }[] }> {
  const d = await demoMapDrawing(id);
  return { ...(d.source === "osm" ? {} : { own: d.source }), bounds: [...d.marks, ...d.lines.flatMap((l) => l.points)].map((p) => ({ lat: p.lat, lon: p.lon })) };
}

export class FakeDaemonHttp implements DaemonHttp {
  private seq = 0;
  private readonly urls = new Map<string, string>();
  /** 原型里刚上传的文件（文本类的报告页读它） */
  private readonly uploads = new Map<string, File>();
  private readonly workdayCalendar: FakeWorkdayCalendar | undefined;
  private readonly rollbacks: FakeRollbacks | undefined;
  private readonly assistantName: FakeAssistantName | undefined;
  private readonly userNames: FakeUserName | undefined;
  private readonly language: FakeLanguage | undefined;
  private readonly pluginSettings: FakePluginSettings | undefined;
  private readonly safetyPush: FakeSafetyPush | undefined;
  private readonly notifyPush: FakeNotifyPush | undefined;
  private readonly conversationClear: FakeConversationClear | undefined;
  /** 原型"启动"的时间（语音模型的状态用） */
  private readonly startedAt = new Date().toISOString();
  /** 记忆的设置 */
  private memorySettingsValue: MemorySettingsView = { ...DEFAULT_MEMORY_SETTINGS };
  /** 原型里开着的访谈（点了记忆管理员对话里的"开始访谈"才有） */
  private fakeInterview: string | undefined;
  /**
   * 原型的录音（参考音色，只在内存里）：编的三段，和体检里"有 3 段录音，默认角色用的是「示例音色」那段"、会话里那两段语音对得上——
   * 示例音色是全局选中的那段（默认角色"二狗"的录音），小张的声音是角色"小张"自己的（fake-agent-settings.ts）；
   * 还有一段以前导入、现在没有角色在用的，是从长录音里自动截出来的（472，方便截图看"从 2 分 10 秒的录音里截了开头 14.6 秒"）。
   * 原型里没有录音本身，试听没声；设置里新传的录音用本地的 object URL 试听
   */
  private voices: ReferenceVoice[] = [
    { id: "v-sample", name: "示例音色", referenceText: "你好，我是你的个人助理，有什么事尽管交给我。", durationMs: 6400, sha256: "", importedAt: "2026-10-20T10:12:00+08:00" },
    { id: "v-sample-2", name: "小张的声音", referenceText: "记账本这周的报表做好了，我给你念一下重点。", durationMs: 8200, sha256: "", importedAt: "2026-11-02T21:30:00+08:00" },
    {
      id: "v-proto-trimmed",
      name: "示例音色（长录音）",
      referenceText: "大家好，今天跟大家聊聊周末去爬山的事。天气特别好，山顶的风也不大，我们在上面待了快一个小时。",
      durationMs: 14_600,
      sha256: "",
      importedAt: "2026-11-08T21:30:00+08:00",
      trimmedFromMs: 130_000,
    },
  ];
  private currentVoice: string | undefined = "v-sample";
  /** 原型的工具调用完整内容：编的一份，"现在就清理"后可清的清掉 */
  private storage: ToolCallStorageView = {
    bytes: 327_155_712,
    calls: 1234,
    cleared: 56,
    retentionDays: 90,
    maxBytes: 2 * 1024 ** 3,
    due: { calls: 3, bytes: 4_404_019, inUse: 1 },
  };
  /** 原型的备份：编的一份，点了"立即备份"一秒半之后做完、记成最近一次 */
  private backup: BackupStatusView = fakeBackupStatus();
  private backupDoneAt: number | undefined;
  private backupVerifyDoneAt: number | undefined;
  /** 原型的系统提示 */
  private readonly prompts = new FakeSystemPrompts();
  /** 原型的个人档案：编的一份，本人的姓名就是原型里的"我的名字" */
  private readonly personalFilesFake = new FakePersonalFiles(
    () => this.userNames?.userNameView().name,
    (name) => void this.userNames?.setUserName(name),
  );
  /** 原型里每个 agent 的 ⚙（角色表也在这里：默认角色的录音是这里全局选中的那段，给角色传录音导入到这里；语音插件停用了没有录音） */
  private readonly agentPanels = new FakeAgentSettings(this.prompts, () => this.models, {
    list: () => this.voiceList(),
    select: (voiceId) => void (this.currentVoice = voiceId),
    on: () => this.pluginOn("voice"),
    import: (name, audio) => this.importReferenceVoice({ name, audio }),
    remove: (voiceId) => void this.removeReferenceVoice(voiceId),
    // 清空就是彻底删除（479）：假连接在会话里记分隔线、推 messages_purged
  }, (conversation) => this.conversationClear?.clearConversation(conversation));

  /** fake：原型的假连接（它在工作日历频道、名字频道上推事件，和守护进程一样） */
  constructor(fake?: FakeWorkdayCalendar & FakeAssistantName & FakeUserName & FakeRollbacks & FakeLanguage & FakePluginSettings & FakeSafetyPush & FakeNotifyPush & FakeConversationClear) {
    this.workdayCalendar = fake;
    this.rollbacks = fake;
    this.assistantName = fake;
    this.userNames = fake;
    this.language = fake;
    this.pluginSettings = fake;
    this.safetyPush = fake;
    this.notifyPush = fake;
    this.conversationClear = fake;
  }

  upload(file: File, options: { onProgress(progress: UploadProgress): void; signal: AbortSignal }): Promise<UploadedMedia> {
    const total = file.size;
    const mediaId = `fake-upload-${++this.seq}`;
    return new Promise((resolve, reject) => {
      let step = 0;
      const tick = () => {
        if (options.signal.aborted) return reject(new DOMException("上传已取消", "AbortError"));
        step += 1;
        const sent = Math.min(total, Math.round((total * step) / 5));
        if (step < 5) {
          options.onProgress({ state: "uploading", sent, total });
          setTimeout(tick, 150);
          return;
        }
        options.onProgress({ state: "done", sent: total, total });
        const image = DISPLAYABLE.has(file.type);
        // 图片在本地显示，录的语音、作为附件发的音频在本地播放（音频也记下文件：报告页要名字、大小）
        if (image || file.type.startsWith("audio/")) this.urls.set(mediaId, URL.createObjectURL(file));
        if (!image) this.uploads.set(mediaId, file);
        resolve({ mediaId, kind: image ? "image" : "file", name: file.name, mime: file.type || "application/octet-stream", size: total });
      };
      options.onProgress({ state: "uploading", sent: 0, total });
      setTimeout(tick, 150);
    });
  }

  history(conversation: string): Promise<HistoryPage> {
    return Promise.resolve({ conversation, messages: [], records: [], hasMore: false });
  }

  mediaUrl(mediaId: string): string | undefined {
    const url = this.urls.get(mediaId) ?? FAKE_MATERIAL_IMAGES.get(mediaId) ?? (fakeMedia(mediaId)?.sound ? fakeSoundUrl() : fakeVideoUrl(mediaId));
    if (url) return url;
    // 假会话里的附件、刚上传的文件：下载给一段说明文字（原型没有原文件）
    const name = fakeMedia(mediaId)?.part.name ?? this.uploads.get(mediaId)?.name;
    return name === undefined ? undefined : `data:text/plain;charset=utf-8,${encodeURIComponent(fakeText(`原型里的假附件「${name}」：真的二狗在这里下载原文件。`))}`;
  }

  /**
   * 照守护进程的内容接口：能预览的给文字（超过上限的截在字符边上；先按 UTF-8，不合法再按 GB18030 解，假附件按它记的编码）；
   * HTML、SVG 只给名字、大小和 frame，超过上限的回太大；音频、视频只给名字、大小和 media；PDF 只给名字、大小和 pdf；
   * 别的回不能预览，没有的回不在了
   */
  async mediaText(mediaId: string): Promise<MediaTextResult> {
    const fake = fakeMedia(mediaId);
    const uploaded = this.uploads.get(mediaId);
    const part = fake?.part ?? (uploaded && { mediaId, name: uploaded.name, mime: uploaded.type || "application/octet-stream", size: uploaded.size });
    if (!part) return { ok: false, code: "not_found", message: `没有这个附件：${mediaId}` };
    const frame = framePreviewOf(part);
    if (frame) {
      if (part.size > MEDIA_FRAME_MAX_BYTES) return { ok: false, code: "too_large", message: `附件「${part.name}」超过预览的上限，只能下载` };
      return { ok: true, view: { mediaId, name: part.name, mime: part.mime, text: "", bytes: part.size, truncated: false, sentAt: "2026-10-07T08:05:00.000+08:00", frame } };
    }
    const media = mediaPreviewOf(part);
    if (media) return { ok: true, view: { mediaId, name: part.name, mime: part.mime, text: "", bytes: part.size, truncated: false, sentAt: fake?.sentAt ?? "2026-10-07T21:30:00.000+08:00", media } };
    if (pdfPreviewOf(part)) return { ok: true, view: { mediaId, name: part.name, mime: part.mime, text: "", bytes: part.size, truncated: false, sentAt: fake?.sentAt ?? "2026-10-07T21:30:00.000+08:00", pdf: true } };
    if (!textPreviewOf(part)) return { ok: false, code: "unsupported_type", message: `附件「${part.name}」是 ${part.mime}，不能预览，只能下载` };
    const sentAt = fake?.sentAt ?? "2026-10-07T21:30:00.000+08:00";
    if (fake?.text !== undefined) {
      const bytes = new TextEncoder().encode(fake.text);
      const truncated = bytes.length > MEDIA_TEXT_MAX_BYTES;
      // 截断处半个字解出来是替换符，去掉
      const text = new TextDecoder().decode(truncated ? bytes.subarray(0, MEDIA_TEXT_MAX_BYTES) : bytes).replace(/\uFFFD+$/, "");
      return { ok: true, view: { mediaId, name: part.name, mime: part.mime, text, bytes: fake.encoding ? part.size : bytes.length, truncated, sentAt, ...(fake.encoding ? { encoding: fake.encoding } : {}) } };
    }
    if (!uploaded) return { ok: false, code: "not_found", message: `原型里没有附件「${part.name}」的内容` };
    const truncated = uploaded.size > MEDIA_TEXT_MAX_BYTES;
    const decoded = decodeHead(new Uint8Array(await uploaded.slice(0, MEDIA_TEXT_MAX_BYTES).arrayBuffer()), truncated);
    if (!decoded) return { ok: false, code: "undecodable", message: `附件「${part.name}」不是 UTF-8 或 GBK 编码的文本，预览不了` };
    return { ok: true, view: { mediaId, name: part.name, mime: part.mime, text: decoded.text, bytes: uploaded.size, truncated, sentAt, ...(decoded.encoding ? { encoding: decoded.encoding } : {}) } };
  }

  /**
   * 原型：音频、视频在报告页、聊天里的播放器放的地址——刚上传的用本地的 blob: 地址，假录音是合成的提示音，带内容的两段假视频
   * 是它们自己的字节；周会录像没有内容（聊天里照旧是卡片）
   */
  mediaPlayUrl(mediaId: string): string | undefined {
    const url = this.urls.get(mediaId);
    if (url) return url;
    const uploaded = this.uploads.get(mediaId);
    if (uploaded) {
      // 记下来：报告页每次重画都拿同一个地址，播放器不会重新加载
      const made = URL.createObjectURL(uploaded);
      this.urls.set(mediaId, made);
      return made;
    }
    return fakeMedia(mediaId)?.sound ? fakeSoundUrl() : fakeVideoUrl(mediaId);
  }

  /** 原型：PDF 的字节——刚上传的读本地文件，假附件现场生成（按界面语言写字），别的假附件没有内容 */
  async mediaBytes(mediaId: string): Promise<ArrayBuffer | undefined> {
    const uploaded = this.uploads.get(mediaId);
    if (uploaded) return uploaded.arrayBuffer();
    return fakeMedia(mediaId)?.pdf?.().buffer;
  }

  /**
   * 原型：HTML、SVG 在框里看的地址——假附件的内容做成 data: 地址，刚上传的用本地的 blob: 地址；报告页照样放进带
   * sandbox 的 iframe（data:、blob: 的页面在沙箱里同样是陌生来源）。没有内容的假附件为 undefined
   */
  /** 原型：内置浏览器里渲染文件用几份编的样例（fake-app-files.ts） */
  appFileText(url: string): Promise<FileTextResult> {
    return Promise.resolve(fakeAppFileText(url));
  }

  mediaFrameUrl(mediaId: string, frame: FramePreview): string | undefined {
    const text = fakeMedia(mediaId)?.text;
    if (text !== undefined) return `data:${frame === "html" ? "text/html" : "image/svg+xml"};charset=utf-8,${encodeURIComponent(fakeText(text))}`;
    const uploaded = this.uploads.get(mediaId);
    return uploaded ? URL.createObjectURL(uploaded) : undefined;
  }

  /** 原型：这一页里删掉的、标过不参与推断的假素材（只在内存里） */
  private readonly deletedMaterials = new Set<string>();
  private readonly noInferMaterials = new Set<string>();

  /** 原型：按假素材（照假会话编的）数；假会话里没有素材的会话也列出来（0 条） */
  materialScope(scope?: MaterialScope): Promise<MaterialScopeSummary> {
    const counted = fakeMaterialConversations(this.deletedMaterials);
    const conversations = [...counted, ...FAKE_SESSIONS.filter((s) => !counted.some((c) => c.conversation === s.id)).map((s) => ({ conversation: s.id, count: 0 }))];
    return Promise.resolve({ count: fakeMaterialsIn(scope, this.deletedMaterials).length, conversations });
  }

  /** 原型：忘掉、彻底删除从这一页的列表里拿掉，别推断打上标记 */
  deleteMaterials(scope: MaterialScope, mode: MemoryDeleteMode): Promise<DeleteMaterialsResult> {
    const found = fakeMaterialsIn(scope, this.deletedMaterials);
    for (const m of found) (mode === "no_infer" ? this.noInferMaterials : this.deletedMaterials).add(m.id);
    return Promise.resolve({ count: found.length });
  }

  /** 原型：假素材的一页（按时间段、种类、会话、关键词筛） */
  materialList(scope: MaterialScope | undefined, page: { offset: number; limit: number }, filter?: MaterialListFilter): Promise<MaterialListPage> {
    const found = fakeMaterialsIn(scope, this.deletedMaterials, filter).map((m) => (this.noInferMaterials.has(m.id) ? { ...m, marks: { ...m.marks, noInfer: true as const } } : m));
    return Promise.resolve({ total: found.length, items: found.slice(page.offset, page.offset + page.limit) });
  }

  /** 原型：一条假素材的详情 */
  material(materialId: string): Promise<MaterialDetailView | undefined> {
    return Promise.resolve(fakeMaterialDetail(materialId, this.deletedMaterials, this.noInferMaterials));
  }

  /** 原型："浏览"里存一页进素材：加进这一页的假素材，记忆 · 素材里看得到 */
  saveWebPage(body: SaveWebPageBody): Promise<SaveWebPageResult> {
    return Promise.resolve(fakeSaveWebPage(body, new Date().toISOString()));
  }

  // 原文型：记忆的推理库只读看——照 weekend 那组编的假结论、证据、问题箱；
  // ?demo-memory-empty 看空数据、?demo-memory-off 看库还没建的样子
  memorySummary(): Promise<MemorySummaryView> {
    return Promise.resolve(fakeMemorySummary());
  }

  memoryClaims(query: MemoryClaimQuery = {}): Promise<MemoryClaimListPage> {
    return Promise.resolve(fakeMemoryClaims(query));
  }

  memoryClaim(claimId: string): Promise<MemoryClaimDetailView | undefined> {
    return Promise.resolve(fakeMemoryClaim(claimId));
  }

  memoryQuestions(query: { limit?: number } = {}): Promise<MemoryQuestionsView> {
    return Promise.resolve(fakeMemoryQuestions(query));
  }

  memoryStrategies(): Promise<MemoryStrategiesView> {
    return Promise.resolve(fakeMemoryStrategies());
  }

  /** 安全和预算的两个开关：原型里只记在内存里，开头都关着（新装的样子） */
  private safetyValue: SafetySettingsView = FAKE_SAFETY_START;

  safetySettings(): Promise<SafetySettingsView> {
    return Promise.resolve({ ...this.safetyValue });
  }

  saveSafetySettings(body: SafetySettingsBody): Promise<SafetySettingsView> {
    this.safetyValue = { conversationApprovals: body.conversationApprovals ?? this.safetyValue.conversationApprovals, budgetControl: body.budgetControl ?? this.safetyValue.budgetControl };
    this.safetyPush?.pushSafety(this.safetyValue);
    return this.safetySettings();
  }

  /** 通知里不显示内容（478）：原型里只记在内存里，开头关着（默认）；原型没配置这一份的名字，标题用语言文件里的 */
  private notifyValue: NotifySettingsView = FAKE_NOTIFY_SETTINGS_START;

  notifySettings(): Promise<NotifySettingsView> {
    return Promise.resolve({ ...this.notifyValue });
  }

  saveNotifySettings(body: NotifySettingsBody): Promise<NotifySettingsView> {
    this.notifyValue = { ...this.notifyValue, hideContent: body.hideContent };
    this.notifyPush?.pushNotifySettings(this.notifyValue);
    return this.notifySettings();
  }

  /** 本机来的也要配对（469）：原型里只记在内存里，开头关着（默认）；原型不发凭证，打开直接算开了 */
  private localPairingOn = false;

  localPairing(): Promise<LocalPairingView> {
    return Promise.resolve({ on: this.localPairingOn });
  }

  saveLocalPairing(body: LocalPairingBody): Promise<LocalPairingResult> {
    this.localPairingOn = body.on;
    return Promise.resolve({ on: this.localPairingOn });
  }

  /** 记忆的设置：原型里只记在这一页里，刷新回到默认（开着） */
  memorySettings(): Promise<MemorySettingsView> {
    return Promise.resolve({ ...this.memorySettingsValue });
  }

  saveMemorySettings(body: MemorySettingsBody): Promise<MemorySettingsView> {
    // 改哪项给哪项，没给的照旧
    this.memorySettingsValue = {
      wovenQuestions: body.wovenQuestions ?? this.memorySettingsValue.wovenQuestions,
      memoryBrief: body.memoryBrief ?? this.memorySettingsValue.memoryBrief,
      interviewInvites: body.interviewInvites ?? this.memorySettingsValue.interviewInvites,
    };
    return Promise.resolve({ ...this.memorySettingsValue });
  }

  /** 了解你访谈：原型里聊过家里的人，下次聊工作和一天；开一次只记在这一页里 */
  memoryInterview(): Promise<InterviewStatusView> {
    return Promise.resolve({
      ...(this.fakeInterview === undefined ? {} : { active: { id: this.fakeInterview, topic: "work_day", startedAt: new Date().toISOString(), by: "page" } }),
      covered: ["family"],
      next: "work_day",
      cadence: "weekly",
      invites: this.memorySettingsValue.interviewInvites,
    });
  }

  startInterview(): Promise<InterviewStartResult> {
    const already = this.fakeInterview !== undefined;
    this.fakeInterview ??= "iv-demo";
    return Promise.resolve({ interviewId: this.fakeInterview, topic: "work_day", already });
  }

  usage(range: { from: string; to: string }): Promise<UsageSummary> {
    return Promise.resolve(fakeUsageSummary(range));
  }

  /** 消耗页顶上的余额（440）：编的 DeepSeek 余额，?demo-balance= 换样子（fake-balance.ts） */
  private fakeBalance = new FakeBalance();

  balance(): Promise<ProviderBalanceView> {
    return Promise.resolve(this.fakeBalance.view());
  }

  refreshBalance(): Promise<ProviderBalanceView> {
    return this.fakeBalance.refresh();
  }

  /** 原型的 skill 库和 MCP 登记；导入的记在这一页里 */
  private catalog: ToolkitCatalog = FAKE_TOOLKIT_CATALOG;

  toolkitCatalog(): Promise<ToolkitCatalog> {
    return Promise.resolve(this.catalog);
  }

  /** 原型：单个的按文件夹名（或改的名）当 skill 名，不读文件；集合在原型里只记一项、没有成员 */
  importSkill(request: ImportSkillBody): Promise<ImportSkillResult> {
    const named = request.collection?.name ?? request.rename ?? request.path.split(/[\\/]/).filter(Boolean).at(-1)?.toLowerCase() ?? "";
    if (!new RegExp(IMPORT_NAME_PATTERN).test(named)) return Promise.reject(new Error(`名字 ${named} 不合规矩：只能用小写字母、数字和短横线`));
    if (this.catalog.skills.some((s) => s.name === named) || this.catalog.collections.some((c) => c.name === named)) return Promise.reject(new Error(`skill 库里已经有叫 ${named} 的了`));
    if (request.collection) {
      const { name, source, version, description } = request.collection;
      const collection = { name, source, version, description, skills: [] };
      this.catalog = { ...this.catalog, collections: [...this.catalog.collections, collection] };
      return Promise.resolve({ skills: [], collection, report: [], linked: [], excluded: [] });
    }
    const skill = { name: named, description: "刚导入的 skill（原型）", origin: "imported" as const };
    this.catalog = { ...this.catalog, skills: [...this.catalog.skills, skill] };
    return Promise.resolve({ skills: [skill], report: [{ name: named, dir: ".", ok: true }], linked: [], excluded: [] });
  }

  /** 原型：从 GitHub 装（465）的预览，按编号记着（fake-github-skills.ts 给内容）；看要一会儿，装了、放弃了就删 */
  private githubPreviews = new Map<string, GithubSkillPreview>();
  private githubSeq = 0;

  async previewGithubSkill(url: string): Promise<GithubSkillPreview> {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const found = fakeGithubPreview(url);
    if (typeof found === "string") throw new Error(found);
    this.githubSeq += 1;
    const preview: GithubSkillPreview = { ...found, previewId: `demo-${this.githubSeq}`, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() };
    this.githubPreviews.set(preview.previewId, preview);
    return preview;
  }

  /** 原型：照预览进假 skill 库，记来源；和库里重名的照真的规矩被拒，改名再装 */
  installGithubSkill(request: GithubSkillInstallBody): Promise<ImportSkillResult> {
    const preview = this.githubPreviews.get(request.previewId);
    if (!preview) return Promise.reject(new Error("这次看的已经过期清掉了，重新点「看看里面有什么」"));
    const github = {
      url: preview.url,
      repo: preview.repo,
      ...(preview.subdir ? { path: preview.subdir } : {}),
      ...(preview.ref ? { ref: preview.ref } : {}),
      ...(preview.commit ? { commit: preview.commit } : {}),
      installedAt: nowIso(),
    };
    const taken = (name: string) => this.catalog.skills.some((s) => s.name === name) || this.catalog.collections.some((c) => c.name === name);
    if (preview.kind === "single" && preview.single) {
      const name = request.rename ?? preview.single.name;
      if (taken(name)) return Promise.reject(new Error(`skill 库里已经有叫 ${name} 的了`));
      const skill = { name, description: preview.single.description, origin: "imported" as const, github };
      this.catalog = { ...this.catalog, skills: [...this.catalog.skills, skill] };
      this.githubPreviews.delete(preview.previewId);
      return Promise.resolve({ skills: [skill], report: [{ name, dir: ".", ok: true }], linked: [], excluded: preview.dropped.map((d) => d.path) });
    }
    const spec = request.collection;
    if (!spec) return Promise.reject(new Error("这个地址下面是一整套 skill，要给集合名、来源、版本、说明和选中的成员"));
    const members = (preview.members ?? []).filter((m) => spec.members.includes(m.dir) && m.problem === undefined);
    const names = members.map((m) => spec.rename?.[m.name] ?? m.name);
    const clash = [spec.name, ...names].find(taken);
    if (clash !== undefined) return Promise.reject(new Error(`skill 库里已经有叫 ${clash} 的了`));
    const skills = members.map((m, i) => ({ name: names[i]!, description: m.description, origin: "imported" as const, collection: spec.name })).toSorted((a, b) => a.name.localeCompare(b.name));
    const collection = { name: spec.name, source: spec.source, version: spec.version, description: spec.description, skills: skills.map((k) => k.name), github };
    this.catalog = { ...this.catalog, skills: [...this.catalog.skills, ...skills], collections: [...this.catalog.collections, collection] };
    this.githubPreviews.delete(preview.previewId);
    return Promise.resolve({ skills, collection, report: members.map((m, i) => ({ name: names[i]!, dir: m.dir, ok: true })), linked: [], excluded: preview.dropped.map((d) => d.path) });
  }

  discardGithubSkill(previewId: string): Promise<void> {
    this.githubPreviews.delete(previewId);
    return Promise.resolve();
  }

  /** 原型的秘书用的 skill：一开始是默认的 */
  private secretary: SecretarySkillsView = this.withPromptSize({ skills: [...DEFAULT_SECRETARY_SKILLS], isDefault: true });

  /** 原型：秘书的系统提示里 skill 说明多长，按假 skill 库里的名字和说明估 */
  private withPromptSize(list: Pick<SecretarySkillsView, "skills" | "isDefault">): SecretarySkillsView {
    const text = list.skills
      .map((n) => this.catalog.skills.find((s) => s.name === n))
      .map((s) => (s ? `<skill><name>${s.name}</name><description>${s.description}</description><location>D:/假的/skills/${s.name}/SKILL.md</location></skill>` : ""))
      .join("");
    return { ...list, promptChars: [...text].length, promptBytes: new TextEncoder().encode(text).length };
  }

  secretarySkills(): Promise<SecretarySkillsView> {
    return Promise.resolve(this.secretary);
  }

  /**
   * 原型：秘书和项目的会话先列二狗自己的命令，任务详情里的不列；skill 都是同一份编的。
   * 用 Claude Code 的负责人（个人博客项目的）列 Claude Code 报的命令，不列 skill
   */
  slashCommands(conversation: string): Promise<SlashCommandList> {
    // 记忆管理员的会话（含了解你访谈）有 /interview、/consolidate
    if (conversation === MEMORY_CURATOR_CONVERSATION) return Promise.resolve({ commands: FAKE_CURATOR_COMMANDS });
    // 任务自己的负责人 id 是 tm- 开头（ownMaintainerId）
    const commands = conversation.startsWith("maintainer:tm-") ? [] : FAKE_SLASH_COMMANDS;
    if (FAKE_CLAUDE_MAINTAINERS.some((id) => conversation === `maintainer:${id}`)) return Promise.resolve({ commands: [...commands, ...FAKE_CLAUDE_SKILLS, ...FAKE_CLAUDE_COMMANDS] });
    return Promise.resolve({ commands: [...commands, ...FAKE_SLASH_SKILLS] });
  }

  setSecretarySkills(skills: readonly string[]): Promise<SecretarySkillsView> {
    const missing = skills.filter((n) => !DEFAULT_SECRETARY_SKILLS.includes(n) && !this.catalog.skills.some((s) => s.name === n));
    if (missing.length > 0) return Promise.reject(new Error(`skill 库里没有 ${missing.join("、")}（先在 skill 库页导入）`));
    this.secretary = this.withPromptSize({ skills: [...new Set(skills)], isDefault: false });
    return Promise.resolve(this.secretary);
  }

  changeWorkday(change: WorkdayChange): Promise<WorkdayChangeResult> {
    if (!this.workdayCalendar) return Promise.reject(new Error("原型里没有工作日历"));
    try {
      return Promise.resolve(this.workdayCalendar.changeWorkday(change));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  locales(): Promise<LocaleListView> {
    if (!this.language) return Promise.reject(new Error("原型里没有语言设置"));
    return Promise.resolve(this.language.localeList());
  }

  locale(): Promise<LocaleDictionaryView> {
    if (!this.language) return Promise.reject(new Error("原型里没有语言设置"));
    return Promise.resolve(this.language.localeView());
  }

  setLanguage(language: string): Promise<LanguageResult> {
    if (!this.language) return Promise.reject(new Error("原型里没有语言设置"));
    try {
      return Promise.resolve(this.language.setLanguage(language));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  setAssistantName(name: string): Promise<AssistantNameResult> {
    if (!this.assistantName) return Promise.reject(new Error("原型里不能改名字"));
    try {
      return Promise.resolve(this.assistantName.setAssistantName(name));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  userName(): Promise<UserNameView> {
    return Promise.resolve(this.userNames ? this.userNames.userNameView() : {});
  }

  setUserName(name: string | null): Promise<UserNameResult> {
    if (!this.userNames) return Promise.reject(new Error("原型里不能改我的名字"));
    try {
      return Promise.resolve(this.userNames.setUserName(name));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  // 个人档案：只在内存里
  personalFiles(): Promise<PersonalFilesView> {
    return Promise.resolve(this.personalFilesFake.list());
  }

  personalFile(personId: string): Promise<PersonalFileView> {
    return attempt(() => this.personalFilesFake.file(personId));
  }

  addPerson(body: AddPersonBody): Promise<PersonalFileView> {
    return attempt(() => this.personalFilesFake.addPerson(body));
  }

  changePersonalFile(personId: string, body: PersonalFileChangeBody): Promise<PersonalFileView> {
    return attempt(() => this.personalFilesFake.change(personId, body));
  }

  deletePersonalFile(personId: string, body: PersonalFileDeleteBody): Promise<PersonalFileDeleteResult> {
    return attempt(() => this.personalFilesFake.remove(personId, body));
  }

  personalFileLearned(personId: string): Promise<PersonalFileLearnedView> {
    return attempt(() => this.personalFilesFake.learned(personId));
  }

  calendarMonth(month: string): Promise<CalendarMonthView> {
    if (!this.workdayCalendar) return Promise.reject(new Error("原型里没有日历"));
    try {
      return Promise.resolve(this.workdayCalendar.calendarMonth(month));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /**
   * 地图页：原型里当作填好了高德的 Key、谷歌地图的 Key（446；演示页的高德、谷歌都是假的，不连它们，见 prototype/fake-map.ts）；
   * 455 起三家各是一个插件：停用了哪家（?demo-plugins-off=openstreetmap,amap,google-maps）就没有那一家
   */
  mapConfig(): Promise<MapConfigView> {
    return Promise.resolve({ providers: demoMapProviders({ osm: this.pluginOn("openstreetmap"), amap: this.pluginOn("amap"), google: this.googleMapsOn() }) });
  }

  /** 演示页里某个插件开着没有（没停用就当开着；地图服务的几家开着就当填好了 Key） */
  private pluginOn(name: string): boolean {
    const plugin = this.pluginSettings?.pluginList().plugins.find((p) => p.name === name);
    return plugin === undefined || plugin.state === "running";
  }

  /** 演示页里谷歌地图插件开着没有 */
  private googleMapsOn(): boolean {
    return this.pluginOn("google-maps");
  }

  /**
   * 聊天卡片的预览图（451）：真的是守护进程拿 Key 去取那家的静态地图；原型里拿占位瓦片在页面里拼一张（fake-map.ts 的 demoStaticMap），
   * 过 0.3 秒回。453 起和真的一样只有光底图、交回视野（X-Map-View 那一份），点和线页面自己画。查到的一律用查它的那家；
   * 谷歌地图插件停用了、或者地址带 ?demo-map-preview=google-off（扮"Maps Static API 没开"）时谷歌的取不到，回那句原因
   */
  async mapPreview(q: MapPreviewQuery, signal?: AbortSignal): Promise<MapPreviewImage> {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (signal?.aborted) throw new Error("aborted");
    const drawn = await this.previewContent(q);
    const provider = drawn.own ?? q.provider;
    if (provider !== "amap" && provider !== "google") throw new Error(fakeFormat("{}不出静态地图", provider ?? "-"));
    if (provider === "amap" && !this.pluginOn("amap")) throw new Error(fakeFormat("地图「{}」现在没接上", provider));
    if (provider === "google" && (!this.googleMapsOn() || demoParam("demo-map-preview") === "google-off")) throw new Error(fakeText("谷歌的 Maps Static API 没开（或者服务端 Key 的 API 限制里没勾它）：在 Google Cloud 里开、勾上"));
    const image = demoStaticMap(provider, drawn.bounds, q);
    return { url: image.url, view: image.view, release: () => {} };
  }

  /** 预览图要看全的点（和守护进程 static-map.ts 的一样）：卡片（演示的几张）或查到的编号；查到的别家只画在自己地图上（own） */
  private async previewContent(q: MapPreviewQuery): Promise<{ own?: string; bounds: { lat: number; lon: number }[] }> {
    if (q.lookup !== undefined) return previewOfDrawing(q.lookup);
    const card = FAKE_CARDS.find((c) => c.id === q.card && c.type === "map");
    // 原型这次打开以后在地图页上画的（461）也认
    const payload = card ? (card.payload as MapCardPayload) : q.card === undefined ? undefined : demoDrawnMapCard(q.card);
    if (!payload) throw new Error(fakeText("这张地图卡片不在了"));
    const show = payload.show;
    if (show.kind === "lookup") return previewOfDrawing(show.lookup);
    if (show.kind === "day") {
      const day = demoMapDay(show.date);
      return { bounds: [...day.points, ...day.photos, ...day.stays].map((p) => ({ lat: p.lat, lon: p.lon })) };
    }
    return { bounds: (show.kind === "route" ? show.points : show.marks).map((p) => ({ lat: p.lat, lon: p.lon })) };
  }

  /** 地图页报底图的事（446）：原型里只当收到了（不数用量） */
  mapBasemap(body: MapBasemapEventBody): Promise<MapBasemapEventReply> {
    return Promise.resolve({ known: body.provider === "google" });
  }

  /** 我的足迹：编的（昨天一整天、四天前半天、六天前绕西湖走一圈，见 prototype/fake-footprints.ts） */
  mapDay(date: string): Promise<MapDayView> {
    return Promise.resolve(demoMapDay(date));
  }

  /** 地图卡片的那条路线：编的（高德查的、从公司到西湖边，见 prototype/fake-map.ts） */
  mapDrawing(lookup: string): Promise<MapDrawing> {
    return demoMapDrawing(lookup);
  }

  /**
   * "在地图上看"（447）：编的（带汉字的"高德"查到西湖边，不带的查到滨海湾——谷歌地图插件开着时"谷歌"查的，和守护进程"自动"时大陆外
   * 先问谷歌一样，停用了 OpenStreetMap 查的；见 prototype/fake-map.ts），过 0.4 秒回
   */
  async mapFind(text: string): Promise<MapFindResult> {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return demoMapFind(text, this.googleMapsOn());
  }

  /** 手机最近交来的一个位置点：编的（12 分钟前、西湖边，见 prototype/fake-footprints.ts）；手机插件停用了（?demo-plugins-off=phone）没有 */
  mapLatest(): Promise<MapLatestView> {
    const phone = this.pluginSettings?.pluginList().plugins.find((p) => p.name === "phone");
    return Promise.resolve(phone !== undefined && phone.state !== "running" ? {} : demoMapLatest(new Date()));
  }

  referenceVoices(): Promise<ReferenceVoiceList> {
    return Promise.resolve(this.voiceList());
  }

  async importReferenceVoice(input: { name: string; referenceText?: string; audio: Blob }): Promise<ReferenceVoice> {
    const id = `v-proto${++this.seq}`;
    const url = URL.createObjectURL(input.audio);
    // 时长按浏览器读到的算；长的照守护进程的样子"截"一段（原型里不真截，只写截了多少）
    const length = await audioLengthMs(url);
    const trimmed = length > REFERENCE_VOICE_MAX_MS;
    // 原型里没有真的识别进程：没给逐字稿时填一段编的（真跑时由守护进程自动识别）
    const voice: ReferenceVoice = {
      id,
      name: input.name.trim(),
      referenceText: input.referenceText?.trim() || "这是原型里自动识别出来的逐字稿。",
      durationMs: trimmed ? REFERENCE_VOICE_TRIM_TARGET_MS : length,
      sha256: "",
      importedAt: new Date().toISOString(),
      ...(trimmed ? { trimmedFromMs: length } : {}),
    };
    this.urls.set(`voice:${id}`, url);
    this.voices = [...this.voices, voice];
    return voice;
  }

  selectReferenceVoice(voiceId: string): Promise<ReferenceVoiceList> {
    this.currentVoice = voiceId;
    return Promise.resolve(this.voiceList());
  }

  removeReferenceVoice(voiceId: string): Promise<ReferenceVoiceList> {
    this.voices = this.voices.filter((v) => v.id !== voiceId);
    if (this.currentVoice === voiceId) this.currentVoice = undefined;
    return Promise.resolve(this.voiceList());
  }

  referenceVoiceAudioUrl(voiceId: string): string | undefined {
    return this.urls.get(`voice:${voiceId}`);
  }

  /** 原型里没有分段合成的语音 */
  agentVoiceSegmentUrl(): string | undefined {
    return undefined;
  }

  /** 原型的服务首页缩略图：画好的假网页（fake-operations.ts）；没画的没有 */
  serviceThumbnailUrl(projectId: string, name: string): string | undefined {
    return fakeServiceThumbnail(`${projectId}-${name}`);
  }

  /** 原型的项目规范：照假项目的类型和状态编的（fake-standard.ts） */
  projectStandard(projectId: string): Promise<ProjectStandardView | undefined> {
    return Promise.resolve(fakeProjectStandard(projectId));
  }

  /** 原型：两个模型都已就绪；?demo-asr=running 时语音识别走组件页装的 Fun-ASR Nano */
  voiceModels(): Promise<VoiceModelsView> {
    const since = this.startedAt;
    const funAsr = demoParam("demo-asr") === "running";
    return Promise.resolve({
      recognizerEngines: [funAsr ? "Fun-ASR Nano" : "faster-whisper"],
      recognizerEngine: funAsr ? "Fun-ASR Nano" : "faster-whisper",
      recognizer: funAsr ? { status: "ready", model: "fun_asr_nano（audio.cpp/asr）", device: "cuda", computeType: "", loadMs: 5200, since } : { status: "ready", model: "large-v3", device: "cuda", computeType: "int8_float16", loadMs: 4200, since },
      speech: { status: "ready", model: "fish_audio（audio.cpp/tts）", loadMs: 1300, alreadyLoaded: true, since },
      startedAt: since,
      revision: 1,
    });
  }

  /** 回退前的确认：假连接按假会话里的工具调用编；回不到那里时拒绝 */
  rollbackPreview(conversation: ConversationId, before: RollbackTarget): Promise<RollbackPreview> {
    try {
      return Promise.resolve(this.rollbacks?.rollbackPreview(conversation, before) ?? { conversation, before, effects: [] });
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** 一条分支的样子：假连接按假事件日志算；没有这条分支时拒绝 */
  branchView(conversation: ConversationId, branchId: string, against?: string): Promise<BranchView> {
    try {
      if (!this.rollbacks) return Promise.reject(new Error("原型没有这条分支"));
      return Promise.resolve(this.rollbacks.branchView(conversation, branchId, against));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** 阶段详情现取的：授权已用几次、重做的范围（协议包的 reopenScope：它和依赖它的、开始过的）、这几个阶段这一轮已经做了的事 */
  taskStage(taskId: string, stageId: string): Promise<TaskStageView | undefined> {
    // 假长程任务（真任务的界面）：照它们的阶段算（带"系统查到的结果"）
    const long = longTaskStageView(taskId, stageId);
    if (long) return Promise.resolve(long);
    const stages = taskDetailOf(taskId).stages;
    if (!stages.some((s) => s.id === stageId)) return Promise.resolve(undefined);
    const scope = reopenScope(
      stages.map((s) => ({ stageId: s.id, dependsOn: s.after, started: s.started ?? s.status !== "pending" })),
      stageId,
      (s) => s.started,
    );
    return Promise.resolve({
      taskId,
      stageId,
      grantUses: FAKE_GRANT_USES[taskId]?.[stageId] ?? [],
      reopenScope: scope,
      effects: (FAKE_STAGE_EFFECTS[taskId] ?? []).filter((e) => scope.includes(e.stageId)),
    });
  }

  /**
   * 原型：假会话里的工具调用按摘要编一份"完整内容"（参数摘要里 a=b 的拆成字段，别的当路径或命令；返回是结果摘要），
   * 好在详情页里看按字段画的样子。原型里没有完整内容可言，所以注明是假的
   */
  toolCallDetail(callId: string): Promise<ToolCallDetail | undefined> {
    for (const { payload } of FAKE_HISTORY) {
      const message = (payload as { message?: MessageEnvelope }).message;
      const part = message?.parts.find((p): p is Extract<MessagePart, { type: "tool_call" }> => p.type === "tool_call" && p.callId === callId);
      if (!message || !part) continue;
      const pairs = [...part.argsSummary.matchAll(/(\w+)=(\S+)/g)];
      const args = pairs.length ? Object.fromEntries(pairs.map((m) => [m[1]!, m[2]!])) : { [part.tool === "bash" ? "command" : "path"]: part.argsSummary };
      return Promise.resolve({
        callId,
        tool: part.tool,
        agentId: message.conversation,
        conversation: message.conversation,
        outcome: part.outcome,
        startedAt: message.time,
        endedAt: message.time,
        args,
        result: `${part.resultSummary ?? "（没有返回）"}\n\n（原型：这是按摘要编的假内容）`,
        isError: part.outcome !== "done",
        // 执行成功的顺带一条效果记录，涉及的对象按参数里像路径的编
        ...(part.outcome === "done"
          ? {
              effects: [
                {
                  seq: 1,
                  tool: part.tool,
                  summary: `${part.tool}；成功${part.resultSummary ? `；结果：${part.resultSummary.slice(0, 40)}` : ""}`,
                  objects: typeof args.path === "string" ? [{ kind: "path" as const, access: "unknown" as const, value: args.path }] : [],
                },
              ],
            }
          : {}),
      });
    }
    return Promise.resolve(undefined);
  }

  toolCallStorage(): Promise<ToolCallStorageView> {
    return Promise.resolve(this.storage);
  }

  /** 原型："现在就清理"把编的可清的清掉（每次清掉的只剩几百字节的摘要，这里按一个字节不剩算） */
  cleanupToolCalls(): Promise<ToolCallCleanupResult> {
    const { due } = this.storage;
    this.storage = { ...this.storage, bytes: this.storage.bytes - due.bytes, calls: this.storage.calls - due.calls, cleared: this.storage.cleared + due.calls, due: { calls: 0, bytes: 0, inUse: due.inUse } };
    return Promise.resolve({
      trigger: "manual",
      at: new Date().toISOString(),
      expired: due.calls,
      overLimit: 0,
      freedBytes: due.bytes,
      keptInUse: due.inUse,
      bytes: this.storage.bytes,
      calls: this.storage.calls,
    });
  }

  /** 原型的备份：点过"立即备份"、还没到"做完"的时刻时是排着的，到了记成一次成功的手动备份 */
  backupStatus(): Promise<BackupStatusView> {
    if (this.backupDoneAt !== undefined && Date.now() >= this.backupDoneAt) {
      const now = new Date();
      const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const at = nowIso(now);
      const synced = this.backup.syncDir.kind === "ready";
      const done: BackupStatusView = { ...this.backup, queued: false, latestLocal: date, ...(synced ? { latestSync: date } : {}), last: { by: "daemon", mode: "manual", startedAt: at, finishedAt: at, date, local: "created", sync: synced ? "copied" : "not_configured" } };
      delete done.running;
      this.backup = done;
      this.backupDoneAt = undefined;
    }
    if (this.backupVerifyDoneAt !== undefined && Date.now() >= this.backupVerifyDoneAt) {
      const checks: BackupStatusView["lastVerify"] = { finishedAt: nowIso(), checks: [{ location: "local", date: this.backup.latestLocal ?? fakeDateOf(fakeDay(0, 3, 30)), problems: [] }, ...(this.backup.syncDir.kind === "ready" ? [{ location: "sync" as const, date: this.backup.latestSync ?? fakeDateOf(fakeDay(0, 3, 30)), problems: [] }] : [])] };
      this.backup = { ...this.backup, verifying: false, lastVerify: checks };
      this.backupVerifyDoneAt = undefined;
    }
    return Promise.resolve(this.backup);
  }

  backupRun(): Promise<BackupStatusView> {
    if (this.backupDoneAt === undefined) {
      this.backupDoneAt = Date.now() + 1500;
      this.backup = { ...this.backup, queued: true, running: { by: "daemon", pid: 4242, since: nowIso() } };
    }
    return Promise.resolve(this.backup);
  }

  /** 原型的备份设置：改的只记在内存里 */
  backupConfig(body: BackupConfigBody): Promise<BackupStatusView> {
    if (body.time !== undefined && !/^\d{2}:\d{2}$/.test(body.time)) return Promise.reject(new Error("时刻要写成 HH:mm"));
    let next: BackupStatusView = { ...this.backup };
    if (body.time !== undefined) next.time = body.time;
    if (body.schedule !== undefined) next.schedule = body.schedule;
    if (next.schedule === "internal") next.next = nowIso(fakeDay(1, Number(next.time.slice(0, 2)), Number(next.time.slice(3))));
    else delete next.next;
    if (body.syncDir === null) {
      next.syncDir = { kind: "none" };
      delete next.latestSync;
    } else if (body.syncDir !== undefined) {
      next.syncDir = { kind: "ready", dir: body.syncDir };
      delete next.latestSync;
    }
    next = { ...next, commands: fakeBackupCommands(next.syncDir.kind !== "none") };
    this.backup = next;
    return Promise.resolve(next);
  }

  /** 原型的校验：原型的文件夹树里有的算能用，别的算不存在；不是完整路径的写原因 */
  backupCheckFolder(dir: string): Promise<BackupFolderCheck> {
    const path = dir.trim();
    if (!/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(path)) return Promise.resolve({ kind: "invalid", dir: path, reason: `要写完整路径（比如 D:\\NAS同步\\ergo-backup），${path} 不是` });
    return Promise.resolve(FAKE_FOLDER_TREE.some((n) => n.path.toLowerCase() === path.toLowerCase()) ? { kind: "ok", dir: path } : { kind: "missing", dir: path });
  }

  backupSnapshots(): Promise<BackupSnapshotsView> {
    return Promise.resolve(fakeBackupSnapshots(this.backup));
  }

  /** 原型的校验：一秒半之后通过 */
  backupVerify(): Promise<BackupStatusView> {
    if (this.backupVerifyDoneAt === undefined) {
      this.backupVerifyDoneAt = Date.now() + 1500;
      this.backup = { ...this.backup, verifying: true };
    }
    return Promise.resolve(this.backup);
  }

  backupOpen(_place: BackupPlace): Promise<BackupOpenResult> {
    return Promise.resolve({ opened: true });
  }

  // 系统提示：编的几份，改的只记在内存里
  systemPrompts(): Promise<SystemPromptList> {
    return Promise.resolve(this.prompts.list());
  }

  systemPrompt(id: string): Promise<SystemPromptDetail> {
    return attempt(() => this.prompts.detail(id));
  }

  saveSystemPrompt(id: string, content: string): Promise<SystemPromptDetail> {
    return attempt(() => this.prompts.save(id, content));
  }

  resetSystemPrompt(id: string): Promise<SystemPromptDetail> {
    return attempt(() => this.prompts.reset(id));
  }

  // 背后的 agent：编的
  backgroundAgents(maintainerId: string): Promise<BackgroundAgentList> {
    return attempt(() => fakeBackgroundAgents(maintainerId));
  }

  backgroundAgentTranscript(agentId: string): Promise<BackgroundAgentTranscript | undefined> {
    return attempt(() => fakeBackgroundTranscript(agentId));
  }

  // 每个 agent 的 ⚙：编的，只在内存里
  agentSettings(agentId: string): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.view(agentId));
  }

  saveAgentPrompt(agentId: string, body: AgentPromptBody): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.savePrompt(agentId, body));
  }

  resetAgentPrompt(agentId: string): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.resetPrompt(agentId));
  }

  clearAgent(agentId: string): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.clear(agentId));
  }

  compactAgent(agentId: string): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.compact(agentId));
  }

  // 项目、任务的负责人单独配模型：编的，只在内存里（记账本的负责人配了 v4-pro）
  setAgentModel(agentId: string, body: AgentModelBody): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.setModel(agentId, body));
  }

  followAgentModel(agentId: string): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.followModel(agentId));
  }

  // 自动压缩点（420）：编的，只在内存里（记账本的负责人单独设了 30 万）
  setAgentAutoCompact(agentId: string, body: AgentAutoCompactBody): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.setAutoCompact(agentId, body.at));
  }

  followAgentAutoCompact(agentId: string): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.followAutoCompact(agentId));
  }

  // 项目、任务的负责人用哪个运行时：编的，只在内存里（个人博客的负责人用 Claude Code）
  setAgentRuntime(agentId: string, body: AgentRuntimeBody): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.setRuntime(agentId, body));
  }

  // 从已有的会话接管：本机的会话是编的（fake-takeover.ts）；原型里不真的接管，交回那个编好的接管来的任务
  runtimeSessions(runtimeId: string): Promise<RuntimeSessionsView> {
    if (runtimeId === FAKE_CODEX) return Promise.resolve({ sessions: fakeCodexSessions() });
    if (runtimeId !== FAKE_CLAUDE_CODE) return Promise.reject(new Error(`${runtimeId}不能接管已有的会话`));
    return new Promise((resolve) => setTimeout(() => resolve({ sessions: fakeTakeoverSessions(Date.now()) }), 300));
  }

  takeOver(_runtimeId: string, body: TakeOverBody): Promise<TakeOverResult> {
    const session = fakeTakeoverSessions(Date.now()).find((s) => s.id === body.sessionId);
    if (!session) return Promise.reject(new Error("本机没有这个 Claude Code 会话了（可能被删了）：刷新一下再选"));
    if (session.busy !== undefined && body.fork !== true) return Promise.reject(new Error(`${session.busy}：先在那边关掉再接管，或者分叉一份接管（原会话不动）`));
    return new Promise((resolve) =>
      setTimeout(() => resolve({ taskId: FAKE_TAKEOVER_TASK.id, maintainerId: FAKE_TAKEOVER_TASK.maintainerId, sessionId: body.fork ? `${session.id}-fork` : session.id, prelude: 5 }), 600),
    );
  }

  agentTakeover(agentId: string, action: TakeoverAction): Promise<AgentSettingsView> {
    return attempt(() => this.agentPanels.takeover(agentId, action));
  }

  // 角色：编的，只在内存里
  agentRoles(): Promise<AgentRolesView> {
    return Promise.resolve(this.agentPanels.rolesView());
  }

  createAgentRole(body: NewAgentRole): Promise<AgentRolesView> {
    const { audio, ...rest } = body;
    if (audio !== undefined) return this.agentPanels.createRoleWithRecording(rest.name, audio);
    return attempt(() => this.agentPanels.createRole(rest));
  }

  setAgentRoleVoice(roleId: string, audio: Blob): Promise<AgentRolesView> {
    return this.agentPanels.setRoleRecording(roleId, audio);
  }

  updateAgentRole(roleId: string, body: AgentRoleUpdateBody): Promise<AgentRolesView> {
    return attempt(() => this.agentPanels.updateRole(roleId, body));
  }

  deleteAgentRole(roleId: string): Promise<AgentRolesView> {
    return attempt(() => this.agentPanels.removeRole(roleId));
  }

  setDefaultAgentRole(roleId: string): Promise<AgentRolesView> {
    return attempt(() => this.agentPanels.setDefaultRole(roleId));
  }

  assignAgentRole(agentId: string, roleId: string | null): Promise<AgentRolesView> {
    return attempt(() => this.agentPanels.assignRole(agentId, { roleId }));
  }

  /** 原型的模型设置：只在内存里。自定义（OpenAI 兼容）服务商那一块（接口地址、模型 id、接口类型）也一样 */
  private models: ModelSettings = { provider: "deepseek", default: { modelId: "deepseek-flash", thinkingLevel: "high" }, agents: {}, vision: {} };

  modelSettings(): Promise<ModelSettingsView> {
    const settings = this.models;
    const custom = settings.provider === CUSTOM_PROVIDER_ID ? settings.custom : undefined;
    const vision = (key: string, catalog: boolean) => (settings.vision[key] === undefined ? { vision: catalog, visionSource: "catalog" as const } : { vision: settings.vision[key], visionSource: "settings" as const });
    // 自定义服务商只有一个模型（设置里填的那个）：和守护进程一样，可选的只有它
    const models: ModelOptionView[] =
      custom === undefined
        ? [
            { modelId: "deepseek-flash", name: "DeepSeek V4.1 Flash", inCatalog: true, catalogVision: true, thinkingLevels: ["off", "low", "high"], ...vision("deepseek/deepseek-flash", true) },
            { modelId: "deepseek-v4-pro", name: "DeepSeek V4 Pro", inCatalog: true, catalogVision: false, thinkingLevels: ["off", "high"], ...vision("deepseek/deepseek-v4-pro", false) },
          ]
        : [{ modelId: custom.modelId, inCatalog: true, catalogVision: false, ...vision(modelKeyOf(CUSTOM_PROVIDER_ID, custom.modelId), false) }];
    const effective = Object.fromEntries(
      MODEL_AGENTS.map((agent) => {
        const choice = effectiveModelChoice(settings, agent);
        return [agent, custom === undefined ? choice : { modelId: custom.modelId, thinkingLevel: choice.thinkingLevel }];
      }),
    ) as ModelSettingsView["effective"];
    return Promise.resolve({
      providers: fakeModelProviders(),
      apiKey: fakeApiKey(settings.provider),
      // 设置 · 模型的 API key 一块按服务商逐条列出：原型里两个都配着
      apiKeys: Object.fromEntries(fakeModelProviders().map((p) => [p.id, fakeApiKey(p.id)])),
      models,
      settings: structuredClone(settings),
      effective,
      secretarySession: { modelId: custom?.modelId ?? "deepseek-flash", thinkingLevel: "high", vision: custom === undefined },
      maintainers: this.agentPanels.maintainerModels(),
      autoCompact: { defaultAt: autoCompactDefaultOf(settings), builtin: AUTO_COMPACT_DEFAULT, min: AUTO_COMPACT_MIN, max: AUTO_COMPACT_MAX, ownCount: this.agentPanels.autoCompactOwnCount() },
    });
  }

  /** 原型里 key 一直配着（会话页不出"还没配模型"的提示）；按现在选的服务商说 */
  modelKey(): Promise<ModelKeyView> {
    const provider = fakeModelProviders().find((p) => p.id === this.models.provider) ?? { id: "deepseek", label: "DeepSeek" };
    return Promise.resolve({ provider, apiKey: fakeApiKey(provider.id) });
  }

  /** 原型里照样收下（不真写文件、不回显），回的 key 一直配着；给了 provider 就按那个服务商说（设置 · 模型逐条列 key 用） */
  saveModelKey(key: string, provider?: string): Promise<ModelKeyWriteResult> {
    void key;
    return Promise.resolve({ configured: true, effective: "now", apiKey: fakeApiKey(provider ?? this.models.provider) });
  }

  /**
   * 整份存：只在内存里；没带自定义那一块时留着原来那份（和守护进程一样，切回 DeepSeek 不清空）；
   * 自动压缩点没带就留着原来的，范围照守护进程同一个函数查，和内置默认一样时不记
   */
  saveModelSettings(body: ModelSettingsBody): Promise<ModelSettingsView> {
    const problem = body.autoCompactAt === undefined ? undefined : autoCompactProblem(body.autoCompactAt);
    if (problem !== undefined) return Promise.reject(new Error(problem));
    const custom = body.custom ?? this.models.custom;
    const { autoCompactAt: bodyCompact, ...rest } = structuredClone(body);
    const compactAt = bodyCompact ?? this.models.autoCompactAt;
    this.models = { ...rest, ...(custom === undefined ? {} : { custom: structuredClone(custom) }), ...(compactAt === undefined || compactAt === AUTO_COMPACT_DEFAULT ? {} : { autoCompactAt: compactAt }) } as ModelSettings;
    return this.modelSettings();
  }

  /**
   * 原型：编一个延迟。自定义服务商测的是它里面那个模型 id（和守护进程一样，custom 里的 modelId 优先）
   */
  testModel(body: ModelTestBody = {}): Promise<ModelTestResult> {
    const modelId = body.custom?.modelId ?? body.modelId ?? this.models.default.modelId;
    return new Promise((resolve) => setTimeout(() => resolve({ ok: true, modelId, firstTokenMs: 640, totalMs: 1180 }), 400));
  }

  /** 原型里"拉取列表"不联网：过一会儿回几个编的模型 id（假的，和谁都不对应）；没填地址时照守护进程的语气说一句 */
  customModels(baseUrl?: string): Promise<ModelCustomModelsResult> {
    const url = (baseUrl ?? this.models.custom?.baseUrl ?? "").trim();
    if (url === "") return Promise.resolve({ ok: false, models: [], error: "还没填接口地址：先在上面填上再来拉列表" });
    return new Promise((resolve) => setTimeout(() => resolve({ ok: true, models: FAKE_CUSTOM_MODELS.map((model) => ({ ...model })) }), 300));
  }

  /** 原型的联网设置（是三种方式的队列）：只在内存里；假装配了 DeepSeek 的 key */
  private web: WebSettings = copyWebSettings(DEFAULT_WEB_SETTINGS);

  webSettings(): Promise<WebSettingsView> {
    return Promise.resolve({
      settings: copyWebSettings(this.web),
      effective: effectiveWebQueue(this.web, true),
      deepseekKey: { configured: true, envVar: "DEEPSEEK_API_KEY", secretFile: "secrets/deepseek-api-key.txt", lsm: true },
    });
  }

  saveWebSettings(body: WebSettingsBody): Promise<WebSettingsView> {
    const problem = webSettingsProblem(body, true);
    if (problem) return Promise.reject(new Error(problem));
    this.web = copyWebSettings(body);
    return this.webSettings();
  }

  /** agent 运行时：原型里是内核自带的 pi 和 Claude Code 插件登记的（有界面，fake-runtimes.ts） */
  runtimes(): Promise<RuntimesView> {
    return Promise.resolve({ runtimes: fakeRuntimes() });
  }

  // 核对已有的文件夹：原型里只看是不是从盘符写起
  checkRuntimeFolder(_runtimeId: string, folder: string): Promise<WorkFolderCheckResult> {
    const written = folder.trim();
    if (!/^[a-z]:[\\/]/i.test(written)) return Promise.reject(new Error(`「${written}」不是完整的路径：要从盘符写起（比如 D:\\work\\ledger）`));
    return Promise.resolve({ folder: written });
  }

  // 新建时的默认文件夹：编的，只在内存里
  setRuntimeFolder(_runtimeId: string, folder: string | null): Promise<RuntimesView> {
    return attempt(() => {
      setFakeDefaultFolder(folder);
      return { runtimes: fakeRuntimes() };
    });
  }

  /** 设置 · 插件：假连接里的两个插件 */
  plugins(): Promise<PluginsView> {
    if (!this.pluginSettings) return Promise.reject(new Error("原型里没有插件设置"));
    return Promise.resolve(this.pluginSettings.pluginList());
  }

  pluginAction(name: string, body: { action: PluginAction; purgeData?: boolean; idempotencyKey: string }): Promise<PluginActionResult> {
    if (!this.pluginSettings) return Promise.reject(new Error("原型里没有插件设置"));
    const settings = this.pluginSettings;
    // 和守护进程一样要一会儿（停用、装配、连数据删）
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        try {
          resolve(settings.pluginAction(name, body.action, body.purgeData === true));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }, 300),
    );
  }

  /** 设置 · 服务：编的一份服务管家（混着和二狗无关的服务，按同一份判定挑出和二狗有关的；prototype/fake-managed-services.ts） */
  private readonly fakeManagedServices = new FakeManagedServices();

  managedServices(): Promise<ManagedServicesView> {
    return this.fakeManagedServices.view();
  }

  managedServiceAction(id: string, action: ManagedServiceAction): Promise<ManagedServiceActionResult> {
    return this.fakeManagedServices.act(id, action);
  }

  managedServiceLogs(id: string, source?: number): Promise<ManagedServiceLogsView> {
    return this.fakeManagedServices.logs(id, source);
  }

  /** 设置 · 数据源：原型里编的几个数据源和导入文件夹（prototype/fake-data-sources.ts） */
  private readonly fakeDataSources = new FakeDataSources();

  dataSources(): Promise<DataSourcesView> {
    return this.fakeDataSources.view();
  }

  dataSourceAction(id: string, body: DataSourceActionBody): Promise<DataSourceActionResult> {
    return this.fakeDataSources.act(id, body);
  }

  importFolderAction(body: ImportFolderActionBody): Promise<ImportFolderActionResult> {
    return this.fakeDataSources.folder(body);
  }

  dataSourcePush(id: string, body: DataSourcePushBody): Promise<DataSourcePushResult> {
    return this.fakeDataSources.push(id, body);
  }

  dataSourceStored(id: string, body: DataSourceStoredBody): Promise<DataSourceStoredPage> {
    return this.fakeDataSources.stored(id, body, this.deletedMaterials);
  }

  dataSourceLive(id: string, body: DataSourceLiveBody): Promise<DataSourceLiveResult> {
    return this.fakeDataSources.live(id, body);
  }

  /** 设置 · 组件：原型里编的几个组件（prototype/fake-components.ts） */
  private readonly fakeComponents = new FakeComponents();

  components(): Promise<ComponentsView> {
    return this.fakeComponents.view();
  }

  /** 体检后台盯着：编的"不再提醒"那几项（恢复了就拿掉，刷新页面回到编好的样子） */
  private readonly fakeDoctorWatch = new FakeDoctorWatch();

  // 设置 · 体检：编的一份（prototype/fake-doctor.ts），停用了的插件照原型的插件清单不成块；带上后台盯着那一段
  doctor(): Promise<DoctorView> {
    return attempt(() => ({ ...fakeDoctorView(this.pluginSettings?.pluginList()), watch: this.fakeDoctorWatch.view() }));
  }

  doctorUnmute(key: DoctorWatchKey): Promise<DoctorWatchView> {
    return attempt(() => this.fakeDoctorWatch.unmute(key));
  }

  // 深度体检（415）：打开是 3 分钟前测完的一份，点了逐项出结果（prototype/fake-doctor.ts）
  private readonly fakeDoctorDeep = new FakeDoctorDeep(() => this.pluginSettings?.pluginList());

  doctorDeep(): Promise<DoctorDeepView> {
    return this.fakeDoctorDeep.view();
  }

  startDoctorDeep(): Promise<DoctorDeepView> {
    return this.fakeDoctorDeep.start();
  }

  componentAction(id: string, action: ComponentAction, extra?: { licenseAccepted?: boolean }): Promise<ComponentsView> {
    return this.fakeComponents.act(id, action, extra);
  }

  installDefaultComponents(): Promise<ComponentsView> {
    return this.fakeComponents.installDefaults();
  }

  checkComponentUpdates(): Promise<ComponentsView> {
    return this.fakeComponents.checkUpdates();
  }

  importComponents(path: string): Promise<ComponentImportResult> {
    return this.fakeComponents.importFrom(path);
  }

  /** 开机自启：只在内存里；地址带 ?demo-autostart=off|elsewhere|dev 看别的样子 */
  private autostartValue = fakeAutostart();

  autostart(): Promise<AutostartView> {
    return Promise.resolve(this.autostartValue);
  }

  setAutostart(enabled: boolean): Promise<AutostartView> {
    if (this.autostartValue.cannotChange !== undefined) return Promise.reject(new Error(this.autostartValue.cannotChange));
    this.autostartValue = { ...this.autostartValue, state: enabled ? "on" : "off" };
    return new Promise((resolve) => setTimeout(() => resolve(this.autostartValue), 300));
  }

  /** 网页是哪一版：地址里带 ?demo-update 时是假的新一版（和假连接推的一样），平常不知道（不提示） */
  webVersion(): Promise<WebVersionView> {
    const version = fakeServerWebVersion();
    return Promise.resolve(version === undefined ? {} : { version });
  }

  /** 二狗带着的手机 App 安装包：编的一版，比假设备里那台安卓手机（0.4.0）新，设置 · 设备配对里那一行写"有新版" */
  appUpdate(): Promise<AppUpdateView> {
    return Promise.resolve({ android: { version: "0.4.3", code: 1003, sha256: "0".repeat(64), size: 2_990_000 } });
  }

  /** Debug 工具集：原型里没有识别进程，过 0.8 秒回一句假的识别结果 */
  async debugRecognize(audio: Blob): Promise<DebugRecognizeResult> {
    await new Promise((resolve) => setTimeout(resolve, 800));
    return { ok: true, text: `（原型里的假结果）收到 ${audio.size} 字节的录音`, ms: 812, model: "faster-whisper large-v3（原型）", device: "cpu", language: "zh" };
  }

  /** Debug 工具集：原型里没有合成服务，过 1.2 秒回一段 1 秒的"嘀"（导入过参考音色的写它的名字） */
  async debugSpeak(): Promise<DebugSpeakResult> {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const sampleRate = 16_000;
    const pcm = new Uint8Array(sampleRate * 2);
    const view = new DataView(pcm.buffer);
    for (let i = 0; i < sampleRate; i++) view.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 660 * i) / sampleRate) * 6000 * Math.min(1, (sampleRate - i) / 2000)), true);
    const wav = wavOf(pcm, { sampleRate, channels: 1, bitsPerSample: 16 });
    let binary = "";
    for (let i = 0; i < wav.length; i += 0x8000) binary += String.fromCharCode(...wav.subarray(i, i + 0x8000));
    const voice = this.voices.find((v) => v.id === this.currentVoice) ?? this.voices[0];
    return { ok: true, audioBase64: btoa(binary), mime: "audio/wav", ms: 1203, model: "audio.cpp/tts（原型）", voiceName: voice?.name ?? "原型里的假音色" };
  }

  /** 原型里授权的文件夹（只在内存里） */
  private folders: string[] = ["D:\\照片", "D:\\文档"];

  /** 悬浮按钮上说的一段：原型里没有识别，过 0.8 秒回一句假的 */
  async pageVoice(): Promise<PageVoiceResult> {
    await new Promise((resolve) => setTimeout(resolve, 800));
    return { ok: true, text: "把我周末在杭州拍的照片贴上来" };
  }

  /** 地图右下角的二狗按钮上说的一段（444）：原型里没有识别，过 0.8 秒回一句假的 */
  async talkVoice(): Promise<PageVoiceResult> {
    await new Promise((resolve) => setTimeout(resolve, 800));
    return { ok: true, text: "西湖边有什么好吃的" };
  }

  /** 原型的候选缩略图：和原图一样是画出来的 SVG */
  pageFileThumbUrl(token: string): string {
    return this.pageFileUrl(token);
  }

  pageFileUrl(token: string): string {
    const i = Number(token.replace(/^fake-photo-/, "")) || 0;
    const hue = (i * 47 + 190) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="hsl(${hue},55%,62%)"/><circle cx="88" cy="32" r="14" fill="hsl(${hue},80%,88%)"/><path d="M0 120 L40 66 L70 96 L92 74 L120 104 L120 120Z" fill="hsl(${hue},40%,38%)"/></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  pageFileBytes(token: string): Promise<Uint8Array> {
    return Promise.resolve(new TextEncoder().encode(`原型里的假照片 ${token}`));
  }

  localFolders(): Promise<LocalFoldersView> {
    return Promise.resolve({ folders: this.folders.map((path) => ({ path, exists: true })) });
  }

  changeLocalFolders(change: LocalFoldersChangeBody): Promise<LocalFoldersView> {
    const bad = (change.add ?? []).find((f) => !/^[A-Za-z]:[\\/]|^\//.test(f.trim()));
    if (bad) return Promise.reject(new Error(`要写完整的路径（比如 D:\\照片）：${bad}`));
    const kept = this.folders.filter((f) => !(change.remove ?? []).some((r) => same(r, f)));
    const added = (change.add ?? []).map((f) => f.trim()).filter((f, i, all) => !kept.some((k) => same(k, f)) && all.findIndex((x) => same(x, f)) === i);
    if (kept.length + added.length > 20) return Promise.reject(new Error("最多授权 20 个文件夹"));
    this.folders = [...kept, ...added];
    return this.localFolders();
  }

  /** 原型里选文件夹的框：一棵假的文件夹树（FAKE_FOLDER_TREE） */
  browseFolders(folder?: string): Promise<FolderBrowseView> {
    if (folder === undefined) return Promise.resolve({ kind: "roots", places: FAKE_FOLDER_PLACES, drives: FAKE_FOLDER_DRIVES });
    const node = FAKE_FOLDER_TREE.find((n) => n.path.toLowerCase() === folder.trim().toLowerCase());
    if (!node) return Promise.resolve({ kind: "unreadable", path: folder, reason: "原型里没有这个文件夹" });
    const join = (name: string) => (node.path.endsWith("\\") ? `${node.path}${name}` : `${node.path}\\${name}`);
    return Promise.resolve({
      kind: "folder",
      path: node.path,
      ...(node.parent === undefined ? {} : { parent: node.parent }),
      folders: node.children.map((name) => ({ name, path: join(name) })),
      total: node.children.length,
    });
  }

  /**
   * 原型里的目录授权（只在内存里）：个人助理两条（一条你加的，一条它申请、你在卡上同意的，464），第一个项目的负责人两条
   * （一条快到期、一条已过期），任务「每周汇总银行账单」的负责人一条（快到期，会话里它申请延长）
   */
  private folderGrantList: Omit<FolderGrantView, "agentLabel">[] = [
    { id: "fg-demo-1", agentId: "secretary", path: "D:\\笔记", modes: ["read"], note: "整理读书笔记", addedBy: "user", addedAt: "2026-10-20T09:00:00.000+08:00", state: "active" },
    {
      id: "fg-demo-4",
      agentId: "secretary",
      path: "D:\\下载\\课件",
      modes: ["read", "write"],
      expiresAt: "2026-11-06T23:59:00.000+08:00",
      note: "按科目给课件建文件夹、把文件归进去",
      addedBy: "request",
      addedAt: "2026-10-07T21:59:00.000+08:00",
      state: "active",
    },
    {
      id: "fg-demo-5",
      agentId: "task-bills",
      path: "D:\\账单导出\\周报",
      modes: ["read", "write"],
      expiresAt: "2026-11-14T23:59:00.000+08:00",
      note: "写每周的账单周报",
      addedBy: "user",
      addedAt: "2026-10-07T08:30:00.000+08:00",
      state: "active",
    },
    {
      id: "fg-demo-2",
      agentId: FAKE_PROJECTS[0]!.maintainerId,
      path: "D:\\账单导出",
      modes: ["read", "write"],
      expiresAt: "2026-11-08T18:00:00.000+08:00",
      note: "每月导入银行账单",
      addedBy: "approval",
      addedAt: "2026-10-28T21:15:00.000+08:00",
      state: "active",
    },
    {
      id: "fg-demo-3",
      agentId: FAKE_PROJECTS[0]!.maintainerId,
      path: "E:\\旧备份",
      modes: ["read", "delete"],
      expiresAt: "2026-10-31T00:00:00.000+08:00",
      note: "清理旧备份",
      addedBy: "user",
      addedAt: "2026-10-24T10:30:00.000+08:00",
      state: "expired",
    },
  ];

  /** 原型里这个 agent 叫什么（照 ⚙ 上的说法） */
  private grantLabelOf(agentId: string): string | undefined {
    try {
      return this.agentPanels.view(agentId).label;
    } catch {
      return undefined;
    }
  }

  folderGrants(): Promise<FolderGrantsView> {
    return Promise.resolve({
      grants: this.folderGrantList.map((g) => {
        const label = this.grantLabelOf(g.agentId);
        return label === undefined ? g : { ...g, agentLabel: label };
      }),
      authorizedFolders: [...this.folders],
    });
  }

  addFolderGrant(body: FolderGrantAddBody): Promise<FolderGrantsView> {
    const path = body.path.trim();
    if (!/^[A-Za-z]:[\\/]|^\//.test(path)) return Promise.reject(new Error(`要写完整的路径（比如 D:\\照片）：${path}`));
    const grant: Omit<FolderGrantView, "agentLabel"> = {
      id: `fg-demo-${Date.now().toString(36)}`,
      agentId: body.agentId,
      path,
      modes: body.modes,
      ...(body.expiresAt ? { expiresAt: body.expiresAt } : {}),
      note: body.note ?? "",
      addedBy: "user",
      addedAt: new Date().toISOString(),
      state: "active",
    };
    const same = (g: Omit<FolderGrantView, "agentLabel">) => g.agentId === grant.agentId && g.path.toLowerCase() === path.toLowerCase();
    this.folderGrantList = [...this.folderGrantList.filter((g) => !same(g)), grant];
    return this.folderGrants();
  }

  removeFolderGrant(grantId: string): Promise<FolderGrantsView> {
    this.folderGrantList = this.folderGrantList.filter((g) => g.id !== grantId);
    return this.folderGrants();
  }

  clearFolderGrants(body: FolderGrantsClearBody): Promise<FolderGrantsView> {
    const hit = (g: Omit<FolderGrantView, "agentLabel">) =>
      (body.agentId === undefined || g.agentId === body.agentId) && ((body.ids?.includes(g.id) ?? false) || (body.expired === true && g.state === "expired") || (body.ids === undefined && body.expired !== true));
    this.folderGrantList = this.folderGrantList.filter((g) => !hit(g));
    return this.folderGrants();
  }

  folderGrantUses(): Promise<FolderGrantUsesView> {
    const project = FAKE_PROJECTS[0]!.maintainerId;
    const label = this.grantLabelOf(project);
    const of = (agentId: string) => (agentId === "secretary" ? { agentLabel: this.grantLabelOf("secretary") ?? "" } : label === undefined ? {} : { agentLabel: label });
    return Promise.resolve({
      uses: [
        { at: "2026-11-02T21:04:00.000+08:00", agentId: project, ...of(project), grantId: "fg-demo-2", dir: "D:\\账单导出", path: "D:\\账单导出\\2026-10.csv", mode: "write", tool: "write", viaShell: false, bytes: 18432 },
        { at: "2026-11-02T21:03:00.000+08:00", agentId: project, ...of(project), grantId: "fg-demo-2", dir: "D:\\账单导出", path: "D:\\账单导出\\2026-09.csv", mode: "read", tool: "read", viaShell: false, bytes: 17210 },
        { at: "2026-11-01T10:12:00.000+08:00", agentId: "secretary", ...of("secretary"), grantId: "fg-demo-1", dir: "D:\\笔记", path: "D:\\笔记", mode: "read", tool: "grep", viaShell: true },
      ],
    });
  }

  setLocalFolders(folders: readonly string[]): Promise<LocalFoldersView> {
    const bad = folders.find((f) => !/^[A-Za-z]:[\\/]|^\//.test(f.trim()));
    if (bad) return Promise.reject(new Error(`要写完整的路径（比如 D:\\照片）：${bad}`));
    this.folders = [...new Set(folders.map((f) => f.trim()).filter(Boolean))];
    return this.localFolders();
  }

  private voiceList(): ReferenceVoiceList {
    const current = this.voices.find((v) => v.id === this.currentVoice) ?? this.voices[0];
    return { voices: this.voices, ...(current ? { currentId: current.id } : {}) };
  }
}

/** 今天往后数 offset 天的 hh:mm（原型的备份用） */
/** 浏览器读到的录音时长（毫秒）：读不出来（格式不认、读太久）的是 0 */
function audioLengthMs(url: string): Promise<number> {
  if (typeof Audio === "undefined") return Promise.resolve(0);
  return new Promise((resolve) => {
    const audio = new Audio();
    const done = (ms: number) => {
      clearTimeout(timer);
      audio.removeAttribute("src");
      resolve(ms);
    };
    const timer = setTimeout(() => done(0), 3000);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0);
    audio.onerror = () => done(0);
    audio.src = url;
  });
}

function fakeDay(offset: number, hh: number, mm: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(hh, mm, 0, 0);
  return d;
}

/** YYYY-MM-DD（本地日期） */
function fakeDateOf(d: Date): string {
  return nowIso(d).slice(0, 10);
}

/** 原型的备份：每天 03:30 守护进程自己做，昨晚那次写进了同步目录；下一次是明天 03:30 */
function fakeBackupStatus(): BackupStatusView {
  const day = fakeDay;
  const dateOf = fakeDateOf;
  const last = day(0, 3, 30);
  return {
    schedule: "internal",
    time: "03:30",
    next: nowIso(day(1, 3, 30)),
    syncDir: { kind: "ready", dir: "D:\\HomeStorage\\ergo-backup" },
    latestLocal: dateOf(last),
    latestSync: dateOf(last),
    last: { by: "daemon", mode: "auto", startedAt: nowIso(last), finishedAt: nowIso(day(0, 3, 31)), date: dateOf(last), local: "created", sync: "copied" },
    queued: false,
    localDir: "C:\\Users\\me\\.ergo\\backups",
    retention: { local: 7, syncDaily: 7, syncWeekly: 4 },
    commands: fakeBackupCommands(true),
    verifying: false,
    lastVerify: { finishedAt: nowIso(day(-3, 4, 30)), checks: [{ location: "local", date: dateOf(day(-3, 3, 30)), problems: [] }, { location: "sync", date: dateOf(day(-3, 3, 30)), problems: [] }] },
  };
}

/** 原型的命令：按一行命令装的写 */
function fakeBackupCommands(hasSync: boolean): BackupStatusView["commands"] {
  const date = fakeDateOf(fakeDay(0, 3, 30));
  return {
    install: "ergo",
    scheduled: "ergo backup --scheduled",
    restore: [
      { note: "先停二狗（恢复要求它停着）", command: "ergo stop" },
      { note: "看有哪些快照", command: "ergo restore --list" },
      { note: "恢复某一天的（日期换成你要的）", command: `ergo restore ${date}` },
      ...(hasSync ? [{ note: "本机那份坏了：从另存的文件夹恢复", command: `ergo restore ${date} --from sync` }] : []),
      { note: "恢复完再把二狗起来", command: "ergo start" },
    ],
  };
}

/** 原型的快照：最近几天，大小是编的；另存的文件夹刚换过的是空的 */
function fakeBackupSnapshots(view: BackupStatusView): BackupSnapshotsView {
  const days = (count: number) => Array.from({ length: count }, (_, i) => ({ date: fakeDateOf(fakeDay(-i, 3, 30)), bytes: 1_342_177_280 - i * 23_068_672 }));
  return {
    local: { dir: view.localDir, snapshots: days(7) },
    ...(view.syncDir.kind === "none" ? {} : { sync: { dir: view.syncDir.dir, snapshots: view.latestSync === undefined ? [] : days(9) } }),
  };
}

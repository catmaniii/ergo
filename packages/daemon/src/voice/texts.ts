// agent 用语音回复给模型和给人看的话，都在这里组织（编排在 voice-reply.ts，合成和失败说明在抽出的 voice-synthesis.ts，只给结构化的数据）：
// 交给 agent 的语音输入后面跟的说明、口语总结工具的说明和结果、回复长又没写总结时追问的那句、运行时兜底截的总结最后那句、
// 退回只发文字时会话里的说明、最后没用语音的原因、"还没有参考音色"的待我处理事项；
// 模型预热时合成模型的状态里给人看的说明（设置 · 语音里显示，编排在 warmup.ts）；
// 用户打字时 agent 发语音的工具（send_voice）的说明、参数、结果，和没有参考音色时的待我处理事项（编排在 send-voice.ts）；
// 定时、事件触发的任务运行时往主线发语音的工具（push_voice）的说明、参数、结果，和主线里那一行"谁发来的"说明（编排在 push-voice.ts）。
// 给模型看的（交给 agent 的说明、工具说明和结果）标 @i18n-ignore model；给人看的（工具的名字、会话里的说明、没用语音的原因、
// 待我处理事项、预热状态、兜底总结最后那句）走 t()，生成时按当时的语言
import { t, tTable, VOICE_REFERENCE_IMPORT_ACTION } from "@ergo/protocol";
import { INTERRUPTED_PREFIX } from "../runtime/host-protocol.ts";
import { PUSH_VOICE_TOOL, SEND_VOICE_TOOL } from "../voice-records/index.ts";
import type { SpokenPace } from "./spoken-text.ts";

/** agent 写口语总结的工具，和它在调用记录里的名字 */
export const SPOKEN_SUMMARY_TOOL = "spoken_summary";
export const spokenSummaryTitle = () => t("voice.tools.spokenSummary");

/** 大约多少个字念得完 */
const charsOf = (pace: SpokenPace) => Math.round(pace.maxSeconds * pace.charsPerSecond);

// @i18n-ignore-start model：交给 agent 的说明、口语总结工具的说明和结果
/** 交给 agent 的语音输入后面跟的说明（输入后面的上下文消息，不改系统提示） */
export function voiceInputContext(pace: SpokenPace): string {
  return (
    "[运行时说明] 用户这条是语音。你这次的回复会由运行时合成语音发给用户（用户在设置里选的参考音色）。照常回复；" +
    `回复长（念出来超过约 ${pace.maxSeconds} 秒，大约 ${charsOf(pace)} 个字）或者有代码、表格、链接这类念不出来的内容时，` +
    `另外调用 ${SPOKEN_SUMMARY_TOOL} 工具写一段 ${pace.maxSeconds} 秒内念得完、适合听的口语总结（像说话一样，不用 Markdown），` +
    "运行时合成它，详细内容照常用文字和附件发。回复短的不用写。"
  );
}

/** 口语总结工具的说明 */
export function spokenSummaryToolDescription(pace: SpokenPace): string {
  return (
    `用户发的是语音、你的回复会由运行时合成语音时用：回复太长（念出来超过约 ${pace.maxSeconds} 秒）或者有代码、表格、链接这类念不出来的内容时，` +
    `写一段 ${pace.maxSeconds} 秒内念得完、适合听的口语总结（像说话一样，不用 Markdown），运行时把它合成语音发给用户，详细内容照常用文字和附件发。回复短的不用调。`
  );
}

/** 口语总结工具参数的说明 */
export const SPOKEN_SUMMARY_PARAM = "要念给用户听的口语总结";

/** 口语总结工具的结果：记下了 */
export const SPOKEN_SUMMARY_TAKEN = "记下了。回复长的话，运行时把这段口语总结合成语音发给用户；回复短的整段合成，这段不用。详细内容照常用文字和附件发。";

/** 口语总结工具的结果：这一轮不用语音回复 */
export const SPOKEN_SUMMARY_NOT_NEEDED = "用户这次发的不是语音，回复不会合成语音，不用写口语总结。";

/** 回复长、agent 又没写口语总结时，运行时追问它的那句（这一次不算新回复，它写的文字不出现在聊天里） */
export function summaryFollowUpText(pace: SpokenPace): string {
  return (
    `[运行时说明] 你刚才的回复要合成语音发给用户，但它太长（或者有念不出来的内容）。请调用 ${SPOKEN_SUMMARY_TOOL} 工具，` +
    `给刚才的回复写一段 ${pace.maxSeconds} 秒内念得完（大约 ${charsOf(pace)} 个字以内）、适合听的口语总结。只调用这个工具，不用再回复别的，用户看不到你这次写的文字。`
  );
}

// @i18n-ignore-end

/** 运行时兜底截的口语总结最后加的一句（追问了 agent 还是没写总结时；念给用户听） */
export const runtimeSummaryTail = () => t("voice.spoken.tail");

/** 没合成出来，退回只发文字时会话里的说明 */
export function synthesisFailedNote(reason: string): string {
  return t("voice.notes.synthesisFailed", { reason });
}

/** 分段合成到一半没合成下去：已经合成的几段照常能播，会话里的说明 */
export function synthesisPartialNote(reason: string): string {
  return t("voice.notes.synthesisPartial", { reason });
}

/**
 * 发语音工具发的语音没合成出来时会话里的说明：只说这一条没发出去和原因（agent 拿到原因会自己用文字说；
 * 同一轮后面再发成了也不矛盾），不说"这次只发文字"
 */
export function toolVoiceFailedNote(reason: string): string {
  return t("voice.notes.toolVoiceFailed", { reason });
}

/** 发语音工具发的语音分段合成到一半没合成下去：已经发出去的几段照常能播 */
export function toolVoicePartialNote(reason: string): string {
  return t("voice.notes.toolVoicePartial", { reason });
}

/**
 * 不止一个人的声音的语音合成到一半没合成下去：已经发出去的照常能播，说明写清谁的话没念到、没念到的文字（文字不丢）
 */
export function relayPartialNote(reason: string, names: readonly string[], text: string): string {
  return t("voice.notes.relayPartial", { reason, names: names.join(t("common.listSeparator")), text });
}

/**
 * 没合成成的原因（会话里的说明、设置 · 语音里显示，也交回模型）：
 * - segmentFormatMismatch：分段合成出的各段格式（采样率、声道、位深）对不上，没法拼成一条；
 * - speechBusy：语音服务忙（显卡在给别的任务用、或者服务说忙）——不等超时，直接退回只发文字；
 * - notWav：服务回的不是 WAV
 */
export const VOICE_REASON = tTable({
  segmentFormatMismatch: "voice.reason.segmentFormatMismatch",
  speechBusy: "voice.reason.speechBusy",
  notWav: "voice.reason.notWav",
});

/** 最后没用语音回复的原因（记在 agent 语音对象上） */
export const SKIPPED = {
  turnNotCompleted: (outcome: string) => t("voice.skipped.turnNotCompleted", { outcome }),
  lastInputNotVoice: () => t("voice.skipped.lastInputNotVoice"),
  nothingToSay: () => t("voice.skipped.nothingToSay"),
  noReference: () => t("voice.skipped.noReference"),
  restarted: () => t("voice.skipped.restarted"),
} as const;

/** 合成好的音频存不进去时的原因 */
export function storeFailedReason(detail: string): string {
  return t("voice.reason.storeFailed", { detail });
}

/** 参考音色被删了 */
export function referenceGoneReason(name: string): string {
  return t("voice.reason.referenceGone", { name });
}

/**
 * "还没有参考音色"的待我处理事项：语音回复（用户发了语音）和发语音工具（agent 想发语音）共用这一条
 * （同一种事项开着的只留一条，所以不分是谁报的）
 */
export const missingReferenceNotice = () => ({
  title: t("voice.missingReference.title"),
  body: t("voice.missingReference.body"),
  source: t("voice.missingReference.source"),
  // 动作既是按钮上的字也是处理时认的值（网页按 VOICE_REFERENCE_IMPORT_ACTION 认"去导入"），不翻；按钮上的译法归网页
  actions: [VOICE_REFERENCE_IMPORT_ACTION, "知道了"], // @i18n-ignore fixed
});

// ───────────── 用户打字时 agent 也能发语音（send-voice.ts） ─────────────

/** "发语音"工具，和它在调用记录里的名字（名字是数据契约，在内核的 voice-records/names.ts） */
export { SEND_VOICE_TOOL };
export const sendVoiceTitle = () => t("voice.tools.sendVoice");

// @i18n-ignore-start model：发语音工具的说明、参数、结果

/**
 * 发语音工具的说明（"要说的都放进语音"：要让用户听到的都写进口语稿，文字里只留念不出来的东西；
 * 这一轮另写的普通的话只该是"好的，念给你听"这类引子，会收进语音气泡）
 */
export function sendVoiceToolDescription(pace: SpokenPace, waitMinutes: number): string {
  return (
    "用声音跟用户说话：把一段口语稿合成成语音（用户在设置里选的参考音色），作为你的一条消息发进当前会话，用户那边是一个语音气泡，长按「转文字」能看到原文。" +
    "用户打字、但想让他听见的时候用（比如他说「念给我听」「用语音说」）。要让用户听到的话都写进口语稿：像说话一样写，不用 Markdown，" +
    `念出来不超过约 ${pace.maxSeconds} 秒（大约 ${charsOf(pace)} 个字），放不下就分几次发。` +
    "文字里只放念不出来的东西（代码、表格、链接这类），别的话都放进语音；这一轮另写的普通的话只该是「好的，念给你听」这类引子，会收进语音气泡，不单独显示。" +
    `工具等语音合成完才回（最多等约 ${waitMinutes} 分钟，再久就先告诉你还在合成，语音合成好会自己发出去）：发出去了、只发了一部分、没发出去（和原因）都会告诉你，没发出去时照常用文字回复。` +
    "只在用户直接和你说话的那一轮能用；用户发语音的那一轮你的回复本来就会合成语音，不用调。" +
    "relay 只有秘书能用：转述任务、项目负责人的进展时，text 写秘书自己的开场，relay 写负责人那段，运行时合成一条语音，开场用秘书的声音、那段用负责人自己的声音——" +
    "声音是运行时按发信人查的，指定不了；转述的话只写它信里、通知里有的；用户发语音的那一轮要转述也调这个工具（这一轮的语音回复就念这两段）。"
  );
}

/** 发语音工具参数的说明 */
export const SEND_VOICE_PARAM = "要念给用户听的口语稿（要让用户听到的话都写在这里，像说话一样，不用 Markdown）；带 relay 时这里写你自己的开场";

/** 发语音工具 relay 参数的说明 */
export const SEND_VOICE_RELAY_PARAM = "可选：转述任务、项目负责人的进展时才写";
export const SEND_VOICE_RELAY_SOURCE_PARAM = "转述谁：照抄通知里“relay.source 写”后面的编号（任务 t-5、项目 p-1）；用户问某个任务或项目的进展时写它的编号，它要给你来过信或者做完的通知";
export const SEND_VOICE_RELAY_TEXT_PARAM = "负责人那段的口语稿：用负责人的第一人称，只转述它信里、通知里有的，不加别的事；不用 Markdown";

/** 发语音工具的结果 */
export const SEND_VOICE_RESULT = {
  /** 用户这一轮发的是语音（语音轮）、有参考音色：回复本来就会合成 */
  voiceTurn: "用户这一轮发的是语音，你的回复会由运行时合成语音发给用户（已经在合成了），不用再发语音；照常回复就行。",
  /** 这一轮不是用户直接在说话 */
  notDirect: "这一轮不是用户在和你直接说话（是后台在做的任务、定时或事件触发的运行、运行时的通知），发不了语音；要告诉用户的照常写文字。",
  /** 这一轮是定时、事件触发的任务（不属于项目的）的一次运行：这种运行要用 push_voice */
  notDirectRun: `这是定时或事件触发的任务的一次运行，用户没有在和你说话，send_voice 发不了：任务要你用语音告诉用户的（比如念一段话），改用 ${PUSH_VOICE_TOOL}，它把语音发到用户的主线。`,
  nothingToSay: "口语稿里没有念得出来的字，没有发。",
  unspeakable: "口语稿里有代码块、表格、图片或者链接地址这类念不出来的内容，没有发：去掉它们再发（念不出来的照常用文字发）。",
  tooLong: (estimated: number, pace: SpokenPace) => `太长了，没有发：念出来约 ${Math.ceil(estimated)} 秒，缩到 ${pace.maxSeconds} 秒以内（大约 ${charsOf(pace)} 个字）再发，放不下就分几次发。`,
  noReference: "还没有参考音色（用户要先在设置 · 角色与语音里给默认角色上传一段录音），这次发不了语音，已经在待我处理里提示用户去导入；照常用文字回复。",
  done: (seconds: number) => `已经把这段话合成语音发给用户了（约 ${seconds} 秒）：聊天里是一个语音气泡，长按「转文字」能看到原文。文字里只放念不出来的东西（代码、表格、链接），别的话不用再写一遍。`,
  partial: (seconds: number, reason: string) => `语音只发出去了前面一部分（约 ${seconds} 秒；${reason}）。后面没念到的内容要让用户知道的话，照常用文字发。`,
  failed: (reason: string) => `语音没发出去：${reason}。照常用文字回复用户。`,
  /** 这次调用被中止了、守护进程在停：语音照样合成 */
  aborted: "没等到语音合成完（这次调用被中止了）：语音照样在合成，合成好会自己出现在聊天里，不要重发。",
  /** 等了很久（排在别的语音后面、合成得慢）还没合成完：先交回，语音照样合成 */
  stillSynthesizing: "语音还在合成（排在别的语音后面，或者合成得慢）：合成好会自己出现在聊天里，不要重发，接着做别的就行。",
  /** 同一次调用又执行了一遍（幂等键撞了）：语音只发一条 */
  alreadySent: "这次调用的语音已经交给合成了（同一次调用只发一条），合成好会自己出现在聊天里，不要重发。",
  // 转述负责人的进展（relay）
  /** 不是秘书的会话 */
  relayNotSecretary: "只有秘书能转述负责人的进展，你这里不能带 relay，也不能直接给用户发别人的声音：要告诉用户的用 tell_secretary 写给秘书，或者去掉 relay 用你自己的声音说。没有发。",
  /** 通知引起的一轮：source 不是这条通知写着的 */
  relayNotInNotice: (source: string) => `relay.source「${source}」不是这条通知写着的，没有发：照抄这条通知里“relay.source 写”后面的编号；通知里没写的，去掉 relay，用你自己的声音念。`,
  /** 用户问的一轮：这个来源没给秘书来过信或做完的通知 */
  relayNothing: (source: string) => `「${source}」还没给你来过信或者做完的通知，没有可转述的，没有发：去掉 relay，用你自己的声音说你知道的。`,
  /** 两段都合成了：哪段是谁说的（负责人那段不是秘书自己的结论） */
  relayDone: (seconds: number, name: string) => `已经合成一条语音发给用户了（约 ${seconds} 秒）：开场是你说的，后面那段是${name}自己的声音，算它说的，不是你的结论。文字里只放念不出来的东西，别的话不用再写一遍。`,
  /** 只发出去了一部分 */
  relayPartial: (seconds: number, reason: string) => `语音只发出去了前面一部分（约 ${seconds} 秒；${reason}）。没念到的话运行时已经写在会话的说明里了，用户看得到，不用再写一遍。`,
  /** 负责人没有自己的声音：退回一条秘书的语音 */
  relaySingle: (seconds: number) => `负责人没有自己的声音（没配、和你的一样、或者被删了），这两段合成了一条你的语音发给用户了（约 ${seconds} 秒）。文字里只放念不出来的东西，别的话不用再写一遍。`,
  /** 语音轮：这一轮的语音回复念这两段 */
  relayVoiceTurn: "记下了：用户这一轮发的是语音，这一轮的语音回复就念这两段（开场你的声音，后面那段负责人的声音）；不用再发语音，详细内容照常用文字回复。",
} as const;

/**
 * 语音插件运行中停用了，还没按新的装配重新拉起的 agent 在正在跑的一轮里再调口语总结、发语音：交回模型的话
 * （照插件宿主给别的插件的工具包的那层，plugins/host.ts）
 */
export const voiceToolOff = (title: string, tool: string) => `${title}插件没启用：现在用不了 ${tool}（用户停用了这个插件）。如实告诉用户，不要说已经做好了。`;

/** 守护进程（或 agent 子进程）在发语音的调用执行到一半时重启了：会话里补上的结果（经 interruptedToolResults） */
export const SEND_VOICE_INTERRUPTED = `${INTERRUPTED_PREFIX}这条语音已经交给运行时合成，会自己补发出来（发不出去时会话里有说明），不要重发。`;
// @i18n-ignore-end

// ───────────── 定时、事件触发的任务运行时往主线发语音（push-voice.ts） ─────────────

/** "往主线发语音"工具，和它在调用记录里的名字（名字是数据契约，在内核的 voice-records/names.ts） */
export { PUSH_VOICE_TOOL };
export const pushVoiceTitle = () => t("voice.tools.pushVoice");

/** 主线里语音前面那一行说明：哪个任务的第几次运行发来的（name 是"t-5「早安问候」第 3 次运行"） */
export const pushedNote = (name: string) => t("voice.notes.pushed", { name });

// @i18n-ignore-start model：往主线发语音工具的说明、参数、结果

/** 往主线发语音工具的说明：waitMinutes 是最多等合成多久，perHour 是每小时最多几条（配置 voice.push.maxPerHour） */
export function pushVoiceToolDescription(pace: SpokenPace, waitMinutes: number, perHour: number): string {
  return (
    "定时、事件触发的任务运行时主动给用户发一条语音：把一段口语稿合成成语音（用你自己的声音，和你平时用 send_voice 一样），投到用户的主线（用户和秘书说话的那个会话），" +
    "用户在手机、电脑上收到一个语音气泡，点开就能听，长按「转文字」能看到原文。" +
    "只在你正在做这个任务的一次运行时能用（运行时发来“第 N 次运行”那条通知的那一轮）：任务要你到点用语音跟用户说的（比如早安问候、念天气、念日报）用它；用户直接和你说话时用 send_voice。" +
    `口语稿像说话一样写，不用 Markdown，不放代码、表格、链接，念出来不超过约 ${pace.maxSeconds} 秒（大约 ${charsOf(pace)} 个字），放不下就分几次发；` +
    `一次运行可以发几条，所有任务加起来每小时最多 ${perHour} 条。` +
    `工具等语音合成完才回（最多等约 ${waitMinutes} 分钟，再久就先告诉你还在合成，合成好会自己发出去）：发出去了（发到哪、多长、合成用了多久）、没发出去（和原因）都会告诉你。` +
    "没发出去不算这次运行失败：照常做完，在最后的结果里写一句语音没发成和原因。" +
    "session 不写就是用户的主线（secretary）；写你自己的会话（maintainer: 加你的 agent id）就发在任务详情里。" +
    "relay 可选：要秘书先开场、再接你自己的声音时写——text 写秘书的开场（一两句：哪个任务、接下来是它自己说），relay.source 写你这个任务的编号，relay.text 写你那段（第一人称）；" +
    "声音由运行时定，你指定不了，你没有自己的声音时两段连成一条秘书的语音。"
  );
}

/** 往主线发语音工具参数的说明 */
export const PUSH_VOICE_PARAM = "要念给用户听的口语稿（像说话一样，不用 Markdown）；带 relay 时这里写秘书的开场";
export const PUSH_VOICE_SESSION_PARAM = "投到哪个会话：不写或写 secretary 是用户的主线；写你自己的会话（maintainer: 加你的 agent id）发在任务详情里";
export const PUSH_VOICE_RELAY_PARAM = "可选：要秘书先开场、再接你自己的声音时才写";
export const PUSH_VOICE_RELAY_SOURCE_PARAM = "你这个任务的编号（运行通知里写着，比如 t-5）";
export const PUSH_VOICE_RELAY_TEXT_PARAM = "你那段的口语稿：用你自己的第一人称，不用 Markdown";

/** 发到哪了（结果里写） */
export const PUSH_VOICE_WHERE = { secretary: "用户的主线", own: "任务自己的会话" } as const;

/** 往主线发语音工具的结果：成功写发到哪、多长、合成用了多久；没发的写原因（isError） */
export const PUSH_VOICE_RESULT = {
  /** 秘书调的 */
  secretary: `${PUSH_VOICE_TOOL} 只给定时、事件触发的任务运行时用，你是秘书，没有发：和用户说话时要发语音用 ${SEND_VOICE_TOOL}（用户直接和你说话的那一轮、开了跑完自动播报的通知那一轮能用）。`,
  /** 项目内部的运行 */
  projectRun: `这是项目内部的运行（属于项目的定时、事件触发的任务），${PUSH_VOICE_TOOL} 只给不属于项目的任务用，没有发：要让用户知道的照常写进这次的结果。`,
  /** 不在运行里 */
  notInRun: `你现在不在定时、事件触发的任务的一次运行里（这一轮是用户在和你说话，或者别的通知），${PUSH_VOICE_TOOL} 用不了，没有发：用户直接和你说话时用 ${SEND_VOICE_TOOL}。`,
  badSession: (own: string) => `session 只能是 secretary（用户的主线，不写就是它）或者你自己的会话 ${own}，没有发。`,
  relayNotOwn: (source: string) => `relay.source 只能写你这个任务的编号 ${source}，没有发。`,
  tooMany: (perHour: number, minutes: number) => `所有任务加起来每小时最多发 ${perHour} 条语音，这一小时已经发满了，没有发：大约 ${minutes} 分钟后才能再发。这次要说的照常写进结果。`,
  noReference: "还没有参考音色（用户要先在设置 · 角色与语音里给默认角色上传一段录音），这次发不了语音，已经在待我处理里提示用户去导入；要说的照常写进结果。",
  nothingToSay: "口语稿里没有念得出来的字，没有发。",
  unspeakable: "口语稿里有代码块、表格、图片或者链接地址这类念不出来的内容，没有发：去掉它们再发（念不出来的照常写进结果）。",
  tooLong: (estimated: number, pace: SpokenPace) => `太长了，没有发：念出来约 ${Math.ceil(estimated)} 秒，缩到 ${pace.maxSeconds} 秒以内（大约 ${charsOf(pace)} 个字）再发，放不下就分几次发。`,
  done: (where: string, seconds: number, synthesized: number) => `ok：已经把这段话合成语音发到${where}了（语音约 ${seconds} 秒，合成用了 ${synthesized} 秒），用户点开就能听。`,
  /** 带 relay、两段都合成了 */
  relayDone: (where: string, seconds: number, synthesized: number) => `ok：已经合成一条语音发到${where}了（语音约 ${seconds} 秒，合成用了 ${synthesized} 秒）：开场是秘书的声音，后面那段是你自己的声音。`,
  /** 带 relay、你没有自己的声音：连成一条秘书的语音 */
  relaySingle: (where: string, seconds: number, synthesized: number) => `ok：你没有自己的声音（没配、和秘书的一样、或者被删了），两段连成一条秘书的语音发到${where}了（语音约 ${seconds} 秒，合成用了 ${synthesized} 秒）。`,
  partial: (where: string, seconds: number, reason: string) => `语音只发出去了前面一部分（发到${where}，约 ${seconds} 秒；${reason}）。没念到的内容照常写进结果。`,
  failed: (reason: string) => `语音没发出去：${reason}。这不算这次运行失败：照常做完，在最后的结果里写一句语音没发成和原因。`,
  stillSynthesizing: "语音还在合成（排在别的语音后面，或者合成得慢）：合成好会自己发出去，不要重发，接着做别的就行。",
  aborted: "没等到语音合成完（这次调用被中止了）：语音照样在合成，合成好会自己发出去，不要重发。",
  alreadySent: "这次调用的语音已经交给合成了（同一次调用只发一条），合成好会自己发出去，不要重发。",
} as const;

/**
 * 这次运行里往主线发语音被拒的原因（记在 skipped 的语音对象上；这次运行做完时交给秘书的通知里写"没发成：原因"），
 * 短短一句
 */
export const PUSH_VOICE_SKIPPED = {
  badSession: "session 写的不是用户的主线，也不是任务自己的会话",
  relayNotOwn: "relay.source 写的不是这个任务的编号",
  tooMany: (perHour: number) => `超过了每小时最多 ${perHour} 条的上限`,
  noReference: "还没有参考音色",
  unspeakable: "口语稿里有代码、表格、链接这类念不出来的内容",
  nothingToSay: "口语稿里没有念得出来的字",
  tooLong: (estimated: number, pace: SpokenPace) => `口语稿太长（念出来约 ${Math.ceil(estimated)} 秒，上限 ${pace.maxSeconds} 秒）`,
} as const;

/** 守护进程（或 agent 子进程）在往主线发语音的调用执行到一半时重启了：会话里补上的结果（经 interruptedToolResults） */
export const PUSH_VOICE_INTERRUPTED = `${INTERRUPTED_PREFIX}这条语音已经交给运行时合成，会自己发到用户那边（发不出去时那边有说明），不要重发。`;
// @i18n-ignore-end

/**
 * 模型预热：合成模型的状态里的说明（设置 · 语音里显示）。queued：合成的预热排在识别模型的后面（不同时往显卡里加载）；
 * needsReference：还没有参考音色，没法用实际会用的音色试合成；busy：试合成碰上服务忙（503），隔一会儿（按探活的间隔）再试
 */
export const SPEECH_WARMUP_TEXT = tTable({
  queued: "voice.warmup.queued",
  needsReference: "voice.warmup.needsReference",
  busy: "voice.warmup.busy",
});
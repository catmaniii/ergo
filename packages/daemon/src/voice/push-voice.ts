// 定时、事件触发的任务运行时往主线发语音："往主线发语音"工具 push_voice({ text, session?, relay? })（489）。
// 用户的定时任务（"每天 08:30 发一条早安问候"、"每晚念一段日报"）每次运行是运行时自己拉起的一轮，没有用户的话，send_voice 一律不放行；
// 这个工具让执行它的 agent 把一段口语稿合成成语音，主动投到用户的主线（秘书的会话），气泡和 send_voice 发的一个样子。
// - 装配：和 send_voice 一起由语音插件放进每个和用户说话的会话（conversation/session-tools.ts 的 conversationTools），工具列表固定
//   （提示词前缀缓存不受影响），能不能发在调用时现查（来源校验）：只有执行一个不属于项目的定时 / 事件触发任务的 agent
//   （任务自己的 agent tm-<n>，以前的定时作业自己的负责人 jm-<n>），在这个任务的一次运行里（这一轮处理的是那次运行交给它的通知、
//   收尾提醒；定时、事件触发、"立即运行一次"手动触发的都算）才发。查法在内核的触发底座（ScheduledJobs.runOfCall，经 KERNEL.scheduledJobs）。
//   秘书、不在运行里（用户在任务详情里说话的一轮、别的通知）、项目内部的运行返回清楚的原因，不发、不记。
// - 投到哪（session）：默认 secretary（用户的主线）；也可以是调用者自己的会话（maintainer:<agent id>，任务详情里）；别的返回原因。
// - 声音：不带 relay 用调用者自己的声音（voiceOf(它的会话)：它的角色配的，没配跟全局默认，和它平时用 send_voice 一样）。
//   带 relay 照 send_voice 转述的规矩：text 是开场、用秘书的声音，relay.text 用调用者自己的声音（ownVoiceOf，和秘书现在用的比），
//   relay.source 只认调用者自己的任务编号；调用者没有自己的声音时连成一条秘书的语音。没有参考音色：返回原因，待我处理里提示去导入
//   （和 send_voice 同一条）。
// - 口语稿、长度：和 send_voice 同一套（speakable、estimateSpeechSeconds、voice.reply 的上限），念不出来、太长的返回原因，工具里不截。
// - 每小时的条数（配置 voice.push.maxPerHour，默认 10）：滚动一小时内所有任务推的条数（送去合成的都算，合成失败的也算），
//   从 agent 语音的视图里数（事件日志派生的，重启不清零），时间按守护进程的时钟；超了返回原因，写明大约多久以后能再发。
// - 合成和投递：走 voice-synthesis.ts 那一半（排队、分段推送、入库、追加 tts_audio 消息、失败说明、重启重做），不另接语音服务。
//   语音对象 mode 是 tool、带 pushed（谁、哪次运行），一建出 coversReply 就是 false、没有 turnSeq：不挂在主线正在进行的那一轮上
//   （秘书正和用户说话时推来的，那一轮的文字照常显示），不叫醒秘书、不排进它的输入队列。投到主线的，同一事务在语音前面放一行
//   给人看的系统说明（"t-5「早安问候」第 3 次运行发来一条语音"，折成一行的那种），看得出是哪个任务发的；投到自己会话的不放。
//   最多等 SEND_VOICE_WAIT_MS（send_voice 的那个）：等不完先交回"还在合成"。结果照需求文档的 ok / reason / durationMs 写给模型看：
//   成功写发到哪、多长、合成用了多久；没发成的 isError 加原因，告诉它这不算这次运行失败、写进结果。
// - 这次运行里被拒的（session 不对、relay.source 不对、超了条数、没有参考音色、念不出来、太长）也记一条语音对象：状态 skipped、
//   error 是原因，放在调用者自己的会话频道上（聊天里不出现）——这次运行做完时交给秘书的任务做完的通知（secretary/task-done.ts）
//   据此由运行时写明"往主线发了 N 条语音"或者"没发成：原因"，不靠 agent 自己记得说。
// - 守卫：不落入任何关注类别、不弹审批；每次多发一条消息，不是只读或幂等；被杀时语音由合成那边重启重做（recoveredByController），
//   调用者的会话里那次调用补上"会自己发过去、不要重发"（interruptedResults）。
// - 日志只写字数、参考音色的 id、参考录音的文件名、哪个任务的哪次运行；不写正文、不写参考录音的完整路径（和 send_voice 一样）。
import path from "node:path";
import { randomUUID } from "node:crypto";
import { type AgentVoiceEventPayload, type AgentVoiceRecord, CHANNELS, type ConversationId, EVENT_TYPES, maintainerChannel, Type } from "@ergo/protocol";
import { defineHostTool, type HostTool, type HostToolOutput } from "../agent-manager/host-tools.ts";
import { buildMessage } from "../conversation/messages.ts";
import { inputOf } from "../conversation/views.ts";
import type { EventStore } from "../events/event-store.ts";
import type { InterruptedToolResult } from "../runtime/index.ts";
import type { RunOfCall } from "../scheduled-jobs/index.ts";
import { type Clock, clockIso } from "../scheduler/clock.ts";
import { recentPushedVoices } from "../voice-records/index.ts";
import { agentIdOfConversation, type OwnVoice } from "./agent-voice-ref.ts";
import type { ReferenceVoices, ResolvedReferenceVoice } from "./reference-voices.ts";
import { type RelayedSpeech, SEND_VOICE_WAIT_MS, secondsOf, settledWithin } from "./send-voice.ts";
import { estimateSpeechSeconds, type SpokenPace, speakable } from "./spoken-text.ts";
import {
  PUSH_VOICE_INTERRUPTED,
  PUSH_VOICE_PARAM,
  PUSH_VOICE_RELAY_PARAM,
  PUSH_VOICE_RELAY_SOURCE_PARAM,
  PUSH_VOICE_RELAY_TEXT_PARAM,
  PUSH_VOICE_RESULT,
  PUSH_VOICE_SESSION_PARAM,
  PUSH_VOICE_SKIPPED,
  PUSH_VOICE_TOOL,
  PUSH_VOICE_WHERE,
  pushedNote,
  pushVoiceTitle,
  pushVoiceToolDescription,
} from "./texts.ts";
import type { VoiceSynthesis } from "./voice-synthesis.ts";

/** 每小时的条数按多长的窗口数（毫秒）：滚动一小时 */
const PUSH_WINDOW_MS = 60 * 60_000;

/** 守护进程重启后给调用者的会话补结果时，看它最近推的几条（被中断的那次调用一定在最后一轮里） */
const INTERRUPTED_LOOKBACK = 20;

export interface PushVoiceOptions {
  store: EventStore;
  references: ReferenceVoices;
  /** 这个会话里说话的 agent 现在用哪个参考音色（自己配的覆盖全局，没配 / 被删了跟全局默认）；不给时用 references.current */
  voiceOf?: (conversation: ConversationId) => ResolvedReferenceVoice | undefined;
  /** 一个 agent 的角色名（转文字时写）；不给时用 agent id */
  speakerName?: (agentId: string) => string;
  /** 这个 agent 自己的声音：没有是 undefined，这时带 relay 的连成一条秘书的语音；不给就是都没有 */
  ownVoiceOf?: (agentId: string) => OwnVoice | undefined;
  /** 念多快、多长算长（配置里的 voice.reply） */
  pace: SpokenPace;
  synthesis: VoiceSynthesis;
  /** 这次调用在哪次运行里（内核的 ScheduledJobs.runOfCall）；不给是都不在（一律不发） */
  runOf?: (agentId: string | undefined, inputMessageId: string | undefined) => RunOfCall;
  /** 滚动一小时最多推几条（配置 voice.push.maxPerHour） */
  maxPerHour: number;
  /** 数每小时的条数、记语音对象建出的时刻按它（测试里换成手动拨的） */
  clock: Clock;
  /** 没有参考音色：待我处理里提示去导入 */
  announceMissing(): void;
  /** 最多等合成多久就先交回"还在合成"（毫秒）；不给是 SEND_VOICE_WAIT_MS */
  waitMs?: number;
  log(line: string): void;
}

export interface PushVoice {
  tool: HostTool;
  /** 守护进程（或 agent 子进程）重启后，给调用者的会话里被中断的往主线发语音调用补上的结果：键是工具调用 id */
  interruptedResults(conversation: string): Record<string, InterruptedToolResult>;
}

/** 一条工具调用只建一条语音对象（和发语音工具同一种键：调用 id 各不相同） */
const createdKey = (toolCallId: string) => `agent-voice:tool:${toolCallId}`;
/** 主线里语音前面那一行说明：一条调用一行 */
const noteKey = (toolCallId: string) => `push-voice-note:${toolCallId}`;

/** 合成的结局交回 agent 的话（照需求文档：ok、原因、合成用了多久）；relayed 是这次带了 relay */
function outcomeText(voice: AgentVoiceRecord | undefined | "still", where: string, relayed: boolean): HostToolOutput {
  if (voice === "still") return { text: PUSH_VOICE_RESULT.stillSynthesizing };
  switch (voice?.status) {
    case "done": {
      const seconds = secondsOf(voice.durationMs);
      const synthesized = secondsOf(voice.elapsedMs);
      if (voice.parts) return { text: PUSH_VOICE_RESULT.relayDone(where, seconds, synthesized) };
      return { text: relayed ? PUSH_VOICE_RESULT.relaySingle(where, seconds, synthesized) : PUSH_VOICE_RESULT.done(where, seconds, synthesized) };
    }
    case "partial":
      return { text: PUSH_VOICE_RESULT.partial(where, secondsOf(voice.durationMs), voice.error ?? "") };
    case "failed":
      return { text: PUSH_VOICE_RESULT.failed(voice.error ?? ""), isError: true };
    default:
      return { text: PUSH_VOICE_RESULT.aborted };
  }
}

export function createPushVoice(options: PushVoiceOptions): PushVoice {
  const { store, references, pace, synthesis, clock, log } = options;
  const waitMs = options.waitMs ?? SEND_VOICE_WAIT_MS;
  const voiceOf = (conversation: ConversationId) => options.voiceOf?.(conversation) ?? references.current();

  /** 这次调用在哪次运行里：触发底座还没接上（不该发生）当作不在 */
  const runOf = (agentId: string | undefined, inputMessageId: string | undefined): RunOfCall => {
    try {
      return options.runOf?.(agentId, inputMessageId) ?? { kind: "none" };
    } catch (err) {
      log(`往主线发语音：查不了这次调用在不在运行里（${err instanceof Error ? err.message : String(err)}），当作不在`);
      return { kind: "none" };
    }
  };

  /** 滚动一小时里推的条数满了：还要等多少分钟才能再发；没满是 undefined */
  const fullFor = (): number | undefined => {
    const recent = recentPushedVoices(store.reader, options.maxPerHour);
    if (recent.length < options.maxPerHour) return undefined;
    // 最近 maxPerHour 条里最早的那条出了窗口才空出一条
    const freedAt = Date.parse(recent.at(-1)!.createdAt) + PUSH_WINDOW_MS;
    const left = freedAt - clock.now();
    return left > 0 ? Math.max(1, Math.ceil(left / 60_000)) : undefined;
  };

  /** 带 relay 的两段 → 这次合成什么：调用者没有自己的声音时连成一条秘书的语音（照 send_voice 的转述） */
  const relayedSpeech = (agentId: string, secretary: ResolvedReferenceVoice, opening: string, relayed: string): RelayedSpeech => {
    const text = `${opening}\n${relayed}`;
    const own = options.ownVoiceOf?.(agentId);
    if (!own) return { text };
    return {
      text,
      parts: [
        { text: opening, referenceVoice: { id: secretary.id, name: secretary.name }, speaker: { agentId: CHANNELS.secretary, name: options.speakerName?.(CHANNELS.secretary) ?? CHANNELS.secretary } },
        { text: relayed, referenceVoice: { id: own.reference.id, name: own.reference.name }, speaker: { agentId, name: own.name } },
      ],
    };
  };

  const tool = defineHostTool({
    name: PUSH_VOICE_TOOL,
    title: pushVoiceTitle(),
    description: pushVoiceToolDescription(pace, Math.max(1, Math.round(waitMs / 60_000)), options.maxPerHour),
    parameters: Type.Object(
      {
        text: Type.String({ minLength: 1, description: PUSH_VOICE_PARAM }),
        session: Type.Optional(Type.String({ description: PUSH_VOICE_SESSION_PARAM })),
        relay: Type.Optional(
          Type.Object(
            { source: Type.String({ minLength: 1, description: PUSH_VOICE_RELAY_SOURCE_PARAM }), text: Type.String({ minLength: 1, description: PUSH_VOICE_RELAY_TEXT_PARAM }) },
            { additionalProperties: false, description: PUSH_VOICE_RELAY_PARAM },
          ),
        ),
      },
      { additionalProperties: false },
    ),
    // 每调用一次多发一条语音消息；被杀时由合成那边重启重做（不当成说不清做没做完）
    readOnlyOrIdempotent: false,
    recoveredByController: true,
    async run({ text, session, relay }, call) {
      const agentId = call.agentId;
      // 来源校验：秘书、项目内部的运行、不在运行里的不发、不记
      if (agentId === CHANNELS.secretary) return { text: PUSH_VOICE_RESULT.secretary, isError: true };
      const run = runOf(agentId, call.inputMessageId);
      if (run.kind === "project") return { text: PUSH_VOICE_RESULT.projectRun, isError: true };
      if (run.kind !== "run" || agentId === undefined || call.inputMessageId === undefined) return { text: PUSH_VOICE_RESULT.notInRun, isError: true };
      const inputMessageId = call.inputMessageId;
      const own = maintainerChannel(agentId);
      const pushed: NonNullable<AgentVoiceRecord["pushed"]> = { agentId, jobId: run.jobId, runId: run.runId, ...(run.taskId === undefined ? {} : { taskId: run.taskId }) };
      const time = clockIso(clock);
      /**
       * 这次运行里被拒：记一条 skipped 的语音对象（原因给这次运行做完时的通知用；在调用者自己的会话频道上，聊天里不出现），
       * 交回 agent 原因
       */
      const refuse = (reason: string, answer: string): HostToolOutput => {
        const voice: AgentVoiceRecord = {
          id: `av-${randomUUID()}`,
          conversation: own,
          scope: inputOf(store.reader, inputMessageId)?.scope ?? {},
          inputMessageId,
          replyMessageIds: [],
          mode: "tool",
          coversReply: false,
          toolCallId: call.toolCallId,
          pushed,
          status: "skipped",
          error: reason,
          createdAt: time,
          updatedAt: time,
          version: 1,
        };
        const payload: AgentVoiceEventPayload = { voice };
        store.append({ channel: own, type: EVENT_TYPES.agentVoice, payload, idempotencyKey: createdKey(call.toolCallId) });
        log(`任务 ${run.taskId ?? run.jobId} 的 ${run.runId} 想往主线发语音，没发：${reason}`);
        return { text: answer, isError: true };
      };

      const target = session?.trim() || CHANNELS.secretary;
      if (target !== CHANNELS.secretary && target !== own) return refuse(PUSH_VOICE_SKIPPED.badSession, PUSH_VOICE_RESULT.badSession(own));
      if (relay && relay.source.trim() !== run.source) return refuse(PUSH_VOICE_SKIPPED.relayNotOwn, PUSH_VOICE_RESULT.relayNotOwn(run.source));
      const wait = fullFor();
      if (wait !== undefined) return refuse(PUSH_VOICE_SKIPPED.tooMany(options.maxPerHour), PUSH_VOICE_RESULT.tooMany(options.maxPerHour, wait));
      // 声音：不带 relay 是调用者自己的；带 relay 的开场是秘书的
      const reference = relay ? voiceOf(CHANNELS.secretary) : voiceOf(own);
      if (!reference) {
        log("定时任务想往主线发语音，但还没有导入任何参考音色：这次没发");
        options.announceMissing();
        return refuse(PUSH_VOICE_SKIPPED.noReference, PUSH_VOICE_RESULT.noReference);
      }
      const spoken = speakable(text);
      const relayed = relay ? speakable(relay.text) : undefined;
      if (spoken.unspeakable || relayed?.unspeakable) return refuse(PUSH_VOICE_SKIPPED.unspeakable, PUSH_VOICE_RESULT.unspeakable);
      if (!spoken.text || relayed?.text === "") return refuse(PUSH_VOICE_SKIPPED.nothingToSay, PUSH_VOICE_RESULT.nothingToSay);
      // 两段加起来算长度
      const estimated = estimateSpeechSeconds(`${spoken.text}${relayed?.text ?? ""}`, pace);
      if (estimated > pace.maxSeconds) return refuse(PUSH_VOICE_SKIPPED.tooLong(estimated, pace), PUSH_VOICE_RESULT.tooLong(estimated, pace));
      const speech: RelayedSpeech = relayed ? relayedSpeech(agentId, reference, spoken.text, relayed.text) : { text: spoken.text };

      const toMain = target === CHANNELS.secretary;
      const conversation: ConversationId = toMain ? CHANNELS.secretary : own;
      const voice: AgentVoiceRecord = {
        id: `av-${randomUUID()}`,
        conversation,
        // 主线里的不归任务（和任务做完的通知一样）；任务自己的会话里的照这次运行的归属
        scope: toMain ? {} : (inputOf(store.reader, inputMessageId)?.scope ?? {}),
        inputMessageId,
        replyMessageIds: [],
        mode: "tool",
        // 不挂在那边的哪一轮上：那一轮另写的文字照常显示
        coversReply: false,
        toolCallId: call.toolCallId,
        pushed,
        text: speech.text,
        referenceVoice: { id: reference.id, name: reference.name },
        ...(speech.parts ? { parts: speech.parts } : {}),
        status: "synthesizing",
        createdAt: time,
        updatedAt: time,
        version: 1,
      };
      const payload: AgentVoiceEventPayload = { voice };
      // 主线里先放一行谁发来的（给人看的系统说明，不排进秘书的输入队列），再是这条语音
      const note = toMain ? [buildMessage({ conversation, speaker: "system", parts: [{ type: "text", text: pushedNote(run.name) }] }, { idempotencyKey: noteKey(call.toolCallId) }).event] : [];
      const results = store.appendBatch([...note, { channel: conversation, type: EVENT_TYPES.agentVoice, payload, idempotencyKey: createdKey(call.toolCallId) }]);
      if (results.at(-1)!.duplicate) return { text: PUSH_VOICE_RESULT.alreadySent };
      log(
        `任务 ${run.taskId ?? run.jobId} 的 ${run.runId} 往${toMain ? "主线" : "自己的会话"}发语音（agent 语音 ${voice.id}）：${[...speech.text].length} 字，参考音色 ${reference.id}（${path.basename(reference.audioPath)}）` +
          `${speech.parts ? `，后面一段用 ${speech.parts[1]!.referenceVoice.id}` : ""}`,
      );
      synthesis.enqueue(voice.id);
      return outcomeText(await settledWithin(synthesis, voice.id, call.signal, waitMs), toMain ? PUSH_VOICE_WHERE.secretary : PUSH_VOICE_WHERE.own, relay !== undefined);
    },
  });

  return {
    tool,
    interruptedResults(conversation) {
      const agentId = agentIdOfConversation(conversation);
      if (agentId === undefined) return {};
      return Object.fromEntries(
        recentPushedVoices(store.reader, INTERRUPTED_LOOKBACK, agentId).flatMap((v) => (v.toolCallId === undefined ? [] : [[v.toolCallId, { text: PUSH_VOICE_INTERRUPTED, isError: false }]])),
      );
    },
  };
}

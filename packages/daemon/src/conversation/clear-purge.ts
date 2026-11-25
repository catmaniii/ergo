// 清空当前对话就是彻底删除（479，ADR-0008 的补充）：这个会话里分隔线之前的全部彻底删除，复用彻底删除的那一套
// （改写函数表、删除参与方登记表 deletion/participants.ts 的 CONVERSATION_CLEAR），不另起一套。
// - 会话这一份（这里登记）：会话频道上序号不大于 through 的事件——消息整条换成"已删除"标记（工具调用记录只换参数摘要、结果摘要，
//   ADR-0008"不改坏状态"），时间线记录、操作记录、用户的语音、agent 的语音、排队的消息、会话树、申请撤回只换带原话的字段；
//   回合开始和结束、模型重试、阶段记号、已经有的 messages_purged 这些没有原话的不动。排着、带到新的一段的输入（carried）原来那条照删，
//   它的语音对象不动（抄过去的那条还用）。同一事务追加一条带 clearedThrough 的 messages_purged：消息 id、素材 id、要删的媒体
//   （消息里的附件和录音、agent 合成的音频）——前端据此把这一段整个丢掉，媒体没人引用就删（memory/after-purge.ts）；
// - 守卫接入的那一份（guard-runtime/deletion.ts）：这个会话里的工具调用另存的完整内容、有了决定的审批、效果日志、执行记录、
//   "中断不确定"的事项，只换带原话的字段；
// - 素材库那一份（memory/deletion-participants.ts）：这个会话的素材照彻底删除（记忆命令的出处 conversation_clear），
//   用到它们的结论照彻底删除那套处理（推理库：复核、退回、只靠它的撤回，证据真删）。
// planConversationClear 只算出这一次的改写单、追加的事件（不提交）；由会话（agent-session.ts 的 clearWhenIdle）连同分隔线、
// 抄过去的输入在同一个事务里提交。旧的会话文件由会话在子进程停下之后整份删掉（agent 管家的 clearSessions）。
import {
  type AgentVoiceEventPayload,
  type ConversationId,
  EVENT_TYPES,
  type MessageEnvelope,
  type MessageEventPayload,
  type MessageQueueEventPayload,
  type MessagesPurgedEventPayload,
  type VoiceEventPayload,
} from "@ergo/protocol";
import { CONVERSATION_CLEAR, type DeletionParticipants, type DeletionResult, liveEvents } from "../deletion/participants.ts";
import type { EventStore, StoredEvent } from "../events/event-store.ts";
import type { Material } from "../materials/index.ts";
import { queueEventSeq } from "./message-queue.ts";
import { getMessage, lastClearMarker } from "./views.ts";

/** 会话频道上带原话、清空时按改写函数表只换带原话的字段的事件类型（消息整条换成标记也在改写函数里） */
const REWRITTEN_TYPES: ReadonlySet<string> = new Set([
  EVENT_TYPES.message,
  EVENT_TYPES.timelineRecord,
  EVENT_TYPES.quickActionExecuted,
  EVENT_TYPES.voice,
  EVENT_TYPES.agentVoice,
  EVENT_TYPES.messageQueue,
  EVENT_TYPES.sessionBranch,
  EVENT_TYPES.effectUndoRequested,
]);

/** 一次清空：哪个会话、哪个 agent、会话频道上到哪（含）、排着要带到新的一段的输入（消息 id）和它们的语音对象 */
export interface ConversationClearRequest {
  conversation: string;
  agentId: string;
  through: number;
  carried: ReadonlySet<string>;
  carriedVoices: ReadonlySet<string>;
}

export interface ConversationClearDeps {
  participants: Pick<DeletionParticipants, "plan">;
  /** 这个会话的素材（素材库按会话找，同记忆 · 素材 · 成批删除的"按会话"） */
  materialsOf(conversation: string): readonly Material[];
  now(): string;
}

/** 清空时随着彻底删除的素材：这个会话的，带到新的一段的语音的素材除外（语音事件不重新追加，删了就不回来） */
function clearedMaterials(deps: Pick<ConversationClearDeps, "materialsOf">, conversation: string, carriedVoices: ReadonlySet<string>): Material[] {
  return deps.materialsOf(conversation).filter((m) => m.ref.recordId === undefined || !carriedVoices.has(m.ref.recordId));
}

/** 现在点清空会随着彻底删除几条素材（⚙ 的确认框里写） */
export function clearedMaterialCount(deps: Pick<ConversationClearDeps, "materialsOf">, conversation: string): number {
  return clearedMaterials(deps, conversation, new Set()).length;
}

/**
 * 这一次清空要改写的、同一事务追加的、提交之后做的（没登记改写函数的事件类型在这里抛错，整个清空被拒）。
 * 带 clearedThrough 的那条 messages_purged 挪到最后：素材的记忆命令先追加，素材库先删掉素材，媒体清理（after-purge.ts）
 * 看到它时这些素材已经不引用附件了
 */
export function planConversationClear(deps: ConversationClearDeps, request: ConversationClearRequest): DeletionResult {
  const materials = clearedMaterials(deps, request.conversation, request.carriedVoices);
  const plan = deps.participants.plan(CONVERSATION_CLEAR, { ...request, materials }, { deletedAt: deps.now(), materialIds: new Set(materials.map((m) => m.id)) });
  const isClear = (e: (typeof plan.events)[number]) => e.channel === request.conversation && e.type === EVENT_TYPES.messagesPurged && (e.payload as MessagesPurgedEventPayload).clearedThrough !== undefined;
  return { ...plan, events: [...plan.events.filter((e) => !isClear(e)), ...plan.events.filter(isClear)] };
}

/** 一条消息里引用的媒体（图片、文件、录音） */
function mediaOfMessage(event: StoredEvent): string[] {
  return (event.payload as MessageEventPayload).message.parts.flatMap((p) => ("mediaId" in p && typeof p.mediaId === "string" ? [p.mediaId] : []));
}

/** 会话模块登记的参与方：清空当前对话时会话频道上的事件（见文件开头） */
export function registerConversationClearDeletion(participants: Pick<DeletionParticipants, "register">): () => void {
  return participants.register(CONVERSATION_CLEAR, {
    owner: "conversation",
    join: ({ conversation, through, carried, carriedVoices, materials }, plan) => ({
      claim() {
        const messages: MessagesPurgedEventPayload["messages"] = [];
        const media = new Set<string>();
        const keep = new Set<string>();
        // 现在排着的队（最新那条 message_queue）还有没交出去的：留着，交出去时照它（清空在闲着时做，排着的这时已经交出去了，这里只是兜底）
        const queueSeq = queueEventSeq(plan.store.reader, conversation as ConversationId);
        for (const event of liveEvents(plan.store.read(conversation))) {
          if (event.seq > through) break;
          if (!REWRITTEN_TYPES.has(event.type)) continue;
          if (event.type === EVENT_TYPES.messageQueue && event.seq === queueSeq && (event.payload as MessageQueueEventPayload).queue.length > 0) continue;
          if (event.type === EVENT_TYPES.message) {
            const messageId = (event.payload as MessageEventPayload).message.id;
            messages.push({ seq: event.seq, messageId });
            // 带到新的一段的那条：附件、录音抄过去的那条还引用着，不删
            for (const mediaId of mediaOfMessage(event)) (carried.has(messageId) ? keep : media).add(mediaId);
          } else if (event.type === EVENT_TYPES.voice) {
            const { voice } = event.payload as VoiceEventPayload;
            if (carriedVoices.has(voice.id)) continue;
            media.add(voice.mediaId);
          } else if (event.type === EVENT_TYPES.agentVoice) {
            const { voice } = event.payload as AgentVoiceEventPayload;
            if (voice.mediaId !== undefined) media.add(voice.mediaId);
          }
          plan.rewrite(event);
        }
        const payload: MessagesPurgedEventPayload = {
          messages,
          materialIds: materials.map((m) => m.id),
          toolCallIds: [],
          mediaIds: [...media].filter((id) => !keep.has(id)),
          deletedAt: plan.context.deletedAt,
          clearedThrough: through,
        };
        plan.append("conversations", { channel: conversation, type: EVENT_TYPES.messagesPurged, payload });
      },
    }),
  });
}

/** 这条消息是不是清空之后只留一行的分隔线（479 起的清空：分隔线之前的全部彻底删除了） */
export function isPurgedClearMarker(message: Pick<MessageEnvelope, "parts"> | undefined): boolean {
  return message?.parts.some((p) => p.type === "conversation_cleared" && p.purged === true) === true;
}

/**
 * 最近一次清空是彻底删除的（479）：那条分隔线在会话频道上的序号——它之前的全部已经删了，往上翻、第一次订阅的补发都到它为止
 * （history.ts）；最近一次清空不是彻底删除的（以前的）、没清空过是 0
 */
export function purgedClearSeq(store: Pick<EventStore, "reader" | "readGlobal">, conversation: ConversationId): number {
  const cleared = lastClearMarker(store.reader, conversation);
  if (!cleared || !isPurgedClearMarker(getMessage(store.reader, cleared.messageId))) return 0;
  const [event] = store.readGlobal(cleared.globalSeq - 1, 1);
  return event?.globalSeq === cleared.globalSeq ? event.seq : 0;
}

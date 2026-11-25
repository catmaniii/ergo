// 彻底删除时会话里的消息事件、时间线记录怎么改写（登记进记忆模块的改写函数表）：
// - 用户的消息（以及别的带原话的消息）：整条换成"已删除"标记，原文一个字不留；
// - 工具调用记录（守卫接入：只有工具调用 part 的消息）：只把参数摘要、结果摘要换成删除标记，
//   工具名、命中的类别、判定、结果（done / blocked……）不变——界面上仍是一次工具调用，只是看不到原话；
//   调用记忆的结构化部分里的为什么查、查了什么同样换掉。
// 清空当前对话（479）连会话频道上别的带原话的事件一起改（照 ADR-0008 只换带原话的字段，结构不变）：
// - 排队的消息（message_queue）：整队里每条消息的内容换成一段删除标记，消息 id、幂等键、归属、整队的先后不变；
// - 会话树（session_branch）：477 之前模型写的分支摘要换成删除标记，分支、时代、回退点不变；
// - 申请撤回（effect_undo_requested）：效果摘要换成删除标记。
import {
  EVENT_TYPES,
  type EffectUndoRequestedEventPayload,
  type MessageEventPayload,
  type MessageQueueEventPayload,
  type MessagePart,
  PURGED_TEXT,
  type SessionBranchEventPayload,
  type TimelineRecordEventPayload,
} from "@ergo/protocol";
import { deletedMarker, purgedField, type PurgeRewriter } from "../events/purge.ts";

type ToolCallPart = Extract<MessagePart, { type: "tool_call" }>;

/** 只有工具调用 part 的消息：守卫接入追加的工具调用记录 */
export function isToolCallRecord(parts: readonly MessagePart[]): parts is ToolCallPart[] {
  return parts.length > 0 && parts.every((p) => p.type === "tool_call");
}

/**
 * 时间线上的记录：摘要和说明换成删除标记，种类、归属、属于哪张工单不变。连带改写它的：范围记录（
 * 时间线上标出的范围变更、越界引着用户的原话时）、用户对产出的反应（重做记录里"你说：「原因」"）
 */
export const timelineRecordPurge: PurgeRewriter = {
  eventType: EVENT_TYPES.timelineRecord,
  rewrite(event) {
    const p = event.payload as TimelineRecordEventPayload;
    return { ...p, record: { ...p.record, summary: PURGED_TEXT, ...purgedField(p.record, "detail") } } satisfies TimelineRecordEventPayload;
  },
};

/**
 * 调用记忆的结构化部分：为什么查、查了什么换成删除标记（和参数摘要一样）；命中只有编号、种类、时间这些，不改——
 * 被删的那几条网页按编号取不到原文，显示"这条记忆已删除"
 */
function recallPurged(part: ToolCallPart): Partial<ToolCallPart> {
  if (!part.recall) return {};
  return { recall: { ...part.recall, ...purgedField(part.recall, "why"), ...purgedField(part.recall, "query") } };
}

export const messagePurge: PurgeRewriter = {
  eventType: EVENT_TYPES.message,
  rewrite(event, context) {
    const p = event.payload as MessageEventPayload;
    if (!isToolCallRecord(p.message.parts)) return deletedMarker(event, context.deletedAt);
    const parts = p.message.parts.map((part): ToolCallPart => ({ ...part, argsSummary: PURGED_TEXT, ...purgedField(part, "resultSummary"), ...recallPurged(part) }));
    return { ...p, message: { ...p.message, parts } } satisfies MessageEventPayload;
  },
};

/** 排队的消息：每条消息的内容只剩一段删除标记（附件、语音一起去掉），别的不变 */
export const messageQueuePurge: PurgeRewriter = {
  eventType: EVENT_TYPES.messageQueue,
  rewrite(event) {
    const p = event.payload as MessageQueueEventPayload;
    const queue = p.queue.map((queued) => ({ ...queued, message: { ...queued.message, parts: [{ type: "text" as const, text: PURGED_TEXT }] } }));
    return { ...p, queue } satisfies MessageQueueEventPayload;
  },
};

/** 会话树：分支摘要（477 之前模型写的）换成删除标记，别的不变 */
export const sessionBranchPurge: PurgeRewriter = {
  eventType: EVENT_TYPES.sessionBranch,
  rewrite(event) {
    const p = event.payload as SessionBranchEventPayload;
    const branches = p.branches.branches.map((branch) => (branch.summary && branch.summary.text !== "" ? { ...branch, summary: { ...branch.summary, text: PURGED_TEXT } } : branch));
    return { ...p, branches: { ...p.branches, branches } } satisfies SessionBranchEventPayload;
  },
};

/** 申请撤回：效果摘要换成删除标记 */
export const effectUndoRequestPurge: PurgeRewriter = {
  eventType: EVENT_TYPES.effectUndoRequested,
  rewrite(event) {
    return { ...(event.payload as EffectUndoRequestedEventPayload), summary: PURGED_TEXT } satisfies EffectUndoRequestedEventPayload;
  },
};

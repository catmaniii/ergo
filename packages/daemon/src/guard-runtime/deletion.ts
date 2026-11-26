// 守卫接入运行时在"删除参与方"登记表里的那一份（登记表见 deletion/participants.ts）：这次删除的 agent 的审批、效果日志、
// 执行记录和调用另存的完整内容，照彻底删除的改写函数字段级改写（ADR-0008：原话换成删除标记，状态不变）。原来在 projects/deletion.ts
// （ADR-0010：这个项目负责人的）、tasks/deletion.ts（任务自己的负责人和子 agent 的）里各写一遍。
// - 审批请求和它的决定；效果日志里全是这几个 agent 的那几条；
// - 有副作用的调用的执行记录（调用摘要、结果摘要）；
// - 调用另存的完整参数和返回：删项目时负责人会话里的（含子 agent 的）、负责人自己的、归属这个项目的（评审子 agent 的）；
//   删任务时它自己的负责人会话里的、这几个 agent 的、归属这个任务的评审子 agent 的。连同它们的效果日志（记了调用 id 的按调用 id 和
//   agent，旧的按紧跟在完整内容后面）；
// - 没有完整内容的更早的调用：会话里工具调用记录后面紧跟着的旧效果日志。
// 审批卡：删项目时字段级改写、追加新版本（立项书卡、规范改写卡一样，状态不变：审批还是已批准）；删任务时整张换成标记。
// 清空当前对话（479）：只管这个会话里的调用——会话里的工具调用记录列着的、完整内容记在这个会话里的，它们的完整内容、效果日志、
// 执行记录、"中断不确定"的事项，有了决定的审批（请求、决定、审批卡字段级改写、追加新版本）；还没决定的审批不动（待办里还要看它拍板）。
import { EVENT_TYPES, type InboxItemEventPayload, interruptedNoticeData, isDeletedEventPayload, maintainerChannel, type MessageEventPayload, type ToolCallDetail } from "@ergo/protocol";
import { CONVERSATION_CLEAR, type DeletionParticipants, type DeletionPlan, liveEvents, PROJECT_DELETION, TASK_DELETION } from "../deletion/participants.ts";
import type { StoredEvent } from "../events/event-store.ts";
import { effectCallOf, effectEventsOfCall, legacyEffectEventAfter } from "./effect-log.ts";
import { type ApprovalDecidedPayload, type ApprovalRequestedPayload, type EffectRecordedPayload, GUARD_CHANNEL, GUARD_EVENTS } from "./events.ts";
import { executionEventsOfAgent, executionEventsOfCall } from "./executions.ts";
import { detailEventsOfConversation, detailEventsOfProject, detailEventsOfTask } from "./tool-call-details.ts";

interface AgentRecords {
  /** 这次删除的 agent */
  agents: ReadonlySet<string>;
  /** 审批卡怎么处理 */
  approvalCard(cardId: string): void;
  /** 调用另存的完整内容（各删除自己找；边取边交出） */
  details: () => Iterable<StoredEvent>;
  /** 整个删掉的会话（找更早的调用的旧效果日志）；没有 undefined */
  conversation: string | undefined;
  /** 会话里的消息没写 agent 时算谁的 */
  defaultAgent: string;
}

/** 逐条认领，每条之后 yield（删大项目时在这些地方让出事件循环，见 deletion/participants.ts） */
function* claimAgentRecords(plan: DeletionPlan, scope: AgentRecords): Generator<void, void, undefined> {
  const { store } = plan;
  // 审批（请求、决定）、效果日志
  const approvalIds = new Set<string>();
  for (const event of liveEvents(store.read(GUARD_CHANNEL))) {
    yield;
    if (event.type === GUARD_EVENTS.approvalRequested) {
      const { approval } = event.payload as ApprovalRequestedPayload;
      if (!scope.agents.has(approval.origin.agentId)) continue;
      plan.rewrite(event);
      approvalIds.add(approval.approvalId);
      scope.approvalCard(approval.cardId);
    } else if (event.type === GUARD_EVENTS.approvalDecided) {
      if (approvalIds.has((event.payload as ApprovalDecidedPayload).approvalId)) plan.rewrite(event);
    } else if (event.type === GUARD_EVENTS.effectRecorded) {
      const { records } = event.payload as EffectRecordedPayload;
      if (records.length > 0 && records.every((r) => scope.agents.has(r.agentId))) plan.rewrite(event);
    }
  }
  // 执行记录
  for (const agentId of scope.agents) {
    for (const event of liveEvents(executionEventsOfAgent(store, agentId))) plan.rewrite(event);
    yield;
  }
  // 调用另存的完整内容，连同它们的效果日志
  for (const event of scope.details()) {
    yield;
    if (isDeletedEventPayload(event.payload)) continue;
    plan.rewrite(event);
    for (const effect of liveEvents(effectEventsOfCall(store, effectCallOf(event.payload as ToolCallDetail), [event]))) plan.rewrite(effect);
  }
  // 更早的调用：会话里工具调用记录后面紧跟着的旧效果日志
  if (scope.conversation === undefined) return;
  for (const event of liveEvents(store.read(scope.conversation, 0, EVENT_TYPES.message))) {
    yield;
    const p = event.payload as MessageEventPayload;
    for (const part of p.message.parts) {
      if (part.type !== "tool_call") continue;
      const effect = legacyEffectEventAfter(store, event, { callId: part.callId, tool: part.tool, agentId: p.agentId ?? scope.defaultAgent, conversation: event.channel });
      if (effect) plan.rewrite(effect);
    }
  }
}

/**
 * 清空当前对话：这个会话里（会话频道上序号不大于 through 的工具调用记录列着的、完整内容记在这个会话里的）每次调用的完整内容、
 * 效果日志、执行记录、"中断不确定"的事项，有了决定的审批。不同 agent 的调用 id 可能撞上：执行记录、审批按调用的 agent 认
 */
function claimConversationCalls(plan: DeletionPlan, conversation: string, defaultAgent: string, through: number): void {
  const { store } = plan;
  /** 调用 id → 哪个 agent 的、什么工具、会话里的工具调用记录和完整内容（找旧的效果日志按紧跟在它们后面找） */
  const calls = new Map<string, { agentId: string; tool: string; anchors: StoredEvent[] }>();
  const note = (callId: string, agentId: string, tool: string, anchor: StoredEvent) => {
    const known = calls.get(callId);
    if (known) known.anchors.push(anchor);
    else calls.set(callId, { agentId, tool, anchors: [anchor] });
  };
  for (const event of liveEvents(store.read(conversation, 0, EVENT_TYPES.message))) {
    if (event.seq > through) break;
    const p = event.payload as MessageEventPayload;
    for (const part of p.message.parts) if (part.type === "tool_call") note(part.callId, p.agentId ?? defaultAgent, part.tool, event);
  }
  // 完整内容：记在这个会话里的（子 agent 的也在里面）
  for (const event of liveEvents(detailEventsOfConversation(store, conversation))) {
    const detail = event.payload as ToolCallDetail;
    plan.rewrite(event);
    note(detail.callId, detail.agentId, detail.tool, event);
  }
  const approvalsByCall = new Map<string, StoredEvent[]>();
  for (const event of liveEvents(store.read(GUARD_CHANNEL, 0, GUARD_EVENTS.approvalRequested))) {
    const { approval } = event.payload as ApprovalRequestedPayload;
    if (approval.origin.conversation !== conversation) continue;
    approvalsByCall.set(approval.toolCallId, [...(approvalsByCall.get(approval.toolCallId) ?? []), event]);
  }
  for (const [callId, { agentId, tool, anchors }] of calls) {
    for (const effect of liveEvents(effectEventsOfCall(store, { callId, agentId, tool, conversation }, anchors))) plan.rewrite(effect);
    for (const event of liveEvents(executionEventsOfCall(store, callId, agentId))) plan.rewrite(event);
    // 被中断时待办里的"中断不确定"（标题、正文里有调用摘要）
    for (const event of liveEvents(store.mentioning(EVENT_TYPES.inboxItem, callId))) {
      const data = interruptedNoticeData((event.payload as InboxItemEventPayload).item);
      if (data?.toolCallId === callId && data.agentId === agentId) plan.rewrite(event);
    }
    // 有了决定的审批：请求、决定、审批卡（字段级，状态不变）
    for (const requested of approvalsByCall.get(callId) ?? []) {
      const { approval } = requested.payload as ApprovalRequestedPayload;
      if (approval.origin.agentId !== agentId) continue;
      const decided = liveEvents(store.mentioning(GUARD_EVENTS.approvalDecided, approval.approvalId)).filter((e) => (e.payload as ApprovalDecidedPayload).approvalId === approval.approvalId);
      if (decided.length === 0) continue;
      plan.rewrite(requested);
      for (const event of decided) plan.rewrite(event);
      plan.purgeCard(approval.cardId);
    }
  }
}

/** 守卫接入运行时登记的参与方：删项目（这个项目的负责人）、删任务（任务自己的负责人和子 agent）、清空当前对话各一个 */
export function registerGuardRuntimeDeletion(participants: Pick<DeletionParticipants, "register">): () => void {
  const undo = [
    participants.register(PROJECT_DELETION, {
      owner: "guard-runtime",
      join: ({ project }, plan) => ({
        claim() {
          const conversation = maintainerChannel(project.maintainerId);
          return claimAgentRecords(plan, {
            agents: new Set([project.maintainerId]),
            approvalCard: (cardId) => plan.purgeCard(cardId),
            details: () => detailEventsOfProject(plan.store, { maintainerConversation: conversation, maintainerId: project.maintainerId, projectId: project.id }),
            conversation,
            defaultAgent: project.maintainerId,
          });
        },
      }),
    }),
    participants.register(TASK_DELETION, {
      owner: "guard-runtime",
      join: ({ task, conversation, agents }, plan) => ({
        claim() {
          return claimAgentRecords(plan, {
            agents,
            approvalCard: (cardId) => plan.dropCard(cardId),
            details: () => detailEventsOfTask(plan.store, { conversation, agentIds: [...agents], taskId: task.id }),
            conversation,
            defaultAgent: task.maintainerId,
          });
        },
      }),
    }),
    participants.register(CONVERSATION_CLEAR, {
      owner: "guard-runtime",
      join: ({ conversation, agentId, through }, plan) => ({
        claim() {
          claimConversationCalls(plan, conversation, agentId, through);
        },
      }),
    }),
  ];
  return () => {
    for (const u of undo) u();
  };
}

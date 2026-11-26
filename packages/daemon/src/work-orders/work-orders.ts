// 派单器：派单队列，以及把会话分段（segments.ts）、澄清（clarifications.ts）接在一起。
//
// 工单：交给某个项目负责人的一份工作。只涉及一个项目的任务由这个项目的负责人起草计划并执行，负责人要做的事都以工单送达：
// - 起草计划（plan）：秘书写好任务书、用户打回计划、项目开工建出首个建设任务时，派一张起草计划的工单，内容就是交给负责人的话；
// - 执行（execute）：用户确认计划后派一张；失败后重试、完成后返工时再派一张。
// 工单写进事件日志（项目列表频道的 work_order 事件）时注明收件项目，派单器把它放进收件负责人的队列：一次只做一件、先来先做。
// 负责人空着（手上没有工单、也没有进行中或收尾中的会话段）就开始队首的工单：起草计划的直接开始，执行的交给执行控制器——
// 全局执行名额也有空时任务才进入执行中（admit），正忙时任务留在排队中（看板上"等项目 X"）。
// 发给已归档项目的工单直接以"退回"结束并附原因，负责人不被唤起；已停用的项目照常接单。
// 工单状态：待接 → 进行中 ⇄ 等澄清 → 已结束（完成、退回、做不了），每次迁移是一条 work_order 事件。
// 工单的结局：起草计划的在计划交了（任务离开规划中）时、执行的在任务完成 / 失败 / 取消时，先让这一段收尾，
// 写回之后（或者催写回到了次数，转为用户拍板）工单才结束；任务结束时还排着的工单退回。
// 涉及多个项目的任务的负责人派来的工单（source 是 task_maintainer）在 multi-project.ts——计划确认时建出、阶段开始时派出、
// 计划外的待你确认、回执交回任务负责人；派出之后照样进这里的队列，由派单器直接开始（不经执行控制器），项目负责人交回执时收尾。
// 项目内部的普通任务：建出就进排队中，照样派一张执行的工单（内容是要做的那件事），开始时执行控制器交给负责人任务书；
// 做完（任务自动完成）这一段收尾；做完之后用户接着说，任务回到排队中、再派一张执行的工单。
// 定时作业的一次运行（scheduled-jobs/）：属于项目的作业到点时，作业模块经 dispatchRun 派一张来源为"定时作业"的工单
// （JobRunWorkOrder：不属于任何任务，记着作业和这次运行），照样排进项目负责人的队列、一段一张、写回之后结束。
// 它排到了还要有全局执行名额才开始（tasks/slots.ts：开始了才占名额，在队列里排着不占）；名额空出来时派单器再看一遍。
// 负责人这一轮做完（或报了失败）时作业模块叫 finishRun，这一段收尾；作业暂停、取消时还排着的经 dropRun 退回。
// 建出、派出和"工单该以什么结局结束"三边共用 orders.ts。
import {
  CHANNELS,
  ENDED_TASK_STATES,
  EVENT_TYPES,
  isActiveWorkOrder,
  isJobRunWorkOrder,
  type JobRun,
  type JobRunWorkOrder,
  MAINTAINER_CHANNEL_PREFIX,
  type MaintainerSegment,
  maintainerChannel,
  type MessageEventPayload,
  type Project,
  type ProjectEventPayload,
  type ScheduledJob,
  type Task,
  type TaskEventPayload,
  type TaskKind,
  taskKind,
  isPlainTask,
  type UserTaskWorkOrder,
  type WorkOrder,
  type WorkOrderEventPayload,
  type WorkOrderOutcome,
} from "@ergo/protocol";
import type { CardService } from "../cards/cards.ts";
import { buildAgentNotice } from "../conversation/messages.ts";
import { getMessage, pendingInputs, recentMessagesBefore } from "../conversation/views.ts";
import type { EventStore, NewEvent } from "../events/event-store.ts";
import type { InboxService } from "../inbox/inbox.ts";
import type { ProjectService } from "../projects/projects.ts";
import type { TaskExecution } from "../tasks/execution.ts";
import type { ExecutionSlots } from "../tasks/slots.ts";
import type { TaskService } from "../tasks/tasks.ts";
import { type Clarifications, createClarifications } from "./clarifications.ts";
import { endedEvent, segmentEvent, workOrderEvent } from "./events.ts";
import { createSegments, type Segments } from "./segments.ts";
import { createMultiProject, type MultiProject, type MultiProjectOptions } from "./multi-project.ts";
import { changeStartText } from "./multi-project-texts.ts";
import { dispatchedEvents, newRunWorkOrder, newWorkOrder, outcomeOf } from "./orders.ts";
import { archivedReason, executeInstructions, planStartText, runStartText, taskEndedReason } from "./texts.ts";
import { plainContinueInstructions, plainOrderInstructions, plainResult } from "../tasks/plain.ts";
import { countWorkOrders, getWorkOrder, openWorkOrdersOfProject, workOrdersOf, workOrdersOfTask } from "./views.ts";

export interface WorkOrderServiceOptions {
  store: EventStore;
  tasks: TaskService;
  projects: ProjectService;
  cards: CardService;
  inbox: InboxService;
  /**
   * 执行控制器：项目空出来了看看排队的任务能不能开始（kick）；等澄清时这一支停下、有了回答接着走；
   * 涉及多个项目的任务：守卫看到的任务、调整做法算一次验收退回
   */
  execution: Pick<TaskExecution, "kick" | "awaitAnswer" | "answered" | "countReturn" | "guardTask">;
  /** 计划外工单交给守卫判定（unplanned.ts；daemon.ts 接上守卫的各区、关注类别设置和任务负责人此刻的装配） */
  judgeUnplanned: MultiProjectOptions["judgeUnplanned"];
  /** 一段收尾时最多催几次写回：同催促阈值，取配置里的 tasks.thresholds.nudges，和执行中的催促同一个 */
  nudges: number;
  /** 工单结束时的范围审视（项目负责人模块做）：见 segments.ts 的 SegmentsOptions.reviewScope */
  reviewScope?: (segment: MaintainerSegment) => Promise<NewEvent[]>;
  /** 全局执行名额（tasks/slots.ts）：定时作业的运行工单排到了还要有名额才开始；名额空出来时再看一遍 */
  slots: Pick<ExecutionSlots, "hasSlot" | "onFreed">;
  now: () => string;
  log: (line: string) => void;
}

/**
 * 派单器。会话分段（segments）、澄清（clarifications）的入口都从这里给出去：项目负责人模块、网关、提问卡、项目模块经它接上。
 * Segments 的方法里 current、currentWorkOrder、scopeIn、scopeOf、accepts、idleExited、writeSummary、recordSession、messagePrelude 给项目负责人模块和网关用
 */
export interface WorkOrders extends Pick<Segments, "current" | "previous" | "currentWorkOrder" | "scopeIn" | "scopeOf" | "accepts" | "idleExited" | "writeSummary" | "recordSession" | "messagePrelude"> {
  start(): void;
  stop(): void;
  /**
   * 交给项目负责人起草计划（任务书、打回意见、首个建设任务的交代）：返回要和引起它的事件同一事务追加的事件。
   * 不是项目的任务返回 undefined（照旧交给任务自己的负责人）
   */
  dispatchPlan(task: Task, instructions: string, key: string): NewEvent[] | undefined;
  /**
   * 执行控制器问：这个排队的任务现在能不能进入执行中（全局名额另由控制器看）。项目的任务要等项目的负责人空着、
   * 它的执行工单排在队首；能开始时 events 里是工单开始、开一段会话的事件（和任务进入执行中同一事务）。
   * 不能开始时 events 里可能有补派的执行工单（任务留在排队中，看板上"等项目 X"），项目已归档的是退回的工单
   */
  admit(task: Task): { admit: boolean; events: NewEvent[] };
  get(workOrderId: string): WorkOrder | undefined;
  /** 项目还没结束的工单（归档前要先停掉的从这里算：projects.ts 的 archiveStops） */
  openOf(projectId: string): WorkOrder[];
  /**
   * 项目归档时停掉它手上的活（不追加，和归档同一事务；481）：还没结束的工单一律以"退回"结束（附原因），待你确认的工单卡、
   * 等回答的提问卡作废；负责人手上的工单段直接结束（不催写回、不做范围审视：项目归档了，负责人会话只读）。
   * 任务怎么停（取消）、定时任务的这一次运行怎么记由调用方另给，和这些同一事务
   */
  stopAll(project: Project, reason: string): NewEvent[];
  /** 负责人干活中遇到要问派单方的（ask_clarification）：工单转等澄清，提问卡进待我处理 */
  askClarification: Clarifications["ask"];
  /** 提问卡上用户回答了项目负责人为工单问的：交回它的通知 */
  clarificationReply: Clarifications["replyEvents"];
  /** 重置负责人（项目页上）：当前这段直接结束，新开一段，只凭项目档案 */
  reset: Segments["reset"];
  /** 涉及多个项目的任务的工单：计划确认时建出、阶段开始时派出、派工单、回执、阶段的回执门槛、工单卡 */
  multiProject: MultiProject;
  /** 任务负责人回答项目负责人在工单里问的：交回项目负责人，工单回到进行中 */
  answerWorkOrder: Clarifications["answerFromTask"];
  /** 任务负责人答不了、转问用户：提问卡进待我处理，用户回答后交回任务负责人 */
  forwardClarification: Clarifications["forward"];
  /**
   * 派一张定时作业的一次运行的工单（不追加）：发给已归档项目的直接退回；负责人空着、前面没有排着的、
   * 又有全局执行名额，就同一事务开始。key 是派出的幂等键（作业模块给）
   */
  dispatchRun(input: { job: ScheduledJob; run: JobRun; project: Project; instructions: string; key: string }): { workOrder: JobRunWorkOrder; events: NewEvent[] };
  /**
   * 排队合并（不追加）：这次运行又并进了几次触发，它的工单还排着就换成新的内容（已经开始的不动：并进来的是下一次的）
   */
  updateRun(workOrderId: string, instructions: string, key: string): NewEvent[];
  /** 定时作业的这次运行的活做完了：工单所在的这一段收尾，写回之后工单以 outcome 结束 */
  finishRun(workOrderId: string, outcome: WorkOrderOutcome, reason?: string): void;
  /** 定时作业暂停、取消了（不追加）：这次运行的工单还排着就退回（附原因）；已经开始的照常做完 */
  dropRun(workOrderId: string, reason: string): NewEvent[];
}


const errorText = (err: unknown) => (err instanceof Error ? (err.stack ?? err.message) : String(err));

export function createWorkOrders(options: WorkOrderServiceOptions): WorkOrders {
  const { store, tasks, projects, now, log } = options;
  let unsubscribe: (() => void) | undefined;
  /** 这一轮同步代码里已经编好、还没追加的工单号（同一事务里编几个时不撞号） */
  let issued = 0;

  const segments = createSegments({
    store,
    tasks,
    projects,
    inbox: options.inbox,
    nudges: options.nudges,
    now,
    onClosed: (maintainerId) => tryStart(maintainerId),
    ...(options.reviewScope ? { reviewScope: options.reviewScope } : {}),
    log,
  });
  const clarifications = createClarifications({ store, cards: options.cards, inbox: options.inbox, projects, tasks, segments, execution: options.execution, now });

  // ───────────────────────── 工单 ─────────────────────────

  const nextWorkOrderId = () => {
    issued = Math.max(issued, countWorkOrders(store.reader)) + 1;
    return `wo-${issued}`;
  };

  const multiProject = createMultiProject({
    store,
    tasks,
    projects,
    cards: options.cards,
    inbox: options.inbox,
    segments,
    execution: options.execution,
    nextId: nextWorkOrderId,
    tryStart: (maintainerId) => tryStart(maintainerId),
    judgeUnplanned: options.judgeUnplanned,
    now,
    log,
  });

  /**
   * 执行的工单的内容：有计划的任务是"照计划执行"；项目内部的普通任务第一张是要做的那件事，做完之后用户在详情里接着说
   * 续派的（以前有过结束了的执行工单）是"接着做：用户这次说的"，原来交代的只留摘要、连同上一轮的结果作为背景
   * （新的一段是新会话，任务书不会再交一遍：不写明的话负责人会把原来的事重做一遍）
   */
  const executeOrderInstructions = (task: Task): string => {
    if (!isPlainTask(task)) return executeInstructions(task);
    const earlier = workOrdersOfTask(store.reader, task.id).some((w) => w.source === "user_task" && w.kind === "execute" && w.state === "ended");
    return earlier ? plainContinueInstructions(task, { said: saidToPlain(task), result: lastPlainResult(task) }) : plainOrderInstructions(task);
  };

  /** 用户在这个普通任务的详情里说了、还排着没处理的话（续派的工单就是做这些） */
  const saidToPlain = (task: Task): string[] =>
    pendingInputs(store.reader, maintainerChannel(task.maintainerId))
      .filter((q) => q.scope.taskId === task.id)
      .map((q) => getMessage(store.reader, q.messageId))
      .filter((m) => m?.speaker === "user")
      .map((m) => m!.parts.map((p) => (p.type === "text" ? p.text : "")).join("").trim())
      .filter((t) => t !== "");

  /** 普通任务上一轮的结果：最后一次做完（看板上的 completed）之前，负责人最后说的话 */
  const lastPlainResult = (task: Task): string | undefined => {
    const completed = store
      .mentioning(EVENT_TYPES.task, `"id":"${task.id}"`)
      .filter((e) => {
        const p = e.payload as TaskEventPayload;
        return p.task.id === task.id && p.change === "completed";
      })
      .at(-1);
    return completed && plainResult(recentMessagesBefore(store.reader, maintainerChannel(task.maintainerId), "agent", completed.globalSeq, 5));
  };

  /** 用户发起的单项目任务的一张新工单（起草计划、执行） */
  const userTaskOrder = (task: Task, project: Project, kind: UserTaskWorkOrder["kind"], instructions?: string): WorkOrder =>
    newWorkOrder(nextWorkOrderId(), now(), task, project, { source: "user_task", kind, instructions });

  const ended = (wo: WorkOrder, outcome: WorkOrderOutcome, reason?: string) => endedEvent(wo, now(), outcome, { reason });

  /** 派出一张工单：发给已归档项目的直接退回（同一事务，附原因） */
  const dispatched = (wo: WorkOrder, project: Project, by: "user" | "system", key?: string): NewEvent[] => dispatchedEvents(wo, project, by, now(), key);

  /** 负责人手上的工单（进行中、等澄清） */
  const activeWorkOrder = (maintainerId: string) => workOrdersOf(store.reader, maintainerId, ["in_progress", "clarifying"])[0];

  /**
   * 现在能开始的待接工单：起草计划的要任务还在规划中，执行的要任务在排队中（暂停了的跳过）；
   * 任务负责人派来的改动要它的任务在执行中（或一支在等我）；定时作业的运行要有全局执行名额（开始了才占）
   */
  const startable = (wo: WorkOrder): boolean => {
    if (isJobRunWorkOrder(wo)) return options.slots.hasSlot();
    const state = tasks.get(wo.taskId)?.state;
    if (wo.source === "task_maintainer") return state === "running" || state === "waiting_for_user";
    return wo.kind === "plan" ? state === "planning" : state === "queued";
  };

  /** 队首：先派出的、现在能开始的待接工单 */
  const headOf = (maintainerId: string) => workOrdersOf(store.reader, maintainerId, ["pending"]).find(startable);

  /** 任务还没结束的工单（某种） */
  const openOfTask = (taskId: string, kind: UserTaskWorkOrder["kind"]) =>
    workOrdersOfTask(store.reader, taskId).find((w): w is UserTaskWorkOrder => w.source === "user_task" && w.kind === kind && w.state !== "ended");

  /**
   * 工单开始：工单进行中、开一段会话；起草计划的、任务负责人派来的改动、定时作业的运行另给负责人一条
   * 开始的通知（执行的由执行控制器交代）
   */
  const startEvents = (wo: WorkOrder, project: Project): NewEvent[] => {
    const time = now();
    const started: WorkOrder = { ...wo, state: "in_progress", startedAt: time, updatedAt: time };
    const opened = segments.open(project, { workOrder: started });
    const events = [workOrderEvent(started, "started", wo.state, "system"), ...opened.events];
    const text = wo.source === "task_maintainer" ? changeStartText(wo) : wo.source === "scheduled_job" ? runStartText(wo) : wo.kind === "plan" ? planStartText(wo, taskKindOf(wo.taskId)) : undefined;
    if (text !== undefined) events.push(buildAgentNotice(maintainerChannel(wo.maintainerId), text, `work-order-start:${wo.id}`, segments.scopeIn(opened.segment)).event);
    return events;
  };

  /** 工单所属任务的种类（流程的计划用 propose_plan 交） */
  const taskKindOf = (taskId: string): TaskKind => {
    const task = tasks.get(taskId);
    return task ? taskKind(task) : "long_running";
  };

  /** 负责人空着、前面没有排着的（这张工单派出时就能马上开始） */
  const freeFor = (project: Project) => !activeWorkOrder(project.maintainerId) && !segments.current(project.maintainerId) && !headOf(project.maintainerId);

  /** 负责人空着就开始队首的工单；正在对话段里、有工单在等就先让对话段收尾 */
  function tryStart(maintainerId: string): void {
    try {
      if (activeWorkOrder(maintainerId)) return;
      const project = projects.maintainedBy(maintainerId);
      if (!project) return;
      const head = headOf(maintainerId);
      const segment = segments.current(maintainerId);
      if (segment) {
        if (head && segment.kind === "chat" && segment.state === "open") segments.requestClose(segment);
        return;
      }
      // 已归档的项目没有排着的工单（派出时就退回；归档时还没结束的经 stopAll 一律退回）。没有工单要做：做工单时排着的、
      // 在对话段里处理的输入（刚建好的项目内部任务的通知）开一个对话段交给它
      if (!head) return segments.idleWithWaiting(maintainerId);
      // 执行的交给执行控制器（全局名额、任务进入执行中同一事务）；起草计划的、改动、定时作业的运行直接开始
      if (head.kind === "execute") options.execution.kick();
      else store.appendBatch(startEvents(head, project));
    } catch (err) {
      log(`派单器给负责人 ${maintainerId} 开始工单时出错：${errorText(err)}`);
    }
  }

  // ───────────────────────── 跟着别的事件走 ─────────────────────────

  /** 任务变了：工单的活做完了就收尾；刚进排队中的项目任务补派执行工单；任务结束时还在排队的工单退回 */
  const onTask = ({ task, from }: TaskEventPayload) => {
    const project = projects.projectOf(task);
    if (!project) return;
    const maintainerId = task.maintainerId;
    const active = activeWorkOrder(maintainerId);
    const segment = segments.current(maintainerId);
    if (active && !isJobRunWorkOrder(active) && active.taskId === task.id && segment?.workOrderId === active.id) {
      const done = outcomeOf(active, task);
      if (done) segments.requestClose(segment, done.outcome, done.reason);
    }
    if (ENDED_TASK_STATES.includes(task.state)) {
      const pending = workOrdersOfTask(store.reader, task.id).filter((w) => w.state === "pending");
      if (pending.length > 0) store.appendBatch(pending.map((w) => ended(w, "returned", taskEndedReason())));
    }
    // 刚进排队中（确认了计划、重试、返工）：还没有执行工单就派一张（项目已归档的直接退回、附原因，负责人不被唤起；
    // 只在进排队中的那一下派，不会每次任务变化都派一张再退回）
    if (task.state === "queued" && from !== "queued" && !openOfTask(task.id, "execute")) {
      store.appendBatch(dispatched(userTaskOrder(task, project, "execute", executeOrderInstructions(task)), project, "system"));
    }
    tryStart(maintainerId);
  };

  /** 取消归档了：排着的任务看看能不能开始（归档时还没结束的工单已经经 stopAll 退回了） */
  const onProject = ({ change }: ProjectEventPayload) => {
    if (change === "unarchived") options.execution.kick();
  };

  const onEvent = (event: { channel: string; type: string; payload: unknown }) => {
    if (event.channel === CHANNELS.board && event.type === EVENT_TYPES.task) return onTask(event.payload as TaskEventPayload);
    if (event.channel === CHANNELS.projects && event.type === EVENT_TYPES.project) return onProject(event.payload as ProjectEventPayload);
    if (event.channel === CHANNELS.projects && event.type === EVENT_TYPES.workOrder) {
      const { workOrder, change } = event.payload as WorkOrderEventPayload;
      // 进了收件负责人的队列（派出；等阶段开始、待你确认的派出时才进）：空着就开始
      if (change === "created" || change === "dispatched") tryStart(workOrder.maintainerId);
      return;
    }
    if (!event.channel.startsWith(MAINTAINER_CHANNEL_PREFIX)) return;
    const maintainerId = event.channel.slice(MAINTAINER_CHANNEL_PREFIX.length);
    if (event.type === EVENT_TYPES.message) return segments.inputArrived(maintainerId, event.payload as MessageEventPayload);
    if (event.type === EVENT_TYPES.turnEnd) segments.turnEnded(maintainerId);
  };

  return {
    start() {
      unsubscribe = store.onAppend((event) => {
        try {
          onEvent(event);
        } catch (err) {
          log(`派单器处理事件 ${event.type} 出错：${errorText(err)}`);
        }
      });
      clarifications.start();
      // 涉及多个项目的任务：到了阶段的工单派出、回执交回任务负责人
      multiProject.start();
      // 名额空出来：项目队列里排到的定时作业运行看看能不能开始
      options.slots.onFreed(() => {
        for (const project of projects.list()) tryStart(project.maintainerId);
      });
      // 守护进程重启前在收尾的段：接着收尾；空着的负责人：开始队首的工单
      segments.start();
      for (const project of projects.list()) tryStart(project.maintainerId);
    },
    stop() {
      unsubscribe?.();
      clarifications.stop();
      multiProject.stop();
    },

    dispatchPlan(task, instructions, key) {
      const project = projects.projectOf(task);
      if (!project) return undefined;
      const open = openOfTask(task.id, "plan");
      const drafting = open && isActiveWorkOrder(open) && segments.current(open.maintainerId)?.state === "open";
      // 负责人正在起草：改了的任务书作为一条通知交给它（属于这一段）
      if (open && drafting) return [buildAgentNotice(maintainerChannel(open.maintainerId), instructions, `${key}#notice`, segments.scopeIn(open)).event];
      // 还在排队：换成新的内容
      if (open?.state === "pending") return [workOrderEvent({ ...open, instructions, updatedAt: now() }, "updated", open.state, "system", `${key}#wo`)];
      // 没有，或者上一张起草计划的工单正在收尾：派一张新的（收尾完了再开始；发给已归档项目的直接退回）
      const wo = userTaskOrder(task, project, "plan", instructions);
      const events = dispatched(wo, project, "user", `${key}#wo`);
      if (project.state === "archived") return events;
      // 负责人空着、前面没有排着的：马上开始（分隔线、开始的通知和派出在同一事务）
      return freeFor(project) ? [...events, ...startEvents(wo, project)] : events;
    },

    dispatchRun({ job, run, project, instructions, key }) {
      const wo = newRunWorkOrder(nextWorkOrderId(), now(), job, run, project, instructions);
      const events = dispatched(wo, project, "system", key);
      if (project.state === "archived") return { workOrder: wo, events };
      return { workOrder: wo, events: freeFor(project) && startable(wo) ? [...events, ...startEvents(wo, project)] : events };
    },

    updateRun(workOrderId, instructions, key) {
      const wo = getWorkOrder(store.reader, workOrderId);
      if (!wo || !isJobRunWorkOrder(wo) || wo.state !== "pending") return [];
      return [workOrderEvent({ ...wo, instructions, updatedAt: now() }, "updated", wo.state, "system", key)];
    },

    finishRun(workOrderId, outcome, reason) {
      const wo = getWorkOrder(store.reader, workOrderId);
      if (!wo || !isJobRunWorkOrder(wo) || wo.state === "ended") return;
      const segment = segments.current(wo.maintainerId);
      if (segment?.workOrderId === wo.id) segments.requestClose(segment, outcome, reason);
    },

    dropRun(workOrderId, reason) {
      const wo = getWorkOrder(store.reader, workOrderId);
      return wo && isJobRunWorkOrder(wo) && wo.state === "pending" ? [ended(wo, "returned", reason)] : [];
    },

    admit(task) {
      const project = projects.projectOf(task);
      if (!project) return { admit: true, events: [] };
      const maintainerId = task.maintainerId;
      const active = activeWorkOrder(maintainerId);
      if (active && active.source === "user_task" && active.taskId === task.id && active.kind === "execute") return { admit: true, events: [] };
      const existing = openOfTask(task.id, "execute");
      // 已归档的项目：派单器把发给它的工单直接退回、说明原因，负责人不被唤起（任务留在排队中，取消归档后接着排）。
      // 排着的退回；没有排着的不再补派（补派在任务进入排队中时做，那里同样退回）
      if (project.state === "archived") return { admit: false, events: existing?.state === "pending" ? [ended(existing, "returned", archivedReason(project))] : [] };
      // 还没有执行工单（重试、返工）：补派一张
      const wo = existing ?? userTaskOrder(task, project, "execute", executeOrderInstructions(task));
      const created = existing ? [] : [workOrderEvent(wo, "created", null, "system")];
      if (active || segments.current(maintainerId)) {
        // 负责人正忙（或者在对话段里：等它收尾）：任务留在排队中
        queueMicrotask(() => tryStart(maintainerId));
        return { admit: false, events: created };
      }
      const head = headOf(maintainerId);
      if (head && head.id !== wo.id) return { admit: false, events: created };
      return { admit: true, events: [...created, ...startEvents(wo, project)] };
    },

    get: (id) => getWorkOrder(store.reader, id),
    openOf: (projectId) => openWorkOrdersOfProject(store.reader, projectId),

    stopAll(project, reason) {
      const time = now();
      const events: NewEvent[] = [];
      // 手上的工单段：直接结束（对话段不动，项目归档了它也不会再接输入）
      const segment = segments.current(project.maintainerId);
      if (segment?.kind === "work_order") events.push(segmentEvent({ ...segment, state: "closed", closedAt: time }, "closed"));
      for (const wo of openWorkOrdersOfProject(store.reader, project.id)) {
        events.push(ended(wo, "returned", reason));
        for (const cardId of [wo.questionsCardId, wo.source === "task_maintainer" ? wo.cardId : undefined]) {
          if (cardId !== undefined && options.cards.get(cardId)?.status === "pending") events.push(options.cards.buildUpdate(cardId, { status: "expired", expiredNote: reason }).event);
        }
      }
      return events;
    },

    current: segments.current,
    previous: segments.previous,
    currentWorkOrder: segments.currentWorkOrder,
    scopeIn: segments.scopeIn,
    scopeOf: segments.scopeOf,
    accepts: segments.accepts,
    idleExited: segments.idleExited,
    writeSummary: segments.writeSummary,
    recordSession: segments.recordSession,
    messagePrelude: segments.messagePrelude,
    reset: segments.reset,
    askClarification: clarifications.ask,
    clarificationReply: clarifications.replyEvents,
    multiProject,
    answerWorkOrder: clarifications.answerFromTask,
    forwardClarification: clarifications.forward,
  };
}

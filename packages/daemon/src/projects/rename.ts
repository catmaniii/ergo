// 项目改名（482）：只改显示的名字（Project.name），旧名记进 Project.renames。"现在叫什么"的地方跟着换，"当时叫什么"的照原样：
// - 跟着换（和改名同一批追加）：还在等你处理的卡（负载里 { projectId, projectName } 那一层，嵌着的也算；秘书的快速动作卡上
//   对象、标题、内容里引号括着的旧名），还在等你处理的待办事项（标题、来源那行引号括着的旧名，项目内部的标记），
//   没结束的任务上记着的项目名（Task.internal.projectName、Task.projects 里的那一个）；
// - 不跟着换：已经处理过的卡和事项、结束了的任务（任务书、计划都是当时的）、会话里以前的消息、时间线上的记录；
// - 一样不动：项目编号、工作目录（按旧名起的文件夹也不改名、不挪）、立项书正文、项目档案里的文件、服务、工具名和 MCP 的标识。
// 定时任务（触发登记）上的项目名由触发底座跟着 renamed 的项目事件换（scheduled-jobs/jobs.ts），日历、MCP 登记、项目的服务按编号现取。
// "用户现在打开会看到的、还要他处理的"算现在，别的算历史。
import {
  type Card,
  ENDED_TASK_STATES,
  type InboxItem,
  inboxItemProjectId,
  type Project,
  type QuickActionCardPayload,
  renamedProjectPayload,
  renameInTitle,
  renameQuoted,
  type Task,
} from "@ergo/protocol";
import type { CardService } from "../cards/cards.ts";
import { listAllPendingCards } from "../cards/views.ts";
import type { NewEvent } from "../events/event-store.ts";
import type { InboxItemChange, InboxService } from "../inbox/inbox.ts";
import type { ReadonlyDatabase } from "../storage/sqlite.ts";
import type { TaskService } from "../tasks/tasks.ts";

/** 秘书的快速动作卡上点的是不是这个项目（参数里的 projectId） */
const quickActionProject = (card: Card): string | undefined => {
  if (card.type !== "quick_action") return undefined;
  const params = (card.payload as QuickActionCardPayload).action.params as { projectId?: unknown } | null;
  return typeof params === "object" && params !== null && typeof params.projectId === "string" ? params.projectId : undefined;
};

/** 改名的快速动作卡本身不换（它写的就是从什么改成什么） */
const RENAME_ACTION = "rename_project";

/** 还在等你的一张卡改名之后的负载；不属于这个项目、没有要换的是 undefined */
function renamedCardPayload(card: Card, before: Project, to: string): unknown {
  const quick = quickActionProject(card);
  if (quick !== undefined) {
    const p = card.payload as QuickActionCardPayload;
    if (quick !== before.id || p.action.type === RENAME_ACTION) return undefined;
    const next: QuickActionCardPayload = {
      ...p,
      title: renameQuoted(p.title, before.name, to),
      ...(p.target === undefined ? {} : { target: renameQuoted(p.target, before.name, to) }),
      ...(p.content === undefined ? {} : { content: renameQuoted(p.content, before.name, to) }),
    };
    return next.title === p.title && next.target === p.target && next.content === p.content ? undefined : next;
  }
  const next = renamedProjectPayload(card.payload, before.id, to);
  return next === card.payload ? undefined : next;
}

/** 负载里点到了这个项目（{ projectId } 那一层，嵌着的也算；快速动作卡看参数） */
function mentionsProject(value: unknown, projectId: string): boolean {
  if (Array.isArray(value)) return value.some((v) => mentionsProject(v, projectId));
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.projectId === projectId || Object.values(record).some((v) => mentionsProject(v, projectId));
}

/** 待办事项属于这个项目：项目内部的、从这个项目来的、数据里记着这个项目的（删除的二次确认），卡片事项看卡 */
function itemOfProject(item: InboxItem, projectId: string, cardOf: (cardId: string) => Card | undefined): boolean {
  if (item.internal?.projectId === projectId || item.origin?.projectId === projectId) return true;
  if (item.kind === "notice") return inboxItemProjectId(item) === projectId;
  const card = cardOf(item.cardId);
  return card !== undefined && mentionsProject(card.payload, projectId);
}

/** 一条还在等你的事项改名之后要改的几样；没有要改的是 undefined */
function renamedItemChange(item: InboxItem, before: Project, to: string): InboxItemChange | undefined {
  const change: InboxItemChange = {};
  const title = renameInTitle(item.title, before.name, to);
  if (title !== item.title) change.title = title;
  const source = renameQuoted(item.source, before.name, to);
  if (source !== item.source) change.source = source;
  if (item.internal?.projectId === before.id && item.internal.projectName !== to) change.internal = { ...item.internal, projectName: to };
  // "交给我做"的数据里调用的来处也写着来源（项目内部的："项目「X」内部 · 任务「T」"）
  if (item.kind === "notice") {
    const data = item.data as { origin?: { source?: unknown } } | undefined;
    if (data?.origin && typeof data.origin.source === "string") {
      const renamed = renameQuoted(data.origin.source, before.name, to);
      if (renamed !== data.origin.source) change.data = { ...data, origin: { ...data.origin, source: renamed } };
    }
  }
  return Object.keys(change).length > 0 ? change : undefined;
}

/** 没结束的任务改名之后的样子：项目内部的标记、涉及的项目里那个名字；不属于这个项目、没有要换的是 undefined */
function renamedTask(task: Task, before: Project, to: string): Task | undefined {
  if (task.deleted === true || ENDED_TASK_STATES.includes(task.state)) return undefined;
  const internal = task.internal?.projectId === before.id;
  if (!internal && !(task.projectIds ?? []).includes(before.id)) return undefined;
  const projects = task.projects.map((name) => (name === before.name ? to : name));
  const changedProjects = projects.some((name, i) => name !== task.projects[i]);
  const changedInternal = internal && task.internal!.projectName !== to;
  if (!changedProjects && !changedInternal) return undefined;
  return { ...task, projects, ...(changedInternal ? { internal: { ...task.internal!, projectName: to } } : {}) };
}

export interface RenameFollowDeps {
  reader: ReadonlyDatabase;
  cards: Pick<CardService, "buildUpdate" | "get">;
  inbox: Pick<InboxService, "list" | "isProcessed" | "buildUpdate">;
  tasks: Pick<TaskService, "list" | "buildChange">;
}

/**
 * 改名跟着换的那些（不追加：和项目事件同一批）：还在等你的卡、还在等你的待办事项、没结束的任务。
 * skipCardId：正在执行的那张快速动作卡（快速动作那边自己更新它，这里不碰它、也不碰它的事项）
 */
export function renameFollowEvents(deps: RenameFollowDeps, before: Project, to: string, skipCardId?: string): NewEvent[] {
  const events: NewEvent[] = [];
  for (const card of listAllPendingCards(deps.reader)) {
    if (card.id === skipCardId) continue;
    const payload = renamedCardPayload(card, before, to);
    if (payload !== undefined) events.push(deps.cards.buildUpdate(card.id, { payload }).event);
  }
  for (const item of deps.inbox.list()) {
    if (item.kind === "card" && item.cardId === skipCardId) continue;
    if (deps.inbox.isProcessed(item) || !itemOfProject(item, before.id, (cardId) => deps.cards.get(cardId))) continue;
    const change = renamedItemChange(item, before, to);
    if (change) events.push(deps.inbox.buildUpdate(item, change).event);
  }
  for (const task of deps.tasks.list()) {
    const next = renamedTask(task, before, to);
    if (next) events.push(deps.tasks.buildChange(task, next, { by: "system", change: "project_renamed" }).event);
  }
  return events;
}

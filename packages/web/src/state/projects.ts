// 项目列表和项目页的视图（纯函数）：项目列表频道上的项目，带上进行中的任务数（看板频道上未结束、涉及它的任务，
// 按项目编号认：同名的项目删掉之后再立，旧任务不算到新项目头上）、
// 负责人的活动状态，以及项目页上现在能做的动作（按协议包的 projectActions：守护进程按同一份校验）。
// 随时能归档、能删（481）：项目还有在做的事（正在做、排队的任务，定时任务正在跑的一次）时，点归档先在页面上弹确认写明要先停掉哪些
// （archiveStops，和守护进程同一份算法：确认之后把它们的编号带进请求）；删除任何状态都有，二次确认在待办里。
// 重置负责人是单独的入口（不在项目状态动作里），已归档的不能。
// 改名（482）：菜单和项目档案里在项目状态动作后面、删除前面（projectMenuItems），任何状态都有；改名框能不能点按协议包的同一份规矩
// （projectRenameCheck）。"属于哪个项目"那一栏按编号现取现在的名字（currentProjectName）。
// 项目页的"内部任务"一栏（projectInternalTasks：项目内部任务不上全局看板，在这里列出状态和进度）。
// 转入使用（go_live）只出确认卡；已经有一张在等（"首版做完了"卡、"转入使用"卡）时项目页上不再给这个按钮（卡就在"现在"里）。
import {
  type ArchiveStops,
  archiveStops,
  canResetMaintainer,
  ENDED_TASK_STATES,
  canSetProjectVoiceAnnounce,
  type Project,
  type ProjectAction,
  projectActions,
  type ProjectRenameProblem,
  projectRenameProblem,
  projectRenameProblemText,
  type ProjectState,
  availableTaskActions,
  isInternalTo,
  type Task,
  TASK_KIND_LABEL,
  taskKind,
  type TaskState,
  UNFINISHED_TASK_STATES,
  type WorkOrder,
} from "./protocol.ts";
import { taskStatusText } from "./board.ts";
import { taskOperationsLock } from "./operations-lock.ts";
import { type AgentActivity, agentActivity, type UiState } from "./ui-state.ts";
import { taskTokenCacheHit, taskTokenTotal } from "./usage.ts";
import { type BoardProgress, projectRowProgress } from "./workflow-view.ts";

export interface ProjectView {
  project: Project;
  /** 进行中的任务数：涉及这个项目、还没结束的任务 */
  activeTasks: number;
  /** 负责人的活动状态和说明（干活中在做什么、等你批准什么，没收到过是休眠） */
  activity: AgentActivity;
  /** 首个建设任务现在的状态 */
  buildTaskState: TaskState | undefined;
  /** 项目页上现在能做的项目状态动作（开工、停用、归档……；重置负责人不在这里） */
  actions: ProjectAction[];
  /** 自动播报开没开（默认关）；已归档的不能开关，没有这一项 */
  announce: boolean | undefined;
  /** 现在能不能重置负责人（项目页上单独的入口；已归档的不能） */
  canResetMaintainer: boolean;
  /** 归档前要先停掉的（有的话点归档先弹确认，写明这些；确认时把它们的编号带进请求）；已归档的、没有在做的事的是空的 */
  archiveStops: ArchiveStops;
}

/** 列表里的先后：使用中、建设中、筹备中、已停用、已归档（也是项目一览的分组） */
export const PROJECT_GROUPS = ["in_use", "building", "preparing", "retired", "archived"] as const satisfies readonly ProjectState[];

/** 涉及这个项目（按编号）、还没结束的任务数 */
export function projectActiveTasks(state: UiState, projectId: string): number {
  return Object.values(state.tasks).filter((t) => UNFINISHED_TASK_STATES.includes(t.state) && (t.projectIds ?? []).includes(projectId)).length;
}

/** 还在等你确认的转入使用确认卡："首版做完了"卡、"转入使用"卡；没有是 undefined */
export function pendingGoLiveCard(state: UiState, projectId: string): string | undefined {
  return Object.values(state.cards).find((c) => (c.card.type === "build_done" || c.card.type === "go_live") && c.card.status === "pending" && (c.card.payload as { projectId?: string }).projectId === projectId)?.card.id;
}

function viewOf(state: UiState, project: Project): ProjectView {
  const buildTaskState = project.buildTaskId === undefined ? undefined : state.tasks[project.buildTaskId]?.state;
  const open = Object.values(state.workOrders).filter((w) => w.projectId === project.id && w.state !== "ended");
  const waiting = pendingGoLiveCard(state, project.id) !== undefined;
  return {
    project,
    activeTasks: projectActiveTasks(state, project.id),
    activity: agentActivity(state, project.maintainerId),
    buildTaskState,
    actions: projectActions(project, buildTaskState).filter((a) => a !== "go_live" || !waiting),
    // 自动播报：能开关的给现在开没开，已归档的没有这一项
    announce: canSetProjectVoiceAnnounce(project) ? project.voiceAnnounce === true : undefined,
    canResetMaintainer: canResetMaintainer(project),
    archiveStops: project.state === "archived" ? { tasks: [], runs: [] } : stopsOf(state, project.id, open),
  };
}

/** 归档前要先停掉的：项目还没结束的工单按任务、这一次运行列（任务结没结束、还涉及哪些别的项目，定时任务的名字从状态里取） */
function stopsOf(state: UiState, projectId: string, open: readonly WorkOrder[]): ArchiveStops {
  return archiveStops(open, {
    taskOf: (taskId) => {
      const task = state.tasks[taskId];
      return task && { ended: ENDED_TASK_STATES.includes(task.state), otherProjects: (task.projectIds ?? []).flatMap((id) => (id === projectId ? [] : [state.projects[id]?.name ?? id])) };
    },
    jobTitle: (jobId) => state.scheduledJobs[jobId]?.title,
  });
}

/** 项目列表：按状态排，同一状态里先建的在前 */
export function projectViews(state: UiState): ProjectView[] {
  return Object.values(state.projects)
    .toSorted((a, b) => PROJECT_GROUPS.indexOf(a.state) - PROJECT_GROUPS.indexOf(b.state) || a.createdAt.localeCompare(b.createdAt))
    .map((p) => viewOf(state, p));
}

/** 某个项目（删掉的、没收到过的是 undefined） */
export function selectProject(state: UiState, projectId: string): ProjectView | undefined {
  const project = state.projects[projectId];
  return project && viewOf(state, project);
}

/** 项目页"内部任务"一栏里的一个 */
export interface InternalTaskView {
  task: Task;
  /** 流程、长程任务 */
  kindLabel: string;
  /** 状态写明原因（和看板、任务详情同一份 taskStatusText） */
  status: string;
  /**
   * 进度：和看板卡同一份（taskBoardProgress：流程是做完的步数、长程任务是已验收的阶段数）。计划授权之前（看板卡上写"尚无计划"）
   * 这里没有——状态已经写了"规划中""待确认 · 计划等你确认"，不再同时写"尚无计划"（projectRowProgress）
   */
  progress: BoardProgress | undefined;
  /** 这个任务名下的 token 总量 */
  tokens: number;
  /** 其中缓存命中的（写成"（其中缓存命中 …）"） */
  cacheHitTokens: number;
  /** 能不能在项目页上归档（结束了的，用户手动归档：和全局任务一样只有用户能归档；项目在用时运营方案里的一条不能） */
  archivable: boolean;
}

function internalTaskView(state: UiState, task: Task): InternalTaskView {
  return {
    task,
    kindLabel: TASK_KIND_LABEL[taskKind(task)],
    status: taskStatusText(task),
    progress: projectRowProgress(state, task),
    tokens: taskTokenTotal(state, task.id),
    cacheHitTokens: taskTokenCacheHit(state, task.id),
    // 项目在用时运营方案里的一条不能归档（要去掉请项目负责人改运营方案）
    archivable: availableTaskActions(task, "user").includes("archive") && taskOperationsLock(state, task) === undefined,
  };
}

/** 项目页"内部任务"一栏的三组 */
export interface ProjectInternalTasks {
  /** 没结束的 */
  open: InternalTaskView[];
  /** 结束了、还没归档的（每个有"归档"） */
  ended: InternalTaskView[];
  /** 归档了的：收起来 */
  archived: InternalTaskView[];
}

/**
 * 项目页的"内部任务"一栏：这个项目的内部任务（由项目的负责人执行的，不上全局看板），没结束的、结束了的、
 * 归档了的三组，各自新近有变化的在前。项目删掉了（不在项目列表里）就没有
 */
export function projectInternalTasks(state: UiState, projectId: string): ProjectInternalTasks {
  if (!state.projects[projectId]) return { open: [], ended: [], archived: [] };
  const mine = Object.values(state.tasks)
    .filter((t) => isInternalTo(t, projectId))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((t) => internalTaskView(state, t));
  return {
    open: mine.filter((v) => UNFINISHED_TASK_STATES.includes(v.task.state)),
    ended: mine.filter((v) => !UNFINISHED_TASK_STATES.includes(v.task.state) && v.task.state !== "archived"),
    archived: mine.filter((v) => v.task.state === "archived"),
  };
}

/** "发起任务"时能选的项目：没归档的（守护进程同样核对） */
export function selectableProjectNames(state: UiState): string[] {
  return projectViews(state)
    .filter((v) => v.project.state !== "archived")
    .map((v) => v.project.name);
}

/**
 * 这个项目还在立项（立项书没确认）：只涉及它的任务是它的内部任务，确认立项书之前不能发起（守护进程同样核对）。
 * "发起任务"时只选了它，对话框说明原因、不让发起
 */
export function stillChartering(state: UiState, name: string): boolean {
  return projectViews(state).some((v) => v.project.name === name && !v.project.charterConfirmed);
}

// ───────────────────────── 改名（482） ─────────────────────────

/** 项目管理菜单（项目一览卡片的长按 / 右键菜单）、项目档案里的按钮：项目状态动作，加上改名（任何状态都有） */
export type ProjectMenuItem = ProjectAction | "rename";

/**
 * 菜单和项目档案里按这个先后列：项目状态动作（开工、转入使用…、停用、归档……），然后改名，删除排最后（标红）。
 * 改名任何状态都有（建设中、使用中、已停用、已归档都能改；删掉的项目不在了，没有菜单）
 */
export function projectMenuItems(view: Pick<ProjectView, "actions">): ProjectMenuItem[] {
  const actions = view.actions.filter((a) => a !== "delete");
  return [...actions, "rename", ...(view.actions.includes("delete") ? (["delete"] as const) : [])];
}

/**
 * 改名框里的名字行不行（和守护进程同一份规矩，协议包的 projectRenameProblem）：空的、和现在一样的、太长的、和别的没删掉的项目重名的
 * "改名"点不了；重名、太长的框里直接说（rename.problem 的说法），空的、没变的不用说。行的是 undefined
 */
export function projectRenameCheck(state: UiState, projectId: string, draft: string): { problem: ProjectRenameProblem; text?: string } | undefined {
  const project = state.projects[projectId];
  if (!project) return undefined;
  const problem = projectRenameProblem(project, draft, Object.values(state.projects));
  if (problem === undefined) return undefined;
  return problem === "taken" || problem === "too_long" ? { problem, text: projectRenameProblemText(problem, draft) } : { problem };
}

/**
 * 项目现在叫什么（"属于哪个项目"那一栏：任务、定时任务、日历、MCP 登记……按编号现取，改了名跟着变）；
 * 手里没有这个项目（删掉了、还没收到）的用记着的名字
 */
export function currentProjectName(state: UiState, projectId: string | undefined, recorded: string | undefined): string {
  return (projectId === undefined ? undefined : state.projects[projectId]?.name) ?? recorded ?? projectId ?? "";
}

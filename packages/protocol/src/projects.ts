// 项目的名字：项目状态、项目类型、立项的入口、项目页上的动作、项目列表频道上的变化。
// 只有常量和纯函数，不引用 TypeBox（Web 只用这些常量和类型）。schema 在 project-schema.ts。
// "哪个状态能做哪个动作"只在这里定一次（PROJECT_ACTION_RULES）：守护进程据此校验迁移，Web 据此给出入口。
import { followLocale, t, tTable } from "./i18n/runtime.ts";
import type { TaskState } from "./tasks.ts";

/**
 * 项目状态：筹备中 →（确认并开工）建设中 →（建设任务做完，用户在"首版做完了"卡上选转入使用）使用中 ⇄ 已停用；
 * 没归档的项目随时能归档（筹备中、建设中的是 abandon 那条迁移，按钮也叫"归档"；使用中、已停用的是 archive）；取消归档回到归档前的状态。
 * 项目还有在做的事（正在做、排队的任务，定时任务正在跑的一次）时归档要用户先确认停掉它们（ArchiveStops，481）。
 * 删除从任何状态都能发起，要二次确认（没归档的确认删除时先停掉在做的、归档，再删）；删掉的项目不在这里（项目列表频道上一条 deleted 的变化）。
 * 项目状态变更时找用户——建设任务做完不再自动进入使用中，给用户一张"首版做完了"卡
 * （BUILD_DONE_CHOICES），不选就一直停在建设中。
 */
export const PROJECT_STATES = ["preparing", "building", "in_use", "retired", "archived"] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];

export const PROJECT_STATE_LABEL: Readonly<Record<ProjectState, string>> = tTable({
  preparing: "protocol.projects.state.preparing",
  building: "protocol.projects.state.building",
  in_use: "protocol.projects.state.inUse",
  retired: "protocol.projects.state.retired",
  archived: "protocol.projects.state.archived",
});

/** 项目类型（立项书里写明，确认即生效）：开发类（默认工具包带 bash，可以绑定外部工作目录）、其他 */
export const PROJECT_KINDS = ["dev", "other"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export const PROJECT_KIND_LABEL: Readonly<Record<ProjectKind, string>> = tTable({ dev: "protocol.projects.kind.dev", other: "protocol.projects.kind.other" });

/**
 * 项目从哪个入口诞生：秘书收口的"建议立项"卡上点了"立项"（用户明说、点"新建项目"，或者秘书自己建议的，都经这张卡），
 * 或者任务转为项目（不新建负责人，原任务的负责人接着做立项问答）；还有从运行时已有的会话接管（takeover：新建项目时选了
 * "从 Claude Code 会话接管"，不经秘书、直接建出，负责人接着那个会话）
 */
export const PROJECT_ORIGINS = ["suggestion", "task", "takeover"] as const;
export type ProjectOrigin = (typeof PROJECT_ORIGINS)[number];

/**
 * 项目页上用户能做的动作（project_action 请求）：
 * - start_build 开工：立项书已确认、还在筹备中的（"只确认，稍后开工"之后）；或者建设中、首个建设任务失败或取消了，
 *   再发起一个建设任务（它接替成为首个建设任务，做完时出"首版做完了"卡）；
 * - abandon 归档（筹备中、建设中 → 已归档；按钮叫"归档"，"首版做完了"卡上叫"放弃并归档"）、retire 停用、reactivate 重新启用、
 *   archive 归档（使用中、已停用 → 已归档）、unarchive 取消归档（回到归档前的状态）。项目还有在做的事时，两种归档都要带上
 *   "先停掉"的确认（ProjectActionParams.stop，见 archiveStops）；
 * - delete 删除：任何状态都能发起，不马上删，在待办里放一条二次确认（PROJECT_DELETE_CONFIRM）；没归档的确认删除时先停掉在做的、
 *   归档，再走删除；
 * - go_live 转入使用：建设中的，不马上转，出一张"转入使用"确认卡（go_live，卡上列转运营检查清单），用户在卡上确认才转——
 *   转运营不管谁发起（用户自己在项目页点、负责人提、秘书代办）都要用户确认，没有绕过的路（GO_LIVE_BY）。
 *   "首版做完了"卡已经在等的就用那一张（它的"转入使用"同样是这道确认）。
 * 重置负责人不改项目状态，不在这里：单独的 reset_maintainer 请求（canResetMaintainer）
 */
export const PROJECT_ACTIONS = ["start_build", "abandon", "retire", "reactivate", "archive", "unarchive", "go_live", "delete"] as const;
export type ProjectAction = (typeof PROJECT_ACTIONS)[number];

export const PROJECT_ACTION_LABEL: Readonly<Record<ProjectAction, string>> = tTable({
  start_build: "protocol.projects.action.startBuild",
  abandon: "protocol.projects.action.abandon",
  retire: "protocol.projects.action.retire",
  reactivate: "protocol.projects.action.reactivate",
  archive: "protocol.projects.action.archive",
  unarchive: "protocol.projects.action.unarchive",
  go_live: "protocol.projects.action.goLive",
  delete: "protocol.projects.action.delete",
});

/**
 * 项目列表频道上 project 事件的"这次是什么变化"：建出（立项、任务转为项目）、负责人交出立项书、立项书确认（只确认）、
 * 开工（确认并开工，或者稍后开工）、进入使用中（是用户在"首版做完了"卡上选转入使用；之前是首个建设任务完成时系统改的）、
 * 停用、重新启用、放弃、归档、取消归档、删除
 */
export const PROJECT_CHANGES = [
  "created",
  "charter_submitted",
  "charter_confirmed",
  "building_started",
  "in_use",
  "retired",
  "reactivated",
  "abandoned",
  "archived",
  "unarchived",
  "deleted",
  // 工具包变了（用户在项目页改、批准了"工具包变更"卡、负责人增减 skill 或减少能力）
  "toolkit_changed",
  // 用户在"首版做完了"卡上选继续建设，又建出一轮建设任务（项目留在建设中，buildTaskId 换成新的那个）
  "build_continued",
  // 用户在"立项要求变更"卡上确认了，立项书改写了（目标、范围、首版；项目类型、工作目录不变）
  "charter_changed",
  // 用户在"运营方案变更"卡上确认了，现在生效的运营方案换了（项目状态不变；"首版做完了"卡上确认并转入使用的记在 in_use 那一条上）
  "operations_changed",
  // 用户在"规范改写"卡上确认了，本项目的规范改写变了（跟新版规范的，项目上记着的规范版本换成新的）
  "standard_changed",
  // 规范上线之前建的项目，用户在"补齐规范文档"卡上选了补齐：改用现在的规范（项目上记下规范版本，有模板的几份从模板放进档案）
  "standard_adopted",
  // 负责人用的运行时（Project.runtime）或给它选的值（Project.runtimeOptions）改了（项目状态不变）
  "runtime_set",
  // 从运行时已有的会话接管来的（Project.takeover）交还了、收回了（项目状态不变）
  "takeover_set",
  // 开关了自动播报（Project.voiceAnnounce；项目状态不变）
  "voice_announce_set",
  // 改名了（482）：只改显示的名字（Project.name，旧名记进 Project.renames），编号、工作目录、档案、服务、工具名都不动（项目状态不变）
  "renamed",
] as const;
export type ProjectChange = (typeof PROJECT_CHANGES)[number];

/**
 * 每个动作能从哪些状态发起、到哪个状态（unarchive 回到归档前的状态；delete、go_live 不改状态，等用户确认）、
 * 在项目列表频道上记成什么变化（delete、go_live 没有：确认删除时才记 deleted，在确认卡上确认转入使用时才记 in_use）。
 * 守护进程按它校验和迁移，Web（含原型的假连接）按它给出入口：都只用这一份，迁移本身用 projectActionTarget
 */
export const PROJECT_ACTION_RULES: Readonly<
  Record<ProjectAction, { from: readonly ProjectState[]; to: ProjectState | "archived_from" | "unchanged"; change?: ProjectChange }>
> = {
  start_build: { from: ["preparing", "building"], to: "building", change: "building_started" },
  abandon: { from: ["preparing", "building"], to: "archived", change: "abandoned" },
  retire: { from: ["in_use"], to: "retired", change: "retired" },
  reactivate: { from: ["retired"], to: "in_use", change: "reactivated" },
  archive: { from: ["in_use", "retired"], to: "archived", change: "archived" },
  unarchive: { from: ["archived"], to: "archived_from", change: "unarchived" },
  go_live: { from: ["building"], to: "unchanged" },
  // 任何状态都能发起（481）：没归档的确认删除时先归档
  delete: { from: PROJECT_STATES, to: "unchanged" },
};

/** 这两个动作让项目进入已归档：项目还有在做的事时要带上"先停掉"的确认（archiveStops） */
export const ARCHIVING_ACTIONS: readonly ProjectAction[] = ["abandon", "archive"];

/** 没归档的项目归档用哪个动作：筹备中、建设中是 abandon，使用中、已停用是 archive；已归档的没有 */
export function archivingAction(project: { state: ProjectState }): ProjectAction | undefined {
  return ARCHIVING_ACTIONS.find((action) => PROJECT_ACTION_RULES[action].from.includes(project.state));
}

/**
 * 重置负责人（reset_maintainer 请求）：不改项目状态，负责人新开一段会话、只凭项目档案重建理解（没有上一段的摘要），
 * 旧会话保留可查；已归档的项目负责人会话只读，不能重置
 */
export let RESET_MAINTAINER_LABEL = "";

export function canResetMaintainer(project: { state: ProjectState }): boolean {
  return project.state !== "archived";
}

/** 能不能开关项目的自动播报：已归档的不会再有进展；守护进程和 Web 的项目页共用 */
export function canSetProjectVoiceAnnounce(project: { state: ProjectState }): boolean {
  return project.state !== "archived";
}

// ───────────────────────── 改名（482） ─────────────────────────

/** 项目名的长度（建议立项卡、任务转为项目、改名都按它） */
export const PROJECT_NAME_MAX = 40;

/**
 * 改名时名字不行的几种：空的、和现在一样、太长、和别的没删掉的项目重名（不管它在什么状态；同转为项目那条规矩）。
 * 改名任何状态都能做（已删除的项目不在了）；只改显示的名字，编号、工作目录、档案、服务、工具名都不动（ADR-0010 补记）
 */
export type ProjectRenameProblem = "empty" | "same" | "too_long" | "taken";

/** 改名之前的名字整理：去掉首尾空白，中间连着的空白并成一个空格（守护进程、项目页、原型共用） */
export function projectNameDraft(draft: string): string {
  return draft.replace(/\s+/g, " ").trim();
}

/**
 * 改成这个名字行不行（项目页的改名框能不能点、守护进程收到改名请求、秘书的快速动作都用这一份）：projects 是现在没删掉的项目。
 * 行的是 undefined
 */
export function projectRenameProblem(project: { id: string; name: string }, draft: string, projects: readonly { id: string; name: string }[]): ProjectRenameProblem | undefined {
  const name = projectNameDraft(draft);
  if (name.length === 0) return "empty";
  if (name === project.name) return "same";
  if (name.length > PROJECT_NAME_MAX) return "too_long";
  if (projects.some((p) => p.id !== project.id && p.name === name)) return "taken";
  return undefined;
}

/** 名字不行的说法（改名框里、守护进程拒绝的原因、交回秘书的）："已经有一个叫「记账本」的项目了，换一个名字" */
export function projectRenameProblemText(problem: ProjectRenameProblem, draft: string): string {
  const name = projectNameDraft(draft);
  switch (problem) {
    case "empty":
      return t("protocol.projects.rename.empty");
    case "same":
      return t("protocol.projects.rename.same", { name });
    case "too_long":
      return t("protocol.projects.rename.tooLong", { max: PROJECT_NAME_MAX });
    case "taken":
      return t("protocol.projects.rename.taken", { name });
  }
}

/** 项目以前叫过的名字（改名前的，按先后；没改过名是空的） */
export function projectFormerNames(project: { renames?: readonly { from: string }[] | undefined }): string[] {
  return (project.renames ?? []).map((r) => r.from);
}

/** 名字写在句子里的几种引号（中文「」，英文的弯引号、直引号）：连引号一起认，句子里别处出现同样的字不动 */
// @i18n-ignore-start data：认句子里的引号，不是给人看的字
const NAME_QUOTES: ReadonlyArray<readonly [string, string]> = [
  ["「", "」"],
  ["“", "”"],
  ['"', '"'],
];
/** 标题里名字前面的冒号（中文全角、英文半角加空格） */
const TITLE_COLONS = ["：", ": "];
// @i18n-ignore-end

/** 句子里引号括着的旧名换成新名（各种引号照原样留着）；没有的原样交回（还在等你的卡、事项跟着改名时用，守护进程和原型共用） */
export function renameQuoted(text: string, from: string, to: string): string {
  let out = text;
  for (const [open, close] of NAME_QUOTES) out = out.split(`${open}${from}${close}`).join(`${open}${to}${close}`);
  return out;
}

/** 待办事项的标题：引号括着的，加上"立项书等你确认：相册库"这种冒号后面紧跟着、到结尾就是名字的 */
export function renameInTitle(text: string, from: string, to: string): string {
  const out = renameQuoted(text, from, to);
  for (const colon of TITLE_COLONS) if (out.endsWith(`${colon}${from}`)) return `${out.slice(0, out.length - from.length)}${to}`;
  return out;
}

/** 卡片负载里属于这个项目的项目名（带着 projectId 和 projectName 的那一层，嵌着的也算）换成新名；没有要换的交回同一个对象 */
export function renamedProjectPayload<T>(value: T, projectId: string, to: string): T {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((v: unknown) => {
      const r = renamedProjectPayload(v, projectId, to);
      if (r !== v) changed = true;
      return r;
    });
    return (changed ? next : value) as T;
  }
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  for (const [key, v] of Object.entries(record)) {
    const r = renamedProjectPayload(v, projectId, to);
    if (r !== v) (next ??= { ...record })[key] = r;
  }
  if (record.projectId === projectId && typeof record.projectName === "string" && record.projectName !== to) (next ??= { ...record }).projectName = to;
  return (next ?? value) as T;
}

// ───────────────────────── 归档前先停掉在做的（481） ─────────────────────────

/** 归档前要先停掉的一个任务（走任务现有的取消）：涉及别的项目的（跨项目任务）写明还涉及哪几个，会整个取消 */
export interface ArchiveStopTask {
  id: string;
  title: string;
  /** 它还涉及的别的项目（名字）：跨项目任务取消是整个取消 */
  otherProjects: string[];
}

/** 归档前要停掉的定时任务的一次运行（工单不属于任务）：这一次运行停掉，记成中断 */
export interface ArchiveStopRun {
  runId: string;
  /** 定时任务的名字 */
  title: string;
}

/** 项目归档前要先停掉的：正在做、排队的任务，定时任务正在跑（或排着）的那一次运行。两样都空的不用确认 */
export interface ArchiveStops {
  tasks: ArchiveStopTask[];
  runs: ArchiveStopRun[];
}

/** 工单里认得出要停哪样的几项：属于任务的有任务，定时任务的运行有作业和这一次运行；工单的状态（排着的运行不算在做） */
export interface ArchiveStopOrder {
  state: string;
  taskId?: string | undefined;
  taskTitle?: string | undefined;
  title: string;
  scheduledJobId?: string | undefined;
  runId?: string | undefined;
}

/**
 * 项目还没结束的工单 → 归档前要先停掉的（守护进程、项目页、原型、秘书的快速动作共用这一份）：
 * - 属于任务的按任务列（同一个任务的几张工单只列一次）；任务已经结束了的（做完了、工单还在写回）不列——归档时那一段直接结束；
 *   taskOf 给出任务结没结束、还涉及哪些别的项目（不给、认不出的当没结束、只涉及这个项目）；
 * - 定时任务的运行按这一次运行列，名字用作业的名字（jobTitle 认不出时用工单上的说法）；还排着、没开始的不列——归档时触发登记暂停，
 *   排着的那一次照旧一并丢掉（不算停掉在做的）
 */
export function archiveStops(
  orders: readonly ArchiveStopOrder[],
  lookup: { taskOf?: (taskId: string) => { ended: boolean; otherProjects: readonly string[] } | undefined; jobTitle?: (jobId: string) => string | undefined } = {},
): ArchiveStops {
  const tasks = new Map<string, ArchiveStopTask>();
  const runs = new Map<string, ArchiveStopRun>();
  for (const order of orders) {
    if (order.taskId !== undefined) {
      const task = lookup.taskOf?.(order.taskId);
      if (task?.ended === true || tasks.has(order.taskId)) continue;
      tasks.set(order.taskId, { id: order.taskId, title: order.taskTitle ?? "", otherProjects: [...(task?.otherProjects ?? [])] });
    } else if (order.runId !== undefined && order.state !== "pending" && !runs.has(order.runId)) {
      runs.set(order.runId, { runId: order.runId, title: (order.scheduledJobId === undefined ? undefined : lookup.jobTitle?.(order.scheduledJobId)) ?? order.title });
    }
  }
  return { tasks: [...tasks.values()], runs: [...runs.values()] };
}

/** 有没有要先停掉的（没有的归档不用确认） */
export function hasArchiveStops(stops: ArchiveStops): boolean {
  return stops.tasks.length > 0 || stops.runs.length > 0;
}

/** 确认里带上的"先停掉哪些"：任务编号、这一次运行的编号（ProjectActionParams.stop） */
export function archiveStopKeys(stops: ArchiveStops): string[] {
  return [...stops.tasks.map((x) => x.id), ...stops.runs.map((x) => x.runId)];
}

/**
 * 确认里带上的覆盖了现在要停的每一样（确认之后又有新的任务开始了，要再确认一次，免得悄悄停掉用户没看到的）。
 * 没有要停的总是覆盖
 */
export function archiveStopsCovered(stops: ArchiveStops, confirmed: readonly string[] | undefined): boolean {
  const ok = new Set(confirmed ?? []);
  return archiveStopKeys(stops).every((key) => ok.has(key));
}

/**
 * 要先停掉的说成一句（确认框、待办里删除的确认、秘书的确认卡、被拒的原因共用）：
 * "会先停掉正在做的任务：t-3「加周报」、t-5「迁移照片」（它还涉及项目「家庭网盘」，会整个取消）；定时任务「出简报」会停掉这一次运行"。
 * 没有要停的是空的
 */
export function archiveStopsText(stops: ArchiveStops): string {
  const sep = t("protocol.common.listSep");
  const quote = (title: string) => t("protocol.projects.quoted", { title });
  const tasks = stops.tasks.map((task) => {
    const label = t("protocol.readableIds.label", { id: task.id, name: task.title });
    return task.otherProjects.length === 0 ? label : t("protocol.projects.archiveStops.crossProject", { task: label, projects: task.otherProjects.map(quote).join(sep) });
  });
  const parts = [
    ...(tasks.length > 0 ? [t("protocol.projects.archiveStops.tasks", { tasks: tasks.join(sep) })] : []),
    ...(stops.runs.length > 0 ? [t("protocol.projects.archiveStops.runs", { runs: stops.runs.map((r) => quote(r.title)).join(sep) })] : []),
  ];
  return parts.join(t("protocol.common.semiSep"));
}

/** 有在做的事、请求里没带"先停掉"的确认（或者没盖住现在要停的）时被拒的说法：写明要停哪些 */
export function archiveStopsRefusal(stops: ArchiveStops): string {
  return t("protocol.projects.archiveStops.refusal", { stops: archiveStopsText(stops) });
}

/** 取消归档时归档前的状态没记下（不该发生）：回到筹备中 */
const UNARCHIVE_FALLBACK: ProjectState = "preparing";

/**
 * 做这个动作之后项目到哪个状态、项目列表频道上记成什么变化，以及之后的"归档前的状态"（归档时记下，别的时候清掉）。
 * 删除（等二次确认）、转入使用（等确认卡）不改状态，返回 undefined。能不能做另看 projectActions
 */
export function projectActionTarget(
  project: { state: ProjectState; archivedFrom?: ProjectState },
  action: ProjectAction,
): { state: ProjectState; change: ProjectChange; archivedFrom?: ProjectState } | undefined {
  const rule = PROJECT_ACTION_RULES[action];
  if (rule.change === undefined || rule.to === "unchanged") return undefined;
  const state = rule.to === "archived_from" ? (project.archivedFrom ?? UNARCHIVE_FALLBACK) : rule.to;
  return { state, change: rule.change, ...(state === "archived" ? { archivedFrom: project.state } : {}) };
}

/**
 * "首版做完了"卡（build_done）上的三个选择：转入使用（项目进入使用中，以后运营态的东西从这里接上）、
 * 继续建设（项目留在建设中，负责人按你写的一句话起草下一轮建设任务的计划，照常找你确认）、放弃并归档（照项目页上的放弃）。
 * 卡片动作名就是它们
 */
export const BUILD_DONE_CHOICES = ["put_in_use", "keep_building", "abandon"] as const;
export type BuildDoneChoice = (typeof BUILD_DONE_CHOICES)[number];

export const BUILD_DONE_CHOICE_LABEL: Readonly<Record<BuildDoneChoice, string>> = tTable({
  put_in_use: "protocol.projects.buildDone.putInUse",
  keep_building: "protocol.projects.buildDone.keepBuilding",
  abandon: "protocol.projects.buildDone.abandon",
});

// ───────────────────────── 转入使用的确认 ─────────────────────────

/**
 * 谁发起的转入使用（不管谁发起都必须用户确认）：用户自己在项目页点的、项目的负责人提的（propose_go_live）、
 * 秘书照用户说的代办的（秘书的 propose_go_live）。都只出"转入使用"确认卡，用户在卡上确认才转
 */
export const GO_LIVE_BY = ["user", "maintainer", "secretary"] as const;
export type GoLiveBy = (typeof GO_LIVE_BY)[number];

export const GO_LIVE_BY_LABEL: Readonly<Record<GoLiveBy, string>> = tTable({
  user: "protocol.projects.goLive.by.user",
  maintainer: "protocol.projects.goLive.by.maintainer",
  secretary: "protocol.projects.goLive.by.secretary",
});

/**
 * "转入使用"确认卡（go_live）上的两个选择：确认转入使用（卡片动作和"首版做完了"卡同名 put_in_use：带着运营方案的就是"确认并转入使用"）、
 * 先不转（项目留在建设中）
 */
export const GO_LIVE_CHOICES = ["put_in_use", "dismiss"] as const;
export type GoLiveChoice = (typeof GO_LIVE_CHOICES)[number];

export const GO_LIVE_CHOICE_LABEL: Readonly<Record<GoLiveChoice, string>> = tTable({
  put_in_use: "protocol.projects.goLive.confirm",
  dismiss: "protocol.projects.goLive.dismiss",
});

/** "转入使用"确认卡的标题（卡上、待我处理里） */
export function goLiveTitle(p: { projectName: string }): string {
  return t("protocol.projects.goLive.title", { name: p.projectName });
}

/** "首版做完了"卡的标题（卡上、待我处理里）：第一轮是首版，继续建设之后写第几轮 */
export function buildDoneTitle(p: { projectName: string; round: number }): string {
  return p.round <= 1 ? t("protocol.projects.buildDone.title", { name: p.projectName }) : t("protocol.projects.buildDone.titleRound", { name: p.projectName, round: p.round });
}

/** 立项书卡上的两种确认（按钮、负责人会话里的说明、项目档案里的立项书、素材都用这一份说法） */
export const CHARTER_DECISIONS = ["start", "later"] as const;
export type CharterDecision = (typeof CHARTER_DECISIONS)[number];

export const CHARTER_DECISION_LABEL: Readonly<Record<CharterDecision, string>> = tTable({ start: "protocol.projects.charterDecision.start", later: "protocol.projects.charterDecision.later" });

// ───────────────────────── 立项要求变更 ─────────────────────────

/**
 * 立项书确认之后能经"立项要求变更"改的几项：目标、范围、首版。决定运行时行为的那几项不走这条路——项目类型、工作目录不能改，
 * 工具包照旧走工具包变更卡（CHARTER_FIXED_NOTE）
 */
export const CHARTER_CHANGEABLE = ["goal", "scope", "firstVersion"] as const;
export type CharterField = (typeof CHARTER_CHANGEABLE)[number];

export const CHARTER_FIELD_LABEL: Readonly<Record<CharterField, string>> = tTable({
  goal: "protocol.projects.charterField.goal",
  scope: "protocol.projects.charterField.scope",
  firstVersion: "protocol.projects.charterField.firstVersion",
});

/** 卡上、工具说明里写明哪些不走这条路 */
export let CHARTER_FIXED_NOTE = "";

followLocale(() => {
  RESET_MAINTAINER_LABEL = t("protocol.projects.resetMaintainer");
  CHARTER_FIXED_NOTE = t("protocol.projects.charterFixedNote");
});

/** 立项要求里能改的那几项（立项书的一部分） */
export interface CharterRequirements {
  goal: string;
  scope: string[];
  firstVersion: string;
}

/** 负责人提的立项要求变更：只写要改的几项，没写的照旧（写了的整项按写的算，范围要写全） */
export type CharterDraft = Partial<CharterRequirements>;

/** 立项要求变更里的一处（卡上逐条对照新旧）：目标、首版写前后两句；范围写去掉的和加上的条目 */
export type CharterChangeItem =
  | { field: "goal" | "firstVersion"; before: string; after: string }
  | { field: "scope"; removed: string[]; added: string[] };

/** 改动合上现在的立项书：没写的几项照旧（只动目标、范围、首版，别的原样） */
export function mergeCharterDraft<C extends CharterRequirements>(charter: C, draft: CharterDraft): C {
  return {
    ...charter,
    ...(draft.goal === undefined ? {} : { goal: draft.goal.trim() }),
    ...(draft.scope === undefined ? {} : { scope: draft.scope.map((s) => s.trim()).filter((s) => s.length > 0) }),
    ...(draft.firstVersion === undefined ? {} : { firstVersion: draft.firstVersion.trim() }),
  };
}

/** 两版立项书在能改的那几项上的不同（没有不同是空的）：范围按条目比，先后不算 */
export function charterChangeItems(before: CharterRequirements, after: CharterRequirements): CharterChangeItem[] {
  const items: CharterChangeItem[] = [];
  if (before.goal !== after.goal) items.push({ field: "goal", before: before.goal, after: after.goal });
  const removed = before.scope.filter((s) => !after.scope.includes(s));
  const added = after.scope.filter((s) => !before.scope.includes(s));
  if (removed.length > 0 || added.length > 0) items.push({ field: "scope", removed, added });
  if (before.firstVersion !== after.firstVersion) items.push({ field: "firstVersion", before: before.firstVersion, after: after.firstVersion });
  return items;
}

const quoted = (s: string) => t("protocol.projects.quoted", { title: s });

/** 一处改动写成一句（卡的纯文本降级、交给负责人的通知、立项书末尾的变更记录）："首版：「…」→「…」"；"范围：去掉「…」；加上「…」" */
export function charterChangeItemText(item: CharterChangeItem): string {
  const label = CHARTER_FIELD_LABEL[item.field];
  if (item.field !== "scope") return t("protocol.projects.charterChange.text", { label, before: item.before, after: item.after });
  const quote = quoted;
  const sep = t("protocol.common.listSep");
  const parts = [
    ...(item.removed.length > 0 ? [t("protocol.projects.charterChange.removed", { items: item.removed.map(quote).join(sep) })] : []),
    ...(item.added.length > 0 ? [t("protocol.projects.charterChange.added", { items: item.added.map(quote).join(sep) })] : []),
  ];
  return t("protocol.projects.charterChange.scope", { label, parts: parts.join(t("protocol.common.semiSep")) });
}

/** 工具包的形状（同计划的工具包 PlanToolkit） */
export interface ToolkitShape {
  skills: string[];
  mcp: string[];
  bash: boolean;
  network: boolean;
  /** 能不能给秘书发消息：不写是能，关掉了是 false（canTellSecretary） */
  tellSecretary?: boolean;
  /** 能不能发附件：不写是能，关掉了是 false（canSendAttachment） */
  sendAttachment?: boolean;
}

/** 什么都不带的工具包（立项书确认之前；起草计划时） */
export function emptyToolkit(): ToolkitShape {
  return { skills: [], mcp: [], bash: false, network: false };
}

/** 项目现在的工具包：立项书确认之后才有，之前什么都不带 */
export function projectToolkit(project: { charterConfirmed: boolean; toolkit?: ToolkitShape | undefined }): ToolkitShape {
  return project.charterConfirmed && project.toolkit ? project.toolkit : emptyToolkit();
}

/** 工具包带不带 bash 的说法（"工具包带 bash"） */
export function toolkitBashWording(bash: boolean): string {
  return `工具包${bash ? "带" : "不带"} bash`; // @i18n-ignore model：负责人的系统提示、工具结果里用
}

/** 待办里属于某个项目的事项（删除的二次确认）：事项数据里记着的项目编号 */
export function inboxItemProjectId(item: object): string | undefined {
  const data: unknown = "data" in item ? item.data : undefined;
  if (typeof data !== "object" || data === null || !("projectId" in data)) return undefined;
  return typeof data.projectId === "string" ? data.projectId : undefined;
}

/** 删除项目的二次确认（待办里的通知 project_delete）上的两个动作 */
export const PROJECT_DELETE_CONFIRM = "确认删除"; // @i18n-ignore fixed：事项的动作按字认
export const PROJECT_DELETE_CANCEL = "不删了"; // @i18n-ignore fixed：事项的动作按字认

/** 首个建设任务失败或取消了（项目留在建设中，可以再开工一次） */
const ENDED_UNSUCCESSFULLY: readonly TaskState[] = ["failed", "cancelled"];

/**
 * 某个项目现在能做哪些动作（按 PROJECT_ACTION_RULES，加上开工的前提）：项目页按它给出入口，守护进程按它校验。
 * buildTaskState 是首个建设任务现在的状态（没有就不给）
 */
export function projectActions(project: { state: ProjectState; charterConfirmed: boolean }, buildTaskState?: TaskState): ProjectAction[] {
  return PROJECT_ACTIONS.filter((action) => {
    if (!PROJECT_ACTION_RULES[action].from.includes(project.state)) return false;
    if (action !== "start_build") return true;
    if (project.state === "preparing") return project.charterConfirmed;
    return buildTaskState !== undefined && ENDED_UNSUCCESSFULLY.includes(buildTaskState);
  });
}

/** 动作在句子里的说法：按钮上要再确认的带"…"（"转入使用…"），句子里不带 */
const actionWord = (action: ProjectAction) => PROJECT_ACTION_LABEL[action].replace(/…$/, "");

/** 动作不能做时的说法（"已停用的项目不能放弃"） */
export function projectActionRefusal(project: { state: ProjectState; charterConfirmed: boolean }, action: ProjectAction): string {
  const rule = PROJECT_ACTION_RULES[action];
  const here = PROJECT_STATE_LABEL[project.state];
  if (!rule.from.includes(project.state)) {
    return t("protocol.projects.refusal.state", {
      state: here,
      action: actionWord(action),
      allowed: rule.from.map((s) => PROJECT_STATE_LABEL[s]).join(t("protocol.common.listSep")),
    });
  }
  if (action === "start_build" && project.state === "preparing") return t("protocol.projects.refusal.charterUnconfirmed");
  if (action === "start_build") return t("protocol.projects.refusal.buildRunning");
  return t("protocol.projects.refusal.other", { action: actionWord(action) });
}

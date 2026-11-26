// 任务控制快速动作：用户在对话里说"暂停 / 继续 / 取消任务 X"，
// 秘书用"提议快速动作"提出 pause_task / resume_task / cancel_task，按快速动作流程执行。
// - 参数：任务（编号或完整标题，照抄用户的说法；同名的要写编号）。规范化时认出是哪个任务；现在能不能做只看
//   "谁能改"表推出的 availableTaskActions（assertUserCan），做不了的提议直接被拒（不出卡），说法是 taskActRefusal；
// - "点明了"（运行时判定，照记忆命令的做法从严：取消是终态，误判代价大）：
//   - 只看用户自己说的话（打的字，以及语音识别出的文字：语音转写和打的字一样参与判定），一句一句、一个分句一个分句地看（句号、问号、分号、换行分句，逗号、顿号分分句）；
//   - 问句不算：以问号结尾，或者以"吗""么""呢""没有"这类收尾的（"t-3 取消了吗？"）；
//   - 分句里有这个动作的说法（暂停；继续、恢复；取消），它前面（同一分句里）没有否定词；
//   - 任务（编号作为一个词，或完整标题）出现在动作词后面到这一分句结束的那一段里（"取消 t-3"），或者是"把 X 暂停"的 X；
//     那一段只是指代（"取消这个"）时，任务要在用户引用的卡片上；
//   - 认任务（这里和下面两个都是）：编号或完整标题，子串不算——标题前面紧挨着的要是段首、标点、空白或引导词，
//     别的任务更长的标题把它盖住时算那个（"取消 AI 日报"不算点明取消"日报"，"日报汇总"不算"日报"），拿不准的出卡（mentionsRef）；
//   - 否则算推断（"取消提醒 r-1，t-3 怎么样了"），推断出来的一律先问（confirm: ask_when_inferred），不论关注类别设置如何。
//   不落入任何内置类别（用户的自定义类别照样能按 quick_action:pause_task 匹配它）；
// - 执行走执行控制器的结构化接口 prepareAct：任务控制算用户改的状态（by: user，按"谁能改"表里用户那一行校验），
//   和快速动作卡、操作记录同一事务追加；执行时再查一次能不能做（确认之前任务可能变了），做不了卡片保持待处理。
//   暂停、取消落到负责人身上的效果（中止手头这一轮）、名额满了回到排队中都是控制器和负责人模块的事。
// 照同一套加了两个（taskRunActions）：run_task_now（定时 / 事件触发的任务立即运行一次，走触发底座的 prepareRunNow）、
// set_voice_announce（开关跑完自动播报，走 tasks.buildVoiceAnnounce）。点明的判定照任务控制从严：同一个分句（所在的句子不是问句）里
// 同时写着这个任务（编号或完整标题）和这个说法、方向对——立即运行一次（"再跑一次""立即运行"……）前面没有否定词；打开是念出来的说法
// （"念给我""播报"……）加上说的是以后每次（"以后""每次""跑完""自动"……），没有否定和关掉；关掉是否定词紧挨着念、读、播报，
// 或者"关掉、取消……"和播报在一起。
// 提出时就看能不能做（上一次还在跑、不是定时触发的、项目内部的……），不能的直接拒、原因交回秘书，不出卡。
// 照同一套加了 set_project_voice_announce（projectAnnounceAction）：开关项目的自动播报，走 projects.buildVoiceAnnounce。
// 照同一套加了 archive_project、delete_project（projectArchiveActions，481）：归档照项目页上的归档——项目里还有在做的事时卡上写明会先停掉哪些，
// 总要用户在卡上确认（confirmFor 给 always）；没有的照任务控制（点明了直接做，推断出来的先问）。删除只往待办放同一条二次确认，
// 用户在那里点"确认删除"才删，秘书删不了。项目内部的任务、运营方案里的条目照旧不归秘书管（这里只认项目）。
// 照同一套加了 rename_project（projectRenameAction，482）：改名照项目页上的改名（projects.buildRename，只改名字）。点明的判定：
// 同一句话（不是问句）里写着这个项目（编号或完整的名字）、改名的说法（"改名""改叫""改成""重命名"……，同一分句里前面没有否定词），
// 新名字原样出现在说法后面——用户明确说了新名字的直接改；对不上的（名字是二狗想的、说得不清楚的）出卡先问。
import {
  archiveStopKeys,
  archiveStopsText,
  forModel,
  hasArchiveStops,
  isProjectInternal,
  type Project,
  projectNameDraft,
  projectRenameProblem,
  projectRenameProblemText,
  t,
  type Task,
  type TaskAction,
  TASK_STATE_LABEL,
  taskName,
  Type,
} from "@ergo/protocol";
import { VIEW_BOARD_TOOL } from "../board/tool-names.ts";
import {
  bareText,
  clausesOf,
  defineQuickAction,
  type ExplicitFinding,
  isQuestion,
  mentionsRef,
  type NamedRef,
  NEGATIONS,
  type NormalizedQuickAction,
  ownWords,
  type QuickActionExecutor,
  sentencesOf,
  type UserTurn,
} from "../quick-actions/index.ts";
import { RequestRejected } from "../errors.ts";
import type { EventStore } from "../events/event-store.ts";
import { type ArchiveDeleteProjects, listProjects, type RenameProjects, type VoiceAnnounceProjects } from "../projects/api.ts";
import type { ScheduledJobs } from "../scheduled-jobs/jobs.ts";
import { findByIdOrName } from "../util/find-by-ref.ts";
import type { TaskDeletion } from "./deletion.ts";
import type { TaskExecution } from "./execution.ts";
import { assertUserCan } from "./state-machine.ts";
import type { TaskService } from "./tasks.ts";

/** 三种任务控制的动作类型（秘书的系统提示、工具说明里引用） */
export const TASK_CONTROL_ACTION = { pause: "pause_task", resume: "resume_task", cancel: "cancel_task" } as const;

/**
 * 三种任务控制：动作类型、对应的用户控制、中文名（快速动作的名字：工具说明里列给秘书，登记时取定，照旧中文）、
 * 用户说它时的说法（认中文输入）；卡上那句"暂停任务 t-3「…」"按当时的语言写（titleOf）
 */
// @i18n-ignore-start model：快速动作的名字、用法写进秘书的工具说明；triggers 认用户的中文输入
const CONTROLS = [
  { type: TASK_CONTROL_ACTION.pause, action: "pause", title: "暂停任务", usage: "用户要暂停某个任务", triggers: ["暂停"] },
  {
    type: TASK_CONTROL_ACTION.resume,
    action: "resume",
    title: "继续任务",
    usage: "用户要已暂停的（或卡住求助、他已经回过话的）任务接着执行",
    triggers: ["继续", "恢复"],
  },
  { type: TASK_CONTROL_ACTION.cancel, action: "cancel", title: "取消任务", usage: "用户要取消某个还没结束的（或失败了的）任务", triggers: ["取消"] },
] as const satisfies ReadonlyArray<{ type: string; action: TaskAction; title: string; usage: string; triggers: readonly string[] }>;
// @i18n-ignore-end

/** 卡上、操作记录里那一句（按当时的语言写）："暂停任务 t-3「…」" */
const titleOf = (action: (typeof CONTROLS)[number]["action"], task: Task): string => {
  const name = taskName(task);
  if (action === "pause") return t("tasks.control.pause", { task: name });
  return action === "resume" ? t("tasks.control.resume", { task: name }) : t("tasks.control.cancel", { task: name });
};

const Params = Type.Object(
  { task: Type.String({ minLength: 1, description: "哪个任务：任务编号（t-3，看板上有）或完整的任务标题，尽量照抄用户的说法" }) }, // @i18n-ignore model
  { additionalProperties: false },
);

/** 动作词后面只是指代：任务要在引用的卡片上 */
const DEICTIC = new Set(["", "这个", "这个任务", "那个", "那个任务", "它", "这张卡", "卡上的", "卡片上的", "引用的"]); // @i18n-ignore data：认用户的中文输入

/**
 * 这段话里点到了这个任务：编号，或者完整标题（排版上的差别不算）。子串不算（取消不可逆，"日报"不该直接命中"AI 日报"），
 * 别的任务更长的标题把这一处盖住时算那个（others）；判法在 quick-actions/explicit.ts 的 mentionsRef，按句、分句、问句的判法也在那里
 */
const mentions = (text: string, task: Task, others: readonly NamedRef[]): boolean => mentionsRef(text, { id: task.id, name: task.title }, others);

/** 别的任务（认标题时更长的那个优先；项目内部的也算上，只用来比，不往外说） */
const othersThan = (tasks: TaskService, task: Task): NamedRef[] => tasks.list().flatMap((tk) => (tk.id === task.id ? [] : [{ id: tk.id, name: tk.title }]));

/**
 * 用户说的一段话里，这个动作的每个说法（不在问句里、前面没有否定词）指着的那一段：动作词后面到分句结束的那一段，
 * 以及"把 X 暂停"的 X
 */
function controlTargets(text: string, triggers: readonly string[]): string[] {
  const targets: string[] = [];
  for (const sentence of sentencesOf(text)) {
    if (isQuestion(sentence)) continue;
    for (const clause of clausesOf(sentence)) {
      for (const trigger of triggers) {
        for (let at = clause.indexOf(trigger); at >= 0; at = clause.indexOf(trigger, at + 1)) {
          const before = clause.slice(0, at);
          if (NEGATIONS.some((n) => before.includes(n))) continue;
          targets.push(clause.slice(at + trigger.length));
          const ba = before.lastIndexOf("把"); // @i18n-ignore data
          if (ba >= 0) targets.push(before.slice(ba + 1));
        }
      }
    }
  }
  return targets;
}

/** 用户这一轮点明了这个任务和这个动作（见文件开头）；没点明是 undefined */
function explicitControl(task: Task, triggers: readonly string[], turn: UserTurn, others: readonly NamedRef[]): ExplicitFinding | undefined {
  let deictic = false;
  for (const { text, source } of ownWords(turn)) {
    const targets = controlTargets(text, triggers);
    if (targets.some((x) => mentions(x, task, others))) return { source };
    deictic ||= targets.some((x) => DEICTIC.has(bareText(x).replace(/(吧|了|掉|一下)+$/u, ""))); // @i18n-ignore data
  }
  if (deictic && turn.cards.some((card) => card.some((text) => mentions(text, task, others)))) return { source: "card" };
  return undefined;
}

/** 规范化后的参数（存进卡片和操作记录、执行时交回）里的任务编号 */
const taskIdOf = (params: unknown): string => (params as { taskId: string }).taskId;

/** 控制之后的说法 */
function resultText(task: Task, state: Task["state"]): string {
  if (state === "queued") return t("tasks.control.requeued", { task: taskName(task) });
  return t("tasks.control.nowState", { task: taskName(task), state: TASK_STATE_LABEL[state] });
}

// ───────────────────────── 立即运行一次、跑完自动播报 ─────────────────────────

/** 立即运行一次、开关跑完自动播报的快速动作类型（秘书的系统提示、工具说明里引用） */
export const TASK_RUN_ACTION = { runNow: "run_task_now", announce: "set_voice_announce" } as const;

// 认用户的中文输入
// @i18n-ignore-start data
/** 立即运行一次的说法（"跑一下""念"这类宽的不算） */
const RUN_NOW_SAYINGS = ["立即运行", "马上运行", "现在运行", "运行一次", "跑一次", "再跑", "重跑", "跑一遍", "马上跑", "现在跑", "触发一次"];
/** 跑完自动播报打开：要有念出来的说法…… */
const ANNOUNCE_READ = ["念给我", "念出来", "读给我", "读出来", "播报"];
/** ……还要说的是以后每次（"把 t-5 这次结果念给我"是现在念一下，不是开开关） */
const ANNOUNCE_STANDING = ["以后", "往后", "今后", "每次", "每回", "跑完", "做完", "自动", "打开", "开着"];
/** 跑完自动播报关掉：否定词紧挨着念、读、播报（中间可以有"再""自动""直接"），或者"关掉、关闭、取消……"和播报在一起 */
const ANNOUNCE_OFF = [/(别|不要|不用|不必|无需|甭|不再)(再|自动|直接)*(念|读|播报)/u, /(关掉|关闭|关了|取消|停掉|停了)[^，,、]*播报/u, /播报[^，,、]*(关掉|关闭|关了|取消|停掉|停了)/u];
// @i18n-ignore-end

/** 立即运行一次：分句里有这个说法，它前面没有否定词 */
const saysRunNow = (clause: string) => RUN_NOW_SAYINGS.some((s) => clause.includes(s) && !NEGATIONS.some((n) => clause.slice(0, clause.indexOf(s)).includes(n)));
/** 跑完自动播报关掉 */
const saysAnnounceOff = (clause: string) => ANNOUNCE_OFF.some((re) => re.test(clause));
/** 跑完自动播报打开：念出来的说法、说的是以后每次，分句里没有否定、没有关掉的说法 */
const saysAnnounceOn = (clause: string) =>
  ANNOUNCE_READ.some((s) => clause.includes(s)) && ANNOUNCE_STANDING.some((s) => clause.includes(s)) && !saysAnnounceOff(clause) && !NEGATIONS.some((n) => clause.includes(n));

/**
 * 用户这一轮点明了（照任务控制从严）：自己说的话里有一个分句（所在的句子不是问句）同时写着这个任务（编号或完整标题）和这个说法、
 * 方向对（says 认它）——说法和是哪个任务绑在同一个分句里，"t-5 以后别念了，t-6 念给我"里的 t-5 没有点明打开。
 * 没点明是 undefined（推断出来的出卡确认）
 */
function explicitSaying(task: Task, turn: UserTurn, says: (clause: string) => boolean, others: readonly NamedRef[]): ExplicitFinding | undefined {
  for (const { text, source } of ownWords(turn)) {
    for (const sentence of sentencesOf(text)) {
      if (isQuestion(sentence)) continue;
      if (clausesOf(sentence).some((clause) => mentions(clause, task, others) && says(clause))) return { source };
    }
  }
  return undefined;
}

// @i18n-ignore-start model：工具参数的说明
const RunNowParams = Type.Object(
  { task: Type.String({ minLength: 1, description: "哪个任务（定时或事件触发的）：任务编号（t-5，看板上有）或完整的任务标题，尽量照抄用户的说法" }) },
  { additionalProperties: false },
);

const AnnounceParams = Type.Object(
  {
    task: Type.String({ minLength: 1, description: "哪个任务：任务编号（t-5，看板上有）或完整的任务标题，尽量照抄用户的说法" }),
    on: Type.Boolean({ description: "true 是打开（以后做完或者中途来信直接念给用户听），false 是关掉（照旧先问要不要念）" }),
  },
  { additionalProperties: false },
);
// @i18n-ignore-end

/** 立即运行一次、跑完自动播报两个快速动作（scheduledJobs 现取：触发底座在快速动作登记之后才建） */
export function taskRunActions(deps: { tasks: TaskService; scheduledJobs: () => Pick<ScheduledJobs, "ofTask" | "checkRunNow" | "prepareRunNow"> }): QuickActionExecutor[] {
  const { tasks } = deps;
  const findTask = (ref: string) => findByIdOrName(tasks.list().filter((x) => !isProjectInternal(x)), ref, { nameOf: (x) => x.title, what: "任务", hint: `用 ${VIEW_BOARD_TOOL} 查看板，写任务编号` }); // @i18n-ignore model：认不出交回秘书
  /** 定时、事件触发的任务的触发登记；不是的抛 RequestRejected */
  const jobOf = (task: Task) => {
    const job = deps.scheduledJobs().ofTask(task.id);
    if (!job) throw new RequestRejected("not_allowed", `${forModel(() => taskName(task))}不是定时或事件触发的任务（或者还没登记好），没有“立即运行一次”`); // @i18n-ignore model：交回秘书
    return job;
  };
  return [
    defineQuickAction({
      type: TASK_RUN_ACTION.runNow,
      // @i18n-ignore-start model：快速动作的名字、用法写进秘书的工具说明
      title: "立即运行一次",
      usage: "用户要某个定时或事件触发的任务现在临时多跑一次（不改时间表，暂停着的跑一次照旧暂停；上一次还在跑的会被拒）",
      // @i18n-ignore-end
      params: RunNowParams,
      watch: { categories: [] },
      confirm: "ask_when_inferred",
      normalize({ task: ref }): NormalizedQuickAction {
        const task = findTask(ref);
        // 提出时就看能不能跑：上一次还在跑、取消了……直接拒，原因交回秘书（不出卡）
        deps.scheduledJobs().checkRunNow(jobOf(task).id);
        return { params: { taskId: task.id }, title: t("tasks.control.runNow", { task: taskName(task) }), target: taskName(task) };
      },
      explicit(action, turn) {
        const task = tasks.get(taskIdOf(action.params));
        return task ? explicitSaying(task, turn, saysRunNow, othersThan(tasks, task)) : undefined;
      },
      execute(params, context) {
        const task = tasks.get(taskIdOf(params));
        if (!task) throw new RequestRejected("not_found", t("tasks.tasks.noTask", { id: taskIdOf(params) }));
        const prepared = deps.scheduledJobs().prepareRunNow(jobOf(task).id, `run-now:${context.actionId}`, "user");
        return { events: prepared.events, summary: t("tasks.control.runNowStarted", { task: taskName(task), run: prepared.runId }), afterCommit: prepared.afterCommit };
      },
    }),
    defineQuickAction({
      type: TASK_RUN_ACTION.announce,
      // @i18n-ignore-start model：快速动作的名字、用法写进秘书的工具说明
      title: "跑完自动播报",
      usage: "用户要某个任务以后做完（定时、事件触发的是每次运行完）或者中途来信时直接把要点念给他听（on: true），或者不要再直接念、照旧先问（on: false）",
      // @i18n-ignore-end
      params: AnnounceParams,
      watch: { categories: [] },
      confirm: "ask_when_inferred",
      normalize({ task: ref, on }): NormalizedQuickAction {
        const task = findTask(ref);
        // 不能开关的（项目内部的、不会再做完的）直接拒
        tasks.buildVoiceAnnounce(task.id, on, "user");
        return {
          params: { taskId: task.id, on },
          title: t(on ? "tasks.control.announceOn" : "tasks.control.announceOff", { task: taskName(task) }),
          target: taskName(task),
          content: on ? t("tasks.control.on") : t("tasks.control.off"),
        };
      },
      explicit(action, turn) {
        const { on } = action.params as { on: boolean };
        const task = tasks.get(taskIdOf(action.params));
        return task ? explicitSaying(task, turn, on ? saysAnnounceOn : saysAnnounceOff, othersThan(tasks, task)) : undefined;
      },
      execute(params, context) {
        const { taskId, on } = params as { taskId: string; on: boolean };
        const built = tasks.buildVoiceAnnounce(taskId, on, "user", `voice-announce:${context.actionId}`);
        return {
          events: built.events,
          summary: t(built.events.length === 0 ? "tasks.control.announceUnchanged" : "tasks.control.announceSet", {
            task: taskName(built.task),
            state: on ? t("tasks.control.on") : t("tasks.control.off"),
          }),
        };
      },
    }),
  ];
}

/** 开关项目的自动播报的快速动作类型（秘书的系统提示里写：占位符 {{set_project_voice_announce}}） */
export const PROJECT_ANNOUNCE_ACTION = "set_project_voice_announce";

// @i18n-ignore-start model：工具参数的说明
const ProjectAnnounceParams = Type.Object(
  {
    project: Type.String({ minLength: 1, description: "哪个项目：项目编号（p-1）或完整的项目名，尽量照抄用户的说法" }),
    on: Type.Boolean({ description: "true 是打开（以后负责人的进展来信直接念给用户听），false 是关掉（照旧是文字、先问）" }),
  },
  { additionalProperties: false },
);
// @i18n-ignore-end

/** 卡上、操作记录里项目的称呼 */
const projectNameOf = (project: Project) => t("tasks.control.projectName", { id: project.id, name: project.name });

/**
 * 开关项目的自动播报（照 set_voice_announce）：点明的判定也一样，同一个分句（不是问句）里写着这个项目（编号或完整的名字）
 * 和这个说法、方向对；推断出来的出卡确认。"做完"这类说法项目没有，但"以后、每次、自动"都算说的是以后每次（ANNOUNCE_STANDING）
 */
export function projectAnnounceAction(deps: { store: Pick<EventStore, "reader">; projects: () => VoiceAnnounceProjects }): QuickActionExecutor {
  const all = () => listProjects(deps.store.reader);
  return defineQuickAction({
    type: PROJECT_ANNOUNCE_ACTION,
    // @i18n-ignore-start model：快速动作的名字、用法写进秘书的工具说明
    title: "项目自动播报",
    usage: "用户要某个项目以后有进展（负责人给你的来信）直接念给他听（on: true），或者不要再直接念、照旧先问（on: false）",
    // @i18n-ignore-end
    params: ProjectAnnounceParams,
    watch: { categories: [] },
    confirm: "ask_when_inferred",
    normalize({ project: ref, on }): NormalizedQuickAction {
      const project = findByIdOrName(all(), ref, { nameOf: (p) => p.name, what: "项目", hint: "写项目编号（p-1）或完整的项目名" }); // @i18n-ignore model：认不出交回秘书
      // 已归档的直接拒
      deps.projects().buildVoiceAnnounce(project.id, on);
      return {
        params: { projectId: project.id, on },
        title: t(on ? "tasks.control.announceOn" : "tasks.control.announceOff", { task: projectNameOf(project) }),
        target: projectNameOf(project),
        content: on ? t("tasks.control.on") : t("tasks.control.off"),
      };
    },
    explicit(action, turn) {
      const { projectId, on } = action.params as { projectId: string; on: boolean };
      const project = all().find((p) => p.id === projectId);
      if (!project) return undefined;
      const others = all().flatMap((p) => (p.id === project.id ? [] : [{ id: p.id, name: p.name }]));
      const says = on ? saysAnnounceOn : saysAnnounceOff;
      for (const { text, source } of ownWords(turn)) {
        for (const sentence of sentencesOf(text)) {
          if (isQuestion(sentence)) continue;
          if (clausesOf(sentence).some((clause) => mentionsRef(clause, { id: project.id, name: project.name }, others) && says(clause))) return { source };
        }
      }
      return undefined;
    },
    execute(params, context) {
      const { projectId, on } = params as { projectId: string; on: boolean };
      const built = deps.projects().buildVoiceAnnounce(projectId, on, `project-voice-announce:${context.actionId}`);
      return {
        events: built.events,
        summary: t(built.events.length === 0 ? "tasks.control.projectAnnounceUnchanged" : "tasks.control.projectAnnounceSet", { project: projectNameOf(built.project), state: on ? t("tasks.control.on") : t("tasks.control.off") }),
      };
    },
  });
}

// ───────────────────────── 归档、删除项目（481） ─────────────────────────

/** 归档、删除项目的快速动作类型（秘书的系统提示里写：占位符 {{archive_project}}、{{delete_project}}） */
export const PROJECT_LIFECYCLE_ACTION = { archive: "archive_project", delete: "delete_project" } as const;

// @i18n-ignore-start model：工具参数的说明
const ProjectRefParams = Type.Object(
  { project: Type.String({ minLength: 1, description: "哪个项目：项目编号（p-1）或完整的项目名，尽量照抄用户的说法" }) },
  { additionalProperties: false },
);
// @i18n-ignore-end

/** 归档的说法：分句里有"归档"，前面没有否定词，也不是"取消归档" */
const saysArchive = (clause: string): boolean => {
  for (let at = clause.indexOf("归档"); at >= 0; at = clause.indexOf("归档", at + 1)) { // @i18n-ignore data：认用户的中文输入
    const before = clause.slice(0, at);
    if (before.endsWith("取消") || NEGATIONS.some((n) => before.includes(n))) continue; // @i18n-ignore data
    return true;
  }
  return false;
};

/**
 * 归档项目、删除项目两个快速动作（见文件开头）。归档的参数里带着提出时算好的"先停掉哪些"（卡上写明的就是它们）：
 * 执行时照它核对，又有新的开始了被拒（卡片保持待处理），不会悄悄停掉卡上没写的
 */
export function projectArchiveActions(deps: { store: Pick<EventStore, "reader">; projects: () => ArchiveDeleteProjects }): QuickActionExecutor[] {
  const all = () => listProjects(deps.store.reader);
  const findProject = (ref: string) => findByIdOrName(all(), ref, { nameOf: (p) => p.name, what: "项目", hint: "写项目编号（p-1）或完整的项目名" }); // @i18n-ignore model：认不出交回秘书
  return [
    defineQuickAction({
      type: PROJECT_LIFECYCLE_ACTION.archive,
      // @i18n-ignore-start model：快速动作的名字、用法写进秘书的工具说明
      title: "归档项目",
      usage:
        "用户要把某个项目归档（“把相册库归档”）：项目里还有在做的任务、定时任务正在跑的一次时，卡上写明会先停掉哪些（跨项目的任务整个取消），总要用户在卡上确认后才做；没有在做的，用户点明了直接归档、推断出来的先问。归档之后负责人会话只读，能在项目里取消归档。已归档的会被拒",
      // @i18n-ignore-end
      params: ProjectRefParams,
      watch: { categories: [] },
      confirm: "ask_when_inferred",
      confirmFor: (action) => ((action.params as { stop: string[] }).stop.length > 0 ? "always" : "ask_when_inferred"),
      normalize({ project: ref }): NormalizedQuickAction {
        const project = findProject(ref);
        if (project.state === "archived") throw new RequestRejected("not_allowed", t("projects.errors.alreadyArchived", { name: project.name }));
        const stops = deps.projects().archiveStops(project.id);
        return {
          params: { projectId: project.id, stop: archiveStopKeys(stops) },
          title: t("tasks.control.archiveProject", { project: projectNameOf(project) }),
          target: projectNameOf(project),
          ...(hasArchiveStops(stops) ? { content: archiveStopsText(stops) } : {}),
        };
      },
      explicit(action, turn) {
        const { projectId } = action.params as { projectId: string };
        const project = all().find((p) => p.id === projectId);
        if (!project) return undefined;
        const others = all().flatMap((p) => (p.id === project.id ? [] : [{ id: p.id, name: p.name }]));
        for (const { text, source } of ownWords(turn)) {
          for (const sentence of sentencesOf(text)) {
            if (isQuestion(sentence)) continue;
            if (clausesOf(sentence).some((clause) => mentionsRef(clause, { id: project.id, name: project.name }, others) && saysArchive(clause))) return { source };
          }
        }
        return undefined;
      },
      execute(params, context) {
        const { projectId, stop } = params as { projectId: string; stop: string[] };
        const archived = deps.projects().prepareArchive(projectId, stop, `archive-project:${context.actionId}`);
        return {
          events: archived.events,
          summary: t(stop.length > 0 ? "tasks.control.projectArchivedStopped" : "tasks.control.projectArchived", { project: projectNameOf(archived.project) }),
          afterCommit: archived.afterCommit,
        };
      },
    }),
    defineQuickAction({
      type: PROJECT_LIFECYCLE_ACTION.delete,
      // @i18n-ignore-start model：快速动作的名字、用法写进秘书的工具说明
      title: "删除项目",
      usage:
        "用户要删掉某个项目（“把旧作品集网站删了”）：只往待办放一条删除的二次确认（没归档的写明确认时会先停掉在做的、把项目归档，再删除），用户在那里点“确认删除”才删——你删不了，也不要说已经删了；只是不想再看到它的，请他归档",
      // @i18n-ignore-end
      params: ProjectRefParams,
      watch: { categories: [] },
      normalize({ project: ref }): NormalizedQuickAction {
        const project = findProject(ref);
        return {
          params: { projectId: project.id },
          title: t("tasks.control.deleteProject", { project: projectNameOf(project) }),
          target: projectNameOf(project),
          content: t("tasks.control.deleteProjectContent"),
        };
      },
      execute(params, context) {
        const { projectId } = params as { projectId: string };
        const asked = deps.projects().prepareDelete(projectId, `delete-project:${context.actionId}`);
        return { events: asked.events, summary: t(asked.created ? "tasks.control.deleteProjectAsked" : "tasks.control.deleteProjectPending", { project: projectNameOf(asked.project) }) };
      },
    }),
  ];
}

// ───────────────────────── 项目改名（482） ─────────────────────────

/** 改名的快速动作类型（秘书的系统提示里写：占位符 {{rename_project}}） */
export const PROJECT_RENAME_ACTION = "rename_project";

// @i18n-ignore-start model：工具参数的说明
const ProjectRenameParams = Type.Object(
  {
    project: Type.String({ minLength: 1, description: "哪个项目：项目编号（p-1）或完整的（现在的）项目名，尽量照抄用户的说法" }),
    name: Type.String({ minLength: 1, maxLength: 80, description: "新名字：用户说了的原样照抄，一个字别改" }),
  },
  { additionalProperties: false },
);
// @i18n-ignore-end

/** 改名的说法（认用户的中文输入） */
const RENAME_WORDS = ["改名", "改叫", "改成", "改为", "重命名", "命名为", "换名", "名字换成", "名字改"]; // @i18n-ignore data

/**
 * 这句话里有改名的说法（同一分句里前面没有否定词），新名字原样出现在说法后面（只比字：标点、引号、空白不算）。
 * "把相册库改名叫照片整理"、"相册库，改成「照片整理」"
 */
const saysRenameTo = (sentence: string, name: string): boolean => {
  const wanted = bareText(name);
  if (wanted.length === 0) return false;
  for (const word of RENAME_WORDS) {
    for (let at = sentence.indexOf(word); at >= 0; at = sentence.indexOf(word, at + 1)) {
      const clause = clausesOf(sentence.slice(0, at)).at(-1) ?? "";
      if (NEGATIONS.some((n) => clause.includes(n))) continue;
      if (bareText(sentence.slice(at + word.length)).includes(wanted)) return true;
    }
  }
  return false;
};

/**
 * 项目改名（见文件开头）：照项目页上的改名，只改名字，马上生效。名字不行（空、没变、太长、和别的没删掉的项目重名）提出时就拒、原因交回秘书；
 * 说不清是哪个项目的认不出（findByIdOrName 只认编号和完整的名字），交回秘书先问用户
 */
export function projectRenameAction(deps: { store: Pick<EventStore, "reader">; projects: () => RenameProjects }): QuickActionExecutor {
  const all = () => listProjects(deps.store.reader);
  return defineQuickAction({
    type: PROJECT_RENAME_ACTION,
    // @i18n-ignore-start model：快速动作的名字、用法写进秘书的工具说明
    title: "项目改名",
    usage:
      "用户要给某个项目改名（“把相册库改名叫照片整理”）：params.project 写项目编号或现在的完整项目名，params.name 写新名字（用户说的原样照抄）。只改名字，编号、工作目录（按旧名起的文件夹也不改名）、档案、服务都不动；用户明确说了新名字的直接改，新名字是你想的、说得不清楚的出卡先问。名字说得含糊、对得上几个项目时先问用户是哪一个；和别的项目重名的会被拒",
    // @i18n-ignore-end
    params: ProjectRenameParams,
    watch: { categories: [] },
    confirm: "ask_when_inferred",
    normalize({ project: ref, name: draft }): NormalizedQuickAction {
      const projects = all();
      const project = findByIdOrName(projects, ref, { nameOf: (p) => p.name, what: "项目", hint: "写项目编号（p-1）或现在的完整项目名" }); // @i18n-ignore model：认不出交回秘书
      const problem = projectRenameProblem(project, draft, projects);
      if (problem !== undefined) throw new RequestRejected(problem === "taken" ? "conflict" : "bad_params", projectRenameProblemText(problem, draft));
      const name = projectNameDraft(draft);
      return {
        params: { projectId: project.id, name },
        title: t("tasks.control.renameProject", { project: projectNameOf(project), name }),
        target: projectNameOf(project),
        content: t("tasks.control.renameProjectContent", { name }),
      };
    },
    explicit(action, turn) {
      const { projectId, name } = action.params as { projectId: string; name: string };
      const project = all().find((p) => p.id === projectId);
      if (!project) return undefined;
      const others = all().flatMap((p) => (p.id === project.id ? [] : [{ id: p.id, name: p.name }]));
      for (const { text, source } of ownWords(turn)) {
        for (const sentence of sentencesOf(text)) {
          if (isQuestion(sentence)) continue;
          if (mentionsRef(sentence, { id: project.id, name: project.name }, others) && saysRenameTo(sentence, name)) return { source };
        }
      }
      return undefined;
    },
    execute(params, context) {
      const { projectId, name } = params as { projectId: string; name: string };
      // 正在执行的这张卡由快速动作自己更新：跟着换项目名的时候跳过它
      const built = deps.projects().buildRename(projectId, name, { by: "secretary", key: `rename-project:${context.actionId}`, skipCardId: context.cardId });
      return { events: built.events, summary: t("tasks.control.projectRenamed", { project: t("tasks.control.projectName", { id: built.project.id, name: built.from }), name: built.project.name }) };
    },
  });
}

/** 三个任务控制快速动作（execution 现取：执行控制器在快速动作登记之后才建） */
export function taskControlActions(deps: { tasks: TaskService; execution: () => TaskExecution }): QuickActionExecutor[] {
  const { tasks } = deps;
  return CONTROLS.map((control) =>
    defineQuickAction({
      type: control.type,
      title: control.title,
      usage: control.usage,
      params: Params,
      // 任务控制不落入任何内置类别（用户的自定义类别照样能匹配它）；推断出来的一律先问
      watch: { categories: [] },
      confirm: "ask_when_inferred",
      normalize({ task: ref }): NormalizedQuickAction {
        // 项目内部任务不在全局看板上，秘书控制不了它们（要在项目页、任务详情里控制）
        const task = findByIdOrName(tasks.list().filter((x) => !isProjectInternal(x)), ref, { nameOf: (x) => x.title, what: "任务", hint: `用 ${VIEW_BOARD_TOOL} 查看板，写任务编号` }); // @i18n-ignore model：认不出交回秘书
        assertUserCan(task, control.action, t("tasks.control.refusalPrefix", { task: taskName(task) }));
        return { params: { taskId: task.id }, title: titleOf(control.action, task), target: taskName(task) };
      },
      explicit(action, turn) {
        const task = tasks.get(taskIdOf(action.params));
        return task ? explicitControl(task, control.triggers, turn, othersThan(tasks, task)) : undefined;
      },
      execute(params, context) {
        const taskId = taskIdOf(params);
        const prepared = deps.execution().prepareAct({ taskId, action: control.action }, `task-control:${context.actionId}`);
        return { events: prepared.events, summary: resultText(tasks.get(taskId)!, prepared.result.state), afterCommit: prepared.afterCommit };
      },
    }),
  );
}

// ───────────────────────── 删除任务 ─────────────────────────

/** 删除任务的快速动作类型（秘书的系统提示、工具说明里引用） */
export const TASK_DELETE_ACTION = "delete_task";

/**
 * 快速动作"删除任务"（删提醒的做法）：用户对秘书说"把 t-3 删了"，秘书提议 delete_task，参数是任务（编号或完整标题）。
 * - 总会先在聊天里出一张卡请用户确认（confirm: "always"），同时进待我处理，用户点"执行"才删——删任务连会话、工作目录一起删，收不回；
 * - 提出时就核对：认不出的、项目内部的（秘书看不到它们）、不能删的（项目在用的运营任务、转为项目了的……）不出卡，原因交回秘书；
 * - 执行是删除任务的模块（tasks/deletion.ts）：要先停负责人、等子进程退出，所以是要等结果的执行器（perform），卡先记成已处理，
 *   删完补上结果；执行时再核对一遍（确认之前可能已经在看板上删了），删不了的写进卡上的结果。
 * 不落入任何内置类别（用户的自定义类别照样能按 quick_action:delete_task 匹配它）。
 */
export function taskDeleteAction(deps: { tasks: TaskService; deletion: () => TaskDeletion }): QuickActionExecutor {
  const { tasks } = deps;
  return defineQuickAction({
    type: TASK_DELETE_ACTION,
    // @i18n-ignore-start model：快速动作的名字、用法写进秘书的工具说明
    title: "删除任务",
    usage:
      "用户要删掉某个任务（“把 t-3 删了”）：连它的负责人会话、工作目录和产出一起删，收不回；还没结束的先停下（取消）再删，用户在里面说过的话作为素材保留。总会出一张卡请用户确认后才删（只是不想在看板上看到它的，请用户在看板上归档）",
    // @i18n-ignore-end
    params: Params,
    watch: { categories: [] },
    confirm: "always",
    normalize({ task: ref }): NormalizedQuickAction {
      // 项目内部任务不在全局看板上，秘书认不出它们
      const task = findByIdOrName(tasks.list().filter((x) => !isProjectInternal(x)), ref, { nameOf: (x) => x.title, what: "任务", hint: `用 ${VIEW_BOARD_TOOL} 查看板，写任务编号` }); // @i18n-ignore model：认不出交回秘书
      const refusal = deps.deletion().refusal(task);
      if (refusal) throw new RequestRejected("not_allowed", `${t("tasks.control.refusalPrefix", { task: taskName(task) })}${refusal}`);
      return { params: { taskId: task.id }, title: t("tasks.deletion.actionTitle", { task: taskName(task) }), target: taskName(task) };
    },
    async perform(params, context) {
      const taskId = taskIdOf(params);
      // 删之前记下名字（删了以后任务的标题换成了删除标记）
      const before = tasks.get(taskId);
      const name = before ? taskName(before) : taskId;
      try {
        await deps.deletion().delete(taskId, `task-delete:${context.actionId}`);
        return { summary: t("tasks.deletion.done", { task: name }), ok: true };
      } catch (err) {
        if (err instanceof RequestRejected) return { summary: t("tasks.deletion.failed", { reason: err.message }), ok: false };
        throw err;
      }
    },
  });
}

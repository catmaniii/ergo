// 删除项目（ADR-0010）：用户在待我处理里的二次确认上选了"确认删除"之后，按这个顺序做：
// 1. 先停负责人（马上不再接输入，之后来的输入也不唤起它），等它的子进程结束（内存里的原文随之没了）；
// 2. 复查：停下来的这段时间里用户取消了归档（或者项目已经不在了）就整个中止，什么都不删，负责人恢复成能唤起；
//    没变就在同一个事务里追加项目的 deleted，并改写属于这个项目的事件（和彻底删除同一个口子 appendBatch 的 purge，ADR-0008）；
// 3. 最后删项目档案和会话区里负责人的会话文件（项目已经删了，不再回头）。
// 改写哪些、换成什么由"删除参与方"登记表定（deletion/participants.ts）：拥有属于项目的事件的模块各自登记——项目自己的
// （负责人会话整条换成标记、立项书和规范改写、说的是这个项目的卡、项目之外读过它的调用：projects/deletion-participants.ts）、工单
// （work-orders/purge.ts）、运营方案（operations/deletion.ts），内核里的任务（内部任务和它们的记录、卡片）、子 agent（并行）、触发底座
// （定时作业）、守卫接入（这个负责人的审批、效果日志、执行记录、完整内容）、范围审视（范围记录）、待我处理（属于项目的事项）、
// 素材库（内部任务由系统记下的记录）。新加一种属于项目的事件，在拥有它的模块里登记就随项目删，不用改这里。
// 用户本人说过的话（负责人会话里的发言、投喂的材料、记忆命令）作为素材保留（原文副本，ADR-0006），负责人会话也不追加
// messages_purged（整条换成了标记，会话文件整个删掉）。
//
// 不把守护进程卡住（483：删一个几千次调用的项目曾占住事件循环两分钟，页面断线、LSM 心跳超时）：
// - 算改写单（只读）分小段做，段之间让出事件循环（登记表的 planAsync）。让出时别的请求可能追加、改写了事件，算出来的就可能漏了、错了：
//   算之前、算完各取一次读连接的 data_version（写连接每提交一次就变），变了就重算；试满 PLAN_ATTEMPTS 次还在变，最后一次一口气算完马上提交；
// - 提交是一次 appendBatch（改写、追加、派生视图整体重放在同一个事务里，ADR-0008 / ADR-0010 的口径：要么全删、要么不删），
//   从算完到提交中间不让出。这一段拆不开：事务开在和别的请求共用的写连接上，中途让出别的请求的写就进了这个事务（或者开不了自己的事务）；
// - 提交之后先让出一次，再删文件（项目档案、会话目录可能有上万个文件），删文件不占事件循环（fs.promises）。
// 删到一半守护进程停了（LSM 重启、断电），启动时接着做完：见 projects.ts 的 resumeDeletions。
import type { Project } from "@ergo/protocol";
import { type DeletionParticipants, type DeletionResult, PROJECT_DELETION } from "../deletion/participants.ts";
import type { EventStore, NewEvent } from "../events/event-store.ts";
import { type ProjectRecordsPaths, removeProjectRecords } from "./records.ts";
import { getProjectRow } from "./views.ts";

/** 删除时要停、要恢复的项目负责人（项目负责人模块，在 daemon.ts 里接上） */
export interface MaintainerSuspension {
  /** 停掉这个负责人：马上不再接输入，之后来的输入也不唤起它；子进程结束后兑现 */
  suspend(maintainerId: string): Promise<void>;
  /** 恢复成能唤起（删除中止时）：有输入等着就唤起 */
  resume(maintainerId: string): void;
  /** 删掉它在会话区里的会话文件（项目已删除、子进程已结束之后；没有就算了） */
  removeSession(maintainerId: string): void | Promise<void>;
}

export interface ProjectDeletionDeps {
  store: EventStore;
  /** "删除参与方"登记表：属于项目的事件改写成什么、同一事务追加什么 */
  participants: Pick<DeletionParticipants, "plan" | "planAsync">;
  maintainers: MaintainerSuspension;
  records: (projectId: string) => ProjectRecordsPaths;
  /** 项目列表频道上那条 deleted 事件 */
  deletedEvent: (project: Project) => NewEvent;
  now: () => string;
  log: (line: string) => void;
}

/** 分段算改写单最多试几次（每次算完发现事件存储变了就重算）；最后一次一口气算完提交 */
export const PLAN_ATTEMPTS = 3;

/** 让出事件循环：排在已经到了的 I/O、定时器后面 */
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 读连接看到的库的版本：写连接每提交一次（追加、改写、保留期清理都算）就变 */
const dataVersion = (store: EventStore): number => Number(store.reader.get<{ data_version: number }>("PRAGMA data_version")?.data_version ?? 0);

/** 删除一个已归档的项目（确认删除之后）：中止了、或者项目已经不在已归档，什么都不删 */
export async function deleteProject(deps: ProjectDeletionDeps, projectId: string): Promise<void> {
  const { store, maintainers, log } = deps;
  const archived = () => {
    const row = getProjectRow(store.reader, projectId);
    return row && !row.deleted && row.project.state === "archived" ? row.project : undefined;
  };
  const project = archived();
  if (!project) {
    log(`项目 ${projectId} 已经不在已归档（或者已经删了），没有删`);
    return;
  }
  // 1. 先停负责人
  await maintainers.suspend(project.maintainerId);
  // 2. 复查（每次算改写单之前都查）：期间取消了归档就整个中止；没变就算改写单
  let current: Project;
  let plan: DeletionResult;
  for (let attempt = 1; ; attempt++) {
    const now = archived();
    if (!now) {
      maintainers.resume(project.maintainerId);
      log(`删除项目 ${projectId}「${project.name}」中止了：停负责人、算要改写哪些的时候项目已经不在已归档，什么都没删`);
      return;
    }
    current = now;
    // 照彻底删除的口径改写，完整内容注明"已随项目删除"；没登记改写函数的事件类型在这里抛错，整个删除被拒
    const context = { deletedAt: deps.now(), materialIds: new Set<string>(), purgedBy: "project_deletion" as const };
    if (attempt >= PLAN_ATTEMPTS) {
      plan = deps.participants.plan(PROJECT_DELETION, { project: current }, context);
      break;
    }
    const version = dataVersion(store);
    plan = await deps.participants.planAsync(PROJECT_DELETION, { project: current }, context);
    if (dataVersion(store) === version) break;
    // 算的时候别的请求追加、改写了事件：改写单可能漏了刚来的，重算
  }
  // 算完（事件存储没变）到提交在同一段同步代码里
  store.appendBatch([deps.deletedEvent(current), ...plan.events], { purge: plan.purge });
  // 3. 项目已经删了：再删参与方要提交之后删的、项目档案和会话文件。提交和通知订阅者刚占了一段，先让出
  if (getProjectRow(store.reader, projectId)?.deleted !== true) return;
  await pause();
  for (const step of plan.afterCommit) step();
  await removeProjectFiles(deps, current);
  log(`删除了项目 ${projectId}「${current.name}」：项目档案、负责人会话和立项书正文（用户的话在素材的原文副本里）`);
}

/** 删掉了的项目的文件：项目档案目录（默认的工作目录在里面，外部工作目录不动）、会话区里负责人的会话目录。没有的不管 */
export async function removeProjectFiles(deps: Pick<ProjectDeletionDeps, "records" | "maintainers">, project: Pick<Project, "id" | "maintainerId">): Promise<void> {
  await removeProjectRecords(deps.records(project.id));
  await deps.maintainers.removeSession(project.maintainerId);
}

// 主切面：项目随时能归档、能删（481）。真的守护进程，负责人、秘书接 faux 剧本，测试扮演前端。
// - 有在做的事时归档：没带"先停掉"的确认被拒、交回要停哪些；带了确认同一批做完——任务走现有的取消、工单退回、手上的工单段结束、
//   项目归档；定时任务正在跑的一次记成中断（不算连续失败），负责人手头这一轮中止；取消归档回到建设中，被停掉的建设任务能再开工；
// - 删除从任何状态发起：没归档的待办里的确认写明会先停掉哪些、归档，再删；确认后先归档再删，结果和"先归档再删"一样；
//   "不删了"什么都不变；删的过程中取消了归档照旧中止；
// - 秘书的快速动作：归档有在做的事时总要在卡上确认（写明要停哪些），没有的点明了直接归档；删除只往待办放二次确认。
import {
  type Card,
  type CardEventPayload,
  CHANNELS,
  EVENT_TYPES,
  type InboxItem,
  type InboxItemEventPayload,
  maintainerChannel,
  METHODS,
  type Project,
  type ProjectEventPayload,
  projectActions,
  type QuickActionCardPayload,
  type ReminderSchedule,
  type ScheduledJobEventPayload,
  type SegmentEventPayload,
  type TaskEventPayload,
  type WorkOrderEventPayload,
  workOrderTaskId,
} from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import type { NewEvent } from "../../src/events/event-store.ts";
import type { FauxStep } from "../../src/runtime/index.ts";
import { ManualClock } from "../helpers/clock.ts";
import { startTestDaemon, type TestDaemon } from "../helpers/daemon.ts";
import { TestFrontend } from "../helpers/frontend.ts";
import { waitUntil } from "../helpers/process.ts";
import { seedProject } from "../helpers/projects.ts";
import { eventually, ok } from "../helpers/running-task.ts";

const { secretary: SECRETARY, cards: CARDS, board: BOARD, inbox: INBOX, projects: PROJECTS } = CHANNELS;

const say = (text: string): FauxStep => ({ kind: "reply", text });
const call = (name: string, args: Record<string, unknown>): FauxStep => ({ kind: "reply", toolCalls: [{ name, arguments: args as never }] });

const at = (m: number, d: number, hh: number, mm = 0) => new Date(2026, m - 1, d, hh, mm);
const START = at(10, 8, 8, 0);
const BRIEFING = { title: "每天早上出简报", schedule: { kind: "daily" as const, time: "09:00" }, each: "汇总昨天的新闻，写一份简报 brief.md" };

const projectEventsOf = (frontend: TestFrontend) => frontend.events({ channel: PROJECTS, type: EVENT_TYPES.project }).map((f) => f.payload as ProjectEventPayload);
const tasksOf = (frontend: TestFrontend) => frontend.events({ channel: BOARD, type: EVENT_TYPES.task }).map((f) => f.payload as TaskEventPayload);
const jobsOf = (frontend: TestFrontend) => frontend.events({ channel: BOARD, type: EVENT_TYPES.scheduledJob }).map((f) => f.payload as ScheduledJobEventPayload);
const workOrdersOf = (frontend: TestFrontend) => frontend.events({ channel: PROJECTS, type: EVENT_TYPES.workOrder }).map((f) => f.payload as WorkOrderEventPayload);
const inboxOf = (frontend: TestFrontend): InboxItem[] => frontend.events({ channel: INBOX, type: EVENT_TYPES.inboxItem }).map((f) => (f.payload as InboxItemEventPayload).item);
const cardsOf = (frontend: TestFrontend): Card[] => frontend.events({ channel: CARDS, type: EVENT_TYPES.card }).map((f) => (f.payload as CardEventPayload).card);

/** 项目页上的动作 */
const act = (frontend: TestFrontend, projectId: string, action: string, extra: { stop?: string[] } = {}, key = `${projectId}-${action}-${Math.random()}`) =>
  frontend.request(METHODS.projectAction, { projectId, action, ...extra }, key);

async function connect(td: TestDaemon, channels: string[]) {
  const frontend = await TestFrontend.connect(td.url);
  await frontend.subscribe(Object.fromEntries(channels.map((c) => [c, 0])));
  return frontend;
}

/** 记下每一次 appendBatch 追加的事件（"同一批"看的是同一次追加） */
function recordBatches(td: TestDaemon): NewEvent[][] {
  const batches: NewEvent[][] = [];
  const store = td.daemon.store;
  const append = store.appendBatch.bind(store);
  store.appendBatch = ((events: NewEvent[], options?: Parameters<typeof append>[1]) => {
    batches.push([...events]);
    return append(events, options);
  }) as typeof store.appendBatch;
  return batches;
}

const payloadOf = <T>(events: readonly NewEvent[], type: string) => events.filter((e) => e.type === type).map((e) => e.payload as T);

/** 立项书已确认、还在筹备中的项目，开工：建出首个建设任务，起草计划的工单交给负责人（负责人回一句，工单还在做） */
async function building(td: TestDaemon, frontend: TestFrontend, name: string): Promise<{ project: Project; buildTaskId: string }> {
  const project = seedProject(td.daemon, name, { charterConfirmed: true, kind: "other", toolkit: { skills: [], mcp: [], bash: false, network: false } });
  ok(await act(frontend, project.id, "start_build"));
  const started = await eventually(() => projectEventsOf(frontend), (e) => e.change === "building_started" && e.project.id === project.id, `${name}开工`);
  const buildTaskId = started.project.buildTaskId!;
  await eventually(() => workOrdersOf(frontend), (e) => e.change === "started" && workOrderTaskId(e.workOrder) === buildTaskId, `${name}起草计划的工单开始`);
  await waitUntil(() => td.daemon.store.read(maintainerChannel(project.maintainerId), 0, EVENT_TYPES.turnEnd).length >= 1, { describe: () => `等 ${project.maintainerId} 回完一句` });
  return { project, buildTaskId };
}

/** 在发起对话框里建一个属于项目的定时触发的普通任务（项目的内部任务）；返回任务 id */
async function timedTask(frontend: TestFrontend, project: string, title = BRIEFING.title, schedule: ReminderSchedule = BRIEFING.schedule): Promise<string> {
  const result = ok(await frontend.startTask(`${title}\n${BRIEFING.each}`, `k-${project}-${title}`, [project], "plain", { kind: "schedule", schedule })) as { taskId: string };
  return result.taskId;
}

describe("有在做的事时归档", () => {
  it("建设中、首个建设任务的工单在做：没带确认被拒、交回要停的任务；带了确认同一批取消任务、退回工单、结束工单段、归档；取消归档回到建设中能再开工", async () => {
    const td = await startTestDaemon({ secretary: [say("好的")], maintainer: () => [say("收到首个建设任务")] });
    const PM1 = maintainerChannel("pm-1");
    const frontend = await connect(td, [BOARD, CARDS, INBOX, PROJECTS, PM1]);
    const { project, buildTaskId } = await building(td, frontend, "记账本");
    const stopText = `会先停掉正在做的任务：${buildTaskId}「建设「记账本」首版」`;
    expect(td.daemon.projects.archiveStops(project.id)).toEqual({ tasks: [{ id: buildTaskId, title: "建设「记账本」首版", otherProjects: [] }], runs: [] });

    // 没带确认（别的入口不会悄悄停掉任务）：拒绝，写明要停哪些；确认里没盖住的同样拒绝
    expect(await act(frontend, project.id, "abandon")).toMatchObject({ ok: false, error: { code: "not_allowed", message: `项目里还有在做的事，要先确认停掉才能归档：${stopText}` } });
    expect(await act(frontend, project.id, "abandon", { stop: ["t-99"] })).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    expect(td.daemon.projects.get(project.id)?.state).toBe("building");
    expect(td.daemon.tasks.get(buildTaskId)?.state).toBe("planning");

    // 带了确认：先停掉、再归档，同一批
    const batches = recordBatches(td);
    expect(ok(await act(frontend, project.id, "abandon", { stop: [buildTaskId] }))).toEqual({ projectId: project.id, state: "archived" });
    const batch = batches.find((b) => payloadOf<ProjectEventPayload>(b, EVENT_TYPES.project).some((p) => p.change === "abandoned"));
    expect(batch).toBeDefined();
    expect(payloadOf<TaskEventPayload>(batch!, EVENT_TYPES.task)).toContainEqual(expect.objectContaining({ change: "cancelled", task: expect.objectContaining({ id: buildTaskId, state: "cancelled" }) }));
    expect(payloadOf<WorkOrderEventPayload>(batch!, EVENT_TYPES.workOrder)).toEqual([
      expect.objectContaining({ change: "ended", workOrder: expect.objectContaining({ state: "ended", outcome: "returned", reason: "项目「记账本」归档时停掉了" }) }),
    ]);
    expect(payloadOf<SegmentEventPayload>(batch!, EVENT_TYPES.segment)).toEqual([expect.objectContaining({ change: "closed", segment: expect.objectContaining({ state: "closed", kind: "work_order" }) })]);
    // 项目事件在停掉的那些后面
    expect(batch!.at(-1)?.type).toBe(EVENT_TYPES.project);
    expect(td.daemon.projects.get(project.id)).toMatchObject({ state: "archived", archivedFrom: "building" });
    expect(td.daemon.workOrders.openOf(project.id)).toEqual([]);
    expect(td.daemon.workOrders.current("pm-1")).toBeUndefined();
    expect(td.daemon.projects.archiveStops(project.id)).toEqual({ tasks: [], runs: [] });

    // 取消归档：回到建设中，被归档停掉（取消）的建设任务照现在的规则能再开工，真能开
    ok(await act(frontend, project.id, "unarchive"));
    const back = td.daemon.projects.get(project.id)!;
    expect(back.state).toBe("building");
    expect(projectActions(back, td.daemon.tasks.get(buildTaskId)?.state)).toContain("start_build");
    ok(await act(frontend, project.id, "start_build"));
    const again = await eventually(() => projectEventsOf(frontend), (e) => e.change === "building_started" && e.project.buildTaskId !== buildTaskId, "再开工");
    expect(again.project).toMatchObject({ state: "building" });
    expect(td.daemon.tasks.get(again.project.buildTaskId!)?.state).toBe("planning");
  }, 90_000);

  it("使用中、定时任务正在跑一次：确认写明会停掉这一次运行；确认后这一次记成中断（不算进连续失败）、工单退回、触发登记暂停，负责人手头这一轮中止", async () => {
    const clock = new ManualClock(START);
    // 这次运行负责人一直不回（直到被中止）
    const td = await startTestDaemon({ clock, secretary: [say("好的")], maintainer: (id) => (id === "pm-1" ? [{ kind: "stall" }] : []) });
    const PM1 = maintainerChannel("pm-1");
    const project = seedProject(td.daemon, "资讯站", { state: "in_use", charterConfirmed: true, kind: "other", toolkit: { skills: [], mcp: [], bash: false, network: false } });
    const frontend = await connect(td, [BOARD, CARDS, INBOX, PROJECTS, PM1]);
    const taskId = await timedTask(frontend, "资讯站");
    await eventually(() => jobsOf(frontend), (e) => e.change === "registered", "登记");
    clock.advanceTo(at(10, 8, 9, 0));
    const started = await eventually(() => workOrdersOf(frontend), (e) => e.change === "started" && e.workOrder.kind === "run", "这次运行的工单开始");
    const runId = (started.workOrder as { runId: string }).runId;
    await eventually(() => frontend.events({ channel: PM1, type: EVENT_TYPES.turnStart }), () => true, "负责人开始这一轮");

    expect(td.daemon.projects.archiveStops(project.id)).toEqual({ tasks: [], runs: [{ runId, title: BRIEFING.title }] });
    expect(await act(frontend, project.id, "archive")).toMatchObject({
      ok: false,
      error: { code: "not_allowed", message: `项目里还有在做的事，要先确认停掉才能归档：定时任务「${BRIEFING.title}」会停掉这一次运行` },
    });

    ok(await act(frontend, project.id, "archive", { stop: [runId] }));
    const finished = await eventually(() => jobsOf(frontend), (e) => e.change === "run_finished" && e.run?.runId === runId, "这一次运行有了结局");
    expect(finished.run).toMatchObject({ state: "interrupted", reason: "项目「资讯站」归档时停掉了" });
    expect(finished.job).toMatchObject({ consecutiveFailures: 0, lastFailed: false });
    const ended = await eventually(() => workOrdersOf(frontend), (e) => e.change === "ended" && e.workOrder.id === started.workOrder.id, "这次运行的工单结束");
    expect(ended.workOrder).toMatchObject({ outcome: "returned", reason: "项目「资讯站」归档时停掉了" });
    await eventually(() => jobsOf(frontend), (e) => e.change === "paused" && e.job.pausedBy === "project_archived", "触发登记跟着暂停");
    // 负责人那一轮被中止（不再一直挂着）
    await eventually(() => frontend.events({ channel: PM1, type: EVENT_TYPES.turnEnd }), () => true, "负责人这一轮结束");
    // 运行的结局没有被工单结束改成失败；任务照旧（触发登记暂停着，取消归档时恢复）
    expect(td.daemon.scheduledJobs.get(finished.job.id)).toMatchObject({ state: "paused", consecutiveFailures: 0, lastRun: { runId, state: "interrupted" } });
    expect(td.daemon.tasks.get(taskId)?.state).toBe("operating");
    expect(td.daemon.projects.get(project.id)).toMatchObject({ state: "archived", archivedFrom: "in_use" });
  }, 120_000);
});

describe("删除从任何状态发起", () => {
  it("使用中（有定时任务）直接删除：待办里写明会先归档；确认后先归档再删，和先归档再删的一样", async () => {
    const td = await startTestDaemon({ secretary: [say("好的")], maintainer: () => [say("好")] });
    const toolkit = { skills: [], mcp: [], bash: false, network: false };
    seedProject(td.daemon, "资讯站", { state: "in_use", charterConfirmed: true, kind: "other", toolkit });
    seedProject(td.daemon, "简报站", { state: "in_use", charterConfirmed: true, kind: "other", toolkit });
    const frontend = await connect(td, [BOARD, CARDS, INBOX, PROJECTS]);
    const t1 = await timedTask(frontend, "资讯站");
    const t2 = await timedTask(frontend, "简报站", "每天早上出快讯");
    await waitUntil(() => jobsOf(frontend).filter((e) => e.change === "registered").length === 2, { describe: () => "等两个都登记" });
    const jobOf = (taskId: string) => td.daemon.scheduledJobs.ofTask(taskId)!.id;
    const j1 = jobOf(t1);
    const j2 = jobOf(t2);

    // p-1：先归档、再删
    ok(await act(frontend, "p-1", "archive"));
    const first = ok(await act(frontend, "p-1", "delete")) as { confirmItemId: string };
    ok(await frontend.inboxAction({ itemIds: [first.confirmItemId], action: "handle", choice: "确认删除" }));
    await eventually(() => projectEventsOf(frontend), (e) => e.change === "deleted" && e.project.id === "p-1", "p-1 删掉");

    // p-2：直接删。待办里的确认写明会先归档；还没确认时什么都不动
    const asked = ok(await act(frontend, "p-2", "delete")) as { confirmItemId: string; state: string };
    expect(asked.state).toBe("in_use");
    const item = await eventually(() => inboxOf(frontend), (i) => i.id === asked.confirmItemId, "删除的二次确认");
    expect(item).toMatchObject({ kind: "notice", notice: "project_delete", actions: ["确认删除", "不删了"] });
    expect(item.kind === "notice" && (item.body ?? "").startsWith("项目还没归档：确认删除时会先把项目归档，再删除。")).toBe(true);
    expect(td.daemon.projects.get("p-2")?.state).toBe("in_use");
    expect(td.daemon.scheduledJobs.get(j2)?.state).toBe("active");
    ok(await frontend.inboxAction({ itemIds: [asked.confirmItemId], action: "handle", choice: "确认删除" }));
    await eventually(() => projectEventsOf(frontend), (e) => e.change === "deleted" && e.project.id === "p-2", "p-2 删掉");

    // 结果一样：项目列表上的变化、触发登记和任务的变化一一对得上（确认删除时先归档：from 使用中）
    const changes = (projectId: string) => projectEventsOf(frontend).filter((e) => e.project.id === projectId).map((e) => `${e.change}:${e.from ?? ""}`);
    expect(changes("p-2")).toEqual(changes("p-1"));
    expect(changes("p-2")).toEqual(["created:", "archived:in_use", "deleted:archived"]);
    const jobChanges = (jobId: string) => jobsOf(frontend).filter((e) => e.job.id === jobId).map((e) => `${e.change}:${e.job.state}:${e.job.pausedBy ?? ""}`);
    expect(jobChanges(j2)).toEqual(jobChanges(j1));
    expect(jobChanges(j2)).toContain("paused:paused:project_archived");
    const taskChanges = (taskId: string) => tasksOf(frontend).filter((e) => e.task.id === taskId).map((e) => `${e.change}:${e.task.state}`);
    expect(taskChanges(t2)).toEqual(taskChanges(t1));
    expect(td.daemon.projects.list()).toEqual([]);
  }, 120_000);

  it("建设中、有任务在做直接删除：确认里写明会先停掉哪些；“不删了”什么都不变；再删、确认后删的过程中取消了归档就中止（任务已经随归档停掉）", async () => {
    const td = await startTestDaemon({ secretary: [say("好的")], maintainer: () => [say("收到首个建设任务")] });
    const frontend = await connect(td, [BOARD, CARDS, INBOX, PROJECTS]);
    const { project, buildTaskId } = await building(td, frontend, "相册库");

    const asked = ok(await act(frontend, project.id, "delete")) as { confirmItemId: string };
    const item = await eventually(() => inboxOf(frontend), (i) => i.id === asked.confirmItemId, "删除的二次确认");
    expect(item.kind === "notice" && (item.body ?? "").startsWith(`项目还没归档：确认删除时会先停掉正在做的任务：${buildTaskId}「建设「相册库」首版」，把项目归档，再删除。`)).toBe(true);
    // 不删了：项目没被归档，任务照旧
    ok(await frontend.inboxAction({ itemIds: [asked.confirmItemId], action: "handle", choice: "不删了" }));
    await eventually(() => inboxOf(frontend), (i) => i.id === asked.confirmItemId && i.kind === "notice" && i.handled === "不删了", "不删了");
    await new Promise((r) => setTimeout(r, 200));
    expect(td.daemon.projects.get(project.id)?.state).toBe("building");
    expect(td.daemon.tasks.get(buildTaskId)?.state).toBe("planning");
    expect(projectEventsOf(frontend).filter((e) => e.project.id === project.id).map((e) => e.change)).toEqual(["created", "building_started"]);

    // 再删：确认（先停掉在做的、归档，开始删：先停负责人），紧接着取消归档——删除整个中止，项目回到建设中
    const again = ok(await act(frontend, project.id, "delete")) as { confirmItemId: string };
    expect(again.confirmItemId).not.toBe(asked.confirmItemId);
    td.daemon.inbox.act({ itemIds: [again.confirmItemId], action: "handle", choice: "确认删除", idempotencyKey: "k-confirm" });
    expect(td.daemon.projects.get(project.id)?.state).toBe("archived");
    td.daemon.projects.act({ projectId: project.id, action: "unarchive" }, "k-unarchive");
    await eventually(() => projectEventsOf(frontend), (e) => e.change === "unarchived" && e.project.id === project.id, "取消归档");
    await new Promise((r) => setTimeout(r, 300));
    expect(projectEventsOf(frontend).some((e) => e.change === "deleted")).toBe(false);
    expect(td.daemon.projects.get(project.id)?.state).toBe("building");
    expect(td.daemon.tasks.get(buildTaskId)?.state).toBe("cancelled");
  }, 90_000);
});

describe("秘书替你归档、删除项目", () => {
  it("有在做的事：出确认卡写明要停哪些（用户点明了也要确认），点了才停掉、归档；没有的点明了直接归档；删除只往待办放二次确认", async () => {
    const td = await startTestDaemon({
      secretary: [
        call("propose_quick_action", { type: "archive_project", params: { project: "相册库" } }),
        say("请你在卡上确认。"),
        call("propose_quick_action", { type: "archive_project", params: { project: "资讯站" } }),
        say("归档了。"),
        call("propose_quick_action", { type: "delete_project", params: { project: "资讯站" } }),
        say("删除的确认放进待办了。"),
      ],
      maintainer: () => [say("收到首个建设任务")],
    });
    const frontend = await connect(td, [SECRETARY, BOARD, CARDS, INBOX, PROJECTS]);
    const { project, buildTaskId } = await building(td, frontend, "相册库");
    seedProject(td.daemon, "资讯站", { state: "in_use", charterConfirmed: true, kind: "other", toolkit: { skills: [], mcp: [], bash: false, network: false } });

    await frontend.sendText("把相册库归档");
    const pending = await eventually(() => cardsOf(frontend), (c) => c.type === "quick_action" && c.status === "pending", "待确认的快速动作卡");
    expect(pending.payload).toMatchObject({
      action: { type: "archive_project", params: { projectId: project.id, stop: [buildTaskId] } },
      name: "归档项目",
      title: `归档项目 ${project.id}「相册库」`,
      content: `会先停掉正在做的任务：${buildTaskId}「建设「相册库」首版」`,
      explicit: false,
    } satisfies Partial<QuickActionCardPayload>);
    expect(inboxOf(frontend).some((i) => i.kind === "card" && i.cardId === pending.id)).toBe(true);
    expect(td.daemon.projects.get(project.id)?.state).toBe("building");
    ok(await frontend.cardAction({ cardId: pending.id, action: "execute", expectedVersion: pending.version }));
    const handled = await eventually(() => cardsOf(frontend), (c) => c.id === pending.id && c.status === "handled", "卡上执行了");
    expect((handled.payload as QuickActionCardPayload).result).toBe(`先停掉了在做的事，项目 ${project.id}「相册库」已归档`);
    expect(td.daemon.projects.get(project.id)?.state).toBe("archived");
    expect(td.daemon.tasks.get(buildTaskId)?.state).toBe("cancelled");

    // 没有在做的、用户点明了：直接归档（卡出来就是已执行）
    await frontend.sendText("把资讯站归档");
    const direct = await eventually(() => cardsOf(frontend), (c) => c.type === "quick_action" && (c.payload as QuickActionCardPayload).action.type === "archive_project" && c.id !== pending.id, "第二张快速动作卡");
    expect(direct).toMatchObject({ status: "handled", payload: { explicit: true, result: "项目 p-2「资讯站」已归档" } });
    expect(td.daemon.projects.get("p-2")?.state).toBe("archived");

    // 删除：只往待办放二次确认，项目还在
    await frontend.sendText("把资讯站删了");
    const del = await eventually(() => cardsOf(frontend), (c) => c.type === "quick_action" && (c.payload as QuickActionCardPayload).action.type === "delete_project", "删除项目的快速动作卡");
    expect(del).toMatchObject({ status: "handled", payload: { title: "删除项目 p-2「资讯站」", result: "删除项目 p-2「资讯站」的确认已放进待办：在那里点「确认删除」才会删" } });
    const confirm = await eventually(() => inboxOf(frontend), (i) => i.kind === "notice" && i.notice === "project_delete", "待办里的删除确认");
    expect(confirm).toMatchObject({ data: { projectId: "p-2" }, actions: ["确认删除", "不删了"] });
    expect(td.daemon.projects.get("p-2")?.state).toBe("archived");
  }, 90_000);
});

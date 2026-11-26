// 主切面：项目改名（482）。真的守护进程，负责人、秘书接 faux 剧本，测试扮演前端。
// - 改名：一条 renamed 的项目事件（旧名记进 renames，by 用户）、负责人会话时间线上一笔；还在等你的卡和待办事项、没结束的任务、
//   定时任务（触发登记）上的项目名跟着换；已经处理过的卡和事项、结束了的任务、会话里以前的消息不变；工作目录不变；
//   改名之前写好的计划、任务书里的旧名照样认得出；同一个幂等键重发不再做一次；
//   负责人下一轮按新的系统提示重新拉起：项目名是新的，末尾一段写明以前叫什么（"用户把项目从「旧名」改名为「新名」……"）；
// - 被拒：和别的没删掉的项目重名（已归档的也算）、空名、没变、太长、已删除的项目；删掉的项目用过的名字能用；
// - 秘书的快速动作：用户明确说了新名字的直接改，出一张结果卡（谁改的记成秘书）；新名字不是用户说的出卡先问，点了才改；重名的提出时就拒。
import {
  type Card,
  type CardEventPayload,
  CHANNELS,
  EVENT_TYPES,
  type GoLiveCardPayload,
  maintainerChannel,
  METHODS,
  type ProjectEventPayload,
  type QuickActionCardPayload,
  type ScheduledJobEventPayload,
  type TimelineRecordEventPayload,
} from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import type { NewEvent } from "../../src/events/event-store.ts";
import type { FauxStep } from "../../src/runtime/index.ts";
import { startTestDaemon, type TestDaemon } from "../helpers/daemon.ts";
import { TestFrontend } from "../helpers/frontend.ts";
import { calendarApi } from "../helpers/http.ts";
import { waitUntil } from "../helpers/process.ts";
import { internalTask, seedProject } from "../helpers/projects.ts";
import { eventually, ok } from "../helpers/running-task.ts";
import { messagesOf, textOf } from "../helpers/task-flow.ts";

const { secretary: SECRETARY, cards: CARDS, board: BOARD, inbox: INBOX, projects: PROJECTS } = CHANNELS;

const say = (text: string): FauxStep => ({ kind: "reply", text });
const call = (name: string, args: Record<string, unknown>): FauxStep => ({ kind: "reply", toolCalls: [{ name, arguments: args as never }] });
const echo: FauxStep = { kind: "echo_context" };
const TOOLKIT = { skills: [], mcp: [], bash: false, network: false };

const projectEventsOf = (frontend: TestFrontend) => frontend.events({ channel: PROJECTS, type: EVENT_TYPES.project }).map((f) => f.payload as ProjectEventPayload);
const jobsOf = (frontend: TestFrontend) => frontend.events({ channel: BOARD, type: EVENT_TYPES.scheduledJob }).map((f) => f.payload as ScheduledJobEventPayload);
const cardsOf = (frontend: TestFrontend): Card[] => frontend.events({ channel: CARDS, type: EVENT_TYPES.card }).map((f) => (f.payload as CardEventPayload).card);
const renameCards = (frontend: TestFrontend) => cardsOf(frontend).filter((c) => c.type === "quick_action" && (c.payload as QuickActionCardPayload).action.type === "rename_project");

/** 改名请求 */
const rename = (frontend: TestFrontend, projectId: string, name: string, key = `rename-${Math.random()}`) => frontend.request(METHODS.renameProject, { projectId, name }, key);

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

/** 负责人回显的上下文（echo_context）：会话里它的回复 */
const echoes = (frontend: TestFrontend, channel: string) => messagesOf(frontend, channel).filter((m) => m.message.speaker === "agent" && textOf(m).includes("[system] ")).map(textOf);
/** 回显里生效的那条系统提示：最后一条顶格的 [system] 到它后面第一条顶格的 [user] */
const latestPrompt = (seen: string) => {
  const tail = seen.slice([...seen.matchAll(/^\[system\] /gm)].at(-1)?.index ?? 0);
  return tail.slice(0, tail.search(/^\[user\] /m));
};

describe("项目改名", () => {
  it("只改名字：还在等你的卡和事项、没结束的任务、定时任务上的项目名跟着换，处理过的、结束了的、以前的消息不变；工作目录不变；负责人下一轮按新名字", async () => {
    const td = await startTestDaemon({ secretary: [say("好的")], maintainer: () => Array.from({ length: 8 }, () => echo) });
    const project = seedProject(td.daemon, "相册库", { state: "building", charterConfirmed: true, kind: "other", toolkit: TOOLKIT });
    const PM1 = maintainerChannel(project.maintainerId);
    const frontend = await connect(td, [BOARD, CARDS, INBOX, PROJECTS, PM1]);

    // 定时触发的内部任务（没结束，有触发登记）、一个结束了的内部任务
    const timed = (ok(await frontend.startTask("每天整理新照片\n把昨天的照片按事件归档", "k-timed", ["相册库"], "plain", { kind: "schedule", schedule: { kind: "daily", time: "09:00" } })) as { taskId: string }).taskId;
    await eventually(() => jobsOf(frontend), (e) => e.change === "registered", "登记");
    const ended = internalTask(td.daemon, "相册库", "旧的整理");
    ok(await frontend.taskAction({ taskId: ended.id, action: "cancel" }));
    await waitUntil(() => td.daemon.tasks.get(ended.id)?.state === "cancelled", { describe: () => "等结束了的任务" });

    // 两张"转入使用"确认卡：第一张你选了"先不转"（处理过了），第二张还在等你
    const first = td.daemon.projects.requestGoLive(project.id, { by: "user", key: "go-1" });
    const firstCard = td.daemon.cards.get(first.cardId)!;
    ok(await frontend.cardAction({ cardId: firstCard.id, action: "dismiss", expectedVersion: firstCard.version }));
    await waitUntil(() => td.daemon.cards.get(first.cardId)?.status === "handled", { describe: () => "等第一张处理完" });
    const second = td.daemon.projects.requestGoLive(project.id, { by: "user", key: "go-2" });
    expect(second.cardId).not.toBe(first.cardId);

    // 改名之前和负责人说过一句（会话里以前的消息）
    await frontend.sendText("相册库现在怎么样", { conversation: PM1 });
    await waitUntil(() => echoes(frontend, PM1).some((e) => e.includes("相册库现在怎么样")), { describe: () => "等负责人回第一句" });
    const before = latestPrompt(echoes(frontend, PM1).at(-1)!);
    expect(before).toContain(`项目「相册库」（${project.id}）的负责人`);
    expect(before).not.toContain("项目改过名");

    const workdir = td.daemon.projects.workdir(project);
    const batches = recordBatches(td);
    const renamed = ok(await rename(frontend, project.id, " 照片整理 ", "k-rename"));
    expect(renamed).toEqual({ projectId: project.id, name: "照片整理" });

    // 同一批：项目事件、负责人会话时间线上一笔、跟着换的卡和事项、任务
    const batch = batches.find((b) => payloadOf<ProjectEventPayload>(b, EVENT_TYPES.project).some((p) => p.change === "renamed"))!;
    expect(batch).toBeDefined();
    expect(payloadOf<ProjectEventPayload>(batch, EVENT_TYPES.project)).toEqual([
      expect.objectContaining({ change: "renamed", from: "building", by: "user", project: expect.objectContaining({ id: project.id, name: "照片整理", state: "building", renames: [expect.objectContaining({ from: "相册库", to: "照片整理", by: "user" })] }) }),
    ]);
    expect(payloadOf<TimelineRecordEventPayload>(batch, EVENT_TYPES.timelineRecord)).toEqual([
      expect.objectContaining({ projectId: project.id, record: expect.objectContaining({ kind: "project_renamed", summary: "你把项目从「相册库」改名为「照片整理」" }) }),
    ]);
    expect(payloadOf<CardEventPayload>(batch, EVENT_TYPES.card).map((p) => p.card.id)).toEqual([second.cardId]);

    // 还在等你的卡、事项换成新名字；处理过的照旧
    expect(td.daemon.cards.get(second.cardId)?.payload).toMatchObject({ projectName: "照片整理" } satisfies Partial<GoLiveCardPayload>);
    expect(td.daemon.cards.get(first.cardId)?.payload).toMatchObject({ projectName: "相册库" } satisfies Partial<GoLiveCardPayload>);
    const itemOf = (cardId: string) => td.daemon.inbox.list().find((i) => i.kind === "card" && i.cardId === cardId);
    expect(itemOf(second.cardId)).toMatchObject({ title: "项目「照片整理」转入使用", source: "项目「照片整理」" });
    expect(itemOf(first.cardId)).toMatchObject({ title: "项目「相册库」转入使用", source: "项目「相册库」" });

    // 没结束的任务跟着换，结束了的照旧；定时任务（触发登记）跟着换
    expect(td.daemon.tasks.get(timed)).toMatchObject({ projects: ["照片整理"], internal: { projectId: project.id, projectName: "照片整理" } });
    expect(td.daemon.tasks.get(ended.id)).toMatchObject({ state: "cancelled", projects: ["相册库"], internal: { projectName: "相册库" } });
    await eventually(() => jobsOf(frontend), (e) => e.change === "project_renamed", "触发登记跟着换");
    expect(td.daemon.scheduledJobs.ofTask(timed)).toMatchObject({ projectName: "照片整理", state: "active" });
    // 日历上它的每一次写的也是新名字（日历按触发登记现算）
    const next = new Date();
    next.setMonth(next.getMonth() + 1, 1);
    const month = await calendarApi.month(td.url, `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`);
    const onCalendar = month.body.days.flatMap((d) => d.jobs).filter((j) => j.taskId === timed);
    expect(onCalendar.length).toBeGreaterThan(0);
    expect(new Set(onCalendar.map((j) => j.projectName))).toEqual(new Set(["照片整理"]));

    // 工作目录、编号不变；以前的消息照原样；改名之前写的旧名字照样认得出是这个项目
    expect(td.daemon.projects.get(project.id)).toMatchObject({ id: project.id, name: "照片整理", workdir: project.workdir });
    expect(td.daemon.projects.workdir(td.daemon.projects.get(project.id)!)).toBe(workdir);
    expect(messagesOf(frontend, PM1).some((m) => m.message.speaker === "user" && textOf(m) === "相册库现在怎么样")).toBe(true);
    expect(td.daemon.projects.projectIdsOf(["相册库"])).toEqual([project.id]);
    expect(td.daemon.projects.projectIdsOf(["照片整理"])).toEqual([project.id]);

    // 同一个幂等键重发：同一个结果，不再记一次
    expect(ok(await rename(frontend, project.id, " 照片整理 ", "k-rename"))).toEqual(renamed);
    expect(projectEventsOf(frontend).filter((e) => e.change === "renamed")).toHaveLength(1);

    // 负责人下一轮：按新的系统提示重新拉起，项目名是新的，末尾写明以前叫什么
    await frontend.sendText("现在叫什么", { conversation: PM1 });
    await waitUntil(() => echoes(frontend, PM1).some((e) => e.includes("现在叫什么")), { describe: () => "等负责人回第二句" });
    const after = latestPrompt(echoes(frontend, PM1).at(-1)!);
    expect(after).toContain(`项目「照片整理」（${project.id}）的负责人`);
    expect(after).toContain("## 项目改过名");
    expect(after).toContain("用户把项目从「相册库」改名为「照片整理」，只改了名字，别的不变。");
  }, 120_000);

  it("被拒：和别的没删掉的项目重名（已归档的也算）、空名、没变、太长、已删除的项目；删掉的项目用过的名字能用", async () => {
    const td = await startTestDaemon({ secretary: [say("好的")] });
    const frontend = await connect(td, [PROJECTS]);
    const photos = seedProject(td.daemon, "相册库");
    seedProject(td.daemon, "记账本", { state: "archived", archivedFrom: "in_use" });
    const old = seedProject(td.daemon, "旧网站", { state: "archived", archivedFrom: "retired" });
    td.daemon.store.append({ channel: PROJECTS, type: EVENT_TYPES.project, payload: { project: old, change: "deleted", from: "archived", by: "user" } satisfies ProjectEventPayload });

    expect(await rename(frontend, photos.id, "记账本")).toMatchObject({ ok: false, error: { code: "conflict", message: "已经有一个叫「记账本」的项目了，换一个名字" } });
    expect(await rename(frontend, photos.id, "   ")).toMatchObject({ ok: false, error: { code: "bad_params", message: "名字不能空着" } });
    expect(await rename(frontend, photos.id, "")).toMatchObject({ ok: false, error: { code: "bad_params" } });
    expect(await rename(frontend, photos.id, " 相册库 ")).toMatchObject({ ok: false, error: { code: "bad_params", message: "现在就叫「相册库」" } });
    expect(await rename(frontend, photos.id, "字".repeat(41))).toMatchObject({ ok: false, error: { code: "bad_params", message: "名字最多 40 个字" } });
    expect(await rename(frontend, old.id, "新网站")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(td.daemon.projects.get(photos.id)?.name).toBe("相册库");
    expect(projectEventsOf(frontend).some((e) => e.change === "renamed")).toBe(false);

    ok(await rename(frontend, photos.id, "旧网站"));
    expect(td.daemon.projects.get(photos.id)).toMatchObject({ name: "旧网站", renames: [expect.objectContaining({ from: "相册库", to: "旧网站" })] });
  }, 60_000);
});

describe("秘书替你改名", () => {
  it("用户明确说了新名字：直接改、出一张结果卡（谁改的记成秘书）；新名字是秘书想的：出卡先问，点了才改；重名的提出时就拒", async () => {
    const td = await startTestDaemon({
      secretary: [
        call("propose_quick_action", { type: "rename_project", params: { project: "相册库", name: "照片整理" } }),
        say("改好了。"),
        call("propose_quick_action", { type: "rename_project", params: { project: "照片整理", name: "家庭相册" } }),
        say("改成「家庭相册」行吗？你在卡上确认了我才改。"),
        call("propose_quick_action", { type: "rename_project", params: { project: "家庭相册", name: "记账本" } }),
        say("已经有一个叫记账本的项目了。"),
      ],
    });
    seedProject(td.daemon, "相册库", { state: "in_use", charterConfirmed: true, kind: "other", toolkit: TOOLKIT });
    seedProject(td.daemon, "记账本");
    const frontend = await connect(td, [SECRETARY, CARDS, INBOX, PROJECTS]);

    // 点明了新名字：直接改，卡出来就是已执行
    await frontend.sendText("把相册库改名叫照片整理");
    const direct = await eventually(() => renameCards(frontend), () => true, "改名的结果卡");
    expect(direct).toMatchObject({
      status: "handled",
      payload: { explicit: true, name: "项目改名", title: "把项目 p-1「相册库」改名为「照片整理」", result: "已把项目 p-1「相册库」改名为「照片整理」" },
    });
    expect(td.daemon.projects.get("p-1")).toMatchObject({ name: "照片整理", renames: [expect.objectContaining({ from: "相册库", to: "照片整理", by: "secretary" })] });
    expect(projectEventsOf(frontend).find((e) => e.change === "renamed")).toMatchObject({ by: "secretary" });

    // 新名字不是用户说的：出卡先问，点了才改；卡上写的从什么改成什么照原样
    await frontend.sendText("给照片整理换个好听点的名字");
    const pending = await eventually(() => renameCards(frontend), (c) => c.status === "pending", "待确认的改名卡");
    expect(pending.payload).toMatchObject({ explicit: false, title: "把项目 p-1「照片整理」改名为「家庭相册」" });
    expect(td.daemon.projects.get("p-1")?.name).toBe("照片整理");
    ok(await frontend.cardAction({ cardId: pending.id, action: "execute", expectedVersion: pending.version }));
    const handled = await eventually(() => renameCards(frontend), (c) => c.id === pending.id && c.status === "handled", "卡上执行了");
    expect(handled.payload).toMatchObject({ title: "把项目 p-1「照片整理」改名为「家庭相册」", result: "已把项目 p-1「照片整理」改名为「家庭相册」" });
    expect(td.daemon.projects.get("p-1")?.name).toBe("家庭相册");

    // 重名：提出时就拒，不出卡
    await frontend.sendText("把家庭相册改叫记账本");
    await waitUntil(() => frontend.events({ channel: SECRETARY, type: EVENT_TYPES.turnEnd }).length >= 3, { describe: () => "等秘书回完第三句" });
    expect([...new Set(renameCards(frontend).map((c) => c.id))]).toEqual([direct.id, pending.id]);
    expect(td.daemon.projects.get("p-1")?.name).toBe("家庭相册");
    const tool = messagesOf(frontend, SECRETARY).flatMap((m) => m.message.parts).find((p) => p.type === "tool_call" && JSON.stringify(p).includes("记账本"));
    expect(JSON.stringify(tool)).toContain("已经有一个叫「记账本」的项目了，换一个名字");
  }, 90_000);
});

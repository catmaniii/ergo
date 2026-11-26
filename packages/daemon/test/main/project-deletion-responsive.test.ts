// 主切面：删项目时守护进程照常回话（483），删到一半停了，重启后接着删完。
// - 删一个大项目（负责人上千次调用、几百个工具返回、秘书读过它、内部任务、工作目录里上千个文件）：删的过程中事件循环一次占住不到 1 秒、
//   /healthz 1 秒内有回应；删完的和以前一样（负责人会话整条换成标记，调用的完整内容、秘书读过它的那次改写，档案和会话目录删掉）。
//   以前这个规模要占住几秒（每次调用把整个事件日志搜一遍，平方级），真实的库上是两分钟；
// - 确认删除记下了、还没删就停了（LSM 重启、断电）：重启后接着删完，没归档的照确认删除时一样先归档；
// - 确认之后又取消了归档的：重启后不删（用户不删了）；
// - 提交了、项目档案和会话目录还没删完就停了：重启后接着删完。
// 改写哪些、换成什么的细节由别的用例守着（test/main/projects.test.ts、project-deletion-reads.test.ts、test/deletion/participants.test.ts）。
import fs from "node:fs";
import path from "node:path";
import {
  CHANNELS,
  type ConversationId,
  EVENT_TYPES,
  isDeletedEventPayload,
  isInternalTo,
  maintainerChannel,
  nowIso,
  PROJECT_DELETE_CONFIRM,
  type Project,
  type ProjectEventPayload,
  type ToolCallDetail,
} from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import { agentSessionDir } from "../../src/agent-manager/agent-manager.ts";
import { buildMessage } from "../../src/conversation/messages.ts";
import type { NewEvent } from "../../src/events/event-store.ts";
import { GUARD_CHANNEL, GUARD_EVENTS } from "../../src/guard-runtime/events.ts";
import { TOOL_CALL_DETAIL_EVENT, TOOL_CALLS_CHANNEL } from "../../src/guard-runtime/tool-call-details.ts";
import { startTestDaemon, type TestDaemon } from "../helpers/daemon.ts";
import { waitUntil } from "../helpers/process.ts";
import { seedProject } from "../helpers/projects.ts";

type Daemon = TestDaemon["daemon"];

/**
 * 一段聊过很多轮的会话：每轮用户说一句（agent 处理完了：回合开始、结束都在）、agent 读一个文件（工具调用记录、完整内容、效果日志）、
 * agent 回一句。按批追加
 */
function seedConversation(daemon: Daemon, opts: { conversation: ConversationId; agentId: string; projectId?: string; turns: number; readPath: (i: number) => string }): void {
  const { store } = daemon;
  let effectSeq = Number(store.reader.get<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM effect_log")?.seq ?? 0);
  let batch: NewEvent[] = [];
  for (let i = 0; i < opts.turns; i++) {
    const said = buildMessage({ conversation: opts.conversation, speaker: "user", parts: [{ type: "text", text: `第 ${i} 句：看看这个文件里写了什么` }] });
    const callId = `${opts.agentId}-call-${i}`;
    const file = opts.readPath(i);
    const detail: ToolCallDetail = {
      callId,
      agentId: opts.agentId,
      conversation: opts.conversation,
      ...(opts.projectId === undefined ? {} : { projectId: opts.projectId }),
      tool: "read",
      args: { path: file },
      outcome: "done",
      result: `文件 ${i} 的内容：${"记账本的一行说明。".repeat(20)}`,
      isError: false,
    };
    effectSeq += 1;
    batch.push(
      said.event,
      { channel: opts.conversation, type: EVENT_TYPES.turnStart, payload: { inputMessageId: said.message.id } },
      buildMessage({
        conversation: opts.conversation,
        speaker: "agent",
        parts: [{ type: "tool_call", callId, tool: "read", argsSummary: `path=${file}`, categoryTitles: [], withinGrant: false, genericBash: false, outcome: "done", resultSummary: "读到了" }],
      }).event,
      { channel: TOOL_CALLS_CHANNEL, type: TOOL_CALL_DETAIL_EVENT, payload: detail },
      {
        channel: GUARD_CHANNEL,
        type: GUARD_EVENTS.effectRecorded,
        payload: { records: [{ seq: effectSeq, taskId: null, stageId: null, agentId: opts.agentId, tool: "read", args: { path: file }, summary: "读了文件", at: Date.now(), callId }] },
      },
      buildMessage({ conversation: opts.conversation, speaker: "agent", parts: [{ type: "text", text: `第 ${i} 轮：看过了` }] }).event,
      { channel: opts.conversation, type: EVENT_TYPES.turnEnd, payload: { inputMessageId: said.message.id, outcome: "completed" } },
    );
    if (batch.length >= 500) {
      store.appendBatch(batch);
      batch = [];
    }
  }
  if (batch.length > 0) store.appendBatch(batch);
}

/** 工作目录里一堆文件（开发类项目的依赖、构建产物），负责人的会话目录里几个会话文件 */
function seedFiles(daemon: Daemon, project: Project, dirs: number): { records: string; session: string } {
  const records = daemon.projects.records(project.id);
  for (let d = 0; d < dirs; d++) {
    const dir = path.join(records.workdir, "node_modules", `pkg-${d}`, "lib");
    fs.mkdirSync(dir, { recursive: true });
    for (let f = 0; f < 50; f++) fs.writeFileSync(path.join(dir, `f-${f}.js`), `module.exports = ${f};\n`);
  }
  const session = agentSessionDir(daemon.layout, project.maintainerId);
  fs.mkdirSync(session, { recursive: true });
  for (let f = 0; f < 3; f++) fs.writeFileSync(path.join(session, `s-${f}.jsonl`), `${JSON.stringify({ type: "message", text: "负责人会话里的一行" })}\n`.repeat(500));
  return { records: records.root, session };
}

/** 项目页上点删除：待我处理里的二次确认 */
function askDelete(daemon: Daemon, projectId: string): string {
  return (daemon.projects.act({ projectId, action: "delete" }, `k-delete-${projectId}`) as { confirmItemId: string }).confirmItemId;
}

/** 二次确认上选了"确认删除"、刚落盘守护进程就停了：只有事项的这一版，删除还没开始 */
function confirmedThenStopped(daemon: Daemon, itemId: string): void {
  const item = daemon.inbox.get(itemId);
  if (!item) throw new Error(`没有事项 ${itemId}`);
  daemon.store.append(daemon.inbox.buildUpdate(item, { handled: PROJECT_DELETE_CONFIRM, handledAt: nowIso(), read: true }).event);
}

const deleted = (daemon: Daemon, project: Project) => daemon.projects.ofMaintainer(project.maintainerId)?.deleted === true;
const deletedFrom = (daemon: Daemon, project: Project) =>
  daemon.store
    .read(CHANNELS.projects, 0, EVENT_TYPES.project)
    .map((e) => e.payload as ProjectEventPayload)
    .find((p) => p.project.id === project.id && p.change === "deleted");

describe("删大项目时守护进程照常回话", () => {
  it("负责人上千次调用、秘书读过它、工作目录里上千个文件：删的过程中事件循环一次占住不到 1 秒、/healthz 1 秒内回；删完的和以前一样", { timeout: 180_000 }, async () => {
    const td = await startTestDaemon();
    const { daemon } = td;
    const project = seedProject(daemon, "大项目", { state: "in_use", charterConfirmed: true });
    const recordsRoot = daemon.projects.records(project.id).root;
    seedConversation(daemon, { conversation: maintainerChannel(project.maintainerId), agentId: project.maintainerId, projectId: project.id, turns: 1500, readPath: (i) => path.join(recordsRoot, `notes-${i}.md`) });
    // 秘书读过别处的文件，每隔一阵读一次这个项目的档案
    seedConversation(daemon, { conversation: CHANNELS.secretary, agentId: "secretary", turns: 600, readPath: (i) => (i % 100 === 0 ? path.join(recordsRoot, "README.md") : `C:\\elsewhere\\file-${i % 50}.txt`) });
    // 内部任务：大多早就结束了，还没开始的删除时同一事务取消
    for (let i = 0; i < 20; i++) {
      const task = daemon.tasks.createInternal({ projectId: project.id, title: `内部任务 ${i}`, summary: `内部任务 ${i}`, kind: "long_running" }, project.maintainerId);
      if (i % 10 !== 0) daemon.store.append(daemon.tasks.buildChange(task, { ...task, state: "cancelled" }, { by: "user", change: "cancelled" }).event);
    }
    const archived: ProjectEventPayload = { project: { ...project, state: "archived", archivedFrom: "in_use" }, change: "archived", from: "in_use", by: "user" };
    daemon.store.append({ channel: CHANNELS.projects, type: EVENT_TYPES.project, payload: archived });
    const files = seedFiles(daemon, project, 20);
    // 素材的向量补算完、事件循环安静下来再删（只量删除这一段）
    await waitUntil(() => daemon.materials.vectorStatus().state !== "running" && daemon.materials.vectorStatus().pending === 0, { timeoutMs: 60_000, describe: () => JSON.stringify(daemon.materials.vectorStatus()) });
    const itemId = askDelete(daemon, project.id);

    // 删的过程中：每 10 毫秒看一次事件循环隔了多久；不停地问 /healthz，记下每次多久回
    let longestGap = 0;
    let last = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      longestGap = Math.max(longestGap, now - last);
      last = now;
    }, 10);
    let slowestHealth = 0;
    let healthChecks = 0;
    const polling = { on: true };
    const poll = (async () => {
      while (polling.on) {
        const sent = performance.now();
        const res = await fetch(`${td.url}/healthz`);
        await res.arrayBuffer();
        slowestHealth = Math.max(slowestHealth, performance.now() - sent);
        healthChecks += 1;
      }
    })();
    const started = performance.now();
    daemon.inbox.act({ itemIds: [itemId], action: "handle", choice: PROJECT_DELETE_CONFIRM, idempotencyKey: "k-confirm" });
    await waitUntil(() => deleted(daemon, project) && !fs.existsSync(files.records) && !fs.existsSync(files.session), { timeoutMs: 120_000, describe: () => "等项目删完" });
    const took = performance.now() - started;
    clearInterval(ticker);
    polling.on = false;
    await poll;

    // 机器忙时别抖：以前这个规模占住几秒，现在一两百毫秒；上限留足余量
    expect(longestGap).toBeLessThan(1000);
    expect(slowestHealth).toBeLessThan(1000);
    expect(healthChecks).toBeGreaterThan(3);
    expect(took).toBeLessThan(60_000);

    // 删完的和以前一样
    expect(deletedFrom(daemon, project)).toMatchObject({ from: "archived", by: "user" });
    expect(daemon.store.read(maintainerChannel(project.maintainerId)).every((e) => isDeletedEventPayload(e.payload))).toBe(true);
    const details = daemon.store.read(TOOL_CALLS_CHANNEL).map((e) => e.payload as ToolCallDetail);
    expect(details.filter((d) => d.agentId === project.maintainerId).every((d) => d.purged === true && d.purgedBy === "project_deletion")).toBe(true);
    // 秘书读这个项目档案的那几次改写了，读别处的不动
    const secretaryReads = details.filter((d) => d.agentId === "secretary");
    expect(secretaryReads.filter((d) => d.purged === true)).toHaveLength(6);
    expect(secretaryReads.filter((d) => d.purged !== true).every((d) => d.result.startsWith("文件"))).toBe(true);
    const internal = daemon.tasks.list().filter((t) => isInternalTo(t, project.id));
    expect(internal).toHaveLength(20);
    expect(internal.every((t) => t.state === "cancelled")).toBe(true);
  });
});

describe("删到一半守护进程停了：重启后接着删完", () => {
  it("确认删除记下了、还没删就停了：重启后接着删完（没归档的照确认删除时一样先归档，再删）", { timeout: 120_000 }, async () => {
    const first = await startTestDaemon();
    const archived = seedProject(first.daemon, "归档了的项目", { state: "archived", archivedFrom: "in_use", charterConfirmed: true });
    const inUse = seedProject(first.daemon, "还在用的项目", { state: "in_use", charterConfirmed: true });
    const files = [seedFiles(first.daemon, archived, 2), seedFiles(first.daemon, inUse, 2)];
    for (const project of [archived, inUse]) {
      first.daemon.store.append(buildMessage({ conversation: maintainerChannel(project.maintainerId), speaker: "agent", parts: [{ type: "text", text: `「${project.name}」的进展` }] }).event);
      confirmedThenStopped(first.daemon, askDelete(first.daemon, project.id));
    }
    expect(deleted(first.daemon, archived) || deleted(first.daemon, inUse)).toBe(false);
    await first.daemon.stop();

    const log: string[] = [];
    const second = await startTestDaemon({ reuse: { dataDir: first.dataDir, homeDir: first.homeDir }, log: (line) => log.push(line) });
    await waitUntil(() => deleted(second.daemon, archived) && deleted(second.daemon, inUse) && files.every((f) => !fs.existsSync(f.records) && !fs.existsSync(f.session)), {
      timeoutMs: 60_000,
      describe: () => log.filter((l) => l.includes("项目")).join("\n"),
    });
    expect(log.filter((l) => l.includes("没删完：接着删"))).toHaveLength(2);
    // 没归档的先归档了再删（和确认删除时一样）
    const changes = second.daemon.store
      .read(CHANNELS.projects, 0, EVENT_TYPES.project)
      .map((e) => e.payload as ProjectEventPayload)
      .filter((p) => p.project.id === inUse.id)
      .map((p) => p.change);
    expect(changes.slice(-2)).toEqual(["archived", "deleted"]);
    for (const project of [archived, inUse]) expect(second.daemon.store.read(maintainerChannel(project.maintainerId)).every((e) => isDeletedEventPayload(e.payload))).toBe(true);
  });

  it("确认删除之后又取消了归档（不删了）：重启后不删", { timeout: 120_000 }, async () => {
    const first = await startTestDaemon();
    const project = seedProject(first.daemon, "后来不删了的项目", { state: "archived", archivedFrom: "in_use", charterConfirmed: true });
    const files = seedFiles(first.daemon, project, 1);
    confirmedThenStopped(first.daemon, askDelete(first.daemon, project.id));
    first.daemon.projects.act({ projectId: project.id, action: "unarchive" }, "k-unarchive");
    expect(first.daemon.projects.get(project.id)?.state).toBe("in_use");
    await first.daemon.stop();

    const log: string[] = [];
    const second = await startTestDaemon({ reuse: { dataDir: first.dataDir, homeDir: first.homeDir }, log: (line) => log.push(line) });
    // 启动的最后一步就决定了接不接着删（接着删的那一下是同步开始的）：再等一会儿也还在
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(deleted(second.daemon, project)).toBe(false);
    expect(second.daemon.projects.get(project.id)?.state).toBe("in_use");
    expect(fs.existsSync(files.records)).toBe(true);
    expect(log.some((l) => l.includes("接着删"))).toBe(false);
  });

  it("提交了、项目档案和会话目录还没删完就停了：重启后接着删完", { timeout: 120_000 }, async () => {
    const first = await startTestDaemon();
    const project = seedProject(first.daemon, "删到一半的项目", { state: "archived", archivedFrom: "in_use", charterConfirmed: true });
    const files = seedFiles(first.daemon, project, 1);
    first.daemon.inbox.act({ itemIds: [askDelete(first.daemon, project.id)], action: "handle", choice: PROJECT_DELETE_CONFIRM, idempotencyKey: "k-confirm" });
    await waitUntil(() => deleted(first.daemon, project) && !fs.existsSync(files.records) && !fs.existsSync(files.session), { timeoutMs: 30_000, describe: () => "等项目删完" });
    // 停之前没删完的样子：档案目录、会话目录还在
    const leftovers = seedFiles(first.daemon, project, 1);
    await first.daemon.stop();

    const log: string[] = [];
    const second = await startTestDaemon({ reuse: { dataDir: first.dataDir, homeDir: first.homeDir }, log: (line) => log.push(line) });
    await waitUntil(() => !fs.existsSync(leftovers.records) && !fs.existsSync(leftovers.session), { timeoutMs: 30_000, describe: () => "等接着删完" });
    await waitUntil(() => log.some((l) => l.includes("这次接着删完了")), { timeoutMs: 10_000, describe: () => log.join("\n") });
    expect(deleted(second.daemon, project)).toBe(true);
  });
});

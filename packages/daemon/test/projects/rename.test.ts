// 项目改名跟着换的那些（rename.ts，482）：还在等你的卡（负载里的项目名；秘书的快速动作卡上引号括着的旧名，改名的那张不换）、
// 还在等你的待办事项（标题、来源、项目内部的标记），没结束的任务；处理过的、别的项目的、结束了的不动；正在执行的那张快速动作卡跳过。
// 负责人的系统提示末尾的那段说明（system-prompt.ts 的 renamedNote）。
import type { Card, InboxItem, Project, QuickActionCardPayload, Task } from "@ergo/protocol";
import { describe, expect, test } from "vitest";
import type { NewEvent } from "../../src/events/event-store.ts";
import type { InboxItemChange } from "../../src/inbox/inbox.ts";
import { renameFollowEvents } from "../../src/projects/rename.ts";
import { renamedNote } from "../../src/projects/system-prompt.ts";
import type { ReadonlyDatabase } from "../../src/storage/sqlite.ts";

const T = "2026-11-26T10:00:00.000+08:00";
const photos: Project = { id: "p-3", name: "相册库", goal: "目标", state: "building", origin: "suggestion", maintainerId: "pm-3", workdir: { external: false }, charterConfirmed: true, createdAt: T, updatedAt: T };

const card = (id: string, type: string, payload: unknown, status: Card["status"] = "pending"): Card => ({ id, type, typeVersion: 1, version: 1, status, payload, text: "", createdAt: T }) as Card;
const quick = (id: string, type: string, params: Record<string, unknown>, title: string, target: string): Card =>
  card(id, "quick_action", { actionId: id, conversation: "secretary", action: { type, params }, name: type, title, target, explicit: false, categories: [], disposition: "ask_first" } satisfies QuickActionCardPayload);
const item = (id: string, over: Partial<InboxItem>): InboxItem =>
  ({ id, version: 1, kind: "notice", notice: "x", actions: [], title: "", source: "", urgency: "non_blocking", pinned: false, createdAt: T, read: false, archived: false, deleted: false, ...over }) as InboxItem;
const task = (id: string, over: Partial<Task>): Task => ({ id, title: id, summary: id, state: "running", origin: "button", maintainerId: "pm-3", projects: [], createdAt: T, updatedAt: T, ...over }) as Task;

/** 只装 renameFollowEvents 用到的几样：卡、事项、任务都在内存里，更新的事件写成 { kind, id, 新的样子 } */
function deps(cards: Card[], items: InboxItem[], tasks: Task[]) {
  const reader = { all: () => cards.filter((c) => c.status === "pending").map((c) => ({ card: JSON.stringify(c) })) } as unknown as ReadonlyDatabase;
  return {
    reader,
    cards: {
      get: (cardId: string) => cards.find((c) => c.id === cardId),
      buildUpdate: (cardId: string, change: { payload?: unknown }) => ({ card: cards.find((c) => c.id === cardId)!, event: { channel: "cards", type: "card", payload: { id: cardId, payload: change.payload } } as NewEvent }),
    },
    inbox: {
      list: () => items,
      isProcessed: (i: InboxItem) => i.kind === "notice" && i.handled !== undefined,
      buildUpdate: (i: InboxItem, change: InboxItemChange) => ({ item: { ...i, ...change } as InboxItem, event: { channel: "inbox", type: "inbox_item", payload: { id: i.id, ...change } } as NewEvent }),
    },
    tasks: {
      list: () => tasks,
      buildChange: (_prev: Task, next: Task, meta: { change: string }) => ({ task: next, event: { channel: "board", type: "task", payload: { id: next.id, change: meta.change, task: next } } as NewEvent }),
    },
  };
}

const payloads = (events: NewEvent[], type: string) => events.filter((e) => e.type === type).map((e) => e.payload as Record<string, unknown>);

describe("改名跟着换的那些", () => {
  test("还在等你的卡：负载里这个项目的项目名换掉；快速动作卡上引号括着的旧名换掉；改名的那张、正在执行的那张、别的项目的、处理过的不动", () => {
    const cards = [
      card("c-charter", "charter", { projectId: "p-3", projectName: "相册库", revision: 1 }),
      card("c-mcp", "mcp_change", { submitter: { kind: "task", taskId: "t-1", projectId: "p-3", projectName: "相册库" } }),
      card("c-other", "charter", { projectId: "p-1", projectName: "记账本" }),
      card("c-old", "charter", { projectId: "p-3", projectName: "相册库" }, "handled"),
      quick("c-qa-archive", "archive_project", { projectId: "p-3", stop: [] }, "归档项目 p-3「相册库」", "p-3「相册库」"),
      quick("c-qa-rename", "rename_project", { projectId: "p-3", name: "家庭相册" }, "把项目 p-3「相册库」改名为「家庭相册」", "p-3「相册库」"),
      quick("c-qa-now", "set_project_voice_announce", { projectId: "p-3", on: true }, "打开项目 p-3「相册库」的自动播报", "p-3「相册库」"),
    ];
    const events = renameFollowEvents(deps(cards, [], []), photos, "照片整理", "c-qa-now");
    expect(payloads(events, "card")).toEqual([
      { id: "c-charter", payload: { projectId: "p-3", projectName: "照片整理", revision: 1 } },
      { id: "c-mcp", payload: { submitter: { kind: "task", taskId: "t-1", projectId: "p-3", projectName: "照片整理" } } },
      { id: "c-qa-archive", payload: expect.objectContaining({ title: "归档项目 p-3「照片整理」", target: "p-3「照片整理」" }) },
    ]);
  });

  test("还在等你的事项：标题（引号括着的、冒号后面就是名字的）、来源、项目内部的标记换掉；处理过的、别的项目的、正在执行的那张卡的不动", () => {
    const cards = [card("c-charter", "charter", { projectId: "p-3", projectName: "相册库" }), card("c-now", "quick_action", { action: { type: "x", params: { projectId: "p-3" } } })];
    const items = [
      item("i-charter", { kind: "card", cardId: "c-charter", title: "立项书等你确认：相册库", source: "项目「相册库」", origin: { projectId: "p-3" } } as Partial<InboxItem>),
      item("i-internal", { title: "计划等你确认", source: "项目「相册库」内部 · 任务「整理」", internal: { projectId: "p-3", projectName: "相册库" } }),
      item("i-delete", { title: "删除项目「相册库」？", source: "项目「相册库」", data: { projectId: "p-3" } }),
      item("i-done", { title: "删除项目「相册库」？", source: "项目「相册库」", data: { projectId: "p-3" }, handled: "不删了" } as Partial<InboxItem>),
      item("i-other", { title: "删除项目「记账本」？", source: "项目「记账本」", data: { projectId: "p-1" } }),
      item("i-now", { kind: "card", cardId: "c-now", title: "项目「相册库」", source: "项目「相册库」" } as Partial<InboxItem>),
    ];
    const events = renameFollowEvents(deps(cards, items, []), photos, "照片整理", "c-now");
    expect(payloads(events, "inbox_item")).toEqual([
      { id: "i-charter", title: "立项书等你确认：照片整理", source: "项目「照片整理」" },
      { id: "i-internal", source: "项目「照片整理」内部 · 任务「整理」", internal: { projectId: "p-3", projectName: "照片整理" } },
      { id: "i-delete", title: "删除项目「照片整理」？", source: "项目「照片整理」" },
    ]);
  });

  test("没结束的任务：项目内部的标记、涉及的项目里那个名字换掉（记成 project_renamed）；结束了的、删掉的、不涉及它的不动", () => {
    const tasks = [
      task("t-in", { projects: ["相册库"], projectIds: ["p-3"], internal: { projectId: "p-3", projectName: "相册库" } }),
      task("t-multi", { projects: ["相册库", "记账本"], projectIds: ["p-3", "p-1"] }),
      task("t-done", { state: "done", projects: ["相册库"], projectIds: ["p-3"], internal: { projectId: "p-3", projectName: "相册库" } }),
      task("t-other", { projects: ["记账本"], projectIds: ["p-1"] }),
    ];
    const events = renameFollowEvents(deps([], [], tasks), photos, "照片整理");
    expect(payloads(events, "task").map((p) => ({ id: p.id, change: p.change, projects: (p.task as Task).projects, internal: (p.task as Task).internal }))).toEqual([
      { id: "t-in", change: "project_renamed", projects: ["照片整理"], internal: { projectId: "p-3", projectName: "照片整理" } },
      { id: "t-multi", change: "project_renamed", projects: ["照片整理", "记账本"], internal: undefined },
    ]);
  });
});

describe("负责人的系统提示", () => {
  test("改过名的末尾附一段说明，每次一句；没改过的没有", () => {
    expect(renamedNote({})).toBeUndefined();
    const note = renamedNote({
      renames: [
        { from: "相册库", to: "照片整理", by: "user", at: T },
        { from: "照片整理", to: "家庭相册", by: "secretary", at: "2026-11-27T09:00:00.000+08:00" },
      ],
    })!;
    expect(note).toContain("## 项目改过名");
    expect(note).toContain("- 2026-11-26 用户把项目从「相册库」改名为「照片整理」，只改了名字，别的不变。");
    expect(note).toContain("- 2026-11-27 用户把项目从「照片整理」改名为「家庭相册」，只改了名字，别的不变。");
    expect(note).toContain("工作目录（按旧名起的文件夹也不改名、不挪）");
  });
});

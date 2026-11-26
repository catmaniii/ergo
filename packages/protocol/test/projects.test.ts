// 项目状态机："哪个状态能做哪个动作"只有一份（PROJECT_ACTION_RULES），守护进程据此校验，Web 据此给出入口。
import { describe, expect, test } from "vitest";
import {
  ARCHIVING_ACTIONS,
  archiveStopKeys,
  archiveStops,
  archiveStopsCovered,
  archiveStopsRefusal,
  archiveStopsText,
  archivingAction,
  hasArchiveStops,
  canResetMaintainer,
  emptyToolkit,
  hasOwnMaintainer,
  inboxItemProjectId,
  PROJECT_ACTIONS,
  PROJECT_NAME_MAX,
  PROJECT_STATES,
  projectActionRefusal,
  projectActions,
  projectActionTarget,
  projectFormerNames,
  projectNameDraft,
  projectRenameProblem,
  projectRenameProblemText,
  type ProjectState,
  projectToolkit,
  renamedProjectPayload,
  renameInTitle,
  renameQuoted,
} from "../src/index.ts";

const project = (state: ProjectState, charterConfirmed = false) => ({ state, charterConfirmed });

describe("项目页上能做的动作", () => {
  test.each<[ProjectState, boolean, string[]]>([
    // 没归档的都有归档和删除（481）：筹备中、建设中的归档是 abandon 那条迁移；删除照旧要二次确认
    // 筹备中：立项书确认之后（稍后开工）还能开工
    ["preparing", false, ["abandon", "delete"]],
    ["preparing", true, ["start_build", "abandon", "delete"]],
    // 建设中：首个建设任务没失败、没取消时不能再开工；转入使用（只出确认卡）
    ["building", true, ["abandon", "go_live", "delete"]],
    // 使用中 ⇄ 已停用
    ["in_use", true, ["retire", "archive", "delete"]],
    ["retired", true, ["reactivate", "archive", "delete"]],
    // 已归档：取消归档、删除
    ["archived", true, ["unarchive", "delete"]],
  ])("%s（立项书已确认：%s）→ %j", (state, confirmed, actions) => {
    expect(projectActions(project(state, confirmed))).toEqual(actions);
  });

  test("建设中、首个建设任务失败或取消了：可以再开工一次；还在跑、做完了的不行", () => {
    expect(projectActions(project("building", true), "failed")).toEqual(["start_build", "abandon", "go_live", "delete"]);
    // 被归档停掉（取消）的建设任务：取消归档回到建设中后照样能再开工
    expect(projectActions(project("building", true), "cancelled")).toEqual(["start_build", "abandon", "go_live", "delete"]);
    expect(projectActions(project("building", true), "running")).toEqual(["abandon", "go_live", "delete"]);
    expect(projectActions(project("building", true), "done")).toEqual(["abandon", "go_live", "delete"]);
  });

  test("删除从任何状态都能发起；没归档的都有一个归档；转入使用只能从建设中发起", () => {
    for (const state of PROJECT_STATES) expect(projectActions(project(state, true)).includes("delete")).toBe(true);
    for (const state of PROJECT_STATES) expect(projectActions(project(state, true)).filter((a) => ARCHIVING_ACTIONS.includes(a))).toHaveLength(state === "archived" ? 0 : 1);
    for (const state of PROJECT_STATES) expect(archivingAction({ state })).toBe(state === "archived" ? undefined : state === "preparing" || state === "building" ? "abandon" : "archive");
    for (const state of PROJECT_STATES) expect(projectActions(project(state, true)).includes("go_live")).toBe(state === "building");
  });

  test("不能做时说明原因", () => {
    expect(projectActionRefusal(project("in_use", true), "abandon")).toBe("使用中的项目不能归档（只有筹备中、建设中的能）");
    expect(projectActionRefusal(project("archived"), "archive")).toBe("已归档的项目不能归档（只有使用中、已停用的能）");
    expect(projectActionRefusal(project("preparing"), "start_build")).toBe("立项书还没确认，不能开工：先在立项书卡上确认");
    expect(projectActionRefusal(project("building", true), "start_build")).toBe("首个建设任务还没结束（只有它失败或取消了，才能再发起一个建设任务）");
    // 按钮上的"…"不进句子
    expect(projectActionRefusal(project("in_use", true), "go_live")).toBe("使用中的项目不能转入使用（只有建设中的能）");
  });
});

describe("做了动作之后", () => {
  test.each<[ProjectState, string, object | undefined]>([
    ["preparing", "start_build", { state: "building", change: "building_started" }],
    ["building", "abandon", { state: "archived", change: "abandoned", archivedFrom: "building" }],
    ["in_use", "retire", { state: "retired", change: "retired" }],
    ["retired", "reactivate", { state: "in_use", change: "reactivated" }],
    ["retired", "archive", { state: "archived", change: "archived", archivedFrom: "retired" }],
    ["archived", "delete", undefined],
    // 没归档的删除也不改状态：确认删除时才先归档
    ["building", "delete", undefined],
    // 转入使用不改状态，等用户在确认卡上确认
    ["building", "go_live", undefined],
  ])("%s 上 %s → %j", (state, action, target) => {
    expect(projectActionTarget({ state }, action as (typeof PROJECT_ACTIONS)[number])).toEqual(target);
  });

  test("取消归档回到归档前的状态；没记下的回到筹备中", () => {
    expect(projectActionTarget({ state: "archived", archivedFrom: "retired" }, "unarchive")).toEqual({ state: "retired", change: "unarchived" });
    expect(projectActionTarget({ state: "archived" }, "unarchive")).toEqual({ state: "preparing", change: "unarchived" });
  });

  test("除了删除、转入使用（都等用户确认），每个动作都在项目列表频道上记一种变化（重置负责人不改项目状态，不在项目动作里）", () => {
    for (const action of PROJECT_ACTIONS) expect(projectActionTarget({ state: "archived", archivedFrom: "in_use" }, action) === undefined).toBe(action === "delete" || action === "go_live");
    expect(PROJECT_ACTIONS).not.toContain("reset_maintainer");
  });
});

describe("重置负责人和归档", () => {
  test("重置负责人是项目页上单独的入口（不改项目状态，不在项目动作里）：没归档的都能重置，已归档的负责人会话只读、不能", () => {
    for (const state of PROJECT_STATES) expect(canResetMaintainer({ state })).toBe(state !== "archived");
  });

  test("归档前要先停掉的：按任务列（同一个任务的几张工单只列一次；已经结束、还在写回的不列），跨项目的写明还涉及哪些项目，定时任务按正在跑的这一次运行", () => {
    expect(ARCHIVING_ACTIONS).toEqual(["abandon", "archive"]);
    const stops = archiveStops(
      [
        { state: "in_progress", taskId: "t-3", taskTitle: "加周报", title: "执行：加周报" },
        { state: "pending", taskId: "t-3", taskTitle: "加周报", title: "起草计划：加周报" },
        { state: "planned", taskId: "t-5", taskTitle: "迁移照片", title: "第 1 阶段：扫描" },
        { state: "in_progress", taskId: "t-6", taskTitle: "导出账单", title: "执行：导出账单" },
        { state: "in_progress", title: "定时触发：出简报", scheduledJobId: "j-1", runId: "j-1-r3" },
        // 还排着的那一次不算在做：归档时照旧一并丢掉
        { state: "pending", title: "定时触发：出简报", scheduledJobId: "j-1", runId: "j-1-r4" },
      ],
      {
        taskOf: (id) => (id === "t-5" ? { ended: false, otherProjects: ["家庭网盘"] } : { ended: id === "t-6", otherProjects: [] }),
        jobTitle: (id) => (id === "j-1" ? "每天早上出简报" : undefined),
      },
    );
    expect(stops).toEqual({
      tasks: [
        { id: "t-3", title: "加周报", otherProjects: [] },
        { id: "t-5", title: "迁移照片", otherProjects: ["家庭网盘"] },
      ],
      runs: [{ runId: "j-1-r3", title: "每天早上出简报" }],
    });
    expect(hasArchiveStops(stops)).toBe(true);
    expect(archiveStopKeys(stops)).toEqual(["t-3", "t-5", "j-1-r3"]);
    expect(archiveStopsText(stops)).toBe("会先停掉正在做的任务：t-3「加周报」、t-5「迁移照片」（它还涉及项目「家庭网盘」，会整个取消）；定时任务「每天早上出简报」会停掉这一次运行");
    expect(archiveStopsRefusal(stops)).toBe(`项目里还有在做的事，要先确认停掉才能归档：${archiveStopsText(stops)}`);
    // 认不出作业的名字时用工单上的说法；没有要停的：空的、不用确认
    expect(archiveStops([{ state: "clarifying", title: "定时触发：出简报", scheduledJobId: "j-9", runId: "j-9-r1" }]).runs).toEqual([{ runId: "j-9-r1", title: "定时触发：出简报" }]);
    const none = archiveStops([{ state: "in_progress", taskId: "t-6", taskTitle: "导出账单", title: "执行：导出账单" }], { taskOf: () => ({ ended: true, otherProjects: [] }) });
    expect(none).toEqual({ tasks: [], runs: [] });
    expect(hasArchiveStops(none)).toBe(false);
    expect(archiveStopsText(none)).toBe("");
  });

  test("确认里带上的要盖住现在要停的每一样：确认之后又开始了新的，要再确认一次", () => {
    const stops = archiveStops([
      { state: "pending", taskId: "t-3", taskTitle: "加周报", title: "执行：加周报" },
      { state: "in_progress", title: "定时触发：出简报", scheduledJobId: "j-1", runId: "j-1-r3" },
    ]);
    expect(archiveStopsCovered(stops, undefined)).toBe(false);
    expect(archiveStopsCovered(stops, ["t-3"])).toBe(false);
    expect(archiveStopsCovered(stops, ["t-3", "j-1-r3", "t-9"])).toBe(true);
    expect(archiveStopsCovered({ tasks: [], runs: [] }, undefined)).toBe(true);
  });

  test("项目的工具包：立项书确认之后才有，之前什么都不带", () => {
    const toolkit = { skills: ["pdf"], mcp: [], bash: true, network: false };
    expect(projectToolkit({ charterConfirmed: true, toolkit })).toEqual(toolkit);
    expect(projectToolkit({ charterConfirmed: false, toolkit })).toEqual(emptyToolkit());
    expect(projectToolkit({ charterConfirmed: true })).toEqual({ skills: [], mcp: [], bash: false, network: false });
  });
});

describe("改名（482）", () => {
  const photos = { id: "p-3", name: "相册库" };
  const others = [photos, { id: "p-1", name: "记账本" }];

  test("名字行不行：空的、没变的、太长的、和别的没删掉的项目重名的不行；首尾空白去掉、中间空白并成一个", () => {
    expect(projectRenameProblem(photos, "照片整理", others)).toBeUndefined();
    expect(projectRenameProblem(photos, "  照片  整理 ", others)).toBeUndefined();
    expect(projectNameDraft("  照片  整理 ")).toBe("照片 整理");
    expect(projectRenameProblem(photos, "   ", others)).toBe("empty");
    expect(projectRenameProblem(photos, " 相册库 ", others)).toBe("same");
    expect(projectRenameProblem(photos, "记账本", others)).toBe("taken");
    expect(projectRenameProblem(photos, "字".repeat(PROJECT_NAME_MAX), others)).toBeUndefined();
    expect(projectRenameProblem(photos, "字".repeat(PROJECT_NAME_MAX + 1), others)).toBe("too_long");
    // 自己现在的名字不算重名
    expect(projectRenameProblem({ id: "p-1", name: "记账本" }, "账本", others)).toBeUndefined();
  });

  test("名字不行的说法", () => {
    expect(projectRenameProblemText("taken", " 记账本 ")).toBe("已经有一个叫「记账本」的项目了，换一个名字");
    expect(projectRenameProblemText("too_long", "x")).toBe(`名字最多 ${PROJECT_NAME_MAX} 个字`);
    expect(projectRenameProblemText("empty", "")).toBe("名字不能空着");
    expect(projectRenameProblemText("same", "相册库")).toBe("现在就叫「相册库」");
  });

  test("以前叫过的名字", () => {
    expect(projectFormerNames({})).toEqual([]);
    expect(projectFormerNames({ renames: [{ from: "出行记录" }, { from: "旅行本" }] })).toEqual(["出行记录", "旅行本"]);
  });

  test("句子里引号括着的旧名换成新名，别处同样的字不动；标题末尾冒号后面就是名字的也换", () => {
    expect(renameQuoted("项目「相册库」· 任务「相册库整理」", "相册库", "照片整理")).toBe("项目「照片整理」· 任务「相册库整理」");
    expect(renameQuoted('Project "Photo" and “Photo”', "Photo", "Pics")).toBe('Project "Pics" and “Pics”');
    expect(renameQuoted("相册库的立项书", "相册库", "照片整理")).toBe("相册库的立项书");
    expect(renameInTitle("立项书等你确认：相册库", "相册库", "照片整理")).toBe("立项书等你确认：照片整理");
    expect(renameInTitle("Charter to confirm: Photo", "Photo", "Pics")).toBe("Charter to confirm: Pics");
    expect(renameInTitle("立项书等你确认：相册库整理", "相册库", "照片整理")).toBe("立项书等你确认：相册库整理");
  });

  test("卡片负载里属于这个项目的项目名换成新名（嵌着的也算），别的项目的、没有项目名的不动；没有要换的交回同一个对象", () => {
    const payload = {
      projectId: "p-3",
      projectName: "相册库",
      revision: 2,
      submitter: { kind: "task", projectId: "p-3", projectName: "相册库" },
      other: { projectId: "p-1", projectName: "记账本" },
      list: [{ projectId: "p-3", projectName: "相册库" }],
    };
    expect(renamedProjectPayload(payload, "p-3", "照片整理")).toEqual({
      projectId: "p-3",
      projectName: "照片整理",
      revision: 2,
      submitter: { kind: "task", projectId: "p-3", projectName: "照片整理" },
      other: { projectId: "p-1", projectName: "记账本" },
      list: [{ projectId: "p-3", projectName: "照片整理" }],
    });
    // 原来的不动
    expect(payload.projectName).toBe("相册库");
    const untouched = { projectId: "p-1", projectName: "记账本", params: { projectId: "p-3" } };
    expect(renamedProjectPayload(untouched, "p-3", "照片整理")).toBe(untouched);
  });
});

describe("别处共用的小函数", () => {
  test("待我处理事项里的项目编号", () => {
    expect(inboxItemProjectId({ data: { projectId: "p-1" } })).toBe("p-1");
    expect(inboxItemProjectId({ data: { projectId: 1 } })).toBeUndefined();
    expect(inboxItemProjectId({})).toBeUndefined();
  });

  test("任务由自己的负责人执行（能转为项目），项目的任务不是", () => {
    expect(hasOwnMaintainer({ id: "t-12", maintainerId: "tm-12" })).toBe(true);
    expect(hasOwnMaintainer({ id: "t-12", maintainerId: "pm-1" })).toBe(false);
  });
});

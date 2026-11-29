// 主切面：秘书和待我处理、承诺即任务。秘书接 faux 剧本：
// - 用户问到待我处理时，秘书用只读工具列出未处理的事项，用"放进聊天"把同一张卡放进聊天：聊天里显示的就是那张卡
//   （同一 id、同一状态），在聊天里点按钮后，待我处理里这张卡同步变为已处理；
// - 待我处理新增事项本身不进秘书的模型输入（不主动转述）；秘书的工具里没有任何对卡片做动作的工具；
// - 用户要秘书去做一件需要任务的事（"以后每天早上给我出一份简报"），秘书同一轮里直接建任务（规划中），不出建议卡；
//   秘书建不了定时作业（定时任务它只能出"定时任务"卡，用户点确认才建）；固定的系统提示写明承诺即任务的三条。
import { type Card, type CardEventPayload, CHANNELS, EVENT_TYPES, type InboxItem, type InboxItemEventPayload, type MessageEventPayload, type PlanCardPayload } from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import type { FauxStep } from "../../src/runtime/index.ts";
import { defaultPromptLibrary } from "../../src/prompts/index.ts";
import { secretarySystemPrompt } from "../../src/secretary/system-prompt.ts";
import { startTestDaemon } from "../helpers/daemon.ts";
import { stripTimeMarkers } from "../helpers/echo.ts";
import { TestFrontend } from "../helpers/frontend.ts";
import { eventually, maintainerScript, ok, tasksOf } from "../helpers/running-task.ts";

const { secretary: SECRETARY, cards: CARDS, board: BOARD, inbox: INBOX } = CHANNELS;
const ECHO: FauxStep = { kind: "echo_context" };
const call = (name: string, args: Record<string, unknown> = {}): FauxStep => ({ kind: "reply", toolCalls: [{ name, arguments: args as never }] });

async function connect(url: string) {
  const frontend = await TestFrontend.connect(url);
  await frontend.subscribe({ [SECRETARY]: 0, [CARDS]: 0, [BOARD]: 0, [INBOX]: 0 });
  return frontend;
}

const messages = (frontend: TestFrontend) => frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).map((f) => (f.payload as MessageEventPayload).message);

/** 用户说一句话，等秘书这一轮结束，返回秘书最后一条文字回复（echo_context 回显时是它收到的模型输入，去掉时间标记） */
async function tell(frontend: TestFrontend, text: string): Promise<string> {
  await frontend.sendText(text);
  const n = messages(frontend).filter((m) => m.speaker === "user").length;
  await eventually(() => frontend.events({ channel: SECRETARY, type: EVENT_TYPES.turnEnd }), () => frontend.events({ channel: SECRETARY, type: EVENT_TYPES.turnEnd }).length >= n, `秘书处理完「${text}」`);
  const last = messages(frontend).filter((m) => m.speaker === "agent" && m.parts.some((p) => p.type === "text")).at(-1);
  return stripTimeMarkers(last?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "");
}

const cardsOf = (frontend: TestFrontend): Card[] => frontend.events({ channel: CARDS, type: EVENT_TYPES.card }).map((f) => (f.payload as CardEventPayload).card);
const inboxOf = (frontend: TestFrontend): InboxItem[] => frontend.events({ channel: INBOX, type: EVENT_TYPES.inboxItem }).map((f) => (f.payload as InboxItemEventPayload).item);
const toolResultOf = (context: string, tool: string) => context.slice(context.lastIndexOf(`[toolResult] ${tool}: `) + `[toolResult] ${tool}: `.length).split("\n[")[0]!;

/** 秘书的全部工具（echo_context 回显的 [tool] 行）：没有任何对卡片做动作的，也没有直接建定时作业的（schedule_task 只出卡） */
const SECRETARY_TOOLS = [
  // 问记忆（推理图谱里和问题相关的结论）
  "ask_memory",
  // 问记忆管理员（深聊、要改/要忘的转给它）
  "ask_curator",
  // 标一下这一轮顺口问了哪个问题（只在内存里记个标记，不对卡片做动作）
  "mark_woven_question",
  // 记一句（用户明确让记的时候，转给记忆插件槽的 remember；只在记忆里新增一条）
  "remember_memory",
  // 存外部信息（用户要把读到的邮件、网页……存进素材时；只往素材里新增一条）
  "ingest_material",
  // 归档简单提醒
  "archive_reminder",
  "bash",
  // 带参调一个登记过的 MCP 工具
  "mcp_call",
  "cancel_reminder",
  "create_reminder",
  "create_task",
  "edit",
  "list_inbox",
  "ls",
  // 把项目的服务的入口作为一张卡放进聊天（建卡，不对已有的卡做动作）
  "open_service",
  "propose_quick_action",
  // 读个人档案（只读，不对卡片做动作）
  "read_personal_file",
  "read",
  "read_attachment",
  "read_material",
  "read_project_records",
  // 提议定时任务（只出"定时任务"卡，用户点确认才建；不对已有的卡做动作）
  "schedule_task",
  "search_materials",
  "send_attachment",
  "show_card",
  // 指挥服务管家（只碰服务管家，不对卡片做动作；要批准的出的是守卫的审批卡）
  "lsm_status",
  "lsm_logs",
  "lsm_control",
  "lsm_force",
  "lsm_entries",
  "lsm_restart_self",
  // 申请目录授权（464：只出"目录授权申请"卡，不对已有的卡做动作；用户同意了才登记）
  "request_folder_grant",
  // 画在地图上（地图插件，431：只建一张已处理的地图卡，不对已有的卡做动作）
  "show_on_map",
  "start_workflow",
  "suggest_project",
  "suggest_task",
  "update_reminder",
  // 启动、关闭项目的服务（不对卡片做动作）
  "switch_project_services",
  // 调运营中的项目的接口（list / describe / call）
  "project_ops",
  "propose_go_live",
  // 提交 skill（只出"skill 变更"卡，用户确认之后运行时才写 skill 区）
  "propose_skill",
  "view_board",
  // 只读的体检（现查一遍，不对卡片做动作）
  "check_health",
  // 只读的查余额（只查 DeepSeek 余额，不对卡片做动作，440）
  "check_balance",
  "write",
  "write_task_brief",
  "ask_questions",
  // 每个会话都有的口语总结（用户发语音时用）
  "spoken_summary",
  // 每个会话都有的发语音（用户打字时让他听见）
  "send_voice",
  // 每个会话都有的往主线发语音（定时、事件触发的任务运行时才用得了）
  "push_voice",
  // grep、find 照给，联网搜索、读网页
  "grep",
  "find",
  "web_search",
  "web_fetch",
  // 把要花时间的事交给后台（普通任务）
  "delegate_task",
  // 浏览侧边栏里的网页工具（只在侧边栏发的那一轮能用）
  "browse_read_page",
  "browse_fill",
  "find_files",
  "view_files",
  "browse_attach_files",
  "browse_open",
  // 看网页上能点的东西、按编号点
  "browse_snapshot",
  "browse_click",
  "browse_element_content",
  "browse_element_download",
  // 查地点、算路线、看常去的地方（地图插件自己登记，插件在运行就有；只读，不对卡片做动作，433）
  "map_search_places",
  "map_route",
  "map_geocode",
  "map_reverse_geocode",
  "map_my_places",
].toSorted();

describe("待我处理", () => {
  it("问到待我处理：秘书列出未处理的事项，把同一张卡放进聊天；在聊天里点按钮后待我处理里同步变为已处理；新增事项不主动进秘书的模型输入", async () => {
    const td = await startTestDaemon({
      secretary: [
        ECHO,
        call("list_inbox"),
        { kind: "call_with_matches", toolCall: { name: "show_card", arguments: {} }, argument: "cardIds", pattern: "c-[0-9a-f-]{36}" },
        ECHO,
        call("list_inbox"),
        ECHO,
      ],
      maintainer: maintainerScript(),
    });
    const frontend = await connect(td.url);
    // 一张等用户确认的计划卡进了待我处理
    const task = td.daemon.tasks.createByRequest({ title: "整理发票", summary: "整理发票" });
    td.daemon.tasks.writeBrief(task.id, { goal: "整理发票", acceptanceCriteria: ["做完"], constraints: [], projects: [], memoryScope: "" });
    const plan = await eventually(() => cardsOf(frontend), (c) => c.type === "plan" && (c.payload as PlanCardPayload).taskId === task.id, "计划卡");
    const item = await eventually(() => inboxOf(frontend), (i) => i.kind === "card" && i.cardId === plan.id, "待我处理里的计划卡");

    // 不主动转述：秘书收到的模型输入里没有这条事项
    const first = await tell(frontend, "在吗");
    expect(first).not.toContain(item.title);
    expect(first).not.toContain(plan.id);
    // 秘书的工具：没有对卡片做动作的，没有直接建定时作业的
    expect(first.split("\n").filter((l) => l.startsWith("[tool] ")).map((l) => l.slice("[tool] ".length)).toSorted()).toEqual(SECRETARY_TOOLS);

    const second = await tell(frontend, "现在有什么等我处理的");
    const listed = toolResultOf(second, "list_inbox");
    expect(listed).toContain(`事项 ${item.id}：${item.title}`);
    expect(listed).toContain(`卡片 ${plan.id}`);
    expect(listed).toContain("卡住任务");
    // 聊天里出现的就是那张卡：同一 id、同一状态
    const refs = messages(frontend).flatMap((m) => m.parts.flatMap((p) => (p.type === "card_ref" ? [p.cardId] : [])));
    expect(refs).toEqual([plan.id]);
    expect(td.daemon.cards.get(plan.id)).toMatchObject({ id: plan.id, status: "pending", version: plan.version });
    expect(toolResultOf(second, "show_card")).toContain(plan.id);

    // 在聊天里点确认：待我处理里的同一张卡变为已处理
    ok(await frontend.cardAction({ cardId: plan.id, action: "confirm", expectedVersion: plan.version, input: {} }));
    await eventually(() => cardsOf(frontend), (c) => c.id === plan.id && c.status === "handled", "卡片已处理");
    expect(td.daemon.inbox.isProcessed(td.daemon.inbox.get(item.id)!)).toBe(true);
    await eventually(() => tasksOf(frontend), (e) => e.task.id === task.id && e.change === "plan_confirmed", "计划确认");

    // 再问：已经没有未处理的了
    const third = await tell(frontend, "还有吗");
    expect(toolResultOf(third, "list_inbox")).toBe("待我处理里没有还没处理的事项。");
  }, 90_000);
});

describe("承诺即任务", () => {
  it("用户点明了要发起任务：同一轮里直接建任务（规划中），看板频道推送，不出建议卡；系统提示写明承诺即任务的三条（要用户点明了才建任务）", async () => {
    const td = await startTestDaemon({
      secretary: [call("create_task", { title: "每日简报", summary: "以后每天早上给用户出一份简报" }), { kind: "reply", text: "建好了，先跟你对一下要点" }],
    });
    const frontend = await connect(td.url);
    await tell(frontend, "发起任务：以后每天早上给我出一份简报");
    const created = await eventually(() => tasksOf(frontend), (e) => e.change === "created", "建出的任务");
    expect(created).toMatchObject({ by: "secretary", task: { title: "每日简报", state: "planning", origin: "request" } });
    expect(cardsOf(frontend).filter((c) => c.type === "suggest_task")).toEqual([]);

    // 承诺即任务的三条（要花时间的事交给后台，不用等用户点明）
    const prompt = secretarySystemPrompt(defaultPromptLibrary(), "个人助理");
    expect(prompt).toContain("只答应用户要你做的事");
    expect(prompt).toContain("答应了就当场做或当场建——要花时间的交给后台（普通任务），用户点明了要发起的建任务（流程或长程任务），要你到点提醒的建简单提醒");
    expect(prompt).toContain("用户要你做、但没点明要发起流程或长程任务的事，不能当场建这两种，要花时间的交给后台，要规划、授权的只能给建议卡由用户点");
    expect(prompt).toContain("用户没要求的事只能给建议卡，不能口头答应");
  }, 60_000);
});

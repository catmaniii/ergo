// 主切面：简单提醒。秘书接 faux 剧本，用只产生卡片的工具建、改、取消提醒；
// 用户也能在提醒卡上改、取消。调度器的时钟换成手动拨的（ManualClock），到点不靠真等：
// 到点时前端收到通知，待我处理里出现一条置顶的提醒事项，期间不拉起任何 agent 子进程。
import {
  ASSISTANT_NAME_MARK,
  type Card,
  type CardEventPayload,
  CHANNELS,
  EVENT_TYPES,
  type InboxItemEventPayload,
  type MessageEventPayload,
  nowIso,
  type NotifyEventPayload,
  type ReminderEventPayload,
} from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import type { FauxStep } from "../../src/runtime/index.ts";
import { ManualClock } from "../helpers/clock.ts";
import { countAgentSpawns, reminderService, startTestDaemon } from "../helpers/daemon.ts";
import { TestFrontend } from "../helpers/frontend.ts";
import { saveOrCheckRecording } from "../helpers/recording.ts";

const { secretary: SECRETARY, cards: CARDS, board: BOARD, inbox: INBOX } = CHANNELS;
const ALL = { [SECRETARY]: 0, [CARDS]: 0, [BOARD]: 0, [INBOX]: 0 };

/** 本地时间 2026 年 m 月 d 日 hh:mm（2026-10-07 是周三） */
const at = (m: number, d: number, hh: number, mm = 0) => new Date(2026, m - 1, d, hh, mm);
const START = at(10, 7, 21, 0);

const createCall = (args: Record<string, unknown>): FauxStep => ({ kind: "reply", toolCalls: [{ name: "create_reminder", arguments: args as never }] });
const say = (text: string): FauxStep => ({ kind: "reply", text });

/** 起一个守护进程（时钟停在 START），连上一个订阅全部相关频道的前端 */
async function setup(secretary: FauxStep[]) {
  const clock = new ManualClock(START);
  // 03:00 会唤醒记忆管理员（一个真的 agent 子进程）：这个文件里有些用例把时钟拨过 03:00，
  // 那是"该起来干活"，不是提醒拉起的。这里把记忆整理关掉，验的才是"提醒到点不拉起任何 agent"。
  // 底座给了 clock 时默认整个停掉记忆插件；这里要看秘书的全部工具（素材检索那几个是记忆插件的），所以插件开着、只关整理
  const test = await startTestDaemon({ secretary, clock, memoryPlugin: true, config: { memory: { enabled: false } } });
  const frontend = await TestFrontend.connect(test.url);
  await frontend.subscribe(ALL);
  return { ...test, clock, frontend };
}

/** 用户说一句话，等秘书这一轮结束 */
async function tell(frontend: TestFrontend, text: string) {
  await frontend.sendText(text);
  await frontend.next(SECRETARY, EVENT_TYPES.turnEnd);
}

const cardsOf = (frontend: TestFrontend): Card[] => frontend.events({ channel: CARDS, type: EVENT_TYPES.card }).map((f) => (f.payload as CardEventPayload).card);
const lastCard = (frontend: TestFrontend): Card => cardsOf(frontend).at(-1)!;
const remindersOf = (frontend: TestFrontend) => frontend.events({ channel: BOARD, type: EVENT_TYPES.reminder }).map((f) => f.payload as ReminderEventPayload);

describe("秘书建提醒", () => {
  it("\"明早 9 点提醒我交报告\" → 秘书调用建提醒的工具 → 聊天里出现提醒卡（时间和内容，可以改、取消）；秘书看到的结果写明落到了哪天几点", async () => {
    const { frontend } = await setup([createCall({ text: "交报告", inDays: 1, time: "09:00" }), { kind: "echo_context" }]);
    await tell(frontend, "明早 9 点提醒我交报告");

    // 聊天：用户消息、只有卡片引用的一条、这次工具调用的记录（每次工具调用都有）、秘书的回复
    const messages = frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).map((f) => (f.payload as MessageEventPayload).message);
    expect(messages.map((m) => `${m.speaker}:${m.parts.map((p) => p.type).join(",")}`)).toEqual(["user:text", "agent:card_ref", "agent:tool_call", "agent:text"]);
    // 建提醒不落入任何关注类别，直接做
    expect(messages[2]!.parts[0]).toMatchObject({ type: "tool_call", tool: "create_reminder", categoryTitles: [], disposition: "do", genericBash: false, outcome: "done" });
    const card = lastCard(frontend);
    expect(messages[1]!.parts).toEqual([{ type: "card_ref", cardId: card.id }]);
    expect(card).toMatchObject({
      type: "reminder",
      version: 1,
      status: "pending",
      payload: { reminderId: "r-1", text: "交报告", schedule: { kind: "once", at: nowIso(at(10, 8, 9)) }, status: "pending", nextAt: nowIso(at(10, 8, 9)) },
      text: "简单提醒：交报告 · 10 月 8 日（周四）09:00",
      createdAt: nowIso(START),
    });
    // 提醒在任务看板频道上：待触发，秘书建的
    expect(remindersOf(frontend)).toEqual([
      {
        change: "created",
        by: "agent",
        reminder: { id: "r-1", text: "交报告", schedule: { kind: "once", at: nowIso(at(10, 8, 9)) }, status: "pending", nextAt: nowIso(at(10, 8, 9)), cardId: card.id, createdAt: nowIso(START), updatedAt: nowIso(START) },
      },
    ]);

    // 秘书的工具：草稿区的文件工具和 bash，读取附件、发附件，建、改、取消提醒，素材检索和提议快速动作，
    // 任务发起的四个，没有任何对卡片做动作的工具；
    // 工具结果写明落到了哪天几点
    const seen = messages[3]!.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    expect(seen.split("\n").filter((l) => l.startsWith("[tool]"))).toEqual([
      "[tool] read",
      "[tool] write",
      "[tool] edit",
      "[tool] ls",
      "[tool] grep",
      "[tool] find",
      "[tool] bash",
      "[tool] read_attachment",
      "[tool] send_attachment",
      "[tool] create_reminder",
      "[tool] update_reminder",
      "[tool] cancel_reminder",
      // 归档简单提醒（删除是快速动作 delete_reminder）
      "[tool] archive_reminder",
      "[tool] search_materials",
      "[tool] read_material",
      // 问记忆（推理图谱里和问题相关的结论）
      "[tool] ask_memory",
      // 问记忆管理员（深聊、要改/要忘的转给它）
      "[tool] ask_curator",
      // 标一下这一轮顺口问了哪个问题
      "[tool] mark_woven_question",
      // 记一句（用户明确让"帮我记一句"时，把原话交给记忆插件槽）
      "[tool] remember_memory",
      // 存外部信息（用户要把读到的邮件、网页……存进素材时）
      "[tool] ingest_material",
      // 查地点、算路线、看常去的地方（地图插件自己登记，插件在运行就有；国内高德、国外 OpenStreetMap，433）
      "[tool] map_search_places",
      "[tool] map_route",
      "[tool] map_geocode",
      "[tool] map_reverse_geocode",
      "[tool] map_my_places",
      // 画在地图上（地图插件，431：某一天的足迹、几个点、一条路线、查到的结果画成聊天里的地图卡片）
      "[tool] show_on_map",
      // 带参调一个登记过的 MCP 工具（登记过就调、不出卡，守卫照常判这次调用）
      "[tool] mcp_call",
      "[tool] propose_quick_action",
      // 按人、按字段读个人档案（写档案是快速动作 personal_file）
      "[tool] read_personal_file",
      "[tool] start_workflow",
      "[tool] create_task",
      // 把要花时间的事交给后台（普通任务）
      "[tool] delegate_task",
      "[tool] suggest_task",
      "[tool] ask_questions",
      "[tool] write_task_brief",
      // 提议定时任务（只出"定时任务"卡，用户点确认才建）
      "[tool] schedule_task",
      "[tool] suggest_project",
      // 只读工具
      "[tool] view_board",
      // 只读的体检（和设置 · 体检同一份）
      "[tool] check_health",
      // 只读的查余额（DeepSeek 还剩多少钱，和消耗页顶上同一份，440）
      "[tool] check_balance",
      "[tool] read_project_records",
      // 给出项目的服务的入口
      "[tool] open_service",
      // 启动、关闭项目的服务
      "[tool] switch_project_services",
      // 调运营中的项目的接口（list / describe / call，各项目的接口用到才读）
      "[tool] project_ops",
      "[tool] propose_go_live",
      // 提交 skill（只出"skill 变更"卡）
      "[tool] propose_skill",
      "[tool] list_inbox",
      "[tool] show_card",
      // 指挥服务管家（看列表和日志、开关服务、要批准的、开关外网入口、等空闲后重启二狗）
      "[tool] lsm_status",
      "[tool] lsm_logs",
      "[tool] lsm_control",
      "[tool] lsm_force",
      "[tool] lsm_entries",
      "[tool] lsm_restart_self",
      // 申请目录授权（464：只发申请卡，用户同意了才登记）
      "[tool] request_folder_grant",
      // 浏览侧边栏里的网页工具（工具列表固定，只在侧边栏发的那一轮能用）
      "[tool] browse_read_page",
      "[tool] browse_fill",
      "[tool] find_files",
      "[tool] view_files",
      "[tool] browse_attach_files",
      "[tool] browse_open",
      // 看网页上能点的东西、按编号点
      "[tool] browse_snapshot",
      "[tool] browse_click",
      "[tool] browse_element_content",
      "[tool] browse_element_download",
      // 联网搜索、读网页
      "[tool] web_search",
      "[tool] web_fetch",
      // 每个会话都有的口语总结（用户发语音时用）
      "[tool] spoken_summary",
      // 每个会话都有的发语音（用户打字时让他听见）
      "[tool] send_voice",
      // 每个会话都有的往主线发语音（定时、事件触发的任务运行时才用得了）
      "[tool] push_voice",
    ]);
    expect(seen).toContain("[toolResult] create_reminder: 已建好提醒 r-1「交报告」：10 月 8 日（周四）09:00");
  });

  it("凌晨说\"明早 9 点\"：秘书按当前日期写具体的日期时间，提醒落在今天早上，不会跑到后天", async () => {
    const clock = new ManualClock(at(10, 8, 0, 30));
    const { url } = await startTestDaemon({ secretary: [createCall({ text: "交报告", at: "2026-10-08 09:00" }), { kind: "echo_context" }], clock });
    const frontend = await TestFrontend.connect(url);
    await frontend.subscribe(ALL);
    await tell(frontend, "明早 9 点提醒我交报告");
    expect(remindersOf(frontend)[0]?.reminder).toMatchObject({ schedule: { kind: "once", at: nowIso(at(10, 8, 9)) }, nextAt: nowIso(at(10, 8, 9)) });
    const seen = (frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).at(-1)!.payload as MessageEventPayload).message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    expect(seen).toContain("[toolResult] create_reminder: 已建好提醒 r-1「交报告」：10 月 8 日（周四）09:00（现在是 10 月 8 日（周四）00:30）");
  });

  it("时间不对（已经过去了）：工具结果说明原因，秘书改了再试；不产生提醒和卡片", async () => {
    const { frontend, daemon } = await setup([createCall({ text: "开会", date: "2026-10-01", time: "09:00" }), { kind: "echo_context" }]);
    await tell(frontend, "10 月 1 号 9 点提醒我开会");
    const reply = (frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).at(-1)!.payload as MessageEventPayload).message;
    expect(reply.parts.map((p) => (p.type === "text" ? p.text : "")).join("")).toMatch(/\[toolResult\] create_reminder: 这个时间已经过去了/);
    expect(reminderService(daemon).pending()).toEqual([]);
    expect(cardsOf(frontend)).toEqual([]);
  });
});

describe("到点", () => {
  it("一次性提醒：拨到点 → 前端收到通知，待我处理里一条置顶的提醒事项，提醒卡变成已触发；期间不拉起任何 agent", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "交报告", inDays: 1, time: "09:00" }), say("好，明早 9 点提醒你交报告。")]);
    await tell(frontend, "明早 9 点提醒我交报告");
    const card = lastCard(frontend);
    const spawned = countAgentSpawns(daemon);
    const secretaryPid = daemon.secretary.pid;

    clock.advanceTo(at(10, 8, 8, 59));
    expect(reminderService(daemon).get("r-1")?.status).toBe("pending");
    clock.advanceTo(at(10, 8, 9, 0));

    const item = ((await frontend.next(INBOX, EVENT_TYPES.inboxItem)).payload as InboxItemEventPayload).item;
    expect(item).toMatchObject({
      kind: "notice",
      notice: "reminder_due",
      title: "提醒：交报告",
      body: "10 月 8 日（周四）09:00 的提醒。",
      source: "简单提醒",
      urgency: "non_blocking",
      pinned: true,
      actions: ["知道了"],
      cardId: card.id,
      read: false,
      createdAt: nowIso(at(10, 8, 9)),
    });
    const notify = (await frontend.next(INBOX, EVENT_TYPES.notify)).payload as NotifyEventPayload;
    expect(notify).toMatchObject({ title: "提醒：交报告", itemId: item.id });

    expect(lastCard(frontend)).toMatchObject({ id: card.id, version: 2, status: "expired", payload: { status: "fired", lastFiredAt: nowIso(at(10, 8, 9)) }, text: "简单提醒：交报告 · 10 月 8 日（周四）09:00 · 已触发" });
    expect(remindersOf(frontend).at(-1)).toMatchObject({ change: "fired", by: "system", reminder: { status: "fired", lastFiredAt: nowIso(at(10, 8, 9)) } });
    expect(remindersOf(frontend).at(-1)!.reminder.nextAt).toBeUndefined();
    expect(spawned()).toBe(0);
    expect(daemon.secretary.pid).toBe(secretaryPid);

    // 再往后拨：一次性的不会再响
    clock.advanceTo(at(10, 9, 9, 0));
    expect(frontend.events({ channel: INBOX, type: EVENT_TYPES.inboxItem })).toHaveLength(1);
    saveOrCheckRecording("reminder-due", frontend.recording);
  });

  it("每天：到点响一次，提醒仍待触发，第二天同一时刻再响", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "吃药", time: "08:00", repeat: { kind: "daily" } }), say("好。")]);
    await tell(frontend, "每天早上 8 点提醒我吃药");
    expect(reminderService(daemon).get("r-1")?.nextAt).toBe(nowIso(at(10, 8, 8)));
    await expectFiresAt(frontend, clock, [at(10, 8, 8), at(10, 9, 8)]);
    expect(reminderService(daemon).get("r-1")).toMatchObject({ status: "pending", nextAt: nowIso(at(10, 10, 8)), lastFiredAt: nowIso(at(10, 9, 8)) });
    expect(lastCard(frontend)).toMatchObject({ status: "pending", payload: { nextAt: nowIso(at(10, 10, 8)) } });
  });

  it("每周几：周一、五 19:00 → 先在周五响，再在下周一响", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "跑步", time: "19:00", repeat: { kind: "weekly", weekdays: [1, 5] } }), say("好。")]);
    await tell(frontend, "每周一和周五晚上 7 点提醒我跑步");
    await expectFiresAt(frontend, clock, [at(10, 9, 19), at(10, 12, 19)]);
    expect(reminderService(daemon).get("r-1")).toMatchObject({ status: "pending", nextAt: nowIso(at(10, 16, 19)) });
  });

  it("每月几号：每月 8 号 09:00 → 10 月 8 日响，再在 11 月 8 日响", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "交房租", time: "09:00", repeat: { kind: "monthly", days: [8] } }), say("好。")]);
    await tell(frontend, "每月 8 号早上 9 点提醒我交房租");
    await expectFiresAt(frontend, clock, [at(10, 8, 9), at(11, 8, 9)]);
    expect(reminderService(daemon).get("r-1")).toMatchObject({ status: "pending", nextAt: nowIso(at(12, 8, 9)) });
  });

  it("每年某月某日：每年 10 月 8 日 09:00 → 今年 10 月 8 日响，下一次是明年同一天；到了明年那天照响", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "给妈妈打电话祝寿", time: "09:00", repeat: { kind: "yearly", month: 10, day: 8 } }), { kind: "echo_context" }]);
    await tell(frontend, "每年 10 月 8 号早上 9 点提醒我给妈妈打电话祝寿");
    // 秘书看到的结果写明规则和下一次（不在今年的带年份）；提醒卡上是每年的时间表
    const seen = (frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).at(-1)!.payload as MessageEventPayload).message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    expect(seen).toContain("[toolResult] create_reminder: 已建好提醒 r-1「给妈妈打电话祝寿」：每年 10 月 8 日 09:00，下一次是 10 月 8 日（周四）09:00");
    expect(lastCard(frontend)).toMatchObject({
      type: "reminder",
      typeVersion: 5,
      payload: { schedule: { kind: "yearly", time: "09:00", month: 10, day: 8 }, nextAt: nowIso(at(10, 8, 9)) },
      text: "简单提醒：给妈妈打电话祝寿 · 每年 10 月 8 日 09:00（下一次 10 月 8 日（周四）09:00）",
    });

    await expectFiresAt(frontend, clock, [at(10, 8, 9)]);
    expect(reminderService(daemon).get("r-1")).toMatchObject({ status: "pending", lastFiredAt: nowIso(at(10, 8, 9)), nextAt: nowIso(new Date(2027, 9, 8, 9, 0)) });
    expect(lastCard(frontend).payload).toMatchObject({ status: "pending", nextAt: nowIso(new Date(2027, 9, 8, 9, 0)) });

    // 一年后的那一刻（中间别的作业照跑，不看）：照响，下一次再往后一年
    clock.jumpTo(new Date(2027, 9, 8, 9, 0));
    for (;;) {
      const { change, reminder } = (await frontend.next(BOARD, EVENT_TYPES.reminder)).payload as ReminderEventPayload;
      if (change === "fired" && reminder.lastFiredAt === nowIso(new Date(2027, 9, 8, 9, 0))) break;
    }
    expect(reminderService(daemon).get("r-1")).toMatchObject({ status: "pending", nextAt: nowIso(new Date(2028, 9, 8, 9, 0)) });
    const fired = remindersOf(frontend).filter((e) => e.change === "fired");
    expect(fired.map((e) => [e.reminder.lastFiredAt, e.lateMinutes])).toEqual([
      [nowIso(at(10, 8, 9)), undefined],
      [nowIso(new Date(2027, 9, 8, 9, 0)), undefined],
    ]);
  });

  it("每 N 天：隔一天 20:00、从 10 月 20 日起 → 连跑 10 次都落在对的那天（跨月）；卡上写规则和下一次；在卡上改起算日，下一次整体平移", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "吃降脂药", time: "20:00", repeat: { kind: "everyNDays", interval: 2, anchor: "2026-10-20" } }), { kind: "echo_context" }]);
    await tell(frontend, "从 10 月 20 号起，隔一天晚上 8 点提醒我吃降脂药");
    const seen = (frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).at(-1)!.payload as MessageEventPayload).message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    expect(seen).toContain("[toolResult] create_reminder: 已建好提醒 r-1「吃降脂药」：每 2 天 20:00，从 10 月 20 日起，下一次是 10 月 20 日（周二）20:00");
    expect(lastCard(frontend)).toMatchObject({
      type: "reminder",
      typeVersion: 5,
      payload: { schedule: { kind: "everyNDays", time: "20:00", interval: 2, anchor: "2026-10-20" }, nextAt: nowIso(at(10, 20, 20)) },
      text: "简单提醒：吃降脂药 · 每 2 天 20:00，从 10 月 20 日起（下一次 10 月 20 日（周二）20:00）",
    });

    await expectFiresAt(frontend, clock, [at(10, 20, 20), at(10, 22, 20), at(10, 24, 20), at(10, 26, 20), at(10, 28, 20), at(10, 30, 20), at(11, 1, 20), at(11, 3, 20), at(11, 5, 20), at(11, 7, 20)]);
    expect(reminderService(daemon).get("r-1")).toMatchObject({ status: "pending", lastFiredAt: nowIso(at(11, 7, 20)), nextAt: nowIso(at(11, 9, 20)) });
    expect(lastCard(frontend).payload).toMatchObject({ status: "pending", nextAt: nowIso(at(11, 9, 20)) });

    // 起算日往后挪一天：这一串整体晚一天，下一次是明天
    const card = lastCard(frontend);
    const shifted = { kind: "everyNDays" as const, time: "20:00", interval: 2, anchor: "2026-10-21" };
    expect(await frontend.cardAction({ cardId: card.id, action: "save", expectedVersion: card.version, input: { schedule: shifted } })).toMatchObject({ ok: true });
    expect(reminderService(daemon).get("r-1")).toMatchObject({ schedule: shifted, nextAt: nowIso(at(11, 8, 20)) });
    // 日子不存在的起算日拦下
    const bad = await frontend.cardAction({ cardId: card.id, action: "save", expectedVersion: card.version + 1, input: { schedule: { ...shifted, anchor: "2026-02-30" } } });
    expect(bad).toMatchObject({ ok: false, error: { code: "bad_params", message: expect.stringContaining("起算日") } });
  });

  it("重复提醒：新的一次到点时，上一次还没处理的置顶事项取消置顶并归档；同一个提醒最多一条置顶", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "吃药", time: "08:00", repeat: { kind: "daily" } }), say("好。")]);
    await tell(frontend, "每天早上 8 点提醒我吃药");
    await expectFiresAt(frontend, clock, [at(10, 8, 8)]);
    const first = daemon.inbox.list()[0]!;
    clock.advanceTo(at(10, 9, 8));
    await frontend.next(INBOX, EVENT_TYPES.notify);
    const items = daemon.inbox.list();
    expect(items.map((i) => [i.id === first.id ? "上一次" : "这一次", i.pinned, i.archived])).toEqual([
      ["上一次", false, true],
      ["这一次", true, false],
    ]);

    // 处理过的那条（点了"知道了"）到下一次只取消置顶，不再归档
    const second = items[1]!;
    await frontend.inboxAction({ itemIds: [second.id], action: "handle", choice: "知道了" });
    clock.advanceTo(at(10, 10, 8));
    await frontend.next(INBOX, EVENT_TYPES.notify);
    expect(daemon.inbox.get(second.id)).toMatchObject({ pinned: false, archived: false, handled: "知道了" });
    expect(daemon.inbox.list().filter((i) => i.pinned)).toHaveLength(1);
  });

  it("晚了才到点（电脑睡着了）：60 分钟以内照发并标明晚了多久；更晚的不弹提示，改放进待我处理", async () => {
    const { frontend, clock, daemon } = await setup([
      createCall({ text: "交报告", inDays: 1, time: "09:00" }),
      say("好。"),
      createCall({ text: "开会", inDays: 1, time: "14:00" }),
      say("好。"),
    ]);
    await tell(frontend, "明早 9 点提醒我交报告");
    await tell(frontend, "明天下午 2 点提醒我开会");

    clock.jumpTo(at(10, 8, 9, 30));
    const late = ((await frontend.next(INBOX, EVENT_TYPES.inboxItem)).payload as InboxItemEventPayload).item;
    expect(late).toMatchObject({ notice: "reminder_due", pinned: true, title: "提醒：交报告", body: "10 月 8 日（周四）09:00 的提醒，晚了 30 分钟（那时守护进程没在运行）。" });
    expect(((await frontend.next(INBOX, EVENT_TYPES.notify)).payload as NotifyEventPayload).itemId).toBe(late.id);
    expect(remindersOf(frontend).at(-1)).toMatchObject({ change: "fired", lateMinutes: 30, reminder: { id: "r-1", status: "fired", lastFiredAt: nowIso(at(10, 8, 9)) } });

    clock.jumpTo(at(10, 8, 17, 5));
    const missed = ((await frontend.next(INBOX, EVENT_TYPES.inboxItem)).payload as InboxItemEventPayload).item;
    expect(missed).toMatchObject({
      notice: "missed_reminder",
      pinned: false,
      title: "错过的提醒：开会",
      body: "10 月 8 日（周四）14:00 的提醒没有按时响（那时守护进程没在运行），晚了 3 小时 5 分钟，改放到这里。",
    });
    expect(remindersOf(frontend).at(-1)).toMatchObject({ change: "missed", lateMinutes: 185, reminder: { id: "r-2", status: "fired" } });
    // 错过的不弹提示：之后再推一条事件作界限，中间没有 notify
    await frontend.inboxAction({ itemIds: [missed.id], action: "read" });
    await frontend.next(INBOX, EVENT_TYPES.inboxItem);
    expect(frontend.events({ channel: INBOX, type: EVENT_TYPES.notify })).toHaveLength(1);
    expect(reminderService(daemon).pending()).toEqual([]);
  });

  it("守护进程重启时已经过了点：晚了 60 分钟以内照发，标明晚了多久", async () => {
    const first = await setup([createCall({ text: "交报告", inDays: 1, time: "09:00" }), say("好。")]);
    await tell(first.frontend, "明早 9 点提醒我交报告");
    await first.frontend.close();
    await first.daemon.stop();

    const second = await startTestDaemon({ secretary: [], clock: new ManualClock(at(10, 8, 9, 30)), reuse: { dataDir: first.dataDir, homeDir: first.homeDir } });
    const frontend = await TestFrontend.connect(second.url);
    await frontend.subscribe(ALL);
    const item = ((await frontend.next(INBOX, EVENT_TYPES.inboxItem)).payload as InboxItemEventPayload).item;
    expect(item).toMatchObject({ notice: "reminder_due", pinned: true, body: expect.stringContaining("晚了 30 分钟") });
    expect(reminderService(second.daemon).get("r-1")).toMatchObject({ status: "fired", lastFiredAt: nowIso(at(10, 8, 9)) });
  });

  it("守护进程重启时重复提醒已经错过了好几次：只按最近一次处理，改放进待我处理；下一次照常", async () => {
    const first = await setup([createCall({ text: "吃药", time: "08:00", repeat: { kind: "daily" } }), say("好。")]);
    await tell(first.frontend, "每天早上 8 点提醒我吃药");
    await first.frontend.close();
    await first.daemon.stop();

    // 停了三天多：10-08、10-09、10-10 的 08:00 都错过了，现在是 10-10 12:00
    // 10-10 是周六、过了 10:00：记忆插件开着会补放一张约访卡，这条只看提醒，停掉记忆插件
    const second = await startTestDaemon({ secretary: [], clock: new ManualClock(at(10, 10, 12)), memoryPlugin: false, reuse: { dataDir: first.dataDir, homeDir: first.homeDir } });
    const frontend = await TestFrontend.connect(second.url);
    await frontend.subscribe(ALL);
    const item = ((await frontend.next(INBOX, EVENT_TYPES.inboxItem)).payload as InboxItemEventPayload).item;
    expect(item).toMatchObject({ notice: "missed_reminder", pinned: false, body: expect.stringContaining("10 月 10 日（周六）08:00 的提醒没有按时响") });
    expect(reminderService(second.daemon).get("r-1")).toMatchObject({ status: "pending", lastFiredAt: nowIso(at(10, 10, 8)), nextAt: nowIso(at(10, 11, 8)) });
    expect(second.daemon.inbox.list()).toHaveLength(1);
  });

  it("守护进程正常重启后，还没到点的提醒照常触发", async () => {
    const first = await setup([createCall({ text: "交报告", inDays: 1, time: "09:00" }), say("好。")]);
    await tell(first.frontend, "明早 9 点提醒我交报告");
    await first.frontend.close();
    await first.daemon.stop();

    const clock = new ManualClock(at(10, 7, 23, 0));
    const second = await startTestDaemon({ secretary: [], clock, reuse: { dataDir: first.dataDir, homeDir: first.homeDir } });
    const frontend = await TestFrontend.connect(second.url);
    await frontend.subscribe(ALL);
    clock.advanceTo(at(10, 8, 9, 0));
    expect(((await frontend.next(INBOX, EVENT_TYPES.notify)).payload as NotifyEventPayload).title).toBe("提醒：交报告");
  });
});

describe("改和取消", () => {
  it("用户在提醒卡上改时间：提醒按新时间响，旧时间不响", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "交报告", inDays: 1, time: "09:00" }), say("好。")]);
    await tell(frontend, "明早 9 点提醒我交报告");
    const card = lastCard(frontend);

    const tooEarly = await frontend.cardAction({ cardId: card.id, action: "save", expectedVersion: 1, input: { schedule: { kind: "once", at: nowIso(at(10, 1, 9)) } } });
    expect(tooEarly).toMatchObject({ ok: false, error: { code: "bad_params", message: expect.stringContaining("已经过去了") } });

    const ack = await frontend.cardAction({ cardId: card.id, action: "save", expectedVersion: 1, input: { schedule: { kind: "once", at: nowIso(at(10, 8, 10)) } } });
    expect(ack).toMatchObject({ ok: true, result: { cardId: card.id, version: 2 } });
    // 提醒卡的第一版在秘书这一轮结束之前就推过了，这里等到的是动作之后的那一版
    await frontend.next(CARDS, EVENT_TYPES.card);
    expect(lastCard(frontend)).toMatchObject({ version: 2, status: "pending", payload: { schedule: { kind: "once", at: nowIso(at(10, 8, 10)) }, nextAt: nowIso(at(10, 8, 10)) } });
    expect(remindersOf(frontend).at(-1)).toMatchObject({ change: "updated", by: "user" });

    clock.advanceTo(at(10, 8, 9, 30));
    expect(reminderService(daemon).get("r-1")?.status).toBe("pending");
    clock.advanceTo(at(10, 8, 10, 0));
    expect(((await frontend.next(INBOX, EVENT_TYPES.notify)).payload as NotifyEventPayload).title).toBe("提醒：交报告");
  });

  it("用户在提醒卡上改成重复的（每天）", async () => {
    const { frontend, daemon } = await setup([createCall({ text: "喝水", inMinutes: 30 }), say("好。")]);
    await tell(frontend, "半小时后提醒我喝水");
    expect(reminderService(daemon).get("r-1")?.nextAt).toBe(nowIso(at(10, 7, 21, 30)));
    const card = lastCard(frontend);
    await frontend.cardAction({ cardId: card.id, action: "save", expectedVersion: 1, input: { schedule: { kind: "daily", time: "15:00" } } });
    expect(reminderService(daemon).get("r-1")).toMatchObject({ schedule: { kind: "daily", time: "15:00" }, nextAt: nowIso(at(10, 8, 15)) });
  });

  it("用户在提醒卡上取消：卡片已处理，提醒取消，到点不响", async () => {
    const { frontend, clock, daemon } = await setup([createCall({ text: "交报告", inDays: 1, time: "09:00" }), say("好。")]);
    await tell(frontend, "明早 9 点提醒我交报告");
    const card = lastCard(frontend);
    expect(await frontend.cardAction({ cardId: card.id, action: "cancel_reminder", expectedVersion: 1 })).toMatchObject({ ok: true });
    // 提醒卡的第一版在秘书这一轮结束之前就推过了，这里等到的是动作之后的那一版
    await frontend.next(CARDS, EVENT_TYPES.card);
    expect(lastCard(frontend)).toMatchObject({ status: "handled", outcome: { action: "cancel_reminder" }, payload: { status: "cancelled" }, text: expect.stringContaining("已取消") });
    expect(remindersOf(frontend).at(-1)).toMatchObject({ change: "cancelled", by: "user", reminder: { status: "cancelled" } });

    clock.advanceTo(at(10, 9, 0, 0));
    expect(reminderService(daemon).pending()).toEqual([]);
    expect(frontend.events({ channel: INBOX })).toEqual([]);
  });

  it("秘书按用户的话改时间、再取消：卡片跟着变，聊天里再出现这张卡", async () => {
    const { frontend, clock } = await setup([
      createCall({ text: "交报告", inDays: 1, time: "09:00" }),
      say("好，明早 9 点。"),
      { kind: "reply", toolCalls: [{ name: "update_reminder", arguments: { reminderId: "r-1", time: "10:00" } }] },
      say("改到 10 点了。"),
      { kind: "reply", toolCalls: [{ name: "cancel_reminder", arguments: { reminderId: "r-1" } }] },
      say("取消了。"),
    ]);
    await tell(frontend, "明早 9 点提醒我交报告");
    const card = lastCard(frontend);

    await tell(frontend, "改到 10 点吧");
    expect(lastCard(frontend)).toMatchObject({ id: card.id, version: 2, status: "pending", payload: { schedule: { kind: "once", at: nowIso(at(10, 8, 10)) } } });
    expect(remindersOf(frontend).at(-1)).toMatchObject({ change: "updated", by: "agent" });

    await tell(frontend, "算了，不用提醒了");
    expect(lastCard(frontend)).toMatchObject({ id: card.id, version: 3, status: "handled", outcome: { action: "cancel_reminder", note: `${ASSISTANT_NAME_MARK}按你的话取消了` } });
    expect(remindersOf(frontend).at(-1)).toMatchObject({ change: "cancelled", by: "agent" });

    const refs = frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).flatMap((f) => (f.payload as MessageEventPayload).message.parts.filter((p) => p.type === "card_ref"));
    expect(refs).toEqual([1, 2, 3].map(() => ({ type: "card_ref", cardId: card.id })));
    clock.advanceTo(at(10, 9, 0, 0));
    expect(frontend.events({ channel: INBOX })).toEqual([]);
  });

  it("秘书按用户的话\"改到周五\"：换到最近的周五，钟点不变；工具结果写明哪天、星期几、几点", async () => {
    const { frontend, daemon } = await setup([
      createCall({ text: "交报告", inDays: 1, time: "09:00" }),
      say("好。"),
      { kind: "reply", toolCalls: [{ name: "update_reminder", arguments: { reminderId: "r-1", weekday: 5 } }] },
      { kind: "echo_context" },
    ]);
    await tell(frontend, "明早 9 点提醒我交报告");
    await tell(frontend, "改到周五吧");
    expect(reminderService(daemon).get("r-1")).toMatchObject({ schedule: { kind: "once", at: nowIso(at(10, 9, 9)) }, nextAt: nowIso(at(10, 9, 9)) });
    const seen = (frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).at(-1)!.payload as MessageEventPayload).message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    expect(seen).toContain("[toolResult] update_reminder: 已改好提醒 r-1「交报告」：10 月 9 日（周五）09:00");
  });

  it("秘书给错了提醒编号：工具结果说明没有这条，并列出现在待触发的提醒", async () => {
    const { frontend } = await setup([
      createCall({ text: "交报告", inDays: 1, time: "09:00" }),
      say("好。"),
      { kind: "reply", toolCalls: [{ name: "cancel_reminder", arguments: { reminderId: "r-9" } }] },
      { kind: "echo_context" },
    ]);
    await tell(frontend, "明早 9 点提醒我交报告");
    await tell(frontend, "取消那个提醒");
    const seen = (frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).at(-1)!.payload as MessageEventPayload).message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    expect(seen).toContain("[toolResult] cancel_reminder: 没有编号为 r-9 的提醒。现在待触发的提醒：r-1「交报告」10 月 8 日（周四）09:00");
  });
});

/** 依次拨到每个时刻：每次都收到一条提醒通知，指向一条新的置顶提醒事项，时间对得上 */
async function expectFiresAt(frontend: TestFrontend, clock: ManualClock, times: Date[]): Promise<void> {
  for (const time of times) {
    clock.advanceTo(new Date(time.getTime() - 60_000));
    clock.advanceTo(time);
    const notify = (await frontend.next(INBOX, EVENT_TYPES.notify)).payload as NotifyEventPayload;
    const item = frontend
      .events({ channel: INBOX, type: EVENT_TYPES.inboxItem })
      .map((f) => (f.payload as InboxItemEventPayload).item)
      .findLast((i) => i.id === notify.itemId);
    expect(item).toMatchObject({ notice: "reminder_due", pinned: true, createdAt: nowIso(time) });
  }
  // 只数提醒的（拨过周六 10:00 时待办里还会多一张不卡事的约访卡）
  const ids = new Set(
    frontend
      .events({ channel: INBOX, type: EVENT_TYPES.inboxItem })
      .map((f) => (f.payload as InboxItemEventPayload).item)
      .filter((i) => i.kind === "notice" && i.notice === "reminder_due")
      .map((i) => i.id),
  );
  expect(ids.size).toBe(times.length);
}

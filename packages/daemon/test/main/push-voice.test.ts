// 主切面：定时、事件触发的任务运行时往主线发语音（push_voice，489）。真的守护进程，秘书、负责人接 faux 剧本，测试扮演前端；
// 合成服务一律是假的（helpers/tts.ts，空闲端口），参考音色、任务书都是编的中性例子（早安问候、念天气、念日报）：
// - 到点运行（假时钟拨到点）：任务自己的 agent 用 push_voice 念的一段，在主线里成了和 send_voice 一样的语音气泡（合成好、有音频，
//   用配置的参考音色），前面一行写明是哪个任务的第几次运行发来的；不叫醒秘书、不挂在主线的哪一轮上；工具结果写明发到哪、多长、
//   合成用了多久；这次运行做完时交给秘书的通知由运行时写明已经发过（不用再念、不用问），开着"跑完自动播报"的这一次当作已经播报过；
// - 合成失败（语音服务停了）、调用被拒（太长）：工具结果是错误、写明原因，主线里有说明；运行本身照样成功，通知里写明没发成和原因；
// - 每小时的条数（voice.push.maxPerHour）：超过的被拒、写明多久以后能再发；重启不清零，滚动一小时过了才能再发；
// - 来源校验：秘书、不在运行里（用户在任务详情里说话的一轮）、项目内部的运行调它都被拒，原因清楚，什么都不合成、不记；
// - 投到任务自己的会话（session）、转述（relay：秘书开场 + 任务自己的声音，relay.source 只认自己的任务编号），session 写别的被拒。
import path from "node:path";
import {
  type AgentVoiceRecord,
  CHANNELS,
  EVENT_TYPES,
  HTTP_PATHS,
  maintainerChannel,
  type MessageEventPayload,
  type MessagePart,
  type ReferenceVoice,
  type ResponseFrame,
  type ScheduledJobEventPayload,
  type TaskTrigger,
  type TurnEndEventPayload,
} from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import type { FauxStep } from "../../src/runtime/index.ts";
import { AUTO_ANNOUNCE_TAG, TASK_DONE_TAG } from "../../src/secretary/task-done.ts";
import { ManualClock } from "../helpers/clock.ts";
import { startTestDaemon, type StartTestDaemonOptions } from "../helpers/daemon.ts";
import { TestFrontend } from "../helpers/frontend.ts";
import { agentRolesApi, request, sha256Hex } from "../helpers/http.ts";
import { waitUntil } from "../helpers/process.ts";
import { seedProject } from "../helpers/projects.ts";
import { agentVoiceSettled, agentVoiceVersions, fakeSpeechSeconds, importReferenceVoice, makeWav, referenceVoicesApi, SAMPLE_VOICE, startFakeSpeechService } from "../helpers/tts.ts";

const { secretary: SECRETARY, board: BOARD, cards: CARDS, inbox: INBOX, projects: PROJECTS } = CHANNELS;
const TM1 = maintainerChannel("tm-1");
const PM1 = maintainerChannel("pm-1");
type ToolCallPart = Extract<MessagePart, { type: "tool_call" }>;

const say = (text: string): FauxStep => ({ kind: "reply", text });
const call = (name: string, args: Record<string, unknown>): FauxStep => ({ kind: "reply", toolCalls: [{ name, arguments: args as never }] });
const push = (text: string, extra: Record<string, unknown> = {}): FauxStep => call("push_voice", { text, ...extra });

/** 本地时间 2026 年 10 月 d 日 hh:mm（10-08 是周四） */
const at = (d: number, hh: number, mm = 0) => new Date(2026, 9, d, hh, mm);
/** 每天 08:30 */
const DAILY_830 = { kind: "schedule" as const, schedule: { kind: "daily" as const, time: "08:30" } } satisfies TaskTrigger;
/** 发起对话框里写的（第一行是标题）：每次到点用 push_voice 念一句早安问候 */
const MORNING_TASK = "每天早上的早安问候\n每天 08:30 用 push_voice 念一句早安问候给我听";
/** 念的一句（念得出来、念得完） */
const MORNING = "早上好，今天是周四，记得带伞。";
/** 念天气的一句 */
const WEATHER = "今天多云转小雨，最高二十二度。";
/** 太长的口语稿（念出来超过 60 秒） */
const TOO_LONG = "今天的日报一共有很多条，".repeat(40);

const messagesOf = (frontend: TestFrontend, channel: string) => frontend.events({ channel, type: EVENT_TYPES.message }).map((f) => f.payload as MessageEventPayload);
const textOf = (p: MessageEventPayload) => p.message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
/** 会话里给人看的系统说明（不是交给 agent 的输入） */
const notes = (frontend: TestFrontend, channel: string = SECRETARY) => messagesOf(frontend, channel).filter((m) => m.message.speaker === "system" && m.agentInput !== true).map(textOf);
/** 会话里交给 agent 的输入（用户的话、运行时的通知） */
const inputs = (frontend: TestFrontend, channel: string = SECRETARY) => messagesOf(frontend, channel).filter((m) => m.agentInput === true);
const ttsMessages = (frontend: TestFrontend, channel: string = SECRETARY) => messagesOf(frontend, channel).filter((m) => m.message.parts.some((p) => p.type === "tts_audio"));
/** 某个会话里某个工具结束了的调用（同一次取最后的样子），按先后 */
const toolCalls = (frontend: TestFrontend, channel: string, tool = "push_voice"): ToolCallPart[] => {
  const calls = new Map<string, ToolCallPart>();
  for (const m of messagesOf(frontend, channel)) for (const p of m.message.parts) if (p.type === "tool_call" && p.tool === tool) calls.set(p.callId, p);
  return [...calls.values()];
};
const callsDone = (frontend: TestFrontend, channel: string, n: number, tool = "push_voice") =>
  waitUntil(() => toolCalls(frontend, channel, tool).length >= n, { timeoutMs: 60_000, describe: () => `等 ${channel} 里第 ${n} 次 ${tool}（现在：${JSON.stringify(toolCalls(frontend, channel, tool))}）` });
const jobsOf = (frontend: TestFrontend) => frontend.events({ channel: BOARD, type: EVENT_TYPES.scheduledJob }).map((f) => f.payload as ScheduledJobEventPayload);
const registered = (frontend: TestFrontend) => waitUntil(() => jobsOf(frontend).some((e) => e.change === "registered"), { timeoutMs: 30_000, describe: () => "等登记" });
const runFinished = (frontend: TestFrontend, runId: string) =>
  waitUntil(() => jobsOf(frontend).some((e) => e.change === "run_finished" && e.run?.runId === runId), { timeoutMs: 60_000, describe: () => `等 ${runId} 结束（现在：${JSON.stringify(jobsOf(frontend).map((e) => [e.change, e.run?.runId, e.run?.state]))}）` });
const finishedRun = (frontend: TestFrontend, runId: string) => jobsOf(frontend).find((e) => e.change === "run_finished" && e.run?.runId === runId)!.run!;
/** 秘书会话里任务做完的通知 */
const doneNotices = (frontend: TestFrontend) => inputs(frontend).filter((m) => m.message.speaker === "system" && textOf(m).startsWith(TASK_DONE_TAG));
const noticesArrived = (frontend: TestFrontend, n: number) =>
  waitUntil(() => doneNotices(frontend).length >= n, { timeoutMs: 30_000, describe: () => `等第 ${n} 条任务做完的通知（现在：${JSON.stringify(doneNotices(frontend).map(textOf))}）` });
const turnsOf = (frontend: TestFrontend, channel: string = SECRETARY) => frontend.events({ channel, type: EVENT_TYPES.turnEnd }).map((f) => (f.payload as TurnEndEventPayload).outcome);
const turnsDone = (frontend: TestFrontend, n: number, channel: string = SECRETARY) =>
  waitUntil(() => turnsOf(frontend, channel).length >= n, { timeoutMs: 30_000, describe: () => `等 ${channel} 处理完 ${n} 条（现在：${JSON.stringify(turnsOf(frontend, channel))}）` });
const ok = (r: ResponseFrame) => {
  if (!r.ok) throw new Error(`请求失败：${r.error.code} ${r.error.message}`);
  return r.result;
};
/** 前端收到的往主线发的语音（带 pushed 的）各个版本 */
const pushedVersions = (frontend: TestFrontend): AgentVoiceRecord[] => agentVoiceVersions(frontend).filter((v) => v.pushed !== undefined);

async function setup(options: StartTestDaemonOptions, channels: string[] = [BOARD, SECRETARY, CARDS, INBOX, TM1]) {
  const td = await startTestDaemon({ taskDoneSettleMs: 50, ...options });
  const frontend = await TestFrontend.connect(td.url);
  await frontend.subscribe(Object.fromEntries(channels.map((c) => [c, 0])));
  return { ...td, frontend };
}

/** 每天 23:00（拨时钟时不会碰上到点） */
const DAILY_23 = { kind: "schedule" as const, schedule: { kind: "daily" as const, time: "23:00" } } satisfies TaskTrigger;

/** 一个定时任务 t-1（默认每天 08:30；任务自己的 agent tm-1 执行），登记好 */
async function morningTask(frontend: TestFrontend, extra: { voiceAnnounce?: boolean } = {}, trigger: TaskTrigger = DAILY_830) {
  ok(await frontend.startTask(MORNING_TASK, "k-morning", [], "plain", trigger, extra));
  await registered(frontend);
}

describe("到点往主线发语音", () => {
  it("定时任务到点运行（假时钟拨到点）：push_voice 念的一段在主线里成了语音气泡（合成好、有音频、用配置的参考音色），前面一行写明哪个任务发的；不叫醒秘书、不挂在哪一轮上；工具结果写明发到哪、多长、合成用了多久；运行算成功，任务做完的通知写明已经发过（开着跑完自动播报的这一次当作播报过）", async () => {
    const tts = await startFakeSpeechService();
    const clock = new ManualClock(at(8, 8, 0));
    const logs: string[] = [];
    const { url, daemon, frontend } = await setup({
      clock,
      speechUrl: tts.url,
      secretary: [say("早安问候已经发给你了。")],
      maintainer: (id) => (id === "tm-1" ? [push(MORNING), say("早安问候发出去了。")] : []),
      log: (line) => logs.push(line),
    });
    const reference = await importReferenceVoice(url);
    await morningTask(frontend, { voiceAnnounce: true });

    clock.advanceTo(at(8, 8, 30));
    const done = await agentVoiceSettled(frontend, "done", 1, 60_000);
    // 语音落在主线：和 send_voice 发的一个样子（tool 模式），带着谁推的、哪次运行；一建出就不挂在哪一轮上
    const wav = makeWav(fakeSpeechSeconds(MORNING));
    expect(done).toMatchObject({
      conversation: SECRETARY,
      scope: {},
      mode: "tool",
      coversReply: false,
      pushed: { agentId: "tm-1", jobId: "j-1", runId: "j-1-r1", taskId: "t-1" },
      text: MORNING,
      referenceVoice: { id: reference.id, name: SAMPLE_VOICE.name },
      status: "done",
      mediaId: sha256Hex(wav),
      mime: "audio/wav",
      durationMs: Math.round(fakeSpeechSeconds(MORNING) * 1000),
    });
    expect(done).not.toHaveProperty("turnSeq");
    expect(pushedVersions(frontend).map((v) => `${v.status}:${v.coversReply}`)).toEqual(["synthesizing:false", "done:false"]);
    // 用配置的参考音色合成：参考录音和逐字稿同时给
    expect(tts.requests.map((r) => r.input)).toEqual([MORNING]);
    expect(tts.requests[0]).toMatchObject({ referenceText: SAMPLE_VOICE.referenceText });
    expect(tts.requests[0]!.voiceRef).toBe(path.join(daemon.layout.voices, reference.id, "reference.wav"));
    // 主线里：先一行谁发来的（给人看的说明，不是交给秘书的输入），再是 agent 一侧的语音气泡；能播放
    const main = messagesOf(frontend, SECRETARY);
    const noteAt = main.findIndex((m) => m.message.speaker === "system" && textOf(m) === "t-1「每天早上的早安问候」第 1 次运行发来一条语音");
    const bubbleAt = main.findIndex((m) => m.message.id === done.messageId);
    expect(noteAt).toBeGreaterThanOrEqual(0);
    expect(bubbleAt).toBeGreaterThan(noteAt);
    expect(main[noteAt]!.agentInput).toBeUndefined();
    expect(main[bubbleAt]!.message.speaker).toBe("agent");
    expect(main[bubbleAt]!.agentInput).toBeUndefined();
    expect(main[bubbleAt]!.message.parts).toEqual([{ type: "tts_audio", voiceId: done.id, mediaId: done.mediaId, mime: "audio/wav", durationMs: done.durationMs, waveform: done.waveform }]);
    const audio = await request(url, HTTP_PATHS.media(done.mediaId!));
    expect(audio.status).toBe(200);
    expect(audio.body).toEqual(wav);
    // 不叫醒秘书：语音到了的时候秘书一轮都还没开始（之后只有任务做完的通知那一轮）
    const voiceSeq = frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).find((f) => (f.payload as MessageEventPayload).message.id === done.messageId)!.seq;
    expect(frontend.events({ channel: SECRETARY, type: EVENT_TYPES.turnStart }).filter((f) => f.seq < voiceSeq)).toEqual([]);

    // 工具结果（照需求文档：ok、发到哪、多长、合成用了多久）
    await callsDone(frontend, TM1, 1);
    const [result] = toolCalls(frontend, TM1);
    expect(result).toMatchObject({ outcome: "done", categoryTitles: [] });
    expect(result!.resultSummary).toMatch(/^ok：已经把这段话合成语音发到用户的主线了（语音约 [\d.]+ 秒，合成用了 [\d.]+ 秒）/);
    expect(daemon.inbox.list().filter((i) => i.kind !== "notice")).toEqual([]);
    // 日志只写字数、参考音色、参考录音的文件名、哪次运行：不写正文
    const logged = logs.find((l) => l.includes("往主线发语音（agent 语音"))!;
    expect(logged).toContain(`任务 t-1 的 j-1-r1 往主线发语音（agent 语音 ${done.id}）：${[...MORNING].length} 字，参考音色 ${reference.id}（reference.wav）`);
    expect(logs.filter((l) => l.includes(MORNING))).toEqual([]);

    // 运行算成功；任务做完的通知由运行时写明已经发过：开着跑完自动播报的这一次当作播报过（不带自动播报的标记、不问要不要念）
    await runFinished(frontend, "j-1-r1");
    expect(finishedRun(frontend, "j-1-r1").state).toBe("done");
    // 任务做完的通知安静一会儿才交（按守护进程的时钟）
    clock.advance(1000);
    await noticesArrived(frontend, 1);
    const notice = textOf(doneNotices(frontend)[0]!);
    expect(notice.startsWith(`${TASK_DONE_TAG}后台有一件事做完了`)).toBe(true);
    expect(notice).not.toContain(AUTO_ANNOUNCE_TAG);
    expect(notice).not.toContain("这件开了跑完自动播报");
    expect(notice).toContain("这次运行已经用 push_voice 往主线发了 1 条语音（用户在主线里点开就能听）：不用再念，也不用问要不要念。");
    expect(notice).toContain("语音已经发在主线里了，不要再念，也不用问要不要念。");
    expect(notice).not.toContain("要我念给你听吗");
    // 秘书只为这条通知起了一轮（语音本身不排进它的输入队列）
    await turnsDone(frontend, 1);
    expect(inputs(frontend).map((m) => m.message.id)).toEqual([doneNotices(frontend)[0]!.message.id]);
    expect(pushedVersions(frontend)).toHaveLength(2);
  }, 120_000);

  it("合成失败（语音服务停了）、调用被拒（太长）：工具结果是错误、写明原因，主线里有说明；运行本身算成功，任务做完的通知写明没发成和原因", async () => {
    const tts = await startFakeSpeechService();
    const { url, frontend } = await setup({
      speechUrl: tts.url,
      secretary: [say("早安问候这次没念成。")],
      maintainer: (id) => (id === "tm-1" ? [push(TOO_LONG), push(MORNING), say("早安问候没发成：语音服务没开。")] : []),
    });
    await importReferenceVoice(url);
    await morningTask(frontend);
    await tts.down();
    ok(await frontend.runJobNow({ jobId: "j-1" }, "k-now"));

    await callsDone(frontend, TM1, 2);
    const [tooLong, failed] = toolCalls(frontend, TM1);
    expect(tooLong).toMatchObject({ outcome: "error" });
    expect(tooLong!.resultSummary).toMatch(/^太长了，没有发：念出来约 \d+ 秒，缩到 60 秒以内/);
    expect(failed).toMatchObject({ outcome: "error" });
    expect(failed!.resultSummary).toMatch(/^语音没发出去：语音合成服务没开（http:\/\/127\.0\.0\.1:\d+）。这不算这次运行失败/);
    // 太长的没送去合成：记成 skipped（原因在上面），聊天里不出现；没合成出来的那条在主线里有说明
    const versions = pushedVersions(frontend);
    expect(versions.filter((v) => v.status === "skipped")).toMatchObject([{ conversation: TM1, error: expect.stringMatching(/^口语稿太长（念出来约 \d+ 秒，上限 60 秒）$/) }]);
    expect(versions.find((v) => v.status === "failed")).toMatchObject({ conversation: SECRETARY, text: MORNING });
    expect(notes(frontend)).toEqual(["t-1「每天早上的早安问候」第 1 次运行发来一条语音", expect.stringMatching(/^这条语音没发出去（语音合成服务没开（http:\/\/127\.0\.0\.1:\d+））。$/)]);
    expect(ttsMessages(frontend)).toEqual([]);
    expect(tts.requests).toEqual([]);

    // 运行照样成功；通知里写明没发成和原因（两次的原因都在），照常问要不要念
    await runFinished(frontend, "j-1-r1");
    expect(finishedRun(frontend, "j-1-r1").state).toBe("done");
    await noticesArrived(frontend, 1);
    const notice = textOf(doneNotices(frontend)[0]!);
    expect(notice).toMatch(/这次运行想用 push_voice 发语音，没发成：口语稿太长（念出来约 \d+ 秒，上限 60 秒）；语音合成服务没开（http:\/\/127\.0\.0\.1:\d+）。/);
    expect(notice).toContain("要我念给你听吗");
    expect(notice).not.toContain("往主线发了");
  }, 120_000);
});

describe("守护进程在合成途中停了", () => {
  it("重启后照样合成好、发到主线（合成那边重做，不算中断不确定）；主线里那一行说明不重复", async () => {
    const tts = await startFakeSpeechService();
    tts.behave("hold");
    const first = await setup({ speechUrl: tts.url, secretary: [say("好")], maintainer: (id) => (id === "tm-1" ? [push(MORNING), say("早安问候发出去了。")] : []) });
    await importReferenceVoice(first.url);
    await morningTask(first.frontend);
    ok(await first.frontend.runJobNow({ jobId: "j-1" }, "k-now"));
    await waitUntil(() => tts.held === 1, { timeoutMs: 30_000 });
    expect(pushedVersions(first.frontend).map((v) => v.status)).toEqual(["synthesizing"]);
    await first.frontend.close();
    await first.daemon.stop();

    tts.behave("ok");
    const second = await setup({ speechUrl: tts.url, reuse: { dataDir: first.dataDir, homeDir: first.homeDir }, secretary: [say("好")] });
    const done = await agentVoiceSettled(second.frontend, "done", 1, 30_000);
    expect(done).toMatchObject({ conversation: SECRETARY, text: MORNING, pushed: { runId: "j-1-r1" }, coversReply: false });
    expect(ttsMessages(second.frontend)).toHaveLength(1);
    expect(notes(second.frontend).filter((n) => n.endsWith("发来一条语音"))).toEqual(["t-1「每天早上的早安问候」第 1 次运行发来一条语音"]);
    // 不当成"中断不确定"：待我处理里没有那种事项
    expect(second.daemon.inbox.list().filter((i) => i.kind === "notice" && i.notice === "interrupted")).toEqual([]);
  }, 120_000);
});

describe("每小时的条数", () => {
  it("超过 voice.push.maxPerHour 的调用被拒、写明多久以后能再发；重启不清零，滚动一小时过了才能再发", async () => {
    const tts = await startFakeSpeechService();
    const clock = new ManualClock(at(8, 8, 0));
    // 每次运行的剧本（任务自己的 agent 每次运行重新拉起），重启后接着用
    const runs: FauxStep[][] = [
      [push(MORNING), push(WEATHER), push("今天的日报有三条。"), say("念了两条，第三条超了上限。")],
      [push(MORNING), say("这次没念成。")],
      [push(WEATHER), say("念了天气。")],
    ];
    const maintainer = (id: string) => (id === "tm-1" ? (runs.shift() ?? [say("好")]) : []);
    const config = { voice: { push: { maxPerHour: 2 } } };
    const first = await setup({ clock, config, speechUrl: tts.url, secretary: [say("好"), say("好"), say("好")], maintainer });
    await importReferenceVoice(first.url);
    await morningTask(first.frontend, {}, DAILY_23);

    ok(await first.frontend.runJobNow({ jobId: "j-1" }, "k-now-1"));
    await callsDone(first.frontend, TM1, 3);
    const [one, two, three] = toolCalls(first.frontend, TM1);
    expect([one!.outcome, two!.outcome]).toEqual(["done", "done"]);
    expect(three).toMatchObject({ outcome: "error", resultSummary: "所有任务加起来每小时最多发 2 条语音，这一小时已经发满了，没有发：大约 60 分钟后才能再发。这次要说的照常写进结果。" });
    expect(tts.requests.map((r) => r.input)).toEqual([MORNING, WEATHER]);
    await runFinished(first.frontend, "j-1-r1");
    await first.frontend.close();
    await first.daemon.stop();

    // 重启：从语音对象（事件日志派生的）里数，不清零；过了 30 分钟还是满的
    clock.advanceTo(at(8, 8, 30));
    const second = await setup({ clock, config, speechUrl: tts.url, reuse: { dataDir: first.dataDir, homeDir: first.homeDir }, secretary: [say("好"), say("好")], maintainer });
    ok(await second.frontend.runJobNow({ jobId: "j-1" }, "k-now-2"));
    await callsDone(second.frontend, TM1, 4);
    expect(toolCalls(second.frontend, TM1)[3]).toMatchObject({ outcome: "error", resultSummary: expect.stringContaining("大约 30 分钟后才能再发") });
    await runFinished(second.frontend, "j-1-r2");

    // 头一条出了滚动的一小时：又能发
    clock.advanceTo(at(8, 9, 1));
    ok(await second.frontend.runJobNow({ jobId: "j-1" }, "k-now-3"));
    await callsDone(second.frontend, TM1, 5);
    expect(toolCalls(second.frontend, TM1)[4]).toMatchObject({ outcome: "done" });
    expect(tts.requests.map((r) => r.input)).toEqual([MORNING, WEATHER, WEATHER]);
  }, 180_000);
});

describe("谁能用", () => {
  it("秘书、不在运行里（用户在任务详情里说话的一轮）调 push_voice 都被拒、原因清楚：什么都不合成、不记；运行里调 send_voice 被拒时告诉它要用 push_voice", async () => {
    const tts = await startFakeSpeechService();
    const { url, frontend } = await setup({
      speechUrl: tts.url,
      secretary: [push(MORNING), say("这个工具我用不了。")],
      maintainer: (id, spawn) => (id !== "tm-1" ? [] : spawn === 1 ? [push(MORNING), say("运行里才能用。")] : [call("send_voice", { text: MORNING }), say("早安问候没念成。")]),
    });
    await importReferenceVoice(url);
    await morningTask(frontend);
    // 秘书：用户打字让它念
    await frontend.sendText("用 push_voice 念一句早安问候");
    await callsDone(frontend, SECRETARY, 1);
    expect(toolCalls(frontend, SECRETARY)[0]).toMatchObject({
      outcome: "error",
      resultSummary: "push_voice 只给定时、事件触发的任务运行时用，你是秘书，没有发：和用户说话时要发语音用 send_voice（用户直接和你说话的那一轮、开了跑完自动播报的通知那一轮能用）。",
    });
    // 不在运行里：用户在任务详情里对它说话
    await frontend.sendText("现在就念一句早安问候", { conversation: TM1 });
    await callsDone(frontend, TM1, 1);
    expect(toolCalls(frontend, TM1)[0]).toMatchObject({
      outcome: "error",
      resultSummary: "你现在不在定时、事件触发的任务的一次运行里（这一轮是用户在和你说话，或者别的通知），push_voice 用不了，没有发：用户直接和你说话时用 send_voice。",
    });
    await turnsDone(frontend, 1, TM1);
    // 运行里调 send_voice：被拒，原因里写明这种运行要用 push_voice
    ok(await frontend.runJobNow({ jobId: "j-1" }, "k-now"));
    await callsDone(frontend, TM1, 1, "send_voice");
    expect(toolCalls(frontend, TM1, "send_voice")[0]).toMatchObject({
      outcome: "error",
      resultSummary: "这是定时或事件触发的任务的一次运行，用户没有在和你说话，send_voice 发不了：任务要你用语音告诉用户的（比如念一段话），改用 push_voice，它把语音发到用户的主线。",
    });
    await runFinished(frontend, "j-1-r1");
    expect(agentVoiceVersions(frontend)).toEqual([]);
    expect(tts.requests).toEqual([]);
  }, 120_000);

  it("项目内部的定时任务的运行（项目的负责人在运行工单里）调 push_voice 被拒，原因清楚：什么都不合成、不记", async () => {
    const tts = await startFakeSpeechService();
    const clock = new ManualClock(at(8, 8, 0));
    const { url, daemon, frontend } = await setup(
      {
        clock,
        speechUrl: tts.url,
        secretary: [say("好")],
        maintainer: (id) => (id === "pm-1" ? [push(MORNING), say("项目里发不了语音。")] : []),
      },
      [BOARD, SECRETARY, CARDS, INBOX, PROJECTS, PM1],
    );
    await importReferenceVoice(url);
    seedProject(daemon, "资讯站", { state: "in_use", charterConfirmed: true, kind: "other", toolkit: { skills: [], mcp: [], bash: false, network: false } });
    ok(await frontend.startTask(MORNING_TASK, "k-project", ["资讯站"], "plain", DAILY_830));
    await registered(frontend);
    expect(jobsOf(frontend)[0]!.job).toMatchObject({ projectId: "p-1", maintainerId: "pm-1" });
    clock.advanceTo(at(8, 8, 30));
    await callsDone(frontend, PM1, 1);
    expect(toolCalls(frontend, PM1)[0]).toMatchObject({
      outcome: "error",
      resultSummary: "这是项目内部的运行（属于项目的定时、事件触发的任务），push_voice 只给不属于项目的任务用，没有发：要让用户知道的照常写进这次的结果。",
    });
    expect(agentVoiceVersions(frontend)).toEqual([]);
    expect(tts.requests).toEqual([]);
  }, 120_000);
});

/** 再导入一个音色（不选用） */
async function importVoice(url: string, name: string): Promise<ReferenceVoice> {
  const res = await referenceVoicesApi.import(url, { name, referenceText: SAMPLE_VOICE.referenceText, audio: makeWav(4) });
  if (res.status !== 201) throw new Error(`导入音色失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

describe("投到哪、用谁的声音", () => {
  it("任务自己的 agent 配了自己的声音：不带 relay 用它自己的声音；relay 是秘书开场 + 它自己的声音（只认自己的任务编号）；session 可以是任务自己的会话，写别的被拒", async () => {
    const tts = await startFakeSpeechService();
    const { url, frontend } = await setup({
      speechUrl: tts.url,
      secretary: [say("好")],
      maintainer: (id) =>
        id === "tm-1"
          ? [
              push(MORNING, { session: maintainerChannel("tm-2") }),
              push("天气我来说。", { relay: { source: "t-9", text: WEATHER } }),
              push("早安问候来了，小张来说。", { relay: { source: "t-1", text: MORNING } }),
              push(WEATHER, { session: TM1 }),
              say("念好了。"),
            ]
          : [],
    });
    const secretary = await importReferenceVoice(url, "秘书的声音");
    const owner = await importVoice(url, "小张的声音");
    const created = await agentRolesApi.create(url, { name: "小张", voiceId: owner.id });
    const role = created.body.roles.find((r) => r.name === "小张")!;
    await morningTask(frontend);
    expect((await agentRolesApi.assign(url, "tm-1", role.id)).status).toBe(200);
    ok(await frontend.runJobNow({ jobId: "j-1" }, "k-now"));

    await callsDone(frontend, TM1, 4);
    const [badSession, badSource, relayed, own] = toolCalls(frontend, TM1);
    expect(badSession).toMatchObject({ outcome: "error", resultSummary: "session 只能是 secretary（用户的主线，不写就是它）或者你自己的会话 maintainer:tm-1，没有发。" });
    expect(badSource).toMatchObject({ outcome: "error", resultSummary: "relay.source 只能写你这个任务的编号 t-1，没有发。" });
    expect(relayed).toMatchObject({ outcome: "done", resultSummary: expect.stringMatching(/^ok：已经合成一条语音发到用户的主线了（.+）：开场是秘书的声音，后面那段是你自己的声音。$/) });
    expect(own).toMatchObject({ outcome: "done", resultSummary: expect.stringMatching(/^ok：已经把这段话合成语音发到任务自己的会话了/) });

    const done = pushedVersions(frontend).filter((v) => v.status === "done");
    // 转述：开场秘书的声音，后面那段任务自己的声音，一条气泡在主线
    expect(done[0]).toMatchObject({
      conversation: SECRETARY,
      text: `早安问候来了，小张来说。\n${MORNING}`,
      referenceVoice: { id: secretary.id },
      parts: [
        { text: "早安问候来了，小张来说。", referenceVoice: { id: secretary.id }, speaker: { agentId: "secretary" } },
        { text: MORNING, referenceVoice: { id: owner.id }, speaker: { agentId: "tm-1", name: "小张" } },
      ],
    });
    // 投到任务自己的会话：用它自己的声音，带着这次运行的归属；主线里没有那一行说明
    expect(done[1]).toMatchObject({ conversation: TM1, text: WEATHER, referenceVoice: { id: owner.id }, scope: { taskId: "t-1", scheduledJobId: "j-1" } });
    expect(ttsMessages(frontend, TM1)).toHaveLength(1);
    expect(ttsMessages(frontend)).toHaveLength(1);
    expect(notes(frontend)).toEqual(["t-1「每天早上的早安问候」第 1 次运行发来一条语音"]);
    expect(tts.requests.map((r) => [r.input, path.basename(path.dirname(r.voiceRef))])).toEqual([
      ["早安问候来了，小张来说。", secretary.id],
      [MORNING, owner.id],
      [WEATHER, owner.id],
    ]);
    // 被拒的两次记在这次运行上（任务自己的会话频道上，skipped），聊天里不出现
    expect(pushedVersions(frontend).filter((v) => v.status === "skipped").map((v) => [v.conversation, v.error])).toEqual([
      [TM1, "session 写的不是用户的主线，也不是任务自己的会话"],
      [TM1, "relay.source 写的不是这个任务的编号"],
    ]);
    await runFinished(frontend, "j-1-r1");
    await noticesArrived(frontend, 1);
    expect(textOf(doneNotices(frontend)[0]!)).toContain("这次运行已经用 push_voice 往主线发了 1 条语音（用户在主线里点开就能听）：不用再念，也不用问要不要念。另外在任务自己的会话里发了 1 条语音。");
  }, 120_000);
});

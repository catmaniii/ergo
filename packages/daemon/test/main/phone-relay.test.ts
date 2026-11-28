// 主切面：远程接手（488）。真的守护进程，秘书接 faux 剧本调 ego_ask_user；中转进程是假的 ego-browser（本机 node 跑真的中转脚本，
// 收手势、交假画面，不碰真的 ego lite）；测试扮演两台设备上的网页：
// - 秘书调工具 → 通知（点了去那一页）和对话里的远程接手卡 → 网页 watch 收到画面 → 发点、拖、敲字，假 ego 按顺序收到、坐标按那一帧
//   截的那块换算 → 第二台设备打开，前一台收到"已在另一台设备上处理"、它发的手势被拒 → 「好了」秘书那次调用返回"处理好了"，卡写结局；
// - 日志、事件库里搜不到敲的字和画面；
// - 不是「好了」的四种（弄不了、超时、这一轮取消、用户在电脑上的 ego 里接手了）：工具交回下一步、中转进程自己退出、卡写结局；
// - 没有 ego-browser 的 agent（找不到 ego 时）没有这个工具。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ASSISTANT_NAME_MARK, type CardEventPayload, CHANNELS, EVENT_TYPES, type MessageEnvelope, type MessageEventPayload, METHODS, type NotifyEventPayload, type PhoneRelayEvent, type PhoneRelayInfo, type ResponseFrame, type StopReplyResult } from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import type { FauxStep } from "../../src/runtime/index.ts";
import { startTestDaemon } from "../helpers/daemon.ts";
import { stripTimeMarkers } from "../helpers/echo.ts";
import { controlFakeEgo, fakeEgoBrowserCommand, fakeEgoInputs, readFakeEgoLog } from "../helpers/fake-ego-browser.ts";
import { TestFrontend } from "../helpers/frontend.ts";
import { waitUntil } from "../helpers/process.ts";
import { makeTempDir } from "../helpers/temp-dir.ts";

/** 假的 ego-browser 路径（只用来让守护进程当作"找得到 ego-browser"：说明里写能用、配上 ego_ask_user） */
const FAKE_EGO = path.join(os.tmpdir(), "ergo-fake-ego", "ego-browser.exe");
const SECRETARY = CHANNELS.secretary;
const TYPED = "13579";

const call = (name: string, args: Record<string, unknown>): FauxStep => ({ kind: "reply", toolCalls: [{ name, arguments: args as never }] });
const ECHO: FauxStep = { kind: "echo_context" };
const messagesOf = (frontend: TestFrontend): MessageEnvelope[] => frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).map((f) => (f.payload as MessageEventPayload).message);
const textOf = (m: MessageEnvelope | undefined) => (m?.parts ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
const relayEvents = (frontend: TestFrontend): PhoneRelayEvent[] => frontend.events({ type: EVENT_TYPES.phoneRelay }).map((f) => f.payload as PhoneRelayEvent);
const framesOf = (frontend: TestFrontend) => relayEvents(frontend).filter((e): e is Extract<PhoneRelayEvent, { kind: "frame" }> => e.kind === "frame");
const ok = <T>(r: ResponseFrame): T => {
  if (!r.ok) throw new Error(`请求失败：${r.error.code} ${r.error.message}`);
  return r.result as T;
};
/** 这台电脑上的文件里有没有这段字（事件库连同预写日志、日志目录都查） */
function filesContain(dir: string, needle: string): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && fs.statSync(full).size < 64 * 1024 * 1024 && fs.readFileSync(full).includes(Buffer.from(needle, "utf8"))) hits.push(full);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return hits;
}

describe("远程接手（主切面）", () => {
  it("秘书调 ego_ask_user：通知和卡 → 网页看、点、敲字 → 第二台设备挤掉前一台 → 好了，秘书接着；日志、事件库里搜不到敲的字和画面", async () => {
    const dir = makeTempDir("ergo-relay-main-");
    const egoLog = path.join(dir, "fake-ego.jsonl");
    const lines: string[] = [];
    const td = await startTestDaemon({
      egoBrowser: FAKE_EGO,
      phoneRelayCommand: fakeEgoBrowserCommand(egoLog),
      secretary: [call("ego_ask_user", { space: 7, page: "p1", ask: "拖动滑块完成验证", element: "loc=css:#captcha" }), ECHO],
      log: (line) => void lines.push(line),
    });
    const phone = await TestFrontend.connect(td.url);
    await phone.subscribe({ [SECRETARY]: 0, [CHANNELS.cards]: 0, [CHANNELS.inbox]: 0, [CHANNELS.activity]: 0 });
    const sent = await phone.sendText("帮我在航司网站上值机");

    // 通知：点了去那一页；通知里不显示内容时只写"有个网页要你来一下"
    const notify = (await phone.next(CHANNELS.inbox, EVENT_TYPES.notify, 30_000)).payload as NotifyEventPayload;
    // 名字是占位（网页上换成用户给它起的名字）
    expect(notify).toMatchObject({ title: `${ASSISTANT_NAME_MARK} 在 shop.example.com 要你来一下`, body: "拖动滑块完成验证", hiddenBody: "有个网页要你来一下" });
    expect(notify.route).toMatch(/^#\/relay\/r-[0-9a-f]+$/);
    const relayId = decodeURIComponent(notify.route!.replace("#/relay/", ""));
    // 对话里一张远程接手卡（这一轮还没结束就放进来了）
    await waitUntil(() => phone.events({ channel: CHANNELS.cards, type: EVENT_TYPES.card }).some((f) => (f.payload as CardEventPayload).card.type === "phone_relay"), { timeoutMs: 10_000 });
    const card = phone.events({ channel: CHANNELS.cards, type: EVENT_TYPES.card }).map((f) => (f.payload as CardEventPayload).card).find((c) => c.type === "phone_relay")!;
    expect(card).toMatchObject({ status: "pending", payload: { relayId, site: "shop.example.com", ask: "拖动滑块完成验证", focus: true } });
    expect(messagesOf(phone).some((m) => m.parts.some((p) => p.type === "card_ref" && p.cardId === card.id))).toBe(true);

    // 手机打开那一页：收到画面（只推给它）
    const info = ok<PhoneRelayInfo>(await phone.request(METHODS.phoneRelayWatch, { relayId, view: "focus" }));
    expect(info).toMatchObject({ relayId, state: "open", focus: true, site: "shop.example.com" });
    await waitUntil(() => framesOf(phone).length > 0, { timeoutMs: 10_000, describe: () => "等手机收到画面" });

    // 电脑上的浏览器也打开了这一页：手机收到"已在另一台设备上处理"，它发的手势被拒
    const desk = await TestFrontend.connect(td.url);
    await desk.subscribe({ [CHANNELS.activity]: 0 });
    ok(await desk.request(METHODS.phoneRelayWatch, { relayId, view: "focus" }));
    await waitUntil(() => relayEvents(phone).some((e) => e.kind === "elsewhere"), { timeoutMs: 5000 });
    const refused = await phone.request(METHODS.phoneRelayInput, { relayId, frame: framesOf(phone)[0]!.seq, events: [{ kind: "text", text: "x", t: 1 }] });
    expect(refused.ok ? "" : `${refused.error.code}: ${refused.error.message}`).toBe("not_allowed: 已在另一台设备上处理");

    // 在电脑上点、拖、敲字：假 ego 按顺序收到，坐标按那一帧截的那块（#captcha 加边）换算
    await waitUntil(() => framesOf(desk).length > 0, { timeoutMs: 10_000, describe: () => "等电脑收到画面" });
    const frame = framesOf(desk)[0]!;
    ok(
      await desk.request(METHODS.phoneRelayInput, {
        relayId,
        frame: frame.seq,
        events: [
          { kind: "down", x: 0, y: 0.5, t: 500 },
          { kind: "move", x: 0.5, y: 0.5, t: 560 },
          { kind: "up", x: 0.5, y: 0.5, t: 620 },
          { kind: "text", text: TYPED, t: 700 },
          { kind: "key", key: "Enter", t: 760 },
        ],
      }),
    );
    await waitUntil(() => fakeEgoInputs(egoLog).length >= 7, { timeoutMs: 10_000, describe: () => `等手势到假 ego：${fakeEgoInputs(egoLog).length}` });
    expect(fakeEgoInputs(egoLog).map((e) => [e.method, e.params?.type, e.params?.x, e.params?.y, e.params?.text])).toEqual([
      ["Input.dispatchMouseEvent", "mouseMoved", 84, 225, undefined],
      ["Input.dispatchMouseEvent", "mousePressed", 84, 225, undefined],
      ["Input.dispatchMouseEvent", "mouseMoved", 250, 225, undefined],
      ["Input.dispatchMouseEvent", "mouseReleased", 250, 225, undefined],
      ["Input.insertText", undefined, undefined, undefined, TYPED],
      ["Input.dispatchKeyEvent", "keyDown", undefined, undefined, "\r"],
      ["Input.dispatchKeyEvent", "keyUp", undefined, undefined, undefined],
    ]);

    // 「好了，接着做」：秘书那次调用返回"处理好了"，接着这一轮；卡写结局
    ok(await desk.request(METHODS.phoneRelayFinish, { relayId, outcome: "done" }));
    await waitUntil(() => phone.events({ channel: SECRETARY, type: EVENT_TYPES.turnEnd }).some((f) => (f.payload as { inputMessageId: string }).inputMessageId === sent.messageId), { timeoutMs: 30_000, describe: () => "等秘书这一轮结束" });
    const echo = stripTimeMarkers(textOf(messagesOf(phone).filter((m) => m.speaker === "agent" && textOf(m).includes("[system]")).at(-1)));
    expect(echo).toContain("[tool] ego_ask_user");
    expect(echo).toContain("[toolResult] ego_ask_user: 用户在手机上处理好了。这一页还在 TaskSpace 7 的 p1");
    await waitUntil(() => phone.events({ channel: CHANNELS.cards, type: EVENT_TYPES.card }).some((f) => (f.payload as CardEventPayload).card.id === card.id && (f.payload as CardEventPayload).card.status === "handled"), { timeoutMs: 5000 });
    expect(relayEvents(desk).at(-1)).toEqual({ kind: "ended", relayId, outcome: "done" });

    // 敲的字、画面：日志里没有，事件库（连同预写日志）、数据目录的日志里也没有
    expect(lines.join("\n")).not.toContain(TYPED);
    expect(lines.join("\n")).not.toContain(frame.data);
    expect(filesContain(td.dataDir, TYPED)).toEqual([]);
    expect(filesContain(td.dataDir, frame.data)).toEqual([]);
    expect(filesContain(td.dataDir, "FAKE-FRAME")).toEqual([]);
  }, 120_000);

  // 不是「好了」的四种：工具交回的那一句（下一步怎么办）、中转进程自己退出（不调 finish、不 handOff）、卡写结局
  const ENDINGS = [
    { outcome: "cannot", says: "用户说在手机上弄不了。按老办法：在 bash 里跑 ego-browser，进同一个空间调 task.handOff()" },
    { outcome: "timeout", says: "等了 1 分钟用户没在手机上处理。按老办法：在 bash 里跑 ego-browser，进同一个空间调 task.handOff()" },
    { outcome: "user", says: "用户在电脑上的 ego 里接手了这一页（ego 已经把这个空间停下）。别自己拿回控制权：等用户回你一句，再 takeOverTaskSpace(3) 接着" },
    { outcome: "cancelled", says: undefined },
  ] as const;
  it.each(ENDINGS)("结局 $outcome：工具交回下一步、中转进程退出、卡写结局", async ({ outcome, says }) => {
    const dir = makeTempDir("ergo-relay-end-");
    const egoLog = path.join(dir, "fake-ego.jsonl");
    const td = await startTestDaemon({
      egoBrowser: FAKE_EGO,
      phoneRelayCommand: fakeEgoBrowserCommand(egoLog),
      // 一分钟按 1.5 秒算：超时那一种不用真等
      phoneRelayMinuteMs: outcome === "timeout" ? 1500 : 60_000,
      secretary: [call("ego_ask_user", { space: 3, page: "p2", ask: "输一下短信验证码", minutes: 1 }), ECHO],
    });
    const phone = await TestFrontend.connect(td.url);
    await phone.subscribe({ [SECRETARY]: 0, [CHANNELS.cards]: 0, [CHANNELS.inbox]: 0, [CHANNELS.activity]: 0 });
    const sent = await phone.sendText("帮我登录一下");
    const notify = (await phone.next(CHANNELS.inbox, EVENT_TYPES.notify, 30_000)).payload as NotifyEventPayload;
    const relayId = decodeURIComponent(notify.route!.replace("#/relay/", ""));
    ok(await phone.request(METHODS.phoneRelayWatch, { relayId, view: "page" }));

    if (outcome === "cannot") ok(await phone.request(METHODS.phoneRelayFinish, { relayId, outcome: "cannot" }));
    if (outcome === "user") controlFakeEgo(egoLog, { user: true });
    // 取消这一轮（停下秘书的回复）：别的几种不停
    const stopped = outcome === "cancelled" ? ok<StopReplyResult>(await phone.request(METHODS.stopReply, { conversation: SECRETARY }, "k-stop-relay")) : { stopped: true };
    expect(stopped).toEqual({ stopped: true });

    await waitUntil(() => phone.events({ channel: SECRETARY, type: EVENT_TYPES.turnEnd }).some((f) => (f.payload as { inputMessageId: string }).inputMessageId === sent.messageId), { timeoutMs: 30_000, describe: () => "等秘书这一轮结束" });
    const echo = stripTimeMarkers(textOf(messagesOf(phone).filter((m) => m.speaker === "agent" && textOf(m).includes("[system]")).at(-1)));
    // 取消了的那一轮停在工具调用上，不往下跑（没有回显）
    expect(says === undefined ? echo : echo.includes(`[toolResult] ego_ask_user: ${says}`)).toBe(says === undefined ? "" : true);
    // 网页那边收到"结束了"，卡写结局
    await waitUntil(() => relayEvents(phone).some((e) => e.kind === "ended"), { timeoutMs: 10_000, describe: () => "等网页收到结束了" });
    expect(relayEvents(phone).find((e) => e.kind === "ended")).toEqual({ kind: "ended", relayId, outcome });
    await waitUntil(
      () => phone.events({ channel: CHANNELS.cards, type: EVENT_TYPES.card }).some((f) => (f.payload as CardEventPayload).card.type === "phone_relay" && ((f.payload as CardEventPayload).card.payload as { outcome?: string }).outcome === outcome),
      { timeoutMs: 10_000, describe: () => "等卡写结局" },
    );
    // 中转进程自己退出了（"user" 时 ego 已经停了那个空间，脚本照样走完），从没调过 finish、handOff
    await waitUntil(() => readFakeEgoLog(egoLog).some((e) => e.op === "end"), { timeoutMs: 10_000, describe: () => `等中转进程退出：${JSON.stringify(readFakeEgoLog(egoLog).map((e) => e.op))}` });
    expect(readFakeEgoLog(egoLog).filter((e) => e.op === "finish" || e.op === "handOff")).toEqual([]);
    // 结束了：再看、再点都不行
    const again = await phone.request(METHODS.phoneRelayInput, { relayId, frame: 1, events: [{ kind: "text", text: "1", t: 1 }] });
    expect(again.ok).toBe(false);
  }, 90_000);

  it("这台电脑找不到 ego-browser：秘书没有 ego_ask_user", async () => {
    const td = await startTestDaemon({ secretary: [ECHO] });
    const phone = await TestFrontend.connect(td.url);
    await phone.subscribe({ [SECRETARY]: 0 });
    const sent = await phone.sendText("看看你有哪些工具");
    await waitUntil(() => phone.events({ channel: SECRETARY, type: EVENT_TYPES.turnEnd }).some((f) => (f.payload as { inputMessageId: string }).inputMessageId === sent.messageId), { timeoutMs: 30_000 });
    const echo = textOf(messagesOf(phone).filter((m) => m.speaker === "agent").at(-1));
    expect(echo).toContain("[tool] web_search");
    expect(echo).not.toContain("[tool] ego_ask_user");
  }, 60_000);
});

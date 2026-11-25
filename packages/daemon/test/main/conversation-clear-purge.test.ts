// 主切面：清空当前对话就是彻底删除（479）。
// - 分隔线之前的全部彻底删除：两边的话（消息事件整条换成"已删除"标记）、工具调用记录只换参数摘要和结果摘要（还是一次工具调用）、
//   审批只换带原话的字段（审批表、审批卡的状态不变，整体重建后也一样）、由你的话整理出的素材检索不到、原文副本没了、
//   附件媒体按引用删了、旧的会话文件整份删了（只留记号）；整个事件日志里一个字不剩；
// - 分隔线标 purged；同一事务追加一条带 clearedThrough 的 messages_purged（页面据此丢掉这一段）；往上翻到分隔线为止、
//   新打开的页面从分隔线起补发；⚙ 面板上写着现在清空会删几条素材，清完是 0；新的一段照常能聊；
// - 删到一半守护进程停了（旧会话文件还在、没有记号）：重启后补删。
import fs from "node:fs";
import path from "node:path";
import { type Card, type CardEventPayload, CHANNELS, EVENT_TYPES, isDeletedEventPayload, type MessageEventPayload, type MessagePart, type MessagesPurgedEventPayload, PURGED_TEXT } from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import { dataDirLayout } from "../../src/config/data-dir.ts";
import type { FauxStep } from "../../src/runtime/index.ts";
import { realPathOf } from "../../src/util/real-path.ts";
import { startTestDaemon } from "../helpers/daemon.ts";
import { stripTimeMarkers } from "../helpers/echo.ts";
import { TestFrontend } from "../helpers/frontend.ts";
import { agentSettingsApi, media } from "../helpers/http.ts";
import { waitUntil } from "../helpers/process.ts";

const { secretary: SECRETARY, cards: CARDS, inbox: INBOX, board: BOARD } = CHANNELS;
const ALL = { [SECRETARY]: 0, [CARDS]: 0, [INBOX]: 0, [BOARD]: 0 };
const ECHO: FauxStep = { kind: "echo_context" };
const reply = (text: string): FauxStep => ({ kind: "reply", text });
const readDiary: FauxStep = { kind: "reply", toolCalls: [{ name: "read", arguments: { path: "~/Documents/diary.txt" } }] };

const textOf = (payload: MessageEventPayload) => payload.message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
const turnEnds = (frontend: TestFrontend) => frontend.events({ channel: SECRETARY, type: EVENT_TYPES.turnEnd }).length;
const cardsOf = (frontend: TestFrontend): Card[] => frontend.events({ channel: CARDS, type: EVENT_TYPES.card }).flatMap((f) => (isDeletedEventPayload(f.payload) ? [] : [(f.payload as CardEventPayload).card]));
const isDivider = (payload: unknown) => !isDeletedEventPayload(payload) && (payload as MessageEventPayload).message.parts.some((p) => p.type === "conversation_cleared");

/** 说一句，等秘书处理完，返回它最后说的（回显的上下文去掉时间标记） */
async function say1(frontend: TestFrontend, parts: string | MessagePart[]): Promise<string> {
  const before = turnEnds(frontend);
  if (typeof parts === "string") await frontend.sendText(parts);
  else await frontend.sendParts(parts);
  await waitUntil(() => turnEnds(frontend) > before, { timeoutMs: 30_000, describe: () => "等秘书处理完这一句" });
  const last = frontend.events({ channel: SECRETARY, type: EVENT_TYPES.message }).findLast((f) => !isDeletedEventPayload(f.payload) && (f.payload as MessageEventPayload).message.speaker === "agent");
  return stripTimeMarkers(last ? textOf(last.payload as MessageEventPayload) : "");
}

/** 秘书的会话目录里的文件 */
const sessionFiles = (dataDir: string) => {
  const dir = path.join(dataDirLayout(dataDir).sessions, "secretary");
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => ({ name, text: fs.statSync(path.join(dir, name)).isFile() ? fs.readFileSync(path.join(dir, name), "utf8") : "" })) : [];
};

describe("清空当前对话就是彻底删除", () => {
  it("秘书：分隔线之前两边的话、工具调用的原话、审批说明、素材、附件、旧会话文件都删了，状态不变；新的一段照常能聊", async () => {
    // 每次拉起剧本从头来：清空之后新拉起的秘书又从第一步（回显上下文）开始
    const { url, daemon, dataDir, homeDir } = await startTestDaemon({ secretary: [ECHO, readDiary, reply("好的，不看了")] });
    const home = realPathOf(homeDir)!;
    fs.mkdirSync(path.join(home, "Documents"), { recursive: true });
    fs.writeFileSync(path.join(home, "Documents", "diary.txt"), "今天心情不错");
    const frontend = await TestFrontend.connect(url);
    await frontend.subscribe(ALL);

    // 你说的话（带附件）、它回的话
    const report = await media.upload(url, Buffer.from("血常规正常"), { name: "体检报告.txt", mime: "text/plain" });
    expect(await say1(frontend, [{ type: "file", mediaId: report.mediaId, name: "体检报告.txt", mime: "text/plain", size: report.size }, { type: "text", text: "暗号是蓝鲸，这是体检报告" }])).toContain("暗号是蓝鲸");
    // 一次要审批的工具调用，你拒绝时写了说明
    await frontend.sendText("看看日记");
    await waitUntil(() => cardsOf(frontend).some((c) => c.type === "approval"), { timeoutMs: 20_000, describe: () => "等审批卡" });
    const approval = cardsOf(frontend).find((c) => c.type === "approval")!;
    const approvalId = (approval.payload as { approvalId: string }).approvalId;
    await frontend.cardAction({ cardId: approval.id, action: "deny", expectedVersion: approval.version, note: "这是我的私人日记，别看" });
    await waitUntil(() => turnEnds(frontend) >= 2, { timeoutMs: 30_000, describe: () => "等秘书说完不看了" });
    expect(daemon.approvals.get(approvalId)).toMatchObject({ status: "denied" });
    const before = daemon.materials.list({ conversation: SECRETARY });
    expect(before.length).toBeGreaterThanOrEqual(3);
    expect(sessionFiles(dataDir).some((f) => f.text.includes("蓝鲸"))).toBe(true);

    // ⚙ 面板：现在清空会删几条素材
    expect((await agentSettingsApi.view(url, "secretary")).body.clear).toMatchObject({ how: "new_session", materials: before.length });
    const secretaryPid = daemon.secretary.pid;
    const through = daemon.store.lastSeq(SECRETARY);
    const cleared = await agentSettingsApi.clear(url, "secretary", "k-purge");
    expect(cleared.status).toBe(200);

    // 分隔线标 purged，紧跟着一条带 clearedThrough 的 messages_purged
    const divider = daemon.store.eventAt(SECRETARY, through + 1)!;
    expect(divider.payload).toMatchObject({ message: { speaker: "system", parts: [{ type: "conversation_cleared", purged: true }] } });
    const purged = (await frontend.next(SECRETARY, EVENT_TYPES.messagesPurged)).payload as MessagesPurgedEventPayload;
    expect(purged).toMatchObject({ clearedThrough: through, toolCallIds: [] });
    expect(purged.materialIds.toSorted()).toEqual(before.map((m) => m.id).toSorted());
    expect(purged.mediaIds).toContain(report.mediaId);

    // 事件日志：分隔线之前的消息事件整条换成标记（两边都算），工具调用记录只换参数摘要、结果摘要；整个日志里一个字都不剩
    const earlier = daemon.store.read(SECRETARY, 0, EVENT_TYPES.message).filter((e) => e.seq <= through);
    const calls = earlier.filter((e) => !isDeletedEventPayload(e.payload));
    expect(calls.length).toBeGreaterThan(0);
    for (const e of calls) {
      const parts = (e.payload as MessageEventPayload).message.parts;
      expect(parts.every((p) => p.type === "tool_call" && p.argsSummary === PURGED_TEXT)).toBe(true);
    }
    expect(earlier.filter((e) => isDeletedEventPayload(e.payload)).length).toBeGreaterThanOrEqual(4);
    const log = JSON.stringify(daemon.store.readGlobal(0, 100_000));
    for (const words of ["蓝鲸", "体检报告", "私人日记", "看看日记"]) expect(log).not.toContain(words);
    // 审批：决定、状态不变，说明换成删除标记；审批卡还是已处理；整体重建派生视图后也一样
    const decided = daemon.store.read("guard").find((e) => e.type === "approval_decided")!;
    expect(decided.payload).toMatchObject({ approvalId, decision: "denied", note: PURGED_TEXT, argsSummary: PURGED_TEXT });
    expect(daemon.approvals.get(approvalId)).toMatchObject({ status: "denied" });
    expect(daemon.cards.get(approval.id)).toMatchObject({ status: "handled", outcome: { action: "deny", note: PURGED_TEXT } });
    daemon.store.rebuildViews();
    expect(daemon.approvals.get(approvalId)).toMatchObject({ status: "denied" });
    // 素材检索不到、原文副本没了；附件按引用删了
    await expect.poll(() => daemon.materials.list({ conversation: SECRETARY }).length, { timeout: 10_000 }).toBe(0);
    expect(daemon.materials.searchKeyword("蓝鲸")).toEqual([]);
    for (const m of before) expect(daemon.materials.get(m.id)).toBeUndefined();
    await expect.poll(async () => (await media.download(url, report.mediaId)).status, { timeout: 10_000 }).toBe(404);
    expect((await agentSettingsApi.view(url, "secretary")).body.clear).toMatchObject({ materials: 0, lastAt: expect.any(String) });

    // 旧的会话文件整份删了：秘书停下、删掉、按新的一段重新拉起，目录里只有记号和新的一段
    await waitUntil(() => daemon.secretary.pid !== undefined && daemon.secretary.pid !== secretaryPid && daemon.secretary.status === "idle", { timeoutMs: 30_000, describe: () => "等秘书重新拉起" });
    const markerId = (divider.payload as MessageEventPayload).message.id;
    const files = sessionFiles(dataDir);
    expect(files.map((f) => f.name)).toContain(`${markerId}.cleared`);
    expect(files.every((f) => f.name === `${markerId}.cleared` || f.name.startsWith(`cleared-${markerId}`))).toBe(true);
    for (const f of files) expect(f.text).not.toContain("蓝鲸");

    // 往上翻到分隔线为止；新打开的页面从分隔线起补发
    const page = await frontend.history(SECRETARY);
    expect(page.hasMore).toBe(false);
    expect(page.messages.every((m) => m.seq > through)).toBe(true);
    const fresh = await TestFrontend.connect(url);
    await fresh.subscribe({ [SECRETARY]: 0 });
    await waitUntil(() => fresh.cursors[SECRETARY] === daemon.store.lastSeq(SECRETARY));
    expect(fresh.events({ channel: SECRETARY }).every((f) => f.seq > through)).toBe(true);
    expect(fresh.events({ channel: SECRETARY, type: EVENT_TYPES.message }).some((f) => isDivider(f.payload))).toBe(true);

    // 新的一段照常能聊，看不到之前的
    const after = await say1(frontend, "暗号是什么");
    expect(after).toContain("[user] 暗号是什么");
    expect(after).not.toContain("蓝鲸");
  }, 90_000);

  it("删到一半守护进程停了（旧的会话文件还在、没有记号）：重启后补删；同一个幂等键不再清第二遍", async () => {
    const first = await startTestDaemon({ secretary: [ECHO, ECHO, ECHO] });
    const frontend = await TestFrontend.connect(first.url);
    await frontend.subscribe({ [SECRETARY]: 0 });
    expect(await say1(frontend, "暗号是蓝鲸")).toContain("暗号是蓝鲸");
    expect((await agentSettingsApi.clear(first.url, "secretary", "k-1")).status).toBe(200);
    const marker = dividerIdOf(first.daemon.store.read(SECRETARY, 0, EVENT_TYPES.message));
    await waitUntil(() => sessionFiles(first.dataDir).some((f) => f.name === `${marker}.cleared`), { timeoutMs: 30_000, describe: () => "等删掉旧的会话文件" });
    // 重发同一个幂等键：不再清一次
    await agentSettingsApi.clear(first.url, "secretary", "k-1");
    expect(first.daemon.store.read(SECRETARY, 0, EVENT_TYPES.message).filter((e) => isDivider(e.payload))).toHaveLength(1);
    await first.daemon.stop();

    // 假装删到一半：记号没了，旧的会话文件还在
    const dir = path.join(dataDirLayout(first.dataDir).sessions, "secretary");
    fs.rmSync(path.join(dir, `${marker}.cleared`));
    fs.writeFileSync(path.join(dir, "2026-11-25T00-00-00-000Z_old.jsonl"), '{"type":"message","text":"暗号是蓝鲸"}\n');

    const second = await startTestDaemon({ secretary: [ECHO], reuse: { dataDir: first.dataDir, homeDir: first.homeDir } });
    await waitUntil(() => !fs.existsSync(path.join(dir, "2026-11-25T00-00-00-000Z_old.jsonl")) && fs.existsSync(path.join(dir, `${marker}.cleared`)), {
      timeoutMs: 30_000,
      describe: () => "等重启后补删",
    });
    const again = await TestFrontend.connect(second.url);
    await again.subscribe({ [SECRETARY]: 0 });
    const after = await say1(again, "暗号是什么");
    expect(after).not.toContain("蓝鲸");
  }, 90_000);
});

/** 分隔线那条消息的 id */
function dividerIdOf(events: readonly { payload: unknown }[]): string {
  const found = events.find((e) => isDivider(e.payload))!;
  return (found.payload as MessageEventPayload).message.id;
}

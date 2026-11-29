// 契约：接管 Codex 老会话时，会话原来的模型现在用不了（真账号实测：2 月的会话是 gpt-5.2-codex，ChatGPT 账号不认了，接管后第一轮就失败）。
// 一次性子进程（child/sessions.ts）和负责人的适配子进程（child/session.ts）连同一份假 app-server 的存档（helpers/fake-codex-app-server.ts：
// strictModels 照真账号，模型列表里没有的这一轮 modelNotFound、在原来的 thread 上换模型也一样失败），接管说明按内核的 preludeEvents 拼：
// - 原来的模型不在模型列表里：读前情时写明原来的、改用的，接管说明里写上；负责人起来就新开 thread 用改用的那个（⚙ 没选时是 Codex 配置里的，
//   配置里的也用不了就是列表里默认的），之前的记录在第一条输入的上下文里，第一轮正常跑完；分叉接管、直接接管都一样；重新拉起还接着换过的；
//   撤回到新 thread 的开头，之前的记录照样带上；
// - 在列表里的照旧接着原来的 thread 和模型；列表不作数（API key 登录）的照旧。
import { maintainerChannel, type MessageEventPayload, type ResumableSessionView } from "@ergo/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { CodexRpc } from "../../src/codex/child/app-server.ts";
import { handleSessionsRequest } from "../../src/codex/child/sessions.ts";
import { BUILTIN_TOOL_REGISTRY } from "../../src/guard/index.ts";
import type { RuntimeHistory } from "../../src/runtime/index.ts";
import { preludeEvents } from "../../src/takeover/takeover.ts";
import { type CodexChild, startCodexChild } from "../helpers/codex-child.ts";
import { type FakeCodexEcho, type FakeCodexOptions, FakeCodexServer, FakeCodexStore } from "../helpers/fake-codex-app-server.ts";
import { makeTempDir } from "../helpers/temp-dir.ts";

const RETIRED = "gpt-5.2-codex";
/** 真账号的样子：列表里没有原来的那个；配置里写的也是它（用户的 config.toml 就是这样），所以改用列表里默认的 */
const ACCOUNT: FakeCodexOptions = { strictModels: true, models: [{ model: "gpt-6.1-sol", isDefault: true }, { model: "gpt-5.6-sol" }], configModel: RETIRED };

const echoOf = (child: CodexChild): FakeCodexEcho => {
  const part = child.log.ofType("message_final").at(-1)!.message.parts.find((p) => p.type === "text");
  return JSON.parse((part as { text: string }).text) as FakeCodexEcho;
};

/** 本机一个 2 月的会话：问过一句、它回过一句，用的是现在用不了的模型 */
function oldSession(model = RETIRED): { store: FakeCodexStore; cwd: string } {
  const cwd = makeTempDir("ergo-codex-old-");
  const store = new FakeCodexStore();
  store.addThread({
    id: "t-old",
    cwd,
    model,
    preview: "帮我把记账本导出成 CSV",
    turns: [
      {
        id: "u-1",
        status: "completed",
        items: [
          { type: "userMessage", id: "i1", content: [{ type: "text", text: "帮我把记账本导出成 CSV", text_elements: [] }] },
          { type: "agentMessage", id: "i2", text: "导出好了，在 out/ledger.csv。" },
        ],
      },
    ],
  });
  return { store, cwd };
}

/** 一次性子进程那一侧：同一份存档上起一个 app-server */
async function oneShot(store: FakeCodexStore, options: FakeCodexOptions = ACCOUNT) {
  const server = new FakeCodexServer({ ...options, store });
  const rpc = new CodexRpc(server.spawn(["app-server"], { env: {}, cwd: "D:\\", log: () => {} }), { onNotification: () => {}, onRequest: () => Promise.reject(new Error("不接")), onExit: () => {} });
  await rpc.initialize();
  onTestFinished(async () => {
    await rpc.close();
    expect(server.violations).toEqual([]);
  });
  return rpc;
}

async function historyOf(rpc: CodexRpc, sessionId: string): Promise<RuntimeHistory> {
  const result = await handleSessionsRequest({ op: "history", sessionId, turns: 40, messages: 60 }, rpc);
  if (result.op !== "history") throw new Error("回的不是前情");
  return result.history;
}

/** 内核拼的接管说明（最后一条） */
function takeoverNote(history: RuntimeHistory, sessionId: string, forkedFrom?: string): string {
  const session: ResumableSessionView = { id: forkedFrom ?? sessionId, title: "记账本导出", cwd: "D:\\work", updatedAt: "2026-02-10T10:00:00.000+08:00" };
  const events = preludeEvents({
    conversation: maintainerChannel("tm-1"),
    scope: { taskId: "t-1" },
    runtimeTitle: "Codex",
    session,
    cwd: "D:\\work",
    takeover: { runtime: "codex", sessionId, title: session.title, ...(forkedFrom ? { forkedFrom } : {}), at: "2026-11-29T08:00:00.000+08:00" },
    history,
    historyError: undefined,
    tools: BUILTIN_TOOL_REGISTRY,
    key: "k-1",
  });
  const last = events.at(-1)!.payload as MessageEventPayload;
  return last.message.parts.map((part) => ("text" in part ? part.text : "")).join("");
}

describe("接管时会话原来的模型用不了", () => {
  it("分叉接管：前情写明原来的、改用的，接管说明里写上；负责人新开 thread 用改用的模型，之前的记录在上下文里，第一轮正常跑完", async () => {
    const { store, cwd } = oldSession();
    const rpc = await oneShot(store);
    const forked = await handleSessionsRequest({ op: "fork", sessionId: "t-old", cwd }, rpc);
    if (forked.op !== "fork") throw new Error("回的不是分叉");
    const history = await historyOf(rpc, forked.sessionId);
    expect(history.modelSwitch).toEqual({ from: RETIRED, to: "gpt-6.1-sol" });
    expect(history.items.map((item) => item.kind)).toEqual(["user", "agent"]);
    expect(takeoverNote(history, forked.sessionId, "t-old")).toBe(
      "分叉了一份 Codex 会话「记账本导出」来接管（原会话不动）：工作目录 D:\\work。管着期间只有这里写这一份；要回终端里用，先在 ⚙ 里交还。这段会话原来的模型 gpt-5.2-codex 现在用不了，这里改用 gpt-6.1-sol；它不支持再交还给终端接着用（Codex 不让一段会话中途换模型），就在这里接着用",
    );

    const server = new FakeCodexServer({ ...ACCOUNT, store, turns: [[{ kind: "echo" }]] });
    const child = startCodexChild({ server, session: { cwd, resumeRuntimeSession: forked.sessionId } });
    const ready = await child.log.next("ready");
    expect(ready.model.modelId).toBe("gpt-6.1-sol");
    const end = await child.turn("in-1", "接着把上个月的也导出");
    expect(end.outcome).toBe("completed");
    const echo = echoOf(child);
    expect(echo.model).toBe("gpt-6.1-sol");
    expect(echo.thread).not.toBe(forked.sessionId);
    expect(echo.input).toBe("接着把上个月的也导出");
    const context = echo.additionalContext.join("\n");
    expect(context).toContain("原来的模型（gpt-5.2-codex）用不了了，换成 gpt-6.1-sol 新开了会话");
    expect(context).toContain("用户：帮我把记账本导出成 CSV");
    expect(context).toContain("助手：导出好了，在 out/ledger.csv。");
    expect(server.callsOf("thread/start").at(-1)).toMatchObject({ model: "gpt-6.1-sol" });
    // 接管来的那两个都没被写（原会话、分叉出来的）
    expect(store.threads["t-old"]!.turns).toHaveLength(1);
    expect(store.threads[forked.sessionId]!.turns).toHaveLength(1);
  });

  it("直接接管同样换；起来之后、第一条输入之前重新拉起，还接着换过的那个，之前的记录照样带上", async () => {
    const { store, cwd } = oldSession();
    const rpc = await oneShot(store);
    const history = await historyOf(rpc, "t-old");
    expect(history.modelSwitch).toEqual({ from: RETIRED, to: "gpt-6.1-sol" });
    expect(takeoverNote(history, "t-old")).toContain("。这段会话原来的模型 gpt-5.2-codex 现在用不了，这里改用 gpt-6.1-sol");

    const server = new FakeCodexServer({ ...ACCOUNT, store, turns: [[{ kind: "echo" }], [{ kind: "echo" }]] });
    const sessionDir = makeTempDir("ergo-codex-sessions-");
    const first = startCodexChild({ server, session: { cwd, sessionDir, resumeRuntimeSession: "t-old" } });
    expect((await first.log.next("ready")).model.modelId).toBe("gpt-6.1-sol");
    await first.shutdown(0);

    const again = startCodexChild({ server, session: { cwd, sessionDir, resumeRuntimeSession: "t-old" } });
    await again.log.next("ready");
    expect((await again.turn("in-1", "接着做")).outcome).toBe("completed");
    const echo = echoOf(again);
    expect(echo.model).toBe("gpt-6.1-sol");
    expect(echo.thread).not.toBe("t-old");
    expect(echo.additionalContext.join("\n")).toContain("用户：帮我把记账本导出成 CSV");
    expect(server.callsOf("thread/resume").filter((call) => call.threadId === "t-old")).toHaveLength(1);
    expect(store.threads["t-old"]!.turns).toHaveLength(1);
    // 下一轮接着换过的 thread，不再新开
    expect((await again.turn("in-2", "再来")).outcome).toBe("completed");
    expect(echoOf(again).thread).toBe(echo.thread);
  });

  it("撤回到换过模型的新 thread 开头：新开的空 thread 照样带上之前的记录，模型还是换成的那个", async () => {
    const { store, cwd } = oldSession();
    const server = new FakeCodexServer({ ...ACCOUNT, store, turns: [[{ kind: "reply", text: "好" }], [{ kind: "echo" }]] });
    const child = startCodexChild({ server, session: { cwd, resumeRuntimeSession: "t-old" } });
    await child.log.next("ready");
    expect((await child.turn("in-1", "第一句")).outcome).toBe("completed");
    child.send({ type: "navigate_session", requestId: "nav-1", target: { beforeInput: "in-1" }, marker: { change: "rewind", entry: "m", at: "2026-11-29T08:00:00.000Z" } } as never);
    expect(await child.log.next("session_navigated")).toMatchObject({ ok: true });
    expect((await child.turn("in-2", "重新说")).outcome).toBe("completed");
    const echo = echoOf(child);
    expect(echo.model).toBe("gpt-6.1-sol");
    expect(echo.additionalContext.join("\n")).toContain("用户：帮我把记账本导出成 CSV");
  });

  it("原来的模型在列表里：照旧接着原来的 thread 和模型，接管说明不多写", async () => {
    const { store, cwd } = oldSession("gpt-5.6-sol");
    const rpc = await oneShot(store);
    const history = await historyOf(rpc, "t-old");
    expect(history.modelSwitch).toBeUndefined();
    expect(takeoverNote(history, "t-old")).not.toContain("现在用不了");
    const server = new FakeCodexServer({ ...ACCOUNT, store, turns: [[{ kind: "echo" }]] });
    const child = startCodexChild({ server, session: { cwd, resumeRuntimeSession: "t-old" } });
    expect((await child.log.next("ready")).model.modelId).toBe("gpt-5.6-sol");
    await child.turn("in-1", "接着做");
    expect(echoOf(child)).toMatchObject({ thread: "t-old", model: "gpt-5.6-sol" });
    expect(server.callsOf("thread/start")).toHaveLength(0);
  });

  it("列表不作数（API key 登录：列表只是内置的几个，没列的照样能用）、列表读不到：照旧接着原来的", async () => {
    const apiKey: FakeCodexOptions = { ...ACCOUNT, strictModels: false, account: "apiKey" };
    const { store, cwd } = oldSession();
    expect((await historyOf(await oneShot(store, apiKey), "t-old")).modelSwitch).toBeUndefined();
    const server = new FakeCodexServer({ ...apiKey, store, turns: [[{ kind: "echo" }]] });
    const child = startCodexChild({ server, session: { cwd, resumeRuntimeSession: "t-old" } });
    await child.log.next("ready");
    await child.turn("in-1", "接着做");
    expect(echoOf(child)).toMatchObject({ thread: "t-old", model: RETIRED });

    const broken = await oneShot(oldSession().store);
    const failing = { request: <T,>(method: string, params?: unknown): Promise<T> => (method === "model/list" ? Promise.reject(new Error("读不了")) : broken.request<T>(method, params)) };
    const result = await handleSessionsRequest({ op: "history", sessionId: "t-old", turns: 40, messages: 60 }, failing);
    expect(result.op === "history" && result.history.modelSwitch).toBeUndefined();
  });
});

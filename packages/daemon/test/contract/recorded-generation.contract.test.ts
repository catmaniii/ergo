// pi 契约：按二狗自己的事件记录另起一次生成（一次性子进程 agent-child/recorded-generation-main.ts）。真的拉起子进程，模型接 faux。
// 现在只有范围审视（Claude Code、Codex 的范围审视由二狗另起）；477 之前还有撤回时给被放弃的那段写分支摘要，撤回不再写摘要，去掉了。
import { describe, expect, it } from "vitest";
import { buildChildEnv } from "../../src/process/child-env.ts";
import { type RecordedGenerationRequest, type RecordedTurn, runRecordedGeneration } from "../../src/runtime/index.ts";
import { fauxModel } from "../helpers/daemon.ts";

const TURNS: RecordedTurn[] = [
  { role: "user", text: "把照片目录整理一下" },
  { role: "assistant", text: "我先建一个索引。", thinking: "看看目录结构", calls: [{ id: "c-1", tool: "write", args: { file_path: "D:/photos/index.md", path: "D:/photos/index.md", content: "# 照片" } }] },
  { role: "tool_result", callId: "c-1", tool: "write", text: "写好了", isError: false },
];

const run = (r: RecordedGenerationRequest) => runRecordedGeneration(r, { env: buildChildEnv(process.env), timeoutMs: 25_000 });

const reviewRequest = (script: Parameters<typeof fauxModel>[0], turns: RecordedTurn[] = TURNS): RecordedGenerationRequest => ({
  task: { kind: "scope_review", instructions: "你是二狗的范围审视员（测试）", reference: "立项书：只整理照片" },
  model: fauxModel(script),
  credentials: {},
  turns,
  usageId: "scope-review-pm-1-1",
});

describe("pi 契约：按二狗的事件记录另起一次范围审视", () => {
  it("审视：pi 子进程里审视的同一套——审视的说明作系统提示，对照物在前、按 pi 的写法转成文字的工作记录在后；回复按约定的 JSON 解析，用量 purpose 是 scope_review", async () => {
    const reply = JSON.stringify({ records: [{ kind: "out_of_scope", summary: "建了索引", detail: "@@" }, { kind: "bogus", summary: "不认得的种类不记" }] }).replace('"@@"', '"看到的：{{context}}"');
    const result = await run(reviewRequest([{ kind: "reply_with_context", text: reply }]));
    expect(result.error).toBeUndefined();
    expect(result.findings).toHaveLength(1);
    const [finding] = result.findings;
    expect(finding).toMatchObject({ kind: "out_of_scope", summary: "建了索引" });
    expect(finding!.detail).toContain("[system] 你是二狗的范围审视员（测试）");
    expect(finding!.detail).toContain("<scope-reference>\n立项书：只整理照片\n</scope-reference>");
    expect(finding!.detail).toContain("[User]: 把照片目录整理一下");
    expect(finding!.detail).toContain("[Assistant]: 我先建一个索引。");
    expect(finding!.detail).toContain("[Tool result]: 写好了");
    expect(result.usage).toMatchObject({ type: "usage", messageId: "scope-review-pm-1-1", purpose: "scope_review" });
  }, 30_000);

  it("回复不合约定、模型出错：不抛，结果里写原因（调用过的照样带用量）；没有要审视的不调用模型", async () => {
    const bad = await run(reviewRequest([{ kind: "reply", text: "都在范围之内" }]));
    expect(bad).toMatchObject({ kind: "scope_review", findings: [], error: expect.stringContaining("没有约定的 JSON"), usage: { purpose: "scope_review" } });
    const failed = await run(reviewRequest([{ kind: "context_overflow" }]));
    expect(failed).toMatchObject({ kind: "scope_review", findings: [], error: expect.stringContaining("审视的模型调用没成") });
    const empty = await run(reviewRequest([], []));
    expect(empty).toEqual({ kind: "scope_review", findings: [] });
  }, 30_000);
});

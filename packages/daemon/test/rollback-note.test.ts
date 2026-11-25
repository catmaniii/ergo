// 撤回说明（477）：撤回后放进新分支上下文的那段话，守护进程按固定写法拼（conversation/rollback-note.ts），不经过模型——
// - 逐条写工具的名字和效果摘要、标对外 / 本机，不写完整参数（效果摘要过长截短）；一件都没有就什么都不放；
// - 彻底删除改写会话文件时（agent-child/session-rewrite.ts，走一次性子进程）：撤回说明里列的工具调用有要改的（提议"记住"那几次），
//   整段换成删除标记；别的撤回说明不动。
import fs from "node:fs";
import path from "node:path";
import { PURGED_SUMMARY_TEXT, PURGED_TEXT } from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import { rollbackNote } from "../src/conversation/rollback-note.ts";
import { buildChildEnv } from "../src/process/child-env.ts";
import { ROLLBACK_NOTE_TYPE, runSessionRewrite, SESSION_INPUT_TAG } from "../src/runtime/index.ts";
import { makeTempDir } from "./helpers/temp-dir.ts";

describe("撤回说明的写法", () => {
  it("那段不算数、逐条列做过的事（对外 / 本机、工具的名字、效果摘要）、别重复做；一件都没有是 undefined", () => {
    expect(rollbackNote([])).toBeUndefined();
    const text = rollbackNote([
      { title: "发便条", summary: "发给老王：周六改到下午", scope: "external" },
      { title: "write", summary: "", scope: "local" },
      { title: "记便条", summary: `很长的效果${"字".repeat(300)}\n第二行`, scope: "local" },
    ])!;
    const lines = text.split("\n");
    expect(lines.slice(0, 2)).toEqual(["【撤回】用户撤回了后面那段对话：那段不算数，不用接着做。", "那段里下面这些事已经做了，撤回收不回来："]);
    expect(lines[2]).toBe("- （对外）发便条：发给老王：周六改到下午");
    expect(lines[3]).toBe("- （本机）write");
    // 效果摘要并成一行、截短，不写完整参数
    expect(lines[4]!.startsWith("- （本机）记便条：很长的效果")).toBe(true);
    expect(lines[4]!.endsWith("…")).toBe(true);
    expect(lines[4]!.length).toBeLessThan(230);
    expect(lines.at(-1)).toBe("这些已经发生了，用户没再要求就别重复做。");
    expect(lines).toHaveLength(6);
  });
});

const line = (entry: unknown) => JSON.stringify(entry);

describe("彻底删除改写会话文件：撤回说明", () => {
  it("列着要改的工具调用的那段撤回说明整段换成删除标记，别的不动", async () => {
    const dir = makeTempDir("ergo-rewrite-note-");
    const at = "2026-11-25T08:00:00.000Z";
    const file = path.join(dir, `${at.replaceAll(":", "-")}_s1.jsonl`);
    const note = (id: string, parentId: string, content: string, callIds: string[]) => ({ type: "custom_message", customType: ROLLBACK_NOTE_TYPE, content, display: false, details: { callIds }, id, parentId, timestamp: at });
    fs.writeFileSync(
      file,
      [
        line({ type: "session", version: 3, id: "s1", timestamp: at, cwd: dir }),
        line({ type: "custom", customType: SESSION_INPUT_TAG, data: { inputId: "in-1" }, id: "t1", parentId: null, timestamp: at }),
        line({ type: "message", id: "m1", parentId: "t1", timestamp: at, message: { role: "user", content: [{ type: "text", text: "记一下暗号" }], timestamp: 0 } }),
        line(note("n1", "m1", "【撤回】……\n- （本机）记住：暗号是青蛙", ["call-remember", "call-other"])),
        line(note("n2", "n1", "【撤回】……\n- （对外）发便条：发给老王", ["call-send"])),
        "",
      ].join("\n"),
    );
    const result = await runSessionRewrite(
      { sessionDir: dir, inputIds: [], toolCallIds: ["call-remember"], toolResultLines: [], marker: PURGED_TEXT, summaryMarker: PURGED_SUMMARY_TEXT, customTypes: [] },
      { env: buildChildEnv(process.env, {}) },
    );
    expect(result).toEqual({ files: 1, entries: 0, summaries: 1 });
    const entries = fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as { id?: string; content?: unknown; details?: unknown });
    expect(entries.find((e) => e.id === "n1")).toMatchObject({ content: PURGED_SUMMARY_TEXT, details: { callIds: ["call-remember", "call-other"] } });
    expect(entries.find((e) => e.id === "n2")).toMatchObject({ content: "【撤回】……\n- （对外）发便条：发给老王" });
    expect(fs.readFileSync(file, "utf8")).not.toContain("暗号是青蛙");
  });
});

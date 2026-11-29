// 认回二狗交给 agent 的一条输入（conversation/agent-input.ts 的 readAgentInput）：接管来的会话里二狗写过的几轮，运行时自己的记录（前情、标题）里带着
// 二狗的包装（时间标记、消息 id 那一行、系统通知的标记、秘书转达的那一行）。这里用真的 prepareAgentInput 包一遍，再认回来，看得到用户的原话；
// 空白压成一行的（标题）、消息 id 被截短的也认得；用户自己打的方括号不动。
import path from "node:path";
import { maintainerChannel, type MessageEnvelope } from "@ergo/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type AgentInputContext, prepareAgentInput, readAgentInput } from "../../src/conversation/agent-input.ts";
import { buildAgentNotice, buildRelayedMessage } from "../../src/conversation/messages.ts";
import { timeMarkerLength } from "../../src/conversation/model-projection.ts";
import { conversationViews } from "../../src/conversation/views.ts";
import { openEventStore } from "../../src/events/event-store.ts";
import type { MediaStore } from "../../src/media/media-store.ts";
import { voicesView } from "../../src/voice-records/index.ts";
import { makeTempDir } from "../helpers/temp-dir.ts";

const CONVERSATION = maintainerChannel("tm-read");

function context(): AgentInputContext {
  const store = openEventStore({ file: path.join(makeTempDir("ergo-read-input-"), "ergo.db"), views: [...conversationViews, voicesView] });
  onTestFinished(() => store.close());
  return { store, media: {} as MediaStore, timeZone: "Asia/Shanghai", vision: false, userMessageIds: true };
}

const userMessage = (text: string): MessageEnvelope => ({ id: "m-abc123", conversation: CONVERSATION, speaker: "user", time: "2026-11-29T07:41:00.000+08:00", parts: [{ type: "text", text }] });

describe("认回二狗交给 agent 的输入", () => {
  it("用户的话：去掉开头的时间标记、末尾的消息 id 那一行，不算通知", async () => {
    const wrapped = await prepareAgentInput(context(), userMessage("我最后让你做的事是什么？\n第二行"));
    expect(wrapped.text).toBe("[2026-11-29 周日 07:41 +08:00]\n我最后让你做的事是什么？\n第二行\n[用户消息 id：m-abc123]");
    expect(readAgentInput(wrapped.text)).toEqual({ notice: false, text: "我最后让你做的事是什么？\n第二行" });
  });

  it("运行时的通知：notice 是 true，去掉标记和时间标记", async () => {
    const { message } = buildAgentNotice(CONVERSATION, "普通任务 t-1「暗号蓝鲸」：要做的事——\n记住暗号", "k-1");
    const wrapped = await prepareAgentInput(context(), message);
    expect(readAgentInput(wrapped.text)).toEqual({ notice: true, text: "普通任务 t-1「暗号蓝鲸」：要做的事——\n记住暗号" });
  });

  it("秘书转达的：去掉开头那一行，是用户的话", async () => {
    const { message } = buildRelayedMessage(CONVERSATION, "把报告发给我", "k-relay", {});
    const wrapped = await prepareAgentInput(context(), message);
    expect(readAgentInput(wrapped.text)).toEqual({ notice: false, text: "把报告发给我" });
  });

  it("压成一行的（标题）、消息 id 截短了的也认", async () => {
    const wrapped = await prepareAgentInput(context(), userMessage("我最后让你做的事是什么？"));
    const line = wrapped.text.replace(/\s+/g, " ");
    expect(readAgentInput(line).text).toBe("我最后让你做的事是什么？");
    expect(readAgentInput(line.slice(0, -4)).text).toBe("我最后让你做的事是什么？");
    const { message } = buildAgentNotice(CONVERSATION, "普通任务 t-1「暗号蓝鲸」：要做的事——\n记住暗号", "k-2");
    const notice = (await prepareAgentInput(context(), message)).text.replace(/\s+/g, " ");
    expect(readAgentInput(notice)).toEqual({ notice: true, text: "普通任务 t-1「暗号蓝鲸」：要做的事—— 记住暗号" });
  });

  it("没有包装的原样；用户自己打的方括号、句中的“[用户消息 id：”不动", () => {
    expect(readAgentInput("  正常的一句  ")).toEqual({ notice: false, text: "正常的一句" });
    expect(readAgentInput("[2026-11-29] 这天要做的")).toEqual({ notice: false, text: "[2026-11-29] 这天要做的" });
    expect(readAgentInput("引用了[用户消息 id：m-1]这个")).toEqual({ notice: false, text: "引用了[用户消息 id：m-1]这个" });
    expect(readAgentInput("说一句 [用户消息 id：m-1] 再说一句").text).toBe("说一句 [用户消息 id：m-1] 再说一句");
  });

  it("时间标记哪一版投影写的都认，只认开头", () => {
    expect(timeMarkerLength("[2026-11-02 周一 11:10 +08:00]\n你好")).toBe("[2026-11-02 周一 11:10 +08:00]".length);
    expect(timeMarkerLength("[2026-11-02 周一 11:10 -05:00] 你好")).toBe("[2026-11-02 周一 11:10 -05:00]".length);
    expect(timeMarkerLength("你好 [2026-11-02 周一 11:10 +08:00]")).toBe(0);
    expect(timeMarkerLength("[2026-11-02 Mon 11:10 +08:00]")).toBe(0);
  });
});

describe("接管列表里会话的标题（takeover/takeover.ts 的 sessionTitle）", () => {
  it("二狗写进去的那句当了标题：用户的话去掉包装；通知取开头那一段；没有包装的照原样", async () => {
    const { sessionTitle } = await import("../../src/takeover/takeover.ts");
    const said = (await prepareAgentInput(context(), userMessage("我最后让你做的事是什么？只答一句"))).text.replace(/\s+/g, " ");
    expect(sessionTitle(said)).toBe("我最后让你做的事是什么？只答一句");
    const { message } = buildAgentNotice(CONVERSATION, "普通任务 t-1「暗号蓝鲸」：要做的事——\n暗号是什么", "k-title");
    const notice = (await prepareAgentInput(context(), message)).text.replace(/\s+/g, " ");
    expect(sessionTitle(notice)).toBe("普通任务 t-1「暗号蓝鲸」");
    expect(sessionTitle("做个小游戏吧，你看着做")).toBe("做个小游戏吧，你看着做");
    expect(sessionTitle("金额转大写.html (fork)")).toBe("金额转大写.html (fork)");
  });
});

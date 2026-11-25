// 聊天里每条消息下面的"复制"复制什么（state/chat-copy.ts）：用户消息复制当时打的字，回复复制模型写的 Markdown 原文；
// 一条里几段文字按先后接起来、段与段空一行；图片、文件不复制，只有附件没有字的没有"复制"；
// 语音、思考、工具调用组、卡片、系统说明、排队中的、正在出字的都没有"复制"。
import { describe, expect, test } from "vitest";
import { type ChatItem, chatItemCopyText, chatItems, copyTextOfParts, type EventFrame, type MessagePart, replay, type UiInput } from "../../src/state/index.ts";
import { card, frame } from "./events.ts";

const S = "secretary";
const at = (s: number) => `2026-11-25T10:00:${String(s).padStart(2, "0")}.000+08:00`;
const message = (seq: number, id: string, speaker: "user" | "agent" | "system", parts: MessagePart[]): EventFrame =>
  frame(S, seq, "message", { message: { id, conversation: S, speaker, time: at(seq), parts } });
const text = (t: string): MessagePart => ({ type: "text", text: t });
const png: MessagePart = { type: "image", mediaId: "md-1", name: "收据.png", mime: "image/png" };
const pdf: MessagePart = { type: "file", mediaId: "md-2", name: "账单_10月.pdf", mime: "application/pdf", size: 10 };
const voice: MessagePart = { type: "voice", voiceId: "v-1", mediaId: "b".repeat(64), mime: "audio/webm", durationMs: 1200, waveform: [3, 9] };
const call: MessagePart = { type: "tool_call", callId: "c-1", tool: "write", argsSummary: "a.md", categoryTitles: [], disposition: "do", withinGrant: false, genericBash: false, outcome: "done" };

const itemsOf = (inputs: Array<EventFrame | UiInput>): ChatItem[] => chatItems(replay(inputs), S);
/** 会话里每一条：种类和它"复制"复制的（没有"复制"的是 undefined） */
const copies = (inputs: Array<EventFrame | UiInput>) => itemsOf(inputs).map((it) => [it.kind, chatItemCopyText(it)]);

describe("几段文字接成要复制的那一段", () => {
  test("一段：原样（结尾的空白去掉）", () => {
    expect(copyTextOfParts([text("每个月 8 号早上九点提醒我交房租\n")])).toBe("每个月 8 号早上九点提醒我交房租");
  });

  test("几段按先后接起来，段与段空一行；开头的空行去掉，缩进留着", () => {
    expect(copyTextOfParts([text("先看看账单。"), png, text("\n\n    缩进的一行\n- 外卖 ¥1,286.00\n\n")])).toBe("先看看账单。\n\n    缩进的一行\n- 外卖 ¥1,286.00");
  });

  test("只有附件、只有空白：没有要复制的", () => {
    expect(copyTextOfParts([png, pdf])).toBeUndefined();
    expect(copyTextOfParts([text("  \n"), png])).toBeUndefined();
    expect(copyTextOfParts([])).toBeUndefined();
  });
});

describe("会话里哪几条有\"复制\"", () => {
  test("用户消息复制打的字（带的图片、文件不复制）；回复复制 Markdown 原文", () => {
    expect(
      copies([
        message(1, "u1", "user", [png, text("这张发票帮我算一下能报销多少")]),
        message(2, "a1", "agent", [text("能报 **¥1,088.00**：\n\n- 发票 ¥1,280.00\n- 按 85% 报")]),
      ]),
    ).toEqual([
      ["user", "这张发票帮我算一下能报销多少"],
      ["reply", "能报 **¥1,088.00**：\n\n- 发票 ¥1,280.00\n- 按 85% 报"],
    ]);
  });

  test("回复里隔着工具调用的几段文字接起来，段与段空一行（调用本身是另一条，没有\"复制\"）", () => {
    expect(copies([message(1, "a1", "agent", [text("我先查一下。"), call, text("查到了：三张卡一共 ¥3,412.60。")])])).toEqual([
      ["reply", "我先查一下。\n\n查到了：三张卡一共 ¥3,412.60。"],
      ["tool_group", undefined],
    ]);
  });

  test("只有附件、没有字的（用户发的、agent 发的）：没有\"复制\"", () => {
    expect(copies([message(1, "u1", "user", [png]), message(2, "a1", "agent", [pdf])]).map(([, copy]) => copy)).toEqual([undefined, undefined]);
  });

  test("语音、思考、卡片、系统说明：没有\"复制\"", () => {
    const items = itemsOf([
      message(1, "u1", "user", [voice]),
      message(2, "a1", "agent", [{ type: "reasoning", text: "想一想" }, text("好的")]),
      frame("cards", 1, "card", { card: card("c-1", 1) }),
      message(3, "s1", "system", [{ type: "card_ref", cardId: "c-1" }]),
      message(4, "s2", "system", [text("已切换到新的模型")]),
    ]);
    expect(items.map((it) => [it.kind, chatItemCopyText(it)])).toEqual([
      ["voice", undefined],
      ["thinking", undefined],
      ["reply", "好的"],
      ["card", undefined],
      ["system", undefined],
    ]);
  });

  test("正在出字的回复没有\"复制\"，说完了才有", () => {
    const stream = frame(S, 1, "stream", { messageId: "a1", deltas: [{ part: 0, type: "text", offset: 0, text: "好的，正在" }] });
    expect(copies([stream])).toEqual([["reply", undefined]]);
    expect(copies([stream, message(2, "a1", "agent", [text("好的，查到了")])])).toEqual([["reply", "好的，查到了"]]);
  });

  test("发送中、发送失败的用户消息照样能复制；排队中的（虚线气泡）没有\"复制\"", () => {
    expect(copies([{ kind: "send_message", conversation: S, idempotencyKey: "k-1", parts: [text("在吗")], time: at(0) }])).toEqual([["user", "在吗"]]);
    const queue = [{ message: { id: "q-1", conversation: S, speaker: "user" as const, time: at(1), parts: [text("再订餐厅")] }, idempotencyKey: "k-q" }];
    const queued = itemsOf([frame(S, 1, "turn_start", { inputMessageId: "m-x" }), frame(S, 2, "message_queue", { change: "queued", messageIds: [], queue })]);
    expect(queued.map((it) => [it.kind, it.kind === "user" && it.queued, chatItemCopyText(it)])).toEqual([["user", true, undefined]]);
  });
});

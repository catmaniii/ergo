// 聊天里每条消息下面的"复制"（ui/conversation/copy-button.tsx）画在哪：用 React 在 Node 里渲染出来查——
// 用户消息在气泡下面单独一行（.msg-acts，在时间那一行前面）；回复在气泡底下那一行（.bubble-more）最前面，
// 多段的排在"收起 ▴""详情 ›"前面；排队中的没有。一个复制图标加"复制"两个字，悬停写"复制整条消息"。
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { type ChatItem, chatItems, type EventFrame, type MessagePart, replay } from "../../src/state/index.ts";
import { ChatItemView } from "../../src/ui/conversation/ChatItemView.tsx";
import { QueueDragProvider } from "../../src/ui/conversation/queue-drag.tsx";
import { ToastProvider } from "../../src/ui/toast.tsx";
import { frame } from "../state/events.ts";

const S = "secretary";
const at = (s: number) => `2026-11-25T10:00:${String(s).padStart(2, "0")}.000+08:00`;
const message = (seq: number, id: string, speaker: "user" | "agent", parts: MessagePart[]): EventFrame =>
  frame(S, seq, "message", { message: { id, conversation: S, speaker, time: at(seq), parts } });
const text = (t: string): MessagePart => ({ type: "text", text: t });

const render = (item: ChatItem, onDetail?: (id: string) => void) =>
  renderToStaticMarkup(createElement(ToastProvider, null, createElement(ChatItemView, { item, actions: onDetail ? { onDetail } : {} })));

/** "复制"按钮那一段 */
const COPY_BUTTON = '<button type="button" class="msg-copy" title="复制整条消息"><span class="icon" data-icon="copy" aria-hidden="true">';

describe("聊天里的\"复制\"", () => {
  test("用户消息：气泡下面单独一行，在时间前面；图标加\"复制\"两个字", () => {
    const [item] = chatItems(replay([message(1, "u1", "user", [text("每个月 8 号早上九点提醒我交房租")])]), S);
    const html = render(item!, () => {});
    expect(html).toContain(`<div class="msg-acts">${COPY_BUTTON}`);
    expect(html).toContain('<span class="msg-copy-text" aria-live="polite">复制</span>');
    expect(html.indexOf('class="bubble"')).toBeLessThan(html.indexOf("msg-acts"));
    expect(html.indexOf("msg-acts")).toBeLessThan(html.indexOf("msg-meta"));
  });

  test("一段的回复：气泡底下那一行只有\"复制\"（没有收起、详情）", () => {
    const [item] = chatItems(replay([message(1, "a1", "agent", [text("好，已暂停。")])]), S);
    const html = render(item!, () => {});
    expect(html).toContain(`<div class="bubble-more">${COPY_BUTTON}`);
    expect(html).not.toContain("收起");
    expect(html).not.toContain("详情");
  });

  test("多段的回复：\"复制\"排在\"收起 ▴\"\"详情 ›\"前面，同一行", () => {
    const [item] = chatItems(replay([message(1, "a1", "agent", [text("九月三张卡在吃上一共花了 ¥3,412.60。\n\n- 外卖 ¥1,286.00")])]), S);
    const html = render(item!, () => {});
    const row = /<div class="bubble-more">(.*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(row.startsWith(COPY_BUTTON)).toBe(true);
    expect(row.indexOf("复制")).toBeLessThan(row.indexOf("收起 ▴"));
    expect(row.indexOf("收起 ▴")).toBeLessThan(row.indexOf("详情 ›"));
  });

  test("排队中的消息（虚线气泡）没有\"复制\"", () => {
    const queue = [{ message: { id: "q-1", conversation: S, speaker: "user" as const, time: at(1), parts: [text("再订餐厅")] }, idempotencyKey: "k-q" }];
    const [item] = chatItems(replay([frame(S, 1, "turn_start", { inputMessageId: "m-x" }), frame(S, 2, "message_queue", { change: "queued", messageIds: [], queue })]), S).filter((it) => it.kind === "user");
    const html = renderToStaticMarkup(
      createElement(ToastProvider, null, createElement(QueueDragProvider, { ids: ["q-1"], root: createRef<HTMLElement>(), onRemove: () => {}, onReorder: () => {} }, createElement(ChatItemView, { item: item!, actions: {} }))),
    );
    expect(html).toContain("msg-queued");
    expect(html).not.toContain("msg-copy");
  });
});

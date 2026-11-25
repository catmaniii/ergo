// 聊天里每条消息下面的"复制"：一点把这条消息的原文整条复制下来（手机长按、电脑右键照旧是系统的选字，能只复制一部分）。
// 哪些有：用户发的消息、agent 的回复。语音（长按菜单里有"复制文字"）、收成一行的那几种（思考、工具调用组、卡片、系统说明……）、
// 排队中的消息、正在出字的回复没有。
// 复制什么：原文——agent 的回复是模型写的 Markdown 原文（和 ChatGPT、Claude 网页一样），用户消息是当时打的字；
// 一条里有几段文字的按先后接起来，段与段空一行。图片、文件、引用的卡片不复制；一条消息只有附件、没有字时没有"复制"。
import type { ChatItem } from "./chat-items.ts";
import type { MessagePart } from "./protocol.ts";

/** 几段文字接成要复制的那一段：每段去掉开头的空行和结尾的空白，空的不算，段与段空一行；一段字都没有是 undefined */
export function copyTextOfParts(parts: readonly MessagePart[]): string | undefined {
  const texts = parts.flatMap((p) => (p.type === "text" ? [p.text.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd()] : [])).filter((s) => s !== "");
  return texts.length > 0 ? texts.join("\n\n") : undefined;
}

/** 这一条下面的"复制"复制什么；没有"复制"的（见文件开头）是 undefined */
export function chatItemCopyText(item: ChatItem): string | undefined {
  if (item.kind === "user") return item.queued || item.letter ? undefined : copyTextOfParts(item.message.parts);
  if (item.kind === "reply") return item.streaming || item.broken ? undefined : copyTextOfParts(item.parts);
  return undefined;
}

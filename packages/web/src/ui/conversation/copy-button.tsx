// 聊天里每条消息下面的"复制"（复制什么由状态层的 chatItemCopyText 给出，state/chat-copy.ts）：小、灰、不抢眼，
// 一个复制图标加"复制"两个字；手机、电脑都一直显示（手机没有悬停）。
// agent 的回复：在气泡底下那一行（AssistantBubble 的 .bubble-more），排在"收起 ▴""详情 ›"前面；
// 用户的消息：气泡下面单独一行，靠右和气泡对齐（.msg-acts）。
// 点了：复制成了，图标换成勾、字换成"已复制"，COPIED_MS 后变回来，不弹提示；复制失败才弹"复制失败"。
// 复制走 app/clipboard.ts（两个 App 的网页里 clipboard 不行时退回老办法）。
// 点它不算点了整条：用户气泡点整条打开详情，这里拦下冒泡，不顺手打开详情。
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { copyText } from "../../app/clipboard.ts";
import { t } from "../../state/index.ts";
import { Icon } from "../icons.tsx";
import { useToast } from "../toast.tsx";

/** "已复制"留多久再变回"复制" */
export const COPIED_MS = 1500;

export function CopyButton({ text }: { text: string }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (e: MouseEvent) => {
    e.stopPropagation();
    void copyText(text).then((ok) => {
      if (!ok) {
        toast(t("ui.copyMessage.failed"));
        return;
      }
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    });
  };
  return (
    <button type="button" className={`msg-copy${copied ? " msg-copied" : ""}`} title={t("ui.copyMessage.hint")} onClick={copy}>
      <Icon name={copied ? "check" : "copy"} />
      <span className="msg-copy-text" aria-live="polite">
        {copied ? t("ui.copyMessage.copied") : t("ui.copyMessage.copy")}
      </span>
    </button>
  );
}

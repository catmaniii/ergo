// 撤回之后放进新分支上下文的那段话（477，撤回说明）：被放弃的那段在外面真做过事时，守护进程按固定写法拼好，不经过模型——
// 用户撤回了后面那段对话（那段不算数，不用接着做）；那段里已经做了、撤回收不回来的事逐条列出（工具的名字——没登记的用工具 id——和
// 效果记录的摘要，标对外 / 本机，不写完整参数）；这些已经发生了，用户没再要求就别重复做。
// 那段什么都没做（没有效果记录，或者全是只看的）就没有这段话：新分支的上下文和回退点之前一模一样。
// 给模型看的话照旧用中文（guard/model-language.ts），工具的名字由调用方在中文下取。
import { oneLine } from "../util/text.ts";

/** 撤回说明里的一件事：工具的名字、效果摘要、本机还是对外 */
export interface RollbackNoteItem {
  title: string;
  summary: string;
  scope: "local" | "external";
}

/** 一件事的效果摘要最多写多少字（不写完整参数） */
const SUMMARY_MAX = 200;

/** 拼撤回说明；一件事都没有是 undefined（什么都不放） */
export function rollbackNote(items: readonly RollbackNoteItem[]): string | undefined {
  if (items.length === 0) return undefined;
  // @i18n-ignore-start model：交给模型的话
  const lines = items.map((e) => {
    const summary = oneLine(e.summary, SUMMARY_MAX);
    return `- （${e.scope === "external" ? "对外" : "本机"}）${e.title}${summary ? `：${summary}` : ""}`;
  });
  return ["【撤回】用户撤回了后面那段对话：那段不算数，不用接着做。", "那段里下面这些事已经做了，撤回收不回来：", ...lines, "这些已经发生了，用户没再要求就别重复做。"].join("\n");
  // @i18n-ignore-end
}

// 编辑系统提示词时"从文件导入"在状态层的那一半（设置 · 系统提示词的编辑页、各 agent 的 ⚙ 里单独的提示词共用）：纯函数。
// 选的是这台设备上的文件（电脑上是本地文件，手机 App 里是手机上的文件），网页自己读，不经守护进程。
// 这里是多大算太大、选文件框筛什么、各种情况怎么说；解码（要用 TextDecoder）在 app/prompt-file.ts。
// 读出来的文字替换编辑框里的内容，和粘贴一样还没保存：占位符写错照样就地提示，点"保存"才生效。
import { t } from "./protocol.ts";

/** 文件最大多少字节（200 KB）：系统提示词再长也到不了这么多，超过了多半是选错了文件 */
export const PROMPT_FILE_MAX_BYTES = 200 * 1024;

/**
 * 选文件框筛哪些类型。电脑上只列 .md、.txt 这类（选择框里还能换成"所有文件"）；手机 App 里不筛：
 * 安卓不认 .md 的类型（常报成 application/octet-stream），筛了反而选不到，读进来再判是不是文本
 */
export function promptFileAccept(inApp: boolean): string | undefined {
  return inApp ? undefined : ".md,.markdown,.txt,text/plain,text/markdown";
}

/** 读文件的结果：读出来的文字，或者为什么没填进去 */
export type PromptFileRead = { ok: true; text: string } | { ok: false; problem: string };

/** 为什么没填进去 */
export type PromptFileProblem = "binary" | "notUtf8" | "empty";

/** 文件太大：还没读就能说 */
export function promptFileTooBig(file: { name: string; size: number }): string | undefined {
  if (file.size <= PROMPT_FILE_MAX_BYTES) return undefined;
  return t("state.promptFile.tooBig", { name: file.name, size: kb(file.size), max: kb(PROMPT_FILE_MAX_BYTES) });
}

const kb = (bytes: number): string => String(Math.ceil(bytes / 1024));

/** 不是文本、不是 UTF-8、空的：怎么说（取的时候现拼，跟着当前语言） */
export function promptFileProblemText(name: string, problem: PromptFileProblem): string {
  switch (problem) {
    case "binary":
      return t("state.promptFile.binary", { name });
    case "notUtf8":
      return t("state.promptFile.notUtf8", { name });
    case "empty":
      return t("state.promptFile.empty", { name });
  }
}

/** 按 UTF-8 解出来的乱码（U+FFFD，不算原文里本来写着的）占多少才算"不是 UTF-8"：至少 3 个，或者超过 1% */
export function promptFileGarbled(garbled: number, length: number): boolean {
  return garbled > 0 && (garbled >= 3 || garbled >= length * 0.01);
}

/** 解出来的文字换成编辑框里的：去掉开头的 BOM，换行统一成 \n；有 NUL 的是二进制，只有空白的算空 */
export function promptFileText(name: string, decoded: string): PromptFileRead {
  const text = decoded.replace(/^﻿/u, "").replace(/\r\n?/gu, "\n");
  if (text.includes("\u0000")) return { ok: false, problem: promptFileProblemText(name, "binary") };
  if (text.trim() === "") return { ok: false, problem: promptFileProblemText(name, "empty") };
  return { ok: true, text };
}

/** 文件读不了（浏览器报错） */
export function promptFileReadFailed(name: string, reason: string): string {
  return t("state.promptFile.readFailed", { name, reason });
}

/** 导入之后编辑框旁边那一句：换成了哪个文件的内容、还没保存（和现在用的一样时说不用保存） */
export function promptImportedNote(name: string, changed: boolean): string {
  return changed ? t("state.promptFile.imported", { name }) : t("state.promptFile.importedSame", { name });
}

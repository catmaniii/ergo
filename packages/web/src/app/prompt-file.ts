// 编辑系统提示词时"从文件导入"：把选中文件的字节解成编辑框里的文字（要用 TextDecoder，所以不在状态层；怎么判、怎么说在
// state/prompt-file.ts）。按 UTF-8 读：去掉开头的 BOM，换行统一成 \n；带 BOM 的 UTF-16（记事本存的"Unicode"）也认。
// 太大的、有 NUL 字节的、按 UTF-8 解出大段乱码的（多半是 GBK 这类别的编码）、空的不填进去，说清为什么。
// 不碰页面的全局变量，测试在 Node 里跑（test/app/prompt-file.test.ts）。
import { promptFileGarbled, promptFileProblemText, type PromptFileRead, promptFileText, promptFileTooBig } from "../state/index.ts";

/** 选中文件的字节 → 编辑框里的文字，或者为什么没填进去 */
export function decodePromptFile(name: string, bytes: Uint8Array): PromptFileRead {
  const big = promptFileTooBig({ name, size: bytes.length });
  if (big) return { ok: false, problem: big };
  const utf16 = utf16Of(bytes);
  if (utf16) return promptFileText(name, new TextDecoder(utf16).decode(bytes));
  if (bytes.includes(0)) return { ok: false, problem: promptFileProblemText(name, "binary") };
  const text = new TextDecoder("utf-8").decode(bytes);
  // 原文里本来就写着的 U+FFFD（UTF-8 是 EF BF BD）不算乱码
  if (promptFileGarbled(countChar(text, "�") - countReplacementBytes(bytes), text.length)) return { ok: false, problem: promptFileProblemText(name, "notUtf8") };
  return promptFileText(name, text);
}

/** 带 BOM 的 UTF-16：FF FE 是小端，FE FF 是大端 */
function utf16Of(bytes: Uint8Array): "utf-16le" | "utf-16be" | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return undefined;
}

function countChar(text: string, ch: string): number {
  let n = 0;
  for (let i = text.indexOf(ch); i !== -1; i = text.indexOf(ch, i + 1)) n++;
  return n;
}

/** 原文里写着的 U+FFFD 有几个 */
function countReplacementBytes(bytes: Uint8Array): number {
  let n = 0;
  for (let i = bytes.indexOf(0xef); i !== -1 && i + 2 < bytes.length; i = bytes.indexOf(0xef, i + 1)) {
    if (bytes[i + 1] === 0xbf && bytes[i + 2] === 0xbd) n++;
  }
  return n;
}

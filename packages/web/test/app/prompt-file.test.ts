// 编辑系统提示词时"从文件导入"：选中文件的字节怎么变成编辑框里的文字——按 UTF-8 读、去掉 BOM、换行统一成 \n，
// 带 BOM 的 UTF-16 也认；太大、有 NUL、按 UTF-8 解出大段乱码（GBK 这类）、空的不填进去，说清是哪个文件、为什么。
// 选文件框筛什么：电脑上筛 .md、.txt，手机 App 里不筛（安卓不认 .md 的类型）。
import { describe, expect, test } from "vitest";
import { decodePromptFile } from "../../src/app/prompt-file.ts";
import { PROMPT_FILE_MAX_BYTES, promptFileAccept, promptFileGarbled, promptFileTooBig, promptImportedNote } from "../../src/state/index.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);

describe("读成编辑框里的文字", () => {
  test("UTF-8：原样，Windows 的换行和老 Mac 的换行都换成 \\n", () => {
    expect(decodePromptFile("a.md", utf8("你是「{{名字}}」。\r\n回答简洁。\r第三行\n"))).toEqual({ ok: true, text: "你是「{{名字}}」。\n回答简洁。\n第三行\n" });
  });

  test("带 BOM 的去掉 BOM", () => {
    expect(decodePromptFile("a.md", new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("# 前缀")]))).toEqual({ ok: true, text: "# 前缀" });
  });

  test("带 BOM 的 UTF-16（记事本存的「Unicode」）也认，小端大端都行", () => {
    const le = new Uint8Array([0xff, 0xfe, 0x60, 0x4f, 0x7d, 0x59, 0x0d, 0x00, 0x0a, 0x00, 0x41, 0x00]);
    expect(decodePromptFile("a.txt", le)).toEqual({ ok: true, text: "你好\nA" });
    const be = new Uint8Array([0xfe, 0xff, 0x4f, 0x60, 0x59, 0x7d]);
    expect(decodePromptFile("a.txt", be)).toEqual({ ok: true, text: "你好" });
  });

  test("有 NUL 字节的不是文本：说是哪个文件、不填进去", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const read = decodePromptFile("头像.png", png);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.problem).toContain("「头像.png」不是文本文件");
  });

  test("GBK 写的中文按 UTF-8 解是一片乱码：说多半不是 UTF-8、另存再导入", () => {
    // "你是用户的个人助理" 的 GBK 编码
    const gbk = new Uint8Array([0xc4, 0xe3, 0xca, 0xc7, 0xd3, 0xc3, 0xbb, 0xa7, 0xb5, 0xc4, 0xb8, 0xf6, 0xc8, 0xcb, 0xd6, 0xfa, 0xc0, 0xed]);
    const read = decodePromptFile("旧提示.txt", gbk);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.problem).toContain("多半不是 UTF-8 编码");
  });

  test("长文里只坏了一个字节：照收（那个字显示成 �，用户看得到），原文里本来写着的 � 不算乱码", () => {
    const long = utf8(`${"正常的一行提示词。\n".repeat(50)}`);
    const broken = new Uint8Array([...long, 0xff, ...utf8("结尾")]);
    const read = decodePromptFile("a.md", broken);
    expect(read.ok && read.text.endsWith("�结尾")).toBe(true);
    expect(decodePromptFile("a.md", utf8("占位 ��� 三个"))).toEqual({ ok: true, text: "占位 ��� 三个" });
  });

  test("空的、只有空白的不填进去", () => {
    for (const bytes of [new Uint8Array(), new Uint8Array([0xef, 0xbb, 0xbf]), utf8("  \r\n\n ")]) {
      const read = decodePromptFile("空.md", bytes);
      expect(!read.ok && read.problem).toBe("「空.md」是空的，没有填进去。");
    }
  });

  test("超过 200 KB 的不读：说有多大、上限多少", () => {
    const read = decodePromptFile("大.md", new Uint8Array(PROMPT_FILE_MAX_BYTES + 1).fill(0x61));
    expect(!read.ok && read.problem).toContain("「大.md」有 201 KB，超过了 200 KB");
    expect(decodePromptFile("刚好.md", new Uint8Array(PROMPT_FILE_MAX_BYTES).fill(0x61)).ok).toBe(true);
  });
});

describe("说法和筛选", () => {
  test("还没读就能说太大", () => {
    expect(promptFileTooBig({ name: "a.md", size: 1024 })).toBeUndefined();
    expect(promptFileTooBig({ name: "录音.m4a", size: 3 * 1024 * 1024 })).toContain("「录音.m4a」有 3072 KB");
  });

  test("乱码多少算不是 UTF-8：至少 3 个，或者超过 1%", () => {
    expect(promptFileGarbled(0, 10)).toBe(false);
    expect(promptFileGarbled(1, 1000)).toBe(false);
    expect(promptFileGarbled(2, 1000)).toBe(false);
    expect(promptFileGarbled(3, 1000)).toBe(true);
    expect(promptFileGarbled(1, 50)).toBe(true);
  });

  test("电脑上筛 .md、.txt；手机 App 里不筛", () => {
    expect(promptFileAccept(false)).toBe(".md,.markdown,.txt,text/plain,text/markdown");
    expect(promptFileAccept(true)).toBeUndefined();
  });

  test("导入之后那一句：改了说还没保存，和现在一样说不用保存", () => {
    expect(promptImportedNote("我的提示.md", true)).toBe("已换成「我的提示.md」的内容，还没保存：看一下没问题再点「保存」。");
    expect(promptImportedNote("我的提示.md", false)).toBe("「我的提示.md」的内容和现在用的一样，不用保存。");
  });
});

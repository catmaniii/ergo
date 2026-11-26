// 前端协议的指纹（484）：网页构建时写进 index.html，守护进程启动时算自己的，对不上（协议改了还没重启）就照旧发启动时那一版网页。
// 要的是：同样的源码算出同样的值（和构建时间、机器、对象里键的先后无关），协议真的变了（加方法、改参数 schema、加事件类型、
// 改哪些要幂等键、升协议版本号）就变。
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  EVENT_TYPES,
  fingerprintOf,
  fnv1a64,
  METHODS,
  PROTOCOL_FINGERPRINT_META,
  protocolFingerprint,
  protocolFingerprintInHtml,
  protocolFingerprintMeta,
  type ProtocolShape,
  protocolShape,
  webVersionInHtml,
  webVersionMeta,
} from "../src/index.ts";

/** 照定义一个字节一个字节地算（BigInt），和实现对照 */
function byBytes(text: string): string {
  let h = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(text, "utf8")) h = ((h ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, "0");
}

/** 一个页面，<head> 里放给的几行 */
function page(head: string): string {
  return `<!doctype html><html><head>\n    ${head}\n    <title>二狗</title></head><body><div id="root"></div></body></html>`;
}

describe("协议的指纹", () => {
  it("FNV-1a 64 位：和标准的测试值一样（按 UTF-8 字节）", () => {
    expect(fnv1a64("")).toBe("cbf29ce484222325");
    expect(fnv1a64("a")).toBe("af63dc4c8601ec8c");
    expect(fnv1a64("foobar")).toBe("85944171f73967e8");
    // 汉字、四字节的字按 UTF-8 的字节算（和 Node 的 Buffer 编出来的一样），不按 UTF-16
    for (const text of ["二狗", "把记忆还给你", "é", "😀 emoji", "rename_project"]) expect(fnv1a64(text)).toBe(byBytes(text));
  });

  it("写成确定的 JSON：键按字典序，undefined 和函数不写，TypeBox 不可枚举的 ~kind 不在里面", () => {
    expect(canonicalJson({ b: 1, a: [1, "x", null], c: undefined, d: () => 1 })).toBe('{"a":[1,"x",null],"b":1}');
    expect(canonicalJson({ a: { z: true, y: false } })).toBe(canonicalJson({ a: { y: false, z: true } }));
    const schema = Object.defineProperty({ type: "string" }, "~kind", { value: "String", enumerable: false });
    expect(canonicalJson(schema)).toBe('{"type":"string"}');
  });

  it("同样的源码算出同样的值：再算一遍、键换个先后都一样；16 位十六进制", () => {
    const fp = protocolFingerprint();
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(fingerprintOf(protocolShape())).toBe(fp);
    const shape = protocolShape();
    const reordered: ProtocolShape = { eventTypes: shape.eventTypes, idempotent: shape.idempotent, methods: Object.fromEntries(Object.entries(shape.methods).toReversed()), protocolVersion: shape.protocolVersion };
    expect(fingerprintOf(reordered)).toBe(fp);
  });

  it("算进去的是方法名和参数 schema、要幂等键的方法、事件类型、协议版本号", () => {
    const shape = protocolShape();
    expect(Object.keys(shape.methods)).toContain(METHODS.renameProject);
    expect(shape.methods[METHODS.renameProject]).toMatchObject({ type: "object", required: ["projectId", "name"] });
    expect(shape.idempotent).toContain(METHODS.renameProject);
    expect(shape.eventTypes).toContain(EVENT_TYPES.webVersion);
  });

  it("协议真的变了就变：少一个方法（旧守护进程不认 rename_project）、参数 schema 改了、多一种事件、幂等键要求变了、版本号升了", () => {
    const base = protocolShape();
    const fp = fingerprintOf(base);
    const { [METHODS.renameProject]: _gone, ...older } = base.methods;
    expect(fingerprintOf({ ...base, methods: older })).not.toBe(fp);
    const loosened = { ...base.methods, [METHODS.renameProject]: { type: "object", required: ["projectId"], properties: {} } };
    expect(fingerprintOf({ ...base, methods: loosened })).not.toBe(fp);
    expect(fingerprintOf({ ...base, eventTypes: [...base.eventTypes, "something_new"] })).not.toBe(fp);
    expect(fingerprintOf({ ...base, idempotent: base.idempotent.filter((m) => m !== METHODS.renameProject) })).not.toBe(fp);
    expect(fingerprintOf({ ...base, protocolVersion: base.protocolVersion + 1 })).not.toBe(fp);
  });

  it("写进 <head> 的那一行认得出来，和网页版本号的 meta 互不干扰；没有指纹（以前构建的）是不知道", () => {
    const both = page(`${webVersionMeta("3f9a0c12d4e5b678")}\n    ${protocolFingerprintMeta("0123456789abcdef")}`);
    expect(protocolFingerprintMeta("0123456789abcdef")).toBe(`<meta name="${PROTOCOL_FINGERPRINT_META}" content="0123456789abcdef" />`);
    expect(protocolFingerprintInHtml(both)).toBe("0123456789abcdef");
    expect(webVersionInHtml(both)).toBe("3f9a0c12d4e5b678");
    expect(protocolFingerprintInHtml(page(webVersionMeta("v1")))).toBeUndefined();
    // 正文里出现同样的字样不算
    expect(protocolFingerprintInHtml(`<html><head><title>x</title></head><body>${protocolFingerprintMeta("fake")}</body></html>`)).toBeUndefined();
  });
});

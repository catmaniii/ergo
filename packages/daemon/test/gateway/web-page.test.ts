// 网关发哪一份网页（484）：网页是单文件 index.html，build:web 换掉它、守护进程不重启。
// - 只改了界面（协议的指纹和守护进程的一样）：马上换上，推新版本号；
// - 协议改了（指纹不一样，守护进程还没重启）：不换，照旧发启动时那一份，日志里说重启后再用新版；
// - 启动时盘上那份就对不上：照发，日志写清楚，之后照以前盘上是什么发什么；
// - 文件不在（正在重新构建）：照旧发上一份；从来没有是 undefined。
// 页面一律是临时目录里的假 index.html；"看一眼"的定时器用假时钟拨。
import fs from "node:fs";
import path from "node:path";
import { protocolFingerprintMeta, webVersionMeta } from "@ergo/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openWebPage, type WebPage } from "../../src/gateway/web-page.ts";
import { makeTempDir } from "../helpers/temp-dir.ts";

/** 守护进程自己的协议指纹（测试里随便定一个） */
const OWN = "0a1b2c3d4e5f6789";
const OTHER = "ffffeeeeddddcccc";
const POLL_MS = 50;

/** 一个带版本号、协议指纹的假页面；fingerprint 为 null 是没写指纹（以前构建的） */
const pageOf = (version: string, fingerprint: string | null) =>
  `<!doctype html><html><head>${webVersionMeta(version)}${fingerprint === null ? "" : protocolFingerprintMeta(fingerprint)}<title>二狗测试页 ${version}</title></head><body></body></html>\n`;

let file: string;
let logs: string[];
let pushed: string[];
let opened: WebPage[];
/** 写盘之后把修改时间往后拨（同一毫秒里写两次也认得出换了） */
let tick = 0;
function write(html: string): void {
  fs.writeFileSync(file, html);
  tick += 10;
  const at = new Date(Date.now() + tick * 1000);
  fs.utimesSync(file, at, at);
}

function open(): WebPage {
  const page = openWebPage(file, { fingerprint: OWN, pollMs: POLL_MS, onChange: (v) => pushed.push(v), log: (line) => logs.push(line) });
  opened.push(page);
  return page;
}
const served = (page: WebPage) => page.current()?.page.toString("utf8");

beforeEach(() => {
  file = path.join(makeTempDir("ergo-web-page-"), "index.html");
  logs = [];
  pushed = [];
  opened = [];
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(() => {
  for (const page of opened) page.close();
  vi.useRealTimers();
});

describe("网关发哪一份网页", () => {
  it("只改了界面（指纹一样）：马上换上，发的、问到的版本号都是新的，推一次；启动时对得上不写日志", () => {
    write(pageOf("v1", OWN));
    const page = open();
    expect(page.current()).toMatchObject({ version: "v1", fingerprint: OWN });
    write(pageOf("v2", OWN));
    expect(served(page)).toBe(pageOf("v2", OWN));
    expect(page.current()?.version).toBe("v2");
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(pushed).toEqual(["v2"]);
    expect(logs).toEqual([]);
  });

  it("协议改了（指纹不一样）：不换，照旧发启动时那一份、版本号不变、不推，日志里说重启后再用新版；之后只改界面的那份照样换上", () => {
    write(pageOf("v1", OWN));
    const page = open();
    write(pageOf("v2-new-protocol", OTHER));
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(served(page)).toBe(pageOf("v1", OWN));
    expect(page.current()?.version).toBe("v1");
    expect(pushed).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("网页换了新版");
    expect(logs[0]).toContain("协议和正在运行的守护进程对不上");
    expect(logs[0]).toContain("重启后再用新版");
    expect(logs[0]).toContain(OTHER);
    expect(logs[0]).toContain(OWN);
    // 同一份不再写日志
    page.current();
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(logs).toHaveLength(1);
    // 再构建出和守护进程同一套协议的（比如把代码切回来）：换上、推
    write(pageOf("v3", OWN));
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(served(page)).toBe(pageOf("v3", OWN));
    expect(pushed).toEqual(["v3"]);
  });

  it("盘上的没写指纹（写到一半的、以前构建的）而现在发的对得上：同样不换", () => {
    write(pageOf("v1", OWN));
    const page = open();
    write("<!doctype html><html><he");
    expect(served(page)).toBe(pageOf("v1", OWN));
    write(pageOf("old-build", null));
    expect(served(page)).toBe(pageOf("v1", OWN));
    expect(pushed).toEqual([]);
  });

  it("启动时盘上那份就对不上（先起了守护进程、后切了代码再构建）：照发，日志写清楚；之后照以前盘上是什么发什么", () => {
    write(pageOf("v1-other", OTHER));
    const page = open();
    expect(served(page)).toBe(pageOf("v1-other", OTHER));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("启动时盘上的网页");
    expect(logs[0]).toContain("照旧发这份");
    write(pageOf("v2-other", OTHER));
    expect(served(page)).toBe(pageOf("v2-other", OTHER));
    write(pageOf("v3", OWN));
    expect(served(page)).toBe(pageOf("v3", OWN));
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(pushed).toEqual(["v3"]);
    expect(logs).toHaveLength(1);
  });

  it("以前构建的页面（没写指纹）启动时照发，之后换成别的照以前换", () => {
    write(pageOf("old", null));
    const page = open();
    expect(page.current()?.version).toBe("old");
    write(pageOf("new", OWN));
    expect(page.current()?.version).toBe("new");
  });

  it("文件不在（正在重新构建）：照旧发上一份；从来没构建过是 undefined，构建出来了就发", () => {
    write(pageOf("v1", OWN));
    const page = open();
    fs.rmSync(file);
    expect(served(page)).toBe(pageOf("v1", OWN));
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(pushed).toEqual([]);

    file = path.join(makeTempDir("ergo-web-page-none-"), "index.html");
    const none = open();
    expect(none.current()).toBeUndefined();
    write(pageOf("first", OWN));
    expect(none.current()?.version).toBe("first");
  });
});

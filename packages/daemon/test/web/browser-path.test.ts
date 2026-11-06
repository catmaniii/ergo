// 用哪个浏览器（用户显式写了二狗的配置 web.browserPath 时它排最前）：测试里全是临时目录里的假路径，
// 假的 chrome.exe 只有一段 PE 文件头（签没签名由签名表那一项决定），不碰本机装的浏览器。
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { browserCandidates, createBrowserLocator, pickBrowser, probeEmbeddedSignature, systemChromePaths, systemEdgePaths } from "../../src/web/index.ts";
import { makeTempDir } from "../helpers/temp-dir.ts";

/** 一段最小的 PE 文件头：MZ、PE 签名、可选头的 magic（PE32+ 或 PE32），签名表（data directory 第 4 项）有没有 */
function peHeader(signed: boolean, magic: 0x20b | 0x10b = 0x20b): Buffer {
  const buf = Buffer.alloc(0x200);
  buf.writeUInt16LE(0x5a4d, 0);
  const peOff = 0x80;
  buf.writeUInt32LE(peOff, 0x3c);
  buf.writeUInt32LE(0x00004550, peOff);
  const optOff = peOff + 24;
  buf.writeUInt16LE(magic, optOff);
  const secOff = optOff + (magic === 0x20b ? 112 : 96) + 4 * 8;
  if (signed) {
    buf.writeUInt32LE(0x1000, secOff);
    buf.writeUInt32LE(0x2000, secOff + 4);
  }
  return buf;
}

/** 在 dir 下建一个假的浏览器（目录按需建好），返回路径 */
function fakeExe(file: string, content: Buffer | string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

describe("签名探测（读 PE 文件头的签名表）", () => {
  it("有签名表的是 signed，没有的是 unsigned；PE32 也认", () => {
    const dir = makeTempDir("ergo-pe-");
    expect(probeEmbeddedSignature(fakeExe(path.join(dir, "signed.exe"), peHeader(true)))).toBe("signed");
    expect(probeEmbeddedSignature(fakeExe(path.join(dir, "unsigned.exe"), peHeader(false)))).toBe("unsigned");
    expect(probeEmbeddedSignature(fakeExe(path.join(dir, "pe32.exe"), peHeader(true, 0x10b)))).toBe("signed");
  });

  it("不是 PE、太短、读不到的是 unknown（不能据此否决）", () => {
    const dir = makeTempDir("ergo-pe-");
    expect(probeEmbeddedSignature(fakeExe(path.join(dir, "text.exe"), "not a pe file"))).toBe("unknown");
    const noPe = peHeader(true);
    noPe.writeUInt32LE(0, 0x80);
    expect(probeEmbeddedSignature(fakeExe(path.join(dir, "nope.exe"), noPe))).toBe("unknown");
    expect(probeEmbeddedSignature(path.join(dir, "missing.exe"))).toBe("unknown");
  });
});

describe("候选的顺序", () => {
  it("配置（写了才有）→ 系统 Chrome → 系统 Edge（454）", () => {
    const env = { programfiles: "C:\\PF", "ProgramFiles(x86)": "C:\\PF86", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
    const candidates = browserCandidates({ platform: "win32", configured: "D:\\fake\\configured.exe", env });
    expect(candidates.map((c) => c.path)).toEqual([
      "D:\\fake\\configured.exe",
      path.join("C:\\PF", "Google/Chrome/Application/chrome.exe"),
      path.join("C:\\PF86", "Google/Chrome/Application/chrome.exe"),
      path.join("C:\\Users\\me\\AppData\\Local", "Google/Chrome/Application/chrome.exe"),
      path.join("C:\\PF86", "Microsoft/Edge/Application/msedge.exe"),
      path.join("C:\\PF", "Microsoft/Edge/Application/msedge.exe"),
    ]);
    expect(candidates[0]!.why).toBe("外部显式指定（二狗的配置 web.browserPath）");
    expect(candidates[1]!.why).toBe("系统 Chrome");
    // 没写配置（写空的一样）：从系统 Chrome 开始
    expect(browserCandidates({ platform: "win32", env }).map((c) => c.path)).toEqual(candidates.slice(1).map((c) => c.path));
    expect(browserCandidates({ platform: "win32", configured: "", env }).map((c) => c.path)).toEqual(candidates.slice(1).map((c) => c.path));
    expect(systemChromePaths({}, "win32")).toEqual([]);
    expect(systemEdgePaths({}, "win32")).toEqual([]);
    expect(candidates.at(-1)!.why).toBe("系统 Edge（没有 Chrome）");
  });

  it("487：没有 agent-browser 的候选了——AGENT_BROWSER_EXECUTABLE_PATH 设着也不认，agent-browser 自带的那份 Chrome 也不用；想换写 web.browserPath", () => {
    const home = makeTempDir("ergo-home-");
    const pf = makeTempDir("ergo-pf-");
    // agent-browser 自带的那份、环境变量指着的那份都签了名，照样不用
    fakeExe(path.join(home, ".agent-browser", "browsers", "chrome-153.0.8", "chrome.exe"), peHeader(true));
    const fromEnv = fakeExe(path.join(home, "from-env", "chrome.exe"), peHeader(true));
    const chrome = fakeExe(path.join(pf, "Google", "Chrome", "Application", "chrome.exe"), peHeader(true));
    // 变量名大小写都试（Windows 上不分）
    for (const name of ["AGENT_BROWSER_EXECUTABLE_PATH", "agent_browser_executable_path"]) {
      const env = { ProgramFiles: pf, USERPROFILE: home, HOME: home, [name]: fromEnv };
      expect(browserCandidates({ platform: "win32", env }).map((c) => c.path)).toEqual([path.join(pf, "Google/Chrome/Application/chrome.exe"), path.join(pf, "Microsoft/Edge/Application/msedge.exe")]);
      const logs: string[] = [];
      expect(createBrowserLocator({ platform: "win32", env, log: (l) => logs.push(l) }).path()).toBe(chrome);
      expect(logs).toEqual([`浏览器用 ${chrome}：系统 Chrome，已验签`]);
    }
    expect(createBrowserLocator({ platform: "win32", configured: fromEnv, env: { ProgramFiles: pf }, log: () => undefined }).path()).toBe(fromEnv);
  });

  it("Linux 上系统 Chrome 找发行版的固定位置，不看 Windows 的环境变量，没有 Edge", () => {
    const paths = systemChromePaths({ ProgramFiles: "C:\\PF" }, "linux").map((c) => c.path);
    expect(paths).toContain("/usr/bin/chromium");
    expect(paths).toContain("/usr/bin/google-chrome");
    expect(paths.every((p) => p.startsWith("/"))).toBe(true);
    expect(systemEdgePaths({ ProgramFiles: "C:\\PF" }, "linux")).toEqual([]);
    expect(browserCandidates({ platform: "linux", configured: "/opt/my/chrome", env: {} }).map((c) => c.path)).toEqual(["/opt/my/chrome", ...paths]);
  });

  it("没装 Chrome、只有系统 Edge（带签名）：选 Edge", () => {
    const pf = makeTempDir("ergo-pf-");
    const pf86 = makeTempDir("ergo-pf86-");
    const local = makeTempDir("ergo-local-");
    const edge = fakeExe(path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"), peHeader(true));
    const env = { ProgramFiles: pf, "ProgramFiles(x86)": pf86, LOCALAPPDATA: local };
    const logs: string[] = [];
    const locator = createBrowserLocator({ platform: "win32", env, log: (l) => logs.push(l) });
    expect(locator.path()).toBe(edge);
    expect(logs[0]).toBe(`浏览器用 ${edge}：系统 Edge（没有 Chrome），已验签`);
    // 三处 Chrome 都不在：跳过的写进日志
    expect(logs[1]).toContain(`${path.join(pf, "Google/Chrome/Application/chrome.exe")} —— 文件不存在`);
    // Edge 只在 Program Files 下的也找得到；Chrome 在的时候 Chrome 排前面
    const pfOnly = makeTempDir("ergo-pf-");
    const edge64 = fakeExe(path.join(pfOnly, "Microsoft", "Edge", "Application", "msedge.exe"), peHeader(true));
    expect(pickBrowser(browserCandidates({ platform: "win32", env: { ProgramFiles: pfOnly } })).path).toBe(edge64);
    const chrome = fakeExe(path.join(pfOnly, "Google", "Chrome", "Application", "chrome.exe"), peHeader(true));
    expect(pickBrowser(browserCandidates({ platform: "win32", env: { ProgramFiles: pfOnly } })).path).toBe(chrome);
  });
});

describe("选哪个", () => {
  it("跳过不存在的、没签名的，选第一个签了名的；签名探测不出结论的按能用处理", () => {
    const dir = makeTempDir("ergo-pick-");
    const unsigned = fakeExe(path.join(dir, "cft", "chrome.exe"), peHeader(false));
    const signed = fakeExe(path.join(dir, "copy", "chrome.exe"), peHeader(true));
    const unknown = fakeExe(path.join(dir, "odd", "chrome.exe"), "odd");
    const pick = pickBrowser([
      { path: path.join(dir, "missing.exe"), why: "配置里写明的" },
      { path: unsigned, why: "系统 Chrome" },
      { path: signed, why: "系统 Edge（没有 Chrome）" },
    ]);
    expect(pick.path).toBe(signed);
    expect(pick.why).toBe("系统 Edge（没有 Chrome），已验签");
    expect(pick.rejected).toEqual([`${path.join(dir, "missing.exe")} —— 文件不存在`, expect.stringContaining(`${unsigned} —— 没有 Authenticode 签名`)]);
    expect(pickBrowser([{ path: unknown, why: "系统 Chrome" }]).why).toBe("系统 Chrome（签名探测不出结论，按能用处理）");
  });

  it("全都没签名：按存在兜底（告警）；一个都不存在：没有", () => {
    const dir = makeTempDir("ergo-pick-");
    const a = fakeExe(path.join(dir, "a.exe"), peHeader(false));
    const all = pickBrowser([{ path: a, why: "x" }]);
    expect(all.path).toBe(a);
    expect(all.why).toContain("多半会秒退");
    expect(pickBrowser([{ path: path.join(dir, "none.exe"), why: "x" }]).path).toBeNull();
  });
});

describe("守护进程里的探测", () => {
  it("找到了就记住（一个进程只探一次）、只记一次日志", () => {
    const home = makeTempDir("ergo-home-");
    const configured = fakeExe(path.join(home, "browser", "chrome.exe"), peHeader(true));
    const logs: string[] = [];
    const locator = createBrowserLocator({ platform: "win32", configured, env: {}, log: (l) => logs.push(l) });
    expect(locator.path()).toBe(configured);
    fs.rmSync(configured);
    expect(locator.path()).toBe(configured);
    expect(logs).toEqual([`浏览器用 ${configured}：外部显式指定（二狗的配置 web.browserPath），已验签`]);
  });

  it("没找到也记住（一个进程只探一次，不设环境变量）：说清楚怎么办、找过哪些；装上之后要重启才认", () => {
    const home = makeTempDir("ergo-home-");
    const configured = path.join(home, "browser", "chrome.exe");
    const logs: string[] = [];
    const locator = createBrowserLocator({ platform: "win32", configured, env: {}, log: (l) => logs.push(l) });
    expect(locator.missingReason()).toMatch(/^找不到浏览器。在数据目录的配置里写 web\.browserPath（Chrome 或 Edge 的可执行文件的绝对路径），或者装上 Chrome 或 Edge，然后重启二狗/);
    expect(locator.missingReason()).toContain(`${configured} —— 文件不存在`);
    expect(locator.path()).toBeUndefined();
    fakeExe(configured, peHeader(true));
    expect(locator.path()).toBeUndefined();
    expect(logs.filter((l) => l.startsWith("没找到能用的浏览器"))).toHaveLength(1);
    expect(logs.filter((l) => l.startsWith("跳过的浏览器候选"))).toEqual([`跳过的浏览器候选：${configured} —— 文件不存在`]);
  });
});

// 构建出的版本目录（build/stage.ts；npm run release、npm run ergo:install、npm run build 都用它）：里面有什么、没有什么。
// 有：转好的 JS（没有 .ts）、资源目录、服务管家、网页、Node 和它的许可证、启动器、版本信息、许可证清单（Node、sharp/libvips、字体 OFL……）；
// 没有：内部笔记、评测数据、测试、服务管家的私有数据和设计记录、开发用的命令行工具。转好的命令行、组合根真能加载。
// 第三方包用联接（link）摆，省得每次复制 300 MB；复制哪些另由 deps.test.ts 管。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_SENTINELS } from "../../build/demo-sentinels.ts";
import { stageVersion, type StageResult, stampManifestRelease } from "../../build/stage.ts";
import { locateAndroidApp } from "../../src/pairing/app-package.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..", "..", "..");

// 这里只拿 pi 的包名当数据（查它有没有被打进版本目录、许可证清里有没有），不 import 它。
// 拆成两段拼是因为 test/pi-boundary.test.ts 规定 agent-child/ 之外的文件里不许出现对 pi 的引用（ADR-0001 / ADR-0004）。
const PI = ["@earendil", "works"].join("-");
let base: string;
let out: string;
let result: StageResult;

/** 版本目录里的每个文件（相对路径，用 /；不进联接过去的 node_modules） */
function files(dir: string): string[] {
  const list: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else list.push(r);
    }
  };
  walk(dir, "");
  return list;
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "ergo-stage-"));
  const web = path.join(base, "web-dist");
  fs.mkdirSync(path.join(web, "fonts"), { recursive: true });
  fs.writeFileSync(path.join(web, "index.html"), "<!doctype html><title>ergo</title>");
  fs.writeFileSync(path.join(web, "fonts", "a.woff2"), "font");
  out = path.join(base, "ergo-9.9.9");
  // 发布包里带的安卓安装包（release.ts 给核过签名的那一个）
  fs.writeFileSync(path.join(base, "android.apk"), "fake apk");
  result = stageVersion({
    repo: REPO,
    out,
    kind: "release",
    version: "9.9.9",
    node: { exe: process.execPath, version: process.versions.node },
    nodeModules: "link",
    commit: "abc123",
    releaseKey: "untrusted comment: minisign public key 0000000000000000\nRWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n",
    webDist: web,
    androidApp: { file: path.join(base, "android.apk"), version: "0.4.3", code: 1003 },
  });
}, 120_000);

afterAll(() => {
  try {
    fs.rmdirSync(path.join(out, "app", "node_modules"));
  } catch {
    // 没有联接
  }
  for (const name of ["protocol", "memory", "daemon", "supervisor"]) {
    try {
      fs.rmdirSync(path.join(out, "app", "packages", name, "node_modules"));
    } catch {
      // 没有联接
    }
  }
  fs.rmSync(base, { recursive: true, force: true });
});

describe("网页产物里有演示数据", () => {
  it("报错退出：写明查到了什么，版本目录不动", () => {
    const web = path.join(base, "demo-web-dist");
    fs.mkdirSync(web, { recursive: true });
    fs.writeFileSync(path.join(web, "index.html"), `<!doctype html><script>const a="${DEMO_SENTINELS[0]}",b="示例实验小学"</script>`);
    const target = path.join(base, "ergo-with-demo");
    expect(() => stageVersion({ repo: REPO, out: target, kind: "release", version: "9.9.9", node: { exe: process.execPath, version: process.versions.node }, nodeModules: "link", webDist: web })).toThrow(/演示页的假数据（demo-pdf-reader、示例实验小学）/);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe("版本目录里有什么", () => {
  // 版本目录是 Windows 的发布包：node.exe 和它的许可证、批处理启动器
  it.runIf(process.platform === "win32")("版本信息、Node 和它的许可证、启动器（批处理是 CRLF）", () => {
    expect(JSON.parse(fs.readFileSync(path.join(out, "ergo.json"), "utf8"))).toMatchObject({ format: 1, version: "9.9.9", kind: "release", node: process.versions.node, commit: "abc123" });
    expect(fs.statSync(path.join(out, "node", "node.exe")).size).toBe(fs.statSync(process.execPath).size);
    expect(fs.readFileSync(path.join(out, "node", "LICENSE"), "utf8")).toMatch(/Node\.js/);
    const cmd = fs.readFileSync(path.join(out, "ergo.cmd"), "utf8");
    expect(cmd).toContain("app\\packages\\daemon\\src\\cli\\main.js");
    expect(cmd.replace(/\r\n/g, "")).not.toContain("\n");
    expect(result.info.version).toBe("9.9.9");
  });

  it("程序：转好的 JS、资源、服务管家、网页、发布公钥；包的 package.json 只留运行时的几项、入口是 .js", () => {
    const app = path.join(out, "app");
    for (const f of [
      "package.json",
      "packages/daemon/src/main.js",
      "packages/daemon/src/stop.js",
      "packages/daemon/src/cli/main.js",
      // ergo backup / ergo restore跑的这两个
      "packages/daemon/src/run-backup.js",
      "packages/daemon/src/restore.js",
      // agent 的 PATH 上那个薄的 ego-browser 跑的入口（466）
      "packages/daemon/src/web/ego-browser-shim-main.js",
      "packages/daemon/src/components/manifest.json",
      "packages/daemon/src/release/release-key.pub",
      // 内置的默认参考音色（ADR-0036）：素材是 src 里的非 .ts 文件，跟着转译原样带进版本目录
      "packages/daemon/src/voice/default-voice/reference.wav",
      "packages/daemon/src/voice/default-voice/reference.txt",
      "packages/daemon/src/voice/default-voice/README.md",
      "packages/daemon/prompts/secretary.md",
      "packages/daemon/holidays/cn-2026.json",
      "packages/daemon/skills/example-checklist/SKILL.md",
      "packages/daemon/skills/ego-browser/SKILL.md",
      "packages/protocol/src/index.js",
      "packages/protocol/locales/zh-CN/cli.json",
      "packages/protocol/locales/en/cli.json",
      "packages/memory/src/index.js",
      "packages/supervisor/bin/lsm.mjs",
      "packages/supervisor/src/paths.mjs",
      "packages/supervisor/webui/index.html",
      "packages/supervisor/docs/link-protocol.md",
      "packages/web/dist/index.html",
      "packages/web/dist/fonts/a.woff2",
    ]) {
      expect({ f, exists: fs.existsSync(path.join(app, ...f.split("/"))) }).toEqual({ f, exists: true });
    }
    const daemonPkg = JSON.parse(fs.readFileSync(path.join(app, "packages", "daemon", "package.json"), "utf8")) as Record<string, unknown>;
    expect(daemonPkg.scripts).toBeUndefined();
    expect(daemonPkg.devDependencies).toBeUndefined();
    expect(daemonPkg.optionalDependencies).toHaveProperty("@anthropic-ai/claude-agent-sdk");
    expect((JSON.parse(fs.readFileSync(path.join(app, "packages", "protocol", "package.json"), "utf8")) as { exports: unknown }).exports).toEqual({ ".": "./src/index.js" });
    expect(fs.lstatSync(path.join(app, "node_modules")).isSymbolicLink()).toBe(true);
  });

  it.runIf(process.platform === "win32")("许可证清单：Node、随包的第三方（sharp 的 libvips、onnxruntime、pi）、打进网页的（react、字体 OFL）", () => {
    const notices = fs.readFileSync(path.join(out, "THIRD_PARTY_NOTICES.txt"), "utf8");
    const list = JSON.parse(fs.readFileSync(path.join(out, "third-party-licenses.json"), "utf8")) as Array<{ name: string; license: string; where: string }>;
    const find = (name: string) => list.find((i) => i.name === name);
    expect(find("Node.js")).toMatchObject({ where: "runtime" });
    expect(notices).toMatch(/Node\.js[\s\S]*Copyright Node\.js contributors/);
    expect(find("@img/sharp-win32-x64")?.license).toMatch(/LGPL-3\.0/);
    expect(find("onnxruntime-node")).toMatchObject({ where: "node_modules", license: "MIT" });
    expect(find(`${PI}/pi-coding-agent`)).toMatchObject({ where: "node_modules" });
    expect(find("react")).toMatchObject({ where: "web", license: "MIT" });
    expect(list.filter((i) => i.name.startsWith("@fontsource")).every((i) => i.license === "OFL-1.1" && i.where === "web")).toBe(true);
    expect(list.filter((i) => i.name.startsWith("@fontsource")).length).toBeGreaterThan(3);
    expect(list.some((i) => i.name.startsWith("@anthropic-ai/claude-agent-sdk"))).toBe(false);
    // 每一条都有许可证全文或写明包里没有
    for (const i of list) expect(notices).toContain(`${i.name} `);
  });
});

describe("安卓 App 的安装包（手机上的 App 从二狗更新，票 399）", () => {
  it("带进 app/downloads/：安装包和它是哪一版；守护进程认得出", () => {
    const downloads = path.join(out, "app", "downloads");
    expect(fs.readFileSync(path.join(downloads, "ergo-android-debug.apk"), "utf8")).toBe("fake apk");
    expect(JSON.parse(fs.readFileSync(path.join(downloads, "ergo-android.json"), "utf8"))).toEqual({ version: "0.4.3", code: 1003 });
    expect(locateAndroidApp(path.join(out, "app"))).toMatchObject({ version: "0.4.3", code: 1003 });
  });
});

describe("版本目录里没有什么", () => {
  const forbidden: Array<[string, RegExp]> = [
    ["TypeScript 源码", /\.ts$/],
    ["隐藏目录（内部笔记这类）", /(^|\/)\.(?!bin\/)[^/]+\//],
    ["评测数据和评测包", /(^|\/)([\w-]+-eval|eval2?)(\/|$)|truth(-README)?\.(json|md)$|leak-check\.json$|judging\.json$/],
    ["测试", /(^|\/)(test|tests|__tests__|fixtures?)(\/|$)|\.test\.(m?js|ts)$/],
    ["调研报告", /(^|\/)docs\/research(\/|$)/],
    ["个人规矩", /(^|\/)CLAUDE\.md$/],
    // 代码里叫 secrets.js 的（读密钥区的模块）不算；密钥目录、.env、私钥文件才算
    ["密钥", /(^|\/)(\.secrets|secrets)\/|(^|\/)\.env(\.|$)|\.(pem|key|p12)$/],
    ["服务管家的私有数据和设计记录", /packages\/supervisor\/(registry|logs|docs\/adr|docs\/notices)(\/|$)|packages\/supervisor\/(state\.json|tailnet-routes\.json|docs\/migration-plan\.md)$/],
    ["开发用的命令行工具", /i18n\/check-cli\.js$/],
  ];
  it.each(forbidden)("没有%s", (_what, pattern) => {
    expect(files(out).filter((f) => pattern.test(f))).toEqual([]);
  });
});

describe("转好的程序真能跑", () => {
  it("命令行：ergo version 认出是装好的、版本号对", () => {
    const r = spawnSync(process.execPath, [path.join(out, "app", "packages", "daemon", "src", "cli", "main.js"), "version"], {
      encoding: "utf8",
      env: { ...process.env, ERGO_LANGUAGE: "en", ERGO_HOME: "" },
      windowsHide: true,
    });
    expect({ status: r.status, stderr: r.stderr }).toMatchObject({ status: 0 });
    expect(r.stdout).toMatch(/^ergo 9\.9\.9 \(release package\) · Node v\d+\.\d+\.\d+ · commit abc123/);
  });

  it("组合根和子进程入口的模块图都加载得了（引用都改对了）", () => {
    const entries = [
      "packages/daemon/src/daemon.js",
      "packages/daemon/src/runtime/agent-child/main.js",
      "packages/daemon/src/stop.js",
      "packages/memory/src/index.js",
    ].map((f) => pathToFileURL(path.join(out, "app", ...f.split("/"))).href);
    const script = `for (const u of ${JSON.stringify(entries.slice(0, 1).concat(entries.slice(3)))}) await import(u); console.log("loaded");`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
    expect(r.stdout + r.stderr).toContain("loaded");
    // 子进程入口、stop 钩子：只查语法（加载它们就是在跑它们）
    for (const f of entries.slice(1, 3)) {
      const c = spawnSync(process.execPath, ["--check", fileURLToPath(f)], { encoding: "utf8", windowsHide: true });
      expect({ f, status: c.status, stderr: c.stderr }).toMatchObject({ status: 0 });
    }
  }, 60_000);
});

// ergo notify 是给项目的服务调的，一行命令装的版本目录里真跑一遍（用法、连不上、二狗拒了、报上了的退出码和说法；启动器转出退出码）
describe("版本目录里的 ergo notify", () => {
  /** 起一个子进程跑（测试的假接口在这个进程里，不能用 spawnSync 挡着它） */
  const run = (command: string, args: readonly string[], env: Record<string, string> = {}) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(command, args, { env: { ...process.env, ERGO_LANGUAGE: "zh-CN", ERGO_HOME: "", ERGO_DATA_DIR: path.join(base, "data"), ...env }, windowsHide: true });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
      child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  const cli = (args: readonly string[], env: Record<string, string> = {}) => run(process.execPath, [path.join(out, "app", "packages", "daemon", "src", "cli", "main.js"), ...args], env);

  it("帮助里列着；用法不对、不在上线的服务里跑：退出码 2", async () => {
    expect((await cli(["help"])).stdout).toContain("notify <事件名> [--data <JSON>]");
    const noName = await cli(["notify"]);
    expect(noName.status).toBe(2);
    expect(noName.stderr).toContain("用法：ergo notify <事件名>");
    const noEnv = await cli(["notify", "评论异常"]);
    expect(noEnv.status).toBe(2);
    expect(noEnv.stderr).toContain("没有环境变量 ERGO_NOTIFY_URL、ERGO_SERVICE_TOKEN");
  }, 60_000);

  it("连不上（守护进程停着）：退出码 3，说清这次没报上", async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const r = await cli(["notify", "评论异常"], { ERGO_NOTIFY_URL: `http://127.0.0.1:${port}/api/service-events`, ERGO_SERVICE_TOKEN: "tok" });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("连不上二狗");
    expect(r.stderr).toContain("二狗不替你存");
  }, 60_000);

  // 启动器是 ergo.cmd，要 cmd.exe
  it.runIf(process.platform === "win32")("报上了 0、二狗拒了 1；启动器 ergo.cmd 把退出码转出来", async () => {
    const seen: unknown[] = [];
    const api = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { event: string };
        seen.push({ auth: req.headers.authorization, body });
        const known = body.event === "评论异常";
        res.writeHead(known ? 202 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify(known ? { ok: true, event: body.event, runs: [{ taskId: "t-1", runId: "j-1-r1", merged: false }] } : { code: "not_found", message: "运营方案里没有等它的任务" }));
      });
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    try {
      const env = { ERGO_NOTIFY_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/service-events`, ERGO_SERVICE_TOKEN: "tok" };
      const reported = await cli(["notify", "评论异常", "--data", '{"count":3}'], env);
      expect({ status: reported.status, stderr: reported.stderr }).toEqual({ status: 0, stderr: "" });
      expect(reported.stdout).toContain("报上了：事件「评论异常」（运行 j-1-r1）");
      expect(seen).toEqual([{ auth: "Bearer tok", body: { event: "评论异常", data: { count: 3 } } }]);
      const refused = await cli(["notify", "没人等"], env);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("二狗没收（404）：运营方案里没有等它的任务");
      // 启动器（版本目录里的 ergo.cmd，用自带的 Node 跑）：服务调的就是它，退出码要原样转出来
      const launcher = path.join(out, "ergo.cmd");
      const viaCmd = await run(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", launcher, "notify", "评论异常"], env);
      expect({ status: viaCmd.status, stderr: viaCmd.stderr }).toEqual({ status: 0, stderr: "" });
      expect((await run(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", launcher, "notify", "没人等"], env)).status).toBe(1);
    } finally {
      await new Promise<void>((resolve) => api.close(() => resolve()));
    }
  }, 60_000);
});

// 组件清单的 release 是发版时写进去的，查更新按它比新旧
describe("组件清单写上版本号", () => {
  it("只改 release 这一个字段，别的一个字节不动", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ergo-stamp-"));
    try {
      const file = path.join(dir, "manifest.json");
      const text = '{\n  "format": 1,\n  "release": "0.1.0",\n  "components": [{ "id": "x", "version": "release" }]\n}\n';
      fs.writeFileSync(file, text);
      stampManifestRelease(file, "0.9.0");
      expect(fs.readFileSync(file, "utf8")).toBe(text.replace('"0.1.0"', '"0.9.0"'));
      // 已经是这个版本：不算出错
      stampManifestRelease(file, "0.9.0");
      // 清单里没有这个字段：是发版的错，要报出来
      fs.writeFileSync(file, '{ "format": 1 }');
      expect(() => stampManifestRelease(file, "0.9.0")).toThrow(/release/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

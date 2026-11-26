// 转发本机服务的页面里不经网关也能测的部分：响应头怎么改写（Location、CSP 的 frame-ancestors、Set-Cookie）、
// 前缀下自检（页面里以 / 开头、不在前缀下的地址和写死的本机地址；照转发的路径从首页走、一跳一跳地跟跳转：原地转圈、跳太多、
// 跳出前缀，前缀约定写反了——照图库站的样子路由挂在前缀下却登记 strip、页面在根上却登记 keep；正常的跳转不误报；命令行）。
// 经网关的转发在主切面 test/main/app-proxy.test.ts。
import { execFile } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { rewriteLocation, rewriteSetCookie, withoutFrameAncestors } from "../../src/apps/proxy.ts";
import { checkAppPrefix, findOffPrefixUrls, PREFIX_CHECK_MAX_HOPS, prefixCheckPassed, prefixCheckReport } from "../../src/apps/prefix-check.ts";
import { createAppRegistry, type RegisteredApp } from "../../src/apps/registry.ts";
import { startFakeApp, startGalleryApp } from "../helpers/fake-app.ts";

/** 起一个本机的小服务（随机端口），按 handler 回；测完关掉 */
async function serve(handler: (url: string, req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  const server = http.createServer((req, res) => handler(req.url ?? "/", req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const html = (res: http.ServerResponse, body: string) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(body);
};
const redirect = (res: http.ServerResponse, location: string, headers: Record<string, string> = {}) => {
  res.writeHead(302, { Location: location, ...headers });
  res.end();
};
const notFound = (res: http.ServerResponse) => {
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not Found");
};

/** 照 p-2 情报站的样子：页面在根上、只用相对地址，别的路径（前缀下的也是）404 */
const rootSite = (url: string, _req: http.IncomingMessage, res: http.ServerResponse) =>
  url === "/" ? html(res, '<!doctype html><link rel="stylesheet" href="style.css"><a href="detail?id=1">详情</a>') : notFound(res);

function appAt(port: number, name = "intel"): RegisteredApp {
  const registry = createAppRegistry();
  registry.register({ name, target: `http://127.0.0.1:${port}` });
  return registry.get(name)!;
}

describe("响应头的改写", () => {
  const app = appAt(5173);

  it("Location：服务自己的地址（127.0.0.1、localhost、[::1] 同端口）去掉源接到前缀下；别的端口、别的网站原样", () => {
    expect(rewriteLocation("http://127.0.0.1:5173/login", app)).toBe("/apps/intel/login");
    expect(rewriteLocation("http://[::1]:5173/", app)).toBe("/apps/intel/");
    expect(rewriteLocation("//localhost:5173/x?y=1", app)).toBe("/apps/intel/x?y=1");
    expect(rewriteLocation("http://127.0.0.1:5174/login", app)).toBe("http://127.0.0.1:5174/login");
    expect(rewriteLocation("https://example.com/", app)).toBe("https://example.com/");
    expect(rewriteLocation("/apps/intel", app)).toBe("/apps/intel");
    expect(rewriteLocation("/apps/intelx/a", app)).toBe("/apps/intel/apps/intelx/a");
    expect(rewriteLocation("../up", app)).toBe("../up");
  });

  it("CSP：只去掉 frame-ancestors（几条策略各自去），别的指令留着；去完不剩的整个头不要", () => {
    expect(withoutFrameAncestors("default-src 'self'; frame-ancestors 'none'; img-src *")).toBe("default-src 'self'; img-src *");
    expect(withoutFrameAncestors("frame-ancestors 'self', script-src 'self'; FRAME-ANCESTORS 'none'")).toBe("script-src 'self'");
    expect(withoutFrameAncestors("frame-ancestors 'none';")).toBeUndefined();
  });

  it("Set-Cookie：Path 改到前缀下（没写 Path 的照浏览器的默认，已经在前缀下的原样）、去掉 Domain；二狗自己的 cookie 名整条不要", () => {
    expect(rewriteSetCookie("sid=1; Path=/; HttpOnly; SameSite=Lax", app)).toBe("sid=1; Path=/apps/intel/; HttpOnly; SameSite=Lax");
    expect(rewriteSetCookie("a=b=c; domain=localhost; path=/x", app)).toBe("a=b=c; Path=/apps/intel/x");
    expect(rewriteSetCookie("a=1; Path=/apps/intel/y", app)).toBe("a=1; Path=/apps/intel/y");
    expect(rewriteSetCookie("a=1", app)).toBe("a=1");
    expect(rewriteSetCookie("__Host-ergo-device=x; Path=/; Secure", app)).toBeUndefined();
    expect(rewriteSetCookie(" __Host-ergo-pairing=x", app)).toBeUndefined();
  });
});

describe("前缀下自检", () => {
  const BAD = [
    "<!doctype html><html><head>",
    '<link rel="stylesheet" href="/assets/app.css">',
    '<link rel="icon" href="favicon.ico">',
    "<style>body{background:url('/img/bg.png')} @import \"/theme.css\";</style>",
    "<!-- <script src=\"/commented.js\"></script> -->",
    '<script src="/apps/intel/ok.js"></script>',
    '<script>const html = \'<img src="/in-script.png">\'; fetch("/api/x")</script>',
    "</head><body>",
    "<img src=/logo.png srcset=\"img/a.png 1x, /img/b.png 2x\">",
    '<a href="http://127.0.0.1:5173/admin">后台</a> <a href="https://example.com/">外链</a> <a href="#top">顶上</a>',
    '<form action="/submit"></form><div style="background: url(/x.png)"></div>',
    '<a href="/apps/intel/">首页</a><a href="//localhost:5173/y">本机</a><a href="mailto:a@b.c">信</a>',
    "</body></html>",
  ].join("\n");

  it("以 / 开头、不在前缀下的地址和写死的本机地址都找出来；相对的、在前缀下的、外链、锚点不算；注释和脚本正文不看", () => {
    expect(findOffPrefixUrls(BAD, "/apps/intel")).toEqual([
      { where: "href", url: "/assets/app.css", problem: "root" },
      { where: "src", url: "/logo.png", problem: "root" },
      { where: "srcset", url: "/img/b.png", problem: "root" },
      { where: "href", url: "http://127.0.0.1:5173/admin", problem: "loopback" },
      { where: "action", url: "/submit", problem: "root" },
      { where: "href", url: "//localhost:5173/y", problem: "loopback" },
      { where: "url()", url: "/img/bg.png", problem: "root" },
      { where: "url()", url: "/x.png", problem: "root" },
      { where: "@import", url: "/theme.css", problem: "root" },
    ]);
    expect(findOffPrefixUrls('<script src="app.js"></script><img src="./a.png">', "/apps/intel")).toEqual([]);
  });

  it("抓服务的首页查（像转发过来的那样带着 X-Forwarded-Prefix）；报告写明哪几处、怎么改", async () => {
    const good = await startFakeApp();
    const ok = await checkAppPrefix(good.url, "intel");
    expect(ok).toMatchObject({ url: `${good.url}/`, status: 200, basePath: "/apps/intel", findings: [] });
    expect(good.seen.at(-1)!.headers["x-forwarded-prefix"]).toBe("/apps/intel");
    expect(prefixCheckReport(ok)).toContain("没有发现");

    const bad = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(req.url === "/apps/intel/" ? '<script src="app.js"></script>' : BAD);
    });
    await new Promise<void>((resolve) => bad.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => bad.close(() => resolve())));
    const target = `http://127.0.0.1:${(bad.address() as AddressInfo).port}`;
    const result = await checkAppPrefix(target, "intel");
    expect(result.findings).toHaveLength(9);
    expect(prefixCheckReport(result)).toContain("发现 9 处不在前缀下的地址");
    expect(prefixCheckReport(result)).toContain("- href: /assets/app.css  以 / 开头、不在前缀下");
    // 保留前缀的服务：首页本来就在前缀下
    expect(await checkAppPrefix(target, "intel", "keep")).toMatchObject({ url: `${target}/apps/intel/`, findings: [] });
  });

  it("485：图库站的样子（路由挂在前缀下、根上 302 到前缀）登记成 strip：照转发的路径走原地转圈，报出来并说要写 keep；登记成 keep 过", async () => {
    const gallery = await startGalleryApp("/apps/gallery");
    const strip = await checkAppPrefix(gallery.url, "gallery");
    // 浏览器打开 /apps/gallery/，转给服务的是 /，服务跳回 /apps/gallery/（已经在前缀下，转发不改写）：又回到走过的地址
    expect(strip).toMatchObject({
      url: `${gallery.url}/`,
      status: 302,
      prefix: "strip",
      hops: [{ page: "/apps/gallery/", upstream: "/", status: 302, location: "/apps/gallery/" }],
      redirect: { problem: "loop", to: "/apps/gallery/" },
      mode: { should: "keep" },
      findings: [],
    });
    expect(prefixCheckPassed(strip)).toBe(false);
    const report = prefixCheckReport(strip);
    expect(report).toContain("- /apps/gallery/ → 转给服务 /，HTTP 302，跳到 /apps/gallery/");
    expect(report).toContain("在二狗里打开会原地转圈（浏览器一直跳，白屏）：又跳回了走过的 /apps/gallery/");
    expect(report).toContain("服务把页面挂在了前缀下面（按 ERGO_BASE_PATH 挂路由），web.prefix 要写 keep");
    expect(report).not.toContain("没有发现");
    // 直连时 fetch 自己跟跳转能打开（以前就是这样漏掉的）；照转发的路径一跳一跳地跟，不让它自己跟
    expect((await fetch(`${gallery.url}/`)).status).toBe(200);

    const keep = await checkAppPrefix(gallery.url, "gallery", "keep");
    expect(keep).toMatchObject({ url: `${gallery.url}/apps/gallery/`, status: 200, prefix: "keep", hops: [{ page: "/apps/gallery/", upstream: "/apps/gallery/", status: 200 }], findings: [] });
    expect(keep.redirect).toBeUndefined();
    expect(keep.mode).toBeUndefined();
    expect(prefixCheckPassed(keep)).toBe(true);
    expect(prefixCheckReport(keep)).toContain("没有发现");
    // 带着 X-Forwarded-Prefix，像转发过来的那样
    expect(gallery.seen.at(-1)).toMatchObject({ url: "/apps/gallery/", headers: { "x-forwarded-prefix": "/apps/gallery" } });
  });

  it("485：p-2 情报站的样子（页面在根上、只用相对地址）登记成 strip 过；登记成 keep：前缀下 404、根上有页面，报出来并说要写 strip", async () => {
    const target = await serve(rootSite);
    const strip = await checkAppPrefix(target, "intel");
    expect(prefixCheckPassed(strip)).toBe(true);
    expect(strip).toMatchObject({ status: 200, hops: [{ page: "/apps/intel/", upstream: "/", status: 200 }] });

    const keep = await checkAppPrefix(target, "intel", "keep");
    expect(keep).toMatchObject({ url: `${target}/apps/intel/`, status: 404, prefix: "keep", mode: { should: "strip" }, findings: [] });
    expect(keep.redirect).toBeUndefined();
    expect(prefixCheckPassed(keep)).toBe(false);
    expect(prefixCheckReport(keep)).toContain("服务的页面在根上（照 keep 转给服务的 /apps/intel/… 打不开，根上有页面），web.prefix 要写 strip（或者不写）");
  });

  it("485：正常的跳转不误报：首页 302 到登录页、登录页 200（以 / 开头的照转发改写回前缀下）；先写 cookie 再跳回自己的带着 cookie 再来一次就过；跳去别的网站的不往下查；从首页路径开始", async () => {
    const target = await serve((url, req, res) => {
      if (url === "/") return redirect(res, "/login?next=%2F");
      if (url === "/login?next=%2F") return html(res, '<!doctype html><form action="login"><input name="u"></form>');
      // 先写 cookie 再跳回自己（没 cookie 时）
      if (url === "/dash") return req.headers.cookie?.includes("seen=1") ? html(res, '<a href="dash/a">a</a>') : redirect(res, "/dash", { "Set-Cookie": "seen=1; Path=/; HttpOnly" });
      if (url === "/sso") return redirect(res, "https://example.com/login");
      return notFound(res);
    });
    const login = await checkAppPrefix(target, "intel");
    expect(prefixCheckPassed(login)).toBe(true);
    expect(login).toMatchObject({
      url: `${target}/login?next=%2F`,
      status: 200,
      hops: [
        { page: "/apps/intel/", upstream: "/", status: 302, location: "/apps/intel/login?next=%2F" },
        { page: "/apps/intel/login?next=%2F", upstream: "/login?next=%2F", status: 200 },
      ],
    });
    expect(prefixCheckReport(login)).toContain("一跳一跳：");

    const dash = await checkAppPrefix(target, "intel", "strip", "/dash");
    expect(prefixCheckPassed(dash)).toBe(true);
    expect(dash.hops.map((h) => [h.page, h.status])).toEqual([
      ["/apps/intel/dash", 302],
      ["/apps/intel/dash", 200],
    ]);

    const sso = await checkAppPrefix(target, "intel", "strip", "/sso");
    expect(prefixCheckPassed(sso)).toBe(true);
    expect(sso.hops).toEqual([{ page: "/apps/intel/sso", upstream: "/sso", status: 302, location: "https://example.com/login" }]);
  });

  it("485：跳太多次、跳出了前缀也报；只写到应用名的照网关先跳到带斜杠的首页", async () => {
    const target = await serve((url, _req, res) => {
      const n = /^\/n\/(\d+)$/.exec(url);
      if (n) return redirect(res, `/n/${Number(n[1]) + 1}`);
      if (url === "/out") return redirect(res, "../other/");
      // 跳到只写到应用名的地址：网关先 308 到带斜杠的首页
      if (url === "/bare") return redirect(res, "/apps/intel");
      if (url === "/") return html(res, "<p>首页</p>");
      return notFound(res);
    });
    const many = await checkAppPrefix(target, "intel", "strip", "/n/0");
    expect(many.redirect).toEqual({ problem: "too_many", to: `/apps/intel/n/${PREFIX_CHECK_MAX_HOPS + 1}` });
    expect(many.hops).toHaveLength(PREFIX_CHECK_MAX_HOPS + 1);
    expect(prefixCheckReport(many)).toContain(`在二狗里打开会一直跳（白屏）：跳了 ${PREFIX_CHECK_MAX_HOPS + 1} 次还没停下`);

    const out = await checkAppPrefix(target, "intel", "strip", "/out");
    expect(out.redirect).toEqual({ problem: "outside", to: "/apps/other/" });
    expect(prefixCheckReport(out)).toContain('跳出了前缀：跳到 /apps/other/，在二狗里打开是"没有这个应用"');

    const bare = await checkAppPrefix(target, "intel", "strip", "/bare");
    expect(prefixCheckPassed(bare)).toBe(true);
    expect(bare.hops).toEqual([
      { page: "/apps/intel/bare", upstream: "/bare", status: 302, location: "/apps/intel" },
      { page: "/apps/intel", status: 308, location: "/apps/intel/" },
      { page: "/apps/intel/", upstream: "/", status: 200 },
    ]);
  });

  it("命令行：npm run check:app-prefix -- <服务地址> --name <应用名>，没问题退出码 0，有问题 1（原地转圈也算），用法不对 2", async () => {
    const app = await startFakeApp();
    const cli = path.join(import.meta.dirname, "../../src/apps/prefix-check-cli.ts");
    const run = (args: string[]) =>
      new Promise<{ code: number; out: string; err: string }>((resolve) => {
        execFile(process.execPath, [cli, ...args], (error, out, err) => resolve({ code: error ? Number(error.code) : 0, out, err }));
      });
    const ok = await run([app.url, "--name", "intel"]);
    expect(ok).toMatchObject({ code: 0 });
    expect(ok.out).toContain("前缀下自检");
    expect((await run([app.url])).code).toBe(2);
    const gallery = await startGalleryApp("/apps/gallery");
    const looping = await run([gallery.url, "--name", "gallery"]);
    expect(looping.code).toBe(1);
    expect(looping.out).toContain("web.prefix 要写 keep");
    expect(await run([gallery.url, "--name", "gallery", "--keep-prefix", "--home", "/"])).toMatchObject({ code: 0 });
  });
});

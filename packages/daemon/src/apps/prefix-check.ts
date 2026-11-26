// 前缀下自检：经二狗转发时服务在 /apps/<应用名>/ 下面。照真正的转发路径走一遍，把在二狗里打开会坏的找出来：
// - 从浏览器眼里的首页（/apps/<应用名>/<首页>）开始，照登记的前缀约定换成转给服务的路径（proxy.ts 的 upstreamPath，和真的转发
//   同一套）；不让 fetch 自己跟跳转，一跳一跳地跟：服务回的 Location 先照转发的规矩改写回浏览器眼里的地址（rewriteLocation），
//   再换成转给服务的路径，最多跟 PREFIX_CHECK_MAX_HOPS 跳。服务写的 cookie 照浏览器那样带上（先写 cookie 再跳回来的不算转圈）；
// - 跳回走过的地址（原地转圈，内置浏览器里就是白屏）、跳太多次、跳出了前缀，都算有问题；
// - 照登记的走打不开（转圈、跳太多、跳出前缀、落到 404）而换另一种前缀约定打得开的：前缀约定写反了。最常见的是服务按
//   ERGO_BASE_PATH 把路由挂在前缀下面（根上只有一条 302 到前缀）却登记成 strip——转发去掉前缀，服务又跳回前缀，原地转圈；
//   反过来页面在根上却登记成 keep，前缀下是 404；
// - 最后落到的那页 HTML 照查：以 / 开头、不在前缀下的地址（/assets/app.js 会跑到二狗的根上去）、写死的本机地址
//   （http://127.0.0.1:5173/… 手机上打不开）。只看标签上的地址属性（src、href、action、formaction、poster、data、srcset）、
//   <style> 和 style 属性里的 url(…)、@import；脚本里拼出来的地址（fetch("/api/…")）看不出来，前缀约定照样要守
//   （docs/architecture/README.md"转发本机服务的页面"）。
// 谁跑它：负责人在建设期间、交运营方案之前（npm run check:app-prefix，见 prefix-check-cli.ts）；交方案时服务正好在跑，运营手段"服务"
// 查一遍（project-services/means.ts，有问题整份退回）；上线后运行时再查一遍（project-services.ts，有问题告诉负责人）。
// @i18n-ignore-file model：自检的报告给负责人（模型）和命令行看
import { APP_BASE_PATH_ENV, APP_PREFIX_HEADER, appUrl, parseAppPath } from "@ergo/protocol";
import { rewriteLocation, rewriteSetCookie, slashedHome, upstreamPath } from "./proxy.ts";
import { type AppPrefixMode, isLoopbackHost, type RegisteredApp, resolveApp } from "./registry.ts";

/** 一处不在前缀下的地址 */
export interface PrefixFinding {
  /** 在哪：属性名（src、href……）或 url()、@import */
  where: string;
  url: string;
  /** root：以 / 开头、不在前缀下；loopback：写死了本机地址 */
  problem: "root" | "loopback";
}

const ATTRIBUTE = /\s(src|href|action|formaction|poster|data|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:"([^"]*)"|'([^']*)')/gi;

/** 一个地址有没有问题 */
function problemOf(url: string, basePath: string): PrefixFinding["problem"] | undefined {
  const value = url.trim();
  if (value.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(value)) {
    try {
      const parsed = new URL(value, "http://x");
      return (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "ws:") && isLoopbackHost(parsed.hostname) ? "loopback" : undefined;
    } catch {
      return undefined;
    }
  }
  if (!value.startsWith("/")) return undefined;
  return value === basePath || value.startsWith(`${basePath}/`) || value.startsWith(`${basePath}?`) ? undefined : "root";
}

/** 找出页面里不在前缀下的地址（按出现的先后，同一处同一个地址只算一次） */
export function findOffPrefixUrls(html: string, basePath: string): PrefixFinding[] {
  // 注释不算；脚本的正文不看（里面的字符串看不出是不是地址），<script src> 的属性照看
  const page = html.replace(/<!--[\s\S]*?-->/g, "").replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/gi, "$1$2");
  const found: PrefixFinding[] = [];
  const seen = new Set<string>();
  const add = (where: string, url: string) => {
    const problem = problemOf(url, basePath);
    const key = `${where}\0${url}`;
    if (problem === undefined || seen.has(key)) return;
    seen.add(key);
    found.push({ where, url, problem });
  };
  for (const m of page.matchAll(ATTRIBUTE)) {
    const name = m[1]!.toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (name === "srcset") for (const candidate of value.split(",")) add(name, candidate.trim().split(/\s+/)[0] ?? "");
    else add(name, value);
  }
  for (const m of page.matchAll(CSS_URL)) add("url()", m[1] ?? m[2] ?? m[3] ?? "");
  for (const m of page.matchAll(CSS_IMPORT)) add("@import", m[1] ?? m[2] ?? "");
  return found;
}

/** 最多跟几跳：再跳就算跳太多次（正常的服务一两跳就到页面，比如首页跳登录页） */
export const PREFIX_CHECK_MAX_HOPS = 5;

/** 拆浏览器眼里的地址用的源：只用来按当前地址解析相对的 Location、看跳没跳去别的网站，不连它 */
const PAGE_ORIGIN = "http://ergo.invalid";

/** 走过的一跳 */
export interface PrefixHop {
  /** 浏览器眼里的地址（/apps/<应用名>/…，路径加查询串） */
  page: string;
  /** 转给服务的路径；只写到应用名的（网关自己跳到带斜杠的首页）没有 */
  upstream?: string;
  status: number;
  /** 跳到哪：服务回的 Location 照转发的规矩改写过的，浏览器眼里的 */
  location?: string;
}

/** 跳转的问题：loop 跳回走过的地址（原地转圈）；too_many 跳了 PREFIX_CHECK_MAX_HOPS 次还在跳；outside 跳出了前缀 */
export type PrefixRedirectProblem = "loop" | "too_many" | "outside";

export interface PrefixCheckResult {
  /** 最后直连服务抓的是哪个地址（跳转出了问题时是最后那一跳的） */
  url: string;
  status: number;
  basePath: string;
  /** 照哪种前缀约定走的（登记的那种） */
  prefix: AppPrefixMode;
  /** 从浏览器眼里的首页开始一跳一跳走过的 */
  hops: PrefixHop[];
  /** 跳转出了问题：to 是出问题的那一跳要去的地址（浏览器眼里的） */
  redirect?: { problem: PrefixRedirectProblem; to: string };
  /** 前缀约定写反了：照登记的打不开，照 should 走打得开 */
  mode?: { should: AppPrefixMode };
  /** 最后落到的那页里不在前缀下的地址（跳转出了问题、跳去了别的网站的没有那一页，是空的） */
  findings: PrefixFinding[];
}

/** 过没过：跳转没问题、前缀约定没写反、最后那页没有不在前缀下的地址 */
export function prefixCheckPassed(result: PrefixCheckResult): boolean {
  return result.redirect === undefined && result.mode === undefined && result.findings.length === 0;
}

/** 照一种前缀约定走一遍的结果 */
interface Walk {
  hops: PrefixHop[];
  url: string;
  status: number;
  redirect?: PrefixCheckResult["redirect"];
  /** 落到的那页（不再跳了）的 HTML；跳转出了问题、跳去了别的网站的没有 */
  html?: string;
}

/** 收下服务写的 cookie：照转发的改写（二狗自己的 cookie 名不收）；不看 Path，前缀下面都带上 */
function keepCookies(res: Response, app: RegisteredApp, jar: Map<string, string>): void {
  for (const header of res.headers.getSetCookie()) {
    const pair = rewriteSetCookie(header, app)?.split(";")[0] ?? "";
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

/** 照登记的样子（前缀约定在 app 上）从首页走一遍：一跳一跳地跟。连不上抛错 */
async function walk(app: RegisteredApp, home: string): Promise<Walk> {
  const hops: PrefixHop[] = [];
  const jar = new Map<string, string>();
  // 走过的：地址连同当时带的 cookie（先写 cookie 再跳回自己的，浏览器带着 cookie 再来一次就过了，不算转圈）
  const visited = new Set<string>();
  const cookies = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const state = (at: string) => `${at}\0${cookies()}`;
  let page = appUrl(app.name, home);
  let url = `${app.origin}/`;
  let status = 0;
  for (;;) {
    visited.add(state(page));
    const rest = parseAppPath(page)?.rest ?? "/";
    let location: string;
    if (!rest.startsWith("/")) {
      // 只写到应用名的：网关自己跳到带斜杠的首页，不转给服务
      location = slashedHome(app, rest);
      hops.push({ page, status: 308, location });
    } else {
      const path = upstreamPath(app, page, rest);
      url = `${app.origin}${path}`;
      // 像转发过来的那样带着 X-Forwarded-Prefix（keep 的服务按它、ERGO_BASE_PATH 拼地址）
      const headers: Record<string, string> = { [APP_PREFIX_HEADER]: app.basePath, "x-forwarded-proto": "http", accept: "text/html" };
      if (jar.size > 0) headers.cookie = cookies();
      const res = await fetch(url, { redirect: "manual", headers });
      status = res.status;
      keepCookies(res, app, jar);
      const raw = res.headers.get("location");
      if (status < 300 || status >= 400 || raw === null) {
        const html = await res.text();
        hops.push({ page, upstream: path, status });
        return { hops, url, status, html };
      }
      await res.body?.cancel();
      location = rewriteLocation(raw, app);
      hops.push({ page, upstream: path, status, location });
    }
    let next: URL;
    try {
      next = new URL(location, `${PAGE_ORIGIN}${page}`);
    } catch {
      // 不是网址：浏览器也跳不过去，停在这里
      return { hops, url, status };
    }
    // 跳去了别的网站（登录在别处……）：浏览器跟过去，和前缀无关，不往下查
    if (next.origin !== PAGE_ORIGIN) return { hops, url, status };
    const to = `${next.pathname}${next.search}`;
    if (parseAppPath(to)?.name !== app.name) return { hops, url, status, redirect: { problem: "outside", to } };
    if (visited.has(state(to))) return { hops, url, status, redirect: { problem: "loop", to } };
    if (hops.length > PREFIX_CHECK_MAX_HOPS) return { hops, url, status, redirect: { problem: "too_many", to } };
    page = to;
  }
}

/** 照这种走打不开：跳转出了问题，或者落到 404 */
const broken = (w: Walk) => w.redirect !== undefined || w.status === 404;
/** 照这种走打得开：不再跳了，落到 2xx 的页面 */
const opens = (w: Walk) => w.redirect === undefined && w.html !== undefined && w.status >= 200 && w.status < 300;

/**
 * 照真正的转发路径查一遍：target 是服务的地址 http://127.0.0.1:<端口>，prefix 是登记的前缀约定，home 是首页路径（入口打开的，
 * 以 / 开头）。照登记的打不开时再照另一种走一遍，打得开就是前缀约定写反了。连不上抛错
 */
export async function checkAppPrefix(target: string, name: string, prefix: AppPrefixMode = "strip", home = "/"): Promise<PrefixCheckResult> {
  const app = resolveApp({ name, target, prefix });
  const walked = await walk(app, home);
  let mode: PrefixCheckResult["mode"];
  if (broken(walked)) {
    const other: AppPrefixMode = prefix === "keep" ? "strip" : "keep";
    const tried = await walk(resolveApp({ name, target, prefix: other }), home).catch(() => undefined);
    if (tried !== undefined && opens(tried)) mode = { should: other };
  }
  return {
    url: walked.url,
    status: walked.status,
    basePath: app.basePath,
    prefix,
    hops: walked.hops,
    ...(walked.redirect ? { redirect: walked.redirect } : {}),
    ...(mode ? { mode } : {}),
    findings: walked.html === undefined ? [] : findOffPrefixUrls(walked.html, app.basePath),
  };
}

/** 前缀约定的两种各是怎么转的 */
const MODE_TEXT: Readonly<Record<AppPrefixMode, string>> = { strip: "转给服务时去掉前缀", keep: "转给服务时带着前缀" };

const hopLine = (hop: PrefixHop) =>
  `- ${hop.page} → ${hop.upstream === undefined ? "网关自己跳" : `转给服务 ${hop.upstream}`}，HTTP ${hop.status}${hop.location === undefined ? "" : `，跳到 ${hop.location}`}`;

function redirectText(result: PrefixCheckResult, redirect: NonNullable<PrefixCheckResult["redirect"]>): string {
  const fix = result.mode ? "" : "看上面每一跳：服务回的 Location 照转发的规矩改写后（以 / 开头、不在前缀下的接到前缀下）又回到了走过的地址。";
  switch (redirect.problem) {
    case "loop":
      return `在二狗里打开会原地转圈（浏览器一直跳，白屏）：又跳回了走过的 ${redirect.to}。${fix}`;
    case "too_many":
      return `在二狗里打开会一直跳（白屏）：跳了 ${result.hops.length} 次还没停下，下一跳是 ${redirect.to}。${fix}`;
    case "outside":
      return `跳出了前缀：跳到 ${redirect.to}，在二狗里打开是"没有这个应用"。跳转的地址要在 ${result.basePath}/ 下面：写相对地址，或者用 ${APP_BASE_PATH_ENV} 拼。`;
  }
}

function modeText(result: PrefixCheckResult, should: AppPrefixMode): string {
  return should === "keep"
    ? `服务把页面挂在了前缀下面（按 ${APP_BASE_PATH_ENV} 挂路由），web.prefix 要写 keep：照 keep 走（${MODE_TEXT.keep}，服务收到的是 ${result.basePath}/…）打得开。`
    : `服务的页面在根上（照 keep 转给服务的 ${result.basePath}/… 打不开，根上有页面），web.prefix 要写 strip（或者不写）：照 strip 走（${MODE_TEXT.strip}）打得开。`;
}

/** 给人看的报告（命令行和负责人用） */
export function prefixCheckReport(result: PrefixCheckResult): string {
  const start = result.hops[0]?.page ?? `${result.basePath}/`;
  const head = `前缀下自检：从 ${start} 开始，照前缀约定 ${result.prefix}（${MODE_TEXT[result.prefix]}）走转发的路径，最后直连 ${result.url}（HTTP ${result.status}，前缀 ${result.basePath}/）`;
  const lines = [head, ...(result.hops.length > 1 || result.redirect ? ["一跳一跳：", ...result.hops.map(hopLine)] : [])];
  const problems = [
    ...(result.redirect ? [redirectText(result, result.redirect)] : []),
    ...(result.mode ? [modeText(result, result.mode.should)] : []),
    ...(result.findings.length > 0
      ? [
          `发现 ${result.findings.length} 处不在前缀下的地址：`,
          ...result.findings.map((f) => `- ${f.where}: ${f.url}  ${f.problem === "root" ? "以 / 开头、不在前缀下：改成相对地址，或者用 ERGO_BASE_PATH 拼" : "写死了本机地址：手机上打不开，改成相对地址"}`),
        ]
      : []),
  ];
  if (problems.length === 0) lines.push("没有发现以 / 开头、不在前缀下的地址，也没有写死的本机地址。（脚本里拼的地址看不出来，照样要守前缀约定）");
  return [...lines, ...problems].join("\n");
}

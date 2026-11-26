// 构建产物：照 vite.config.ts 构建一遍（不写盘，不动 dist/），查两件靠构建配置才成立的事：
// - 颜色 token 的 light-dark() 被 Lightning CSS 按 cssTarget 降成了开关变量，产物的 CSS 里一个都不剩
//   （不然老一点的 WebView、ArkWeb 上颜色全丢）；
// - 外观的内联脚本原样留在 <head> 里、在页面脚本和样式之前（打开页面不闪）；
// -页面里不再有"秘书""待我处理"——界面上说到秘书的地方都用用户起的名字，待我处理叫"待办"
//   （代码、领域术语、给 agent 的话照旧，它们不进页面；构建产物里没有注释）。守护进程写的话里的秘书是名字占位，前端换成名字。
//   例外是协议包的旧说法对照表 LEGACY_WORDING：它认以前存下的旧话，自己就得写着旧话（不显示出来）；
//   再加两处界面上就该写"秘书"的：导航上秘书那一项写"秘书"，秘书页的标题写"个人秘书：<名字>"。
// -风格清单生成的 token 和每套风格的规则进了页面，内联脚本里填好了风格表，页面不请求外部地址；
//   设置里的风格预览：页面样式复制给预览后每套风格的规则都换到了预览上，预览容器按 data-theme 切深浅。
// -页面带着版本号（<head> 开头的 <meta name="ergo-web-version">，构建产物内容的哈希），守护进程取得出来，
//   开着的页面据此知道服务端的页面更新了；紧跟着是按哪套协议构建的（<meta name="ergo-protocol">，和协议包算的一样，484）。
// -关于页的二狗版本和更新日志进了页面。更新日志原文照领域术语写着"秘书"，构建时换成名字占位、页面上填名字
//   界面上照字面写着"秘书"的两处不换，所以按 base64 写进去，不在上面"页面里没有秘书"的检查之列。
// -安装版一条假数据都不带（0.4.1 的真页面里显示过假内容）：演示页假数据里特有的字（哨兵）安装版一个都没有，
//   演示页那份构建（--mode demo）每个都有，免得哪个字从假数据里改没了，这里还在假装查着。npm run release 也查同一份哨兵。
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSISTANT_NAME_MARK, LEGACY_WORDING, protocolFingerprint, protocolFingerprintInHtml, protocolFingerprintMeta, webVersionInHtml, webVersionMeta } from "@ergo/protocol";
import { build, type Rolldown } from "vite";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { DEMO_SENTINELS, demoDataIn } from "../../daemon/build/demo-sentinels.ts";
import { buildInfo, markAssistantName } from "../build/build-info-plugin.ts";
import { changelogWithName } from "../src/state/index.ts";
import { BASE_STYLE, previewCss, stylePageInfo, VISUAL_STYLES } from "../src/visual-styles/index.ts";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_CHANGELOG = fs.readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");

let html = "";
let demoHtml = "";

/** 照 vite.config.ts 构建一份，不写盘；mode 是 demo 时是演示页那份 */
async function buildPage(mode?: string): Promise<string> {
  const result = await build({ root: WEB_ROOT, configFile: `${WEB_ROOT}/vite.config.ts`, logLevel: "silent", ...(mode ? { mode } : {}), build: { write: false } });
  const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[];
  const page = outputs.flatMap((o) => o.output).find((f) => f.fileName === "index.html");
  if (page?.type !== "asset") throw new Error("构建产物里没有 index.html");
  return String(page.source);
}

beforeAll(async () => {
  // 和 npm run build:web 一样按生产环境构建（vitest 把 NODE_ENV 设成了 test，Vite 会照它打开发版）
  vi.stubEnv("NODE_ENV", "production");
  try {
    html = await buildPage();
    demoHtml = await buildPage("demo");
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);

/** 产物里内联的样式（vite-plugin-singlefile 把 CSS 放进 <head> 里的一个 <style rel="stylesheet">） */
function inlinedCss(): string {
  const css = /<style rel="stylesheet"[^>]*>([\s\S]*?)<\/style>/.exec(html)?.[1];
  if (css === undefined) throw new Error("构建产物里没有内联的样式");
  return css;
}

describe("安装版不带演示数据", () => {
  test("安装版里一个哨兵都没有", () => {
    expect(demoDataIn(html)).toEqual([]);
  });

  test("演示页每个哨兵都有（哨兵没有过期）", () => {
    expect(demoDataIn(demoHtml)).toEqual([...DEMO_SENTINELS]);
  });

  test("安装版带着“要经二狗打开”那一页的中英文，比演示页小得多", () => {
    for (const text of ["这个页面要经二狗打开", "This page has to be opened through ergo"]) expect(html).toContain(text);
    expect(html.length).toBeLessThan(demoHtml.length - 300_000);
  });
});

describe("构建产物", () => {
  test("CSS 里没有 light-dark(：都降成了跟着 color-scheme 切的开关变量", () => {
    const css = inlinedCss();
    expect(css).toContain("--bg:");
    expect(css).not.toContain("light-dark(");
    expect(css).toContain("--lightningcss-dark");
  });

  test("页面里没有“秘书”“待我处理”（界面上用用户起的名字、“待办”），只有导航上的“秘书”和秘书页标题的“个人秘书：”", () => {
    // 旧说法对照表里的旧话原样在页面里（每句都在），去掉它们再查
    for (const { old } of LEGACY_WORDING) expect(html).toContain(old);
    let rest = LEGACY_WORDING.reduce((page, { old }) => page.replaceAll(old, ""), html);
    // 两处：秘书页标题的前缀（整个字符串在页面里）、导航上那一项（一个只有这两个字的字符串，前后是引号），也去掉再查
    expect(rest).toContain("个人秘书：");
    rest = rest.replaceAll("个人秘书：", "");
    const navLabel = /(["'`])秘书\1/g;
    expect(rest).toMatch(navLabel);
    rest = rest.replace(navLabel, "");
    for (const word of ["秘书", "待我处理"]) {
      // 前后各带一点上下文，失败时看得出是哪一处
      const hits = [...rest.matchAll(new RegExp(`.{0,30}${word}.{0,30}`, "g"))].map((m) => m[0]);
      expect(hits).toEqual([]);
      // 构建工具万一把中文写成 \uXXXX 转义，也查一遍
      const escaped = [...word].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
      expect(html.toLowerCase().includes(escaped)).toBe(false);
    }
  });

  test("风格清单里的每套风格都有 token：经典挂在 :root，别的挂在 [data-style=<id>] 上", () => {
    const css = inlinedCss();
    for (const style of VISUAL_STYLES) expect(css).toMatch(new RegExp(`\\[data-style=["']?${style.id}["']?\\]\\s*\\{[^}]*--surface:`));
    // 净白格栅深色的底色，经 Lightning CSS 降级后还在
    expect(css).toContain("#0b0b0c");
    // 每套风格自己的规则也进了页面
    expect(css).toMatch(/\[data-style=["']?grid["']?\][^{]*\.[a-z]/);
  });

  test("经典的主色：不是默认的每种一块，只在 [data-style=classic] 上；经典的导航图标进了页面", () => {
    const css = inlinedCss();
    for (const accent of (BASE_STYLE.accents ?? []).slice(1)) {
      expect(css).toMatch(new RegExp(`\\[data-style=["']?classic["']?\\]\\[data-accent=["']?${accent.id}["']?\\]\\{[^}]*--primary:`));
    }
    // 带 data-accent 的选择器前面都是 [data-style=classic]（设置里的色块、预览、根元素都是两个属性挂在同一个元素上）
    const selectors = css.match(/[^{}]*\[data-accent=[^{]*\{/g) ?? [];
    expect(selectors.length).toBe((BASE_STYLE.accents?.length ?? 0) - 1);
    for (const s of selectors) expect(s).toMatch(/^\[data-style=["']?classic["']?\]\[data-accent=/);
    expect(css).toMatch(/:root\[data-style=["']?classic["']?\] \[data-nav=["']?secretary["']?\]\{--classic-icon:url\(["']?data:image\/svg\+xml,/);
  });

  test("设置里的风格预览：页面样式复制给预览后，每套风格规则开头的 :root[...] 都换成了 :host(...)，一条不落", () => {
    const css = inlinedCss();
    const out = previewCss(css);
    expect(out).not.toMatch(/:root\[data-style/);
    for (const style of VISUAL_STYLES) {
      const before = css.match(new RegExp(`:root\\[data-style=["']?${style.id}["']?\\]`, "g")) ?? [];
      const after = out.match(new RegExp(`:host\\(\\[data-style=["']?${style.id}["']?\\]`, "g")) ?? [];
      expect({ id: style.id, count: after.length }).toEqual({ id: style.id, count: before.length });
    }
    // 净白格栅的规则确实在里面（压缩后也还是一条条以 :root[data-style=grid] 开头）
    expect(css.match(/:root\[data-style=["']?grid["']?\]/g)?.length).toBeGreaterThan(50);
  });

  test("预览容器按 data-theme 切深浅：color-scheme 降级后也带着开关变量，token 的浅深两样跟着它取", () => {
    const css = inlinedCss();
    expect(css).toMatch(/\.style-preview\{[^}]*--lightningcss-light:initial;[^}]*color-scheme:light/);
    expect(css).toMatch(/\.style-preview\[data-theme=["']?dark["']?\]\{[^}]*--lightningcss-dark:initial;[^}]*color-scheme:dark/);
    // 场景最外层压缩之后还是先 all: initial（挡住页面挂在根元素、body 上的可继承属性），深浅跟着宿主
    expect(css).toMatch(/\.preview-page\{all:initial;color-scheme:inherit;/);
  });

  test("内联脚本里填好了风格表：每套风格的地址栏颜色，有字体的给出字体样式表", () => {
    expect(html).not.toContain("/*VISUAL_STYLES*/");
    const table = /var STYLES = (\{.*?\});/.exec(html)?.[1];
    expect(table).toBeDefined();
    expect(JSON.parse(table!)).toEqual(stylePageInfo(VISUAL_STYLES, BASE_STYLE));
    expect(JSON.parse(table!).grid.fonts).toBe("fonts/grid.css");
  });

  test("页面里不请求外部地址：没有 http(s):// 开头的样式表、字体、脚本（字体由二狗自己提供）", () => {
    expect(html).not.toMatch(/(?:src|href)=["']https?:/);
    expect(inlinedCss()).not.toMatch(/url\(\s*["']?https?:/);
    expect(inlinedCss()).not.toMatch(/@import/);
  });

  test("外观的内联脚本在 <head> 里、在页面脚本和样式之前", () => {
    const boot = html.indexOf('localStorage.getItem("ergo-theme")');
    expect(boot).toBeGreaterThan(-1);
    expect(boot).toBeLessThan(html.indexOf('<script type="module"'));
    expect(boot).toBeLessThan(html.indexOf('<style rel="stylesheet"'));
    expect(boot).toBeLessThan(html.indexOf("</head>"));
  });

  test("页面带着版本号：<head> 开头的 meta，内容的哈希（十六进制 16 位），守护进程用的 webVersionInHtml 取得出来", () => {
    const version = webVersionInHtml(html);
    expect(version).toMatch(/^[0-9a-f]{16}$/);
    const at = html.indexOf(webVersionMeta(version!));
    expect(at).toBeGreaterThan(html.indexOf("<head>"));
    // 在内联的外观脚本、页面脚本和样式前面
    expect(at).toBeLessThan(html.indexOf("<script"));
    expect(at).toBeLessThan(html.indexOf('<style rel="stylesheet"'));
    // 只有一个（页面脚本里查它用的是选择器，不是整个标签）
    expect(html.split('<meta name="ergo-web-version"')).toHaveLength(2);
  });

  test("页面带着协议的指纹（484）：紧跟在版本号后面，和守护进程用协议包算的一样（守护进程据此决定发不发这一版）", () => {
    const fingerprint = protocolFingerprintInHtml(html);
    expect(fingerprint).toBe(protocolFingerprint());
    const at = html.indexOf(protocolFingerprintMeta(fingerprint!));
    expect(at).toBeGreaterThan(html.indexOf(webVersionMeta(webVersionInHtml(html)!)));
    expect(at).toBeLessThan(html.indexOf("<script"));
    expect(html.split('<meta name="ergo-protocol"')).toHaveLength(2);
  });

  test("关于页：二狗的版本（根 package.json）和更新日志（根 CHANGELOG.md 的 base64，解出来是“秘书”换成名字占位的原文）进了页面", () => {
    const { version, changelogBase64 } = buildInfo();
    expect(version).toBe((JSON.parse(fs.readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version);
    // 压缩后的字符串可能写成 `…`：引号不论；用 includes 不用 toContain（失败时不把整个页面打出来）
    expect(new RegExp(`[\`"']${version.replaceAll(".", "\\.")}[\`"']`).test(html)).toBe(true);
    expect(changelogBase64.length).toBeGreaterThan(0);
    expect(html.includes(changelogBase64)).toBe(true);
    expect(Buffer.from(changelogBase64, "base64").toString("utf8")).toBe(markAssistantName(REPO_CHANGELOG));
  });
});

describe("更新日志里的“秘书”构建时换成名字占位（关于页显示用户起的名字）", () => {
  const M = ASSISTANT_NAME_MARK;

  test("说到秘书的地方都换成占位，别的不动", () => {
    expect(markAssistantName("- **秘书**：负责听懂你。秘书再转告你，`tell_secretary` 不动。")).toBe(`- **${M}**：负责听懂你。${M}再转告你，\`tell_secretary\` 不动。`);
    expect(markAssistantName("没有要换的")).toBe("没有要换的");
  });

  test("界面上照字面写着的不换：导航上那一项（加了引号的“秘书”）、秘书页标题的“个人秘书：”", () => {
    expect(markAssistantName('"秘书"页签出红点，“秘书”、「秘书」也是；秘书来了新消息')).toBe(`"秘书"页签出红点，“秘书”、「秘书」也是；${M}来了新消息`);
    expect(markAssistantName('标题写"个人秘书：二狗"，秘书页')).toBe(`标题写"个人秘书：二狗"，${M}页`);
  });

  test("仓库里真的 CHANGELOG.md：换完、填上名字（名字里也带“秘书”）之后，除了导航那一项只剩名字", () => {
    const shown = changelogWithName(markAssistantName(REPO_CHANGELOG), "秘书小王");
    expect(shown.replaceAll("秘书小王", "").replaceAll('"秘书"', "")).not.toContain("秘书");
    expect(shown).toContain("秘书小王");
    expect(shown).not.toContain(M);
  });
});

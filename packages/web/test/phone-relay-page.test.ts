// 远程接手那一页（488，pages/PhoneRelayPage.tsx）在真页面上：照 vite.config.ts 按生产环境构建一遍演示页，存成临时文件，用 file://
// 在真 Chrome 里打开 #/relay/r-demo-relay（原型的那一次，假画面是 canvas 现画的滑块验证：要处理的那块 360×120，整页 720×960），
// 在画面上点、拖，核对网页交给连接的手势（原型的假连接记在 window.__ergoDemoRelayInputs）：
// - 手机宽（390×844，触屏）：放大那块上从 10% 拖到 80%（框比画面高，上下留边）；切到整页，点一下（左右留边）；
// - 电脑宽（1280×800，鼠标）：同样两种；
// 两种宽度下坐标都按画面实际画在哪换算（留的边不算）；敲字、退格、回车走得通；「好了，接着做」之后写明结束了。
// 换算本身的算术在 test/state/phone-relay.test.ts。本机没有 Chrome（或 Edge）时跳过。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { build, type Rolldown } from "vite";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { findChrome } from "../build/chrome.ts";

const CHROME = findChrome();
const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const RELAY_PAGE = "#/relay/r-demo-relay";

let browser: Browser | undefined;
let pageUrl = "";
let tempDir = "";

beforeAll(async () => {
  if (!CHROME) return;
  vi.stubEnv("NODE_ENV", "production");
  let html: string;
  try {
    const result = await build({ root: WEB_ROOT, configFile: `${WEB_ROOT}/vite.config.ts`, logLevel: "silent", mode: "demo", build: { write: false } });
    const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[];
    const page = outputs.flatMap((o) => o.output).find((f) => f.fileName === "index.html");
    if (page?.type !== "asset") throw new Error("构建产物里没有 index.html");
    html = String(page.source);
  } finally {
    vi.unstubAllEnvs();
  }
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ergo-relay-page-"));
  const file = path.join(tempDir, "index.html");
  fs.writeFileSync(file, html);
  pageUrl = pathToFileURL(file).href;
  browser = await chromium.launch({ executablePath: CHROME });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
}, 60_000);

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Sent {
  frame: number;
  view: "focus" | "page";
  events: Array<{ kind: string; x?: number; y?: number; t: number; text?: string; key?: string }>;
}

/** 画面实际画在哪（object-fit: contain：按比例放进框里、居中）、本来多大。测试的类型里没有 DOM，在页面里跑的写成字符串 */
const drawn = (page: Page): Promise<Rect & { natural: number }> =>
  page.evaluate(`(() => {
    const img = document.querySelector(".relay-frame");
    const r = img.getBoundingClientRect();
    const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    return { x: r.x + (r.width - w) / 2, y: r.y + (r.height - h) / 2, width: w, height: h, natural: img.naturalWidth };
  })()`);

/** 画面上的比例 → 页面上的点 */
const at = (r: Rect, fx: number, fy: number) => ({ x: r.x + r.width * fx, y: r.y + r.height * fy });

const sent = (page: Page): Promise<Sent[]> => page.evaluate(`window.__ergoDemoRelayInputs ?? []`);
const pointers = (batches: Sent[]) => batches.flatMap((b) => b.events.filter((e) => e.kind === "down" || e.kind === "move" || e.kind === "up").map((e) => ({ ...e, view: b.view })));

/** 等画面画出来，而且是这么宽的那一种（要处理的那块 360、整页 720） */
async function frameReady(page: Page, natural: number) {
  await page.waitForFunction(`(() => { const img = document.querySelector(".relay-frame"); return img?.complete === true && img.naturalWidth === ${natural}; })()`, undefined, { timeout: 15_000 });
}

async function newPage(viewport: { width: number; height: number }, touch: boolean): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser!.newContext({ viewport, hasTouch: touch, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${pageUrl}${RELAY_PAGE}`);
  await frameReady(page, 360);
  return { context, page, errors };
}

/** 一根手指（或鼠标）从 from 拖到 to，分几步 */
async function dragOn(context: BrowserContext, page: Page, touch: boolean, from: { x: number; y: number }, to: { x: number; y: number }, steps = 6) {
  if (touch) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...from, id: 0 }] });
    for (let i = 1; i <= steps; i++) {
      const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...p, id: 0 }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    return;
  }
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

async function tapOn(page: Page, touch: boolean, p: { x: number; y: number }) {
  if (touch) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

/** 两种宽度一样的流程；走完交回一共转了几下手势（调用方再核对一次，测试里看得见断言） */
async function walk(viewport: { width: number; height: number }, touch: boolean): Promise<number> {
  const { context, page, errors } = await newPage(viewport, touch);
  // 要你做什么那一句
  await expect.poll(() => page.locator(".relay-ask").innerText()).toContain("checkin.example-air.com");

  // 放大那块：从 10% 拖到 80%
  const focus = await drawn(page);
  const box = await page.locator(".relay-screen").boundingBox();
  // 画面按比例放在框里（手机宽时上下留边）
  expect(focus.width).toBeLessThanOrEqual(box!.width + 1);
  expect(focus.height).toBeLessThanOrEqual(box!.height + 1);
  // 手机宽时上下留边（电脑宽时框更扁，留边可能在左右，也可能几乎没有）
  expect(viewport.width >= 600 || focus.y - box!.y > 20).toBe(true);
  await dragOn(context, page, touch, at(focus, 0.1, 0.5), at(focus, 0.8, 0.5));
  await expect.poll(async () => pointers(await sent(page)).some((e) => e.kind === "up"), { timeout: 5000 }).toBe(true);
  const drag = pointers(await sent(page));
  expect(drag[0]).toMatchObject({ kind: "down", view: "focus" });
  expect(drag[0]!.x).toBeCloseTo(0.1, 2);
  expect(drag[0]!.y).toBeCloseTo(0.5, 2);
  expect(drag.at(-1)).toMatchObject({ kind: "up", view: "focus" });
  expect(drag.at(-1)!.x).toBeCloseTo(0.8, 2);
  // 中间几步一步步往右
  const xs = drag.map((e) => e.x!);
  expect(xs).toEqual(xs.toSorted((a, b) => a - b));
  expect(drag.filter((e) => e.kind === "move").length).toBeGreaterThanOrEqual(3);
  // 每一下带着时间，先后不乱
  const ts = drag.map((e) => e.t);
  expect(ts).toEqual(ts.toSorted((a, b) => a - b));

  // 切到整页：点一下（画面 3:4）
  await page.locator(".topbar button.btn").click();
  await frameReady(page, 720);
  const whole = await drawn(page);
  const before = pointers(await sent(page)).length;
  await tapOn(page, touch, at(whole, 0.5, 0.25));
  await expect.poll(async () => pointers(await sent(page)).length >= before + 2, { timeout: 5000 }).toBe(true);
  const tap = pointers(await sent(page)).slice(before);
  expect(tap.map((e) => [e.kind, e.view])).toEqual([
    ["down", "page"],
    ["up", "page"],
  ]);
  expect(tap[0]!.x).toBeCloseTo(0.5, 2);
  expect(tap[0]!.y).toBeCloseTo(0.25, 2);
  // 画面外面（留的边上：手机宽留在上下，电脑宽留在左右）按下不认
  const outside = (await page.locator(".relay-screen").boundingBox())!;
  const sideGap = whole.x - outside.x;
  const topGap = whole.y - outside.y;
  expect(Math.max(sideGap, topGap)).toBeGreaterThan(10);
  const miss = sideGap > topGap ? { x: outside.x + sideGap / 2, y: whole.y + whole.height / 2 } : { x: whole.x + whole.width / 2, y: outside.y + topGap / 2 };
  await tapOn(page, touch, miss);
  await page.waitForTimeout(200);
  expect(pointers(await sent(page)).length).toBe(before + 2);

  // 敲字、退格、回车
  await page.locator(".relay-type .input").fill("123456");
  await page.locator(".relay-type button[type=submit]").click();
  await page.locator(".relay-type button[type=button]").nth(0).click();
  await page.locator(".relay-type button[type=button]").nth(1).click();
  await expect
    .poll(async () => (await sent(page)).flatMap((b) => b.events.filter((e) => e.kind === "text" || e.kind === "key").map((e) => e.text ?? e.key)), { timeout: 5000 })
    .toEqual(["123456", "Backspace", "Enter"]);
  expect(await page.locator(".relay-type .input").inputValue()).toBe("");

  // 好了，接着做：写明结束了，不再有输入框
  await page.locator(".relay-finish .btn.primary").click();
  await page.locator(".relay-note").waitFor({ timeout: 5000 });
  await expect.poll(() => page.locator(".relay-type").count(), { timeout: 5000 }).toBe(0);
  expect(errors).toEqual([]);
  const total = (await sent(page)).length;
  await context.close();
  return total;
}

describe.skipIf(!CHROME)("远程接手那一页", () => {
  test("手机宽（390×844，触屏）：放大那块上拖、整页上点，坐标按画面实际画的位置换算；敲字、按键、好了", async () => {
    expect(await walk({ width: 390, height: 844 }, true)).toBeGreaterThan(4);
  }, 90_000);

  test("电脑宽（1280×800，鼠标）：同样两种", async () => {
    expect(await walk({ width: 1280, height: 800 }, false)).toBeGreaterThan(4);
  }, 90_000);

  test("英文：按钮、提示都是英文；要你做什么那一句照原型的英文", async () => {
    const context = await browser!.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.goto(`${pageUrl.replace(/$/, "?lang=en")}${RELAY_PAGE}`);
    await frameReady(page, 360);
    const text = await page.locator(".relay-page").innerText();
    expect(text).toContain("Drag the slider to verify");
    expect(text).toContain("Done, carry on");
    expect(text).not.toMatch(/[一-鿿]/);
    await context.close();
  }, 60_000);
});

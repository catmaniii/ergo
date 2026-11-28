// 假的 ego-browser（远程接手 488 的测试用）：node fake-ego-browser.mjs <记录文件> nodejs -e "<代码>"
// 像 ego-browser nodejs 那样把 taskSpace() 放进全局、跑 -e 的代码（中转脚本经 import() 进来），不碰真的 ego lite、不开任何浏览器。
// 假的页面：Page.getLayoutMetrics 回 1280×800 的视口（滚动按控制文件），Page.captureScreenshot 回一帧假画面
// （"FAKE-FRAME-<第几帧>" 的 base64），evaluate 回要处理的那块的位置；Input.* 一条条记下来（带时间，测节奏）。
// 记录文件一行一条 JSON；控制文件是 <记录文件>.ctl.json（每次调用现读）：
// - user: true                  之后的调用都抛 "control is with the user"（用户在电脑上接手了）
// - noSpace: true               taskSpace() 就抛（进不了空间）
// - truncate: { ms, times }     前 times 段在跑了 ms 毫秒后自己退出（模拟脚本被截断）
// - box: {x,y,width,height}     evaluate（读要处理的那块的位置）回它；null 回 null
// - shotFails: true             截图一律出错
// - inputMs: 40                 每一下 Input.* 要这么久（真 ego 里一下鼠标事件要 40 毫秒左右）
// - dpr: 1.5                    高分屏：布局里的 visualViewport（设备像素）是 CSS 像素的这么多倍
import fs from "node:fs";

const [logFile, sub, flag, code] = process.argv.slice(2);
const ctlFile = `${logFile}.ctl.json`;
const ctl = () => {
  try {
    return JSON.parse(fs.readFileSync(ctlFile, "utf8"));
  } catch {
    return {};
  }
};
const record = (entry) => fs.appendFileSync(logFile, `${JSON.stringify({ at: performance.timeOrigin + performance.now(), pid: process.pid, ...entry })}\n`);
const starts = (() => {
  try {
    return fs
      .readFileSync(logFile, "utf8")
      .split("\n")
      .filter((line) => line.includes('"op":"start"')).length;
  } catch {
    return 0;
  }
})();
record({ op: "start", args: [sub, flag] });
if (sub !== "nodejs" || flag !== "-e" || typeof code !== "string") {
  record({ op: "bad-args" });
  process.exit(2);
}
const truncate = ctl().truncate;
if (truncate && starts < (truncate.times ?? 1)) {
  setTimeout(() => {
    record({ op: "truncated" });
    process.exit(0);
  }, truncate.ms ?? 300);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stopped = () => {
  if (ctl().user) throw new Error("EGO_USER_CONTROL: control is with the user; this is a hard stop. Do not take control back on your own.");
};
let shots = 0;
const page = {
  label: "p1",
  async url() {
    return ctl().url ?? "https://shop.example.com/login?next=/cart";
  },
  async title() {
    return "Sign in - Example Shop";
  },
  async evaluate(_fn, arg) {
    stopped();
    record({ op: "evaluate", arg });
    const c = ctl();
    return "box" in c ? c.box : { x: 100, y: 200, width: 300, height: 50 };
  },
  async cdp(method, params) {
    stopped();
    if (method === "Page.getLayoutMetrics") {
      const c = ctl();
      const dpr = c.dpr ?? 1;
      const pageY = c.scrollY ?? 0;
      return { cssVisualViewport: { clientWidth: 1280, clientHeight: 800, pageX: 0, pageY }, visualViewport: { clientWidth: 1280 * dpr, clientHeight: 800 * dpr, pageX: 0, pageY } };
    }
    if (method === "Page.captureScreenshot") {
      if (ctl().shotFails) throw new Error("EGO_PAGE_UNRESPONSIVE: Page.captureScreenshot");
      shots += 1;
      record({ op: "shot", clip: params.clip });
      await sleep(5);
      return { data: Buffer.from(`FAKE-FRAME-${shots}`).toString("base64") };
    }
    record({ op: "cdp", method, params });
    const inputMs = ctl().inputMs;
    if (inputMs && method.startsWith("Input.")) await sleep(inputMs);
    return {};
  },
};
globalThis.taskSpace = async (id) => {
  record({ op: "taskSpace", id });
  stopped();
  if (ctl().noSpace) throw new Error(`EGO_TASK_SPACE_NOT_FOUND: no task space ${id}`);
  return {
    spaceId: id,
    page: (label) => {
      record({ op: "page", label });
      return page;
    },
    finish: async () => record({ op: "finish" }),
    handOff: async () => record({ op: "handOff" }),
  };
};
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
try {
  await new AsyncFunction(code)();
  record({ op: "end" });
} catch (err) {
  record({ op: "error", message: String(err?.message ?? err) });
  process.exitCode = 1;
}

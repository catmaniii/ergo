// 找本机的 Chrome（或 Edge）：在真浏览器里跑的测试（找不到时跳过）、部署后的冒烟（smoke-page.ts）用。
// 只看下面这几个固定位置（487 起不再读 agent-browser 的环境变量 AGENT_BROWSER_EXECUTABLE_PATH，没有测试、工具、CI 靠它指定浏览器）。
import { existsSync } from "node:fs";

export function findChrome(): string | undefined {
  const candidates = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  return candidates.find((p) => existsSync(p));
}

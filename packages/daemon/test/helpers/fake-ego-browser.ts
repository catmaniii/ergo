// 远程接手（488）的测试底座：假的 ego-browser（fixtures/fake-ego-browser.mjs，本机 node 跑，不碰真的 ego lite），
// 拉起它的命令、读它的记录、改它的控制文件（之后每次调用现读）。
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/** 假的 ego-browser */
export const FAKE_EGO_BROWSER = fileURLToPath(new URL("../fixtures/fake-ego-browser.mjs", import.meta.url));

/** 起假 ego-browser 的命令（后面接 nodejs -e …）；每次调用往 logFile 追加一行 JSON */
export function fakeEgoBrowserCommand(logFile: string): string[] {
  return [process.execPath, FAKE_EGO_BROWSER, logFile];
}

/** 假 ego-browser 的一条记录 */
export interface FakeEgoEntry {
  at: number;
  pid: number;
  op: "start" | "bad-args" | "truncated" | "taskSpace" | "page" | "evaluate" | "shot" | "cdp" | "finish" | "handOff" | "end" | "error";
  id?: number;
  label?: string;
  arg?: unknown;
  clip?: { x: number; y: number; width: number; height: number; scale: number };
  method?: string;
  params?: Record<string, unknown>;
  message?: string;
}

export function readFakeEgoLog(logFile: string): FakeEgoEntry[] {
  try {
    return fs
      .readFileSync(logFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as FakeEgoEntry);
  } catch {
    return [];
  }
}

/** 假 ego-browser 收到的 Input.*（按先后） */
export function fakeEgoInputs(logFile: string): FakeEgoEntry[] {
  return readFakeEgoLog(logFile).filter((e) => e.op === "cdp" && e.method?.startsWith("Input."));
}

/** 控制假 ego-browser（见 fake-ego-browser.mjs 开头）：整份换掉 */
export interface FakeEgoControl {
  user?: boolean;
  noSpace?: boolean;
  truncate?: { ms: number; times: number };
  box?: { x: number; y: number; width: number; height: number } | null;
  shotFails?: boolean;
  scrollY?: number;
  url?: string;
  /** 每一下 Input.* 要多久（毫秒） */
  inputMs?: number;
  /** 高分屏的缩放比 */
  dpr?: number;
}

export function controlFakeEgo(logFile: string, control: FakeEgoControl): void {
  fs.writeFileSync(`${logFile}.ctl.json`, JSON.stringify(control));
}

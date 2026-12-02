// @i18n-ignore-file log：底层出错的说明只进日志（给开发者看）
// Linux 上的 Job 对象：一个 Job 是守护进程自己那个 cgroup（v2）下面的一个子 cgroup，接口和 Windows 的一样（job-object.ts）。
//
// - 放进去：往子 cgroup 的 cgroup.procs 写进程号；之后它起的进程都在这个 cgroup 里。
// - 关掉：往 cgroup.kill 写 1，里面的进程（连孙进程）全部收到 SIGKILL，再删掉目录（进程都走了才删得掉，删不掉的过一会儿再删）。
// - 守护进程怎么死都跟着结束：cgroup 不像 Job 句柄那样随进程关闭，所以第一次建 Job 时起一个看守（sh，自己一个会话，不在任何 Job 里），
//   它的 stdin 是守护进程握着的管道。守护进程一死（包括被强杀）管道就断，看守把这个守护进程的 Job 全部 kill 掉、删掉目录再退出。
//   看守自己也被杀了的，下一个守护进程第一次建 Job 时把"主人已经不在"的 Job 收拾掉。
// - 要守护进程自己的 cgroup 归当前用户可写（systemd 用户管家下的 service、`systemd-run --user -p Delegate=yes` 起的 scope）。
//   不可写（比如直接在 SSH 会话里起，会话的 scope 属于 root）时没有 Job，和以前一样：子进程照常起，只是不能整组清理。
// - 和 Windows 的差别：同一用户的进程能把自己写回上层 cgroup（Windows 的不允许脱离挡得住）。Job 是收拾用的，不是关押；关押靠守卫。
// - 名字里带守护进程的进程号：同一个 cgroup 里可能有几个守护进程（测试），各收拾各的。
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { JobObject } from "./job-object.ts";

const CGROUP_ROOT = "/sys/fs/cgroup";
const JOB_PREFIX = "ergo-job-";
/** 关掉之后等里面的进程走完再删目录：隔多久看一次、最多看几次 */
const RMDIR_RETRY_MS = 200;
const RMDIR_RETRIES = 25;

/** 一个进程所在的 cgroup（v2 那一行 `0::/路径`）；读不到、不是 v2 是 undefined */
export function cgroupOf(pid: number | "self"): string | undefined {
  try {
    const line = fs
      .readFileSync(`/proc/${pid}/cgroup`, "utf8")
      .split("\n")
      .find((l) => l.startsWith("0::"));
    return line?.slice(3).trim() || undefined;
  } catch {
    return undefined;
  }
}

let base: { dir: string } | { problem: string } | undefined;

/** 守护进程自己的 cgroup 目录；不能在下面建 Job 时交回原因 */
function baseDir(): { dir: string } | { problem: string } {
  if (base) return base;
  const own = cgroupOf("self");
  if (own === undefined) return (base = { problem: "读不到自己的 cgroup（不是 cgroup v2？）" });
  const dir = path.join(CGROUP_ROOT, own);
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    fs.accessSync(path.join(dir, "cgroup.procs"), fs.constants.W_OK);
  } catch {
    return (base = {
      problem: `自己的 cgroup ${own} 不可写：用 systemd 用户服务起二狗，或者 systemd-run --user -p Delegate=yes --scope 起`,
    });
  }
  if (!fs.existsSync(path.join(dir, "cgroup.kill"))) return (base = { problem: "内核太旧，cgroup 没有 cgroup.kill（要 5.14 或更新的）" });
  return (base = { dir });
}

/** 这台机器上建不了 cgroup Job 的原因；建得了是 undefined */
export function cgroupJobProblem(): string | undefined {
  const b = baseDir();
  return "problem" in b ? b.problem : undefined;
}

function killAndRemove(dir: string, retries: number): void {
  try {
    fs.writeFileSync(path.join(dir, "cgroup.kill"), "1");
  } catch {
    // 目录已经没了
  }
  const tryRemove = (left: number) => {
    try {
      fs.rmdirSync(dir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || left <= 0) return;
      setTimeout(() => tryRemove(left - 1), RMDIR_RETRY_MS).unref();
    }
  };
  tryRemove(retries);
}

function alive(pid: number): boolean {
  return fs.existsSync(`/proc/${pid}`);
}

/** 主人（名字里的守护进程）已经不在的 Job：kill 掉、删掉 */
function sweepStale(dir: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.startsWith(JOB_PREFIX));
  } catch {
    return;
  }
  for (const name of names) {
    const owner = Number(name.slice(JOB_PREFIX.length).split("-")[0]);
    if (Number.isInteger(owner) && owner > 0 && owner !== process.pid && !alive(owner)) killAndRemove(path.join(dir, name), RMDIR_RETRIES);
  }
}

/**
 * 看守的脚本：stdin 读到头（守护进程死了，管道断了）就把它的 Job 全部 kill 掉、等一下再删目录。
 * $1 是守护进程的 cgroup 目录，$2 是 Job 名字的前缀（带守护进程的进程号）
 */
const KEEPER_SCRIPT = [
  "cat >/dev/null",
  'for d in "$1"/"$2"*; do [ -e "$d/cgroup.kill" ] && echo 1 > "$d/cgroup.kill"; done',
  "sleep 1",
  'for d in "$1"/"$2"*; do rmdir "$d" 2>/dev/null; done',
  "exit 0",
].join("\n");

let keeperStarted = false;

function startKeeper(dir: string): void {
  if (keeperStarted) return;
  keeperStarted = true;
  // detached：自己一个会话，终端的 Ctrl+C、守护进程的进程组被整组杀时它还在
  const keeper = spawn("sh", ["-c", KEEPER_SCRIPT, "ergo-job-keeper", dir, `${JOB_PREFIX}${process.pid}-`], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  keeper.on("error", () => {});
  keeper.stdin.on("error", () => {});
  // 管道一直开着、不写东西；不让它拖住守护进程退出
  keeper.unref();
  (keeper.stdin as unknown as { unref?: () => void }).unref?.();
}

/** 一个 cgroup 和它下面的子 cgroup 里的进程 */
function collect(at: string, out: number[]): void {
  for (const line of fs.readFileSync(path.join(at, "cgroup.procs"), "utf8").split("\n")) {
    const pid = Number(line);
    if (line !== "" && Number.isInteger(pid)) out.push(pid);
  }
  for (const entry of fs.readdirSync(at, { withFileTypes: true })) if (entry.isDirectory()) collect(path.join(at, entry.name), out);
}

let counter = 0;

/** 建一个 Job（守护进程自己的 cgroup 下面的一个子 cgroup）；建不了抛错（原因见 cgroupJobProblem） */
export function createCgroupJob(): JobObject {
  const b = baseDir();
  if ("problem" in b) throw new Error(b.problem);
  if (counter === 0) sweepStale(b.dir);
  startKeeper(b.dir);
  const name = `${JOB_PREFIX}${process.pid}-${++counter}`;
  const dir = path.join(b.dir, name);
  fs.mkdirSync(dir);
  const relative = `/${path.relative(CGROUP_ROOT, dir)}`;

  let closed = false;
  const ensureOpen = () => {
    if (closed) throw new Error("Job 对象已关闭");
  };
  return {
    assign(pid) {
      ensureOpen();
      try {
        fs.writeFileSync(path.join(dir, "cgroup.procs"), String(pid));
      } catch (err) {
        throw new Error(`放不进 cgroup ${relative}（进程 ${pid}）：${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
    },
    contains(pid) {
      ensureOpen();
      const at = cgroupOf(pid);
      return at !== undefined && (at === relative || at.startsWith(`${relative}/`));
    },
    processIds() {
      ensureOpen();
      const out: number[] = [];
      collect(dir, out);
      return out;
    },
    limits() {
      ensureOpen();
      return { killOnClose: true, breakawayAllowed: false };
    },
    close() {
      if (closed) return;
      closed = true;
      killAndRemove(dir, RMDIR_RETRIES);
    },
  };
}

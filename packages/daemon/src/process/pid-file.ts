// 守护进程的 pid 文件（数据目录根下的 daemon.pid）：守护进程起来（开好端口）后写下自己的 pid、进程启动时间和本机端口，
// 停止时删掉（被杀时留着，下次启动时按"进程已经不在了"看待）。启动时先看它和本机端口，同一个数据目录已经有实例在跑就不起来。
// LSM 的 stop 钩子（src/stop.ts）先核对"监听这个端口的就是文件里这个进程、而且启动时间对得上"才结束它，
// pid 被别的进程复用时不会误杀。
//
// 进程的启动时间用 kernel32 的 GetProcessTimes 取（Windows 上；koffi 调用，和 Job 对象一样不需要本机编译）。
// Linux 上不比启动时间，比进程的身份（identity：这次开机的编号 + 开机后的启动时刻，process-list.ts 的 linuxProcessIdentity）：
// 树莓派这类没有实时时钟的机器联网后时钟一拨就是几个小时，按时钟算的启动时间对不上；重启后 pid 被别的进程占了（开机顺序几乎每次一样，
// 上次二狗的 pid 这次常是别的进程），不核对就会当成"已经有一个在跑"、一直起不来。
import fs from "node:fs";
import net from "node:net";
import koffi from "koffi";
import { linuxProcessIdentity, processCreationTimes } from "./process-list.ts";

export interface PidRecord {
  pid: number;
  /** 进程启动时间（ISO，UTC） */
  startedAt: string;
  /** 本机端口 */
  port: number;
  /** 进程的身份（Linux 上有，见文件头）：核对时比它，不比启动时间 */
  identity?: string;
}

/**
 * 写 pid 文件（当前进程）。启动时间在 Windows 上取系统记的进程创建时间（stop 钩子核对时用的就是它）：
 * 按 process.uptime() 倒推的是 Node 自己开始计时的那一刻，杀毒软件拦下新进程扫描时会比创建时间晚好几秒，
 * stop 钩子就当成"pid 被别的进程复用了"、不肯停（在装好的程序上碰到）
 */
export function writePidFile(file: string, port: number): PidRecord {
  const started = processStartTime(process.pid) ?? new Date(Date.now() - process.uptime() * 1000);
  const identity = process.platform === "linux" ? linuxProcessIdentity(process.pid) : undefined;
  const record: PidRecord = { pid: process.pid, startedAt: started.toISOString(), port, ...(identity === undefined ? {} : { identity }) };
  fs.writeFileSync(file, `${JSON.stringify(record)}\n`);
  return record;
}

/** 读 pid 文件；没有或读不懂时是 undefined */
export function readPidFile(file: string): PidRecord | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<PidRecord>;
    if (typeof value.pid === "number" && typeof value.startedAt === "string" && typeof value.port === "number") {
      return { pid: value.pid, startedAt: value.startedAt, port: value.port, ...(typeof value.identity === "string" ? { identity: value.identity } : {}) };
    }
  } catch {
    // 没有文件或内容坏了
  }
  return undefined;
}

/** 删 pid 文件，只删自己写的那份（文件里是别的 pid 就不动） */
export function removePidFile(file: string, pid = process.pid): void {
  if (readPidFile(file)?.pid === pid) fs.rmSync(file, { force: true });
}

/** pid 文件里记的启动时间和那个进程实际的启动时间相差不超过这么多，就算同一个进程 */
const START_TIME_TOLERANCE_MS = 2_000;

/**
 * pid 文件记的是不是这个正在运行的进程：pid 相同，Windows 上启动时间对得上，Linux 上身份对得上
 * （没记身份的老文件在 Linux 上一律对不上：认不准，宁可当它已经不在——守护进程起动时还会真连一下本机端口）
 */
export function matchesRunningProcess(record: Pick<PidRecord, "pid" | "startedAt" | "identity">, pid: number): boolean {
  if (record.pid !== pid) return false;
  if (process.platform === "linux") {
    const actual = linuxProcessIdentity(pid);
    return actual !== undefined && record.identity === actual;
  }
  const actual = processStartTime(pid);
  return actual !== undefined && Math.abs(actual.getTime() - Date.parse(record.startedAt)) <= START_TIME_TOLERANCE_MS;
}

/**
 * pid 文件里记的进程现在还在运行：进程没退出，而且就是记的那个（Windows 上启动时间、Linux 上身份对得上；pid 可能被别的进程复用）。
 * 恢复命令据此判断守护进程停了没有。
 */
export function processRunning(record: Pick<PidRecord, "pid" | "startedAt" | "identity">): boolean {
  try {
    // 只问在不在（Windows 上也会看进程是不是已经退出）
    process.kill(record.pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  return process.platform === "win32" || process.platform === "linux" ? matchesRunningProcess(record, record.pid) : true;
}

/**
 * 这个数据目录是不是已经有守护进程在运行：pid 文件里的进程还在运行（启动时间也对得上），或者本机端口上有进程在听。
 * 在运行时给出理由。守护进程启动时据此保证一个数据目录只有一个实例，恢复命令据此拒绝在守护进程运行时恢复
 */
export async function daemonRunning(pidFile: string, port: number): Promise<string | undefined> {
  const record = readPidFile(pidFile);
  if (record && processRunning(record)) return `pid 文件里的守护进程（PID ${record.pid}）还在运行`; // @i18n-ignore log：启动时、恢复命令的说明
  if (port > 0 && (await portInUse(port))) return `本机端口 ${port} 上有进程在听`; // @i18n-ignore log：启动时、恢复命令的说明
  return undefined;
}

/** 真连一下 127.0.0.1 的这个端口：连得上就是有人在听 */
export function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (inUse: boolean) => {
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
/** FILETIME（1601-01-01 起的 100 纳秒数）和 Unix 毫秒之间的差 */
const FILETIME_EPOCH_OFFSET_MS = 11_644_473_600_000n;

interface ProcessTimesApi {
  OpenProcess(access: number, inherit: boolean, pid: number): unknown;
  GetProcessTimes(process: unknown, creation: [unknown], exit: [unknown], kernel: [unknown], user: [unknown]): boolean;
  CloseHandle(handle: unknown): boolean;
}

let api: ProcessTimesApi | undefined;

function loadApi(): ProcessTimesApi {
  if (api) return api;
  const lib = koffi.load("kernel32.dll");
  const filetime = koffi.out(koffi.pointer("uint64"));
  api = {
    OpenProcess: lib.func("__stdcall", "OpenProcess", "void *", ["uint32", "bool", "uint32"]),
    GetProcessTimes: lib.func("__stdcall", "GetProcessTimes", "bool", ["void *", filetime, filetime, filetime, filetime]),
    CloseHandle: lib.func("__stdcall", "CloseHandle", "bool", ["void *"]),
  } as unknown as ProcessTimesApi;
  return api;
}

/** 某个进程的启动时间（Windows 上系统记的创建时间，Linux 上按 /proc 换算）；进程不在或查不到时是 undefined */
export function processStartTime(pid: number): Date | undefined {
  if (process.platform === "linux") {
    const at = processCreationTimes([pid]).get(pid);
    return at === undefined ? undefined : new Date(at);
  }
  if (process.platform !== "win32") return undefined;
  const { OpenProcess, GetProcessTimes, CloseHandle } = loadApi();
  const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!handle) return undefined;
  try {
    const creation: [unknown] = [null];
    if (!GetProcessTimes(handle, creation, [null], [null], [null])) return undefined;
    const ticks = BigInt(creation[0] as number | bigint);
    return new Date(Number(ticks / 10_000n - FILETIME_EPOCH_OFFSET_MS));
  } finally {
    CloseHandle(handle);
  }
}

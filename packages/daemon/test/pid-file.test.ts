// pid 文件的启动时间：Windows 上记系统的进程创建时间，stop 钩子核对时对得上（以前按 process.uptime() 倒推，
// 杀毒软件扫新进程时会晚好几秒、超出 2 秒的容差，stop 钩子不肯停）。
// Linux 上记进程的身份（这次开机的编号 + 开机后的启动时刻）：重启后 pid 被别的进程占了时认得出来，不会一直当成"已经有一个在跑"。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { daemonRunning, matchesRunningProcess, processRunning, processStartTime, readPidFile, writePidFile } from "../src/process/pid-file.ts";
import { forceKill } from "./helpers/process.ts";

describe("pid 文件", () => {
  it.runIf(process.platform === "win32")("记的启动时间就是系统记的进程创建时间，核对得上", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ergo-pid-"));
    try {
      const file = path.join(dir, "daemon.pid");
      const record = writePidFile(file, 18_888);
      expect(readPidFile(file)).toEqual(record);
      expect(Date.parse(record.startedAt)).toBe(processStartTime(process.pid)!.getTime());
      expect(matchesRunningProcess(record, process.pid)).toBe(true);
      // 差 3 秒就不认（pid 可能被复用了）
      expect(matchesRunningProcess({ ...record, startedAt: new Date(Date.parse(record.startedAt) + 3000).toISOString() }, process.pid)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === "linux")("Linux 上记进程的身份、核对身份；pid 被别的进程占着（重启之后常见）不算在跑", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ergo-pid-"));
    const other = spawn("sleep", ["60"], { stdio: "ignore" });
    try {
      const file = path.join(dir, "daemon.pid");
      const record = writePidFile(file, 18_888);
      expect(record.identity).toMatch(/^[0-9a-f-]{36}:\d+$/);
      expect(readPidFile(file)).toEqual(record);
      expect(matchesRunningProcess(record, process.pid)).toBe(true);
      // 身份对不上、没记身份的老文件：都不认
      expect(matchesRunningProcess({ ...record, identity: `${record.identity!.split(":")[0]}:1` }, process.pid)).toBe(false);
      expect(matchesRunningProcess({ pid: record.pid, startedAt: record.startedAt }, process.pid)).toBe(false);
      // 上次开机的二狗留下的 pid 文件，这次那个 pid 是一个无关的进程：不算在跑，守护进程照常起来
      const stale = { pid: other.pid!, startedAt: record.startedAt, port: 18_888, identity: "00000000-0000-0000-0000-000000000000:4242" };
      expect(processRunning(stale)).toBe(false);
      fs.writeFileSync(file, `${JSON.stringify(stale)}\n`);
      expect(await daemonRunning(file, 0)).toBeUndefined();
    } finally {
      forceKill(other.pid!);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

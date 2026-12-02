// Linux 上的 Job（cgroup-job.ts）：放进去的进程和它起的进程都在这个 cgroup 里，关掉时一起结束、目录删掉；
// 主人（名字里的守护进程）已经不在的 Job 下次建 Job 时被收拾掉。守护进程被强杀的情形在 job-object.test.ts。
// 要测试进程自己的 cgroup 可写：`systemd-run --user -p Delegate=yes --scope npx vitest run …`；不可写时跳过。
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { cgroupOf, createCgroupJob } from "../src/process/cgroup-job.ts";
import { forceKill, hasJobObjects, isProcessAlive, waitUntil } from "./helpers/process.ts";

describe.runIf(process.platform === "linux" && hasJobObjects)("Linux 上的 Job（cgroup）", () => {
  it("放进去的进程起的进程也在里面；contains、processIds 看得到；关掉时一起结束、目录删掉", async () => {
    const job = createCgroupJob();
    const sh = spawn("sh", ["-c", 'read _; sleep 600 & echo "$!"; wait'], { stdio: ["pipe", "pipe", "ignore"] });
    onTestFinished(() => forceKill(sh.pid!));
    job.assign(sh.pid!);
    const childPid = new Promise<number>((resolve) => sh.stdout.once("data", (d: Buffer) => resolve(Number(d.toString().trim()))));
    // 放进去之后才让它起孙进程（和闸门、agent 子进程的顺序一样）
    sh.stdin.write("go\n");
    const child = await childPid;
    onTestFinished(() => forceKill(child));

    expect(job.contains(sh.pid!)).toBe(true);
    expect(job.contains(child)).toBe(true);
    expect(job.contains(process.pid)).toBe(false);
    expect(job.processIds().toSorted()).toEqual([sh.pid!, child].toSorted());
    expect(job.limits()).toEqual({ killOnClose: true, breakawayAllowed: false });

    const dir = path.join("/sys/fs/cgroup", cgroupOf(sh.pid!)!);
    job.close();
    await waitUntil(() => !isProcessAlive(sh.pid!) && !isProcessAlive(child), { describe: () => `进程还活着：${sh.pid}、${child}` });
    await waitUntil(() => !fs.existsSync(dir), { describe: () => `cgroup 目录没删掉：${dir}` });
    expect(() => job.processIds()).toThrow(/已关闭/);
  });

  it("主人已经不在的 Job：下次建 Job 时 kill 掉、删掉；别的活着的守护进程的不碰", async () => {
    const own = path.join("/sys/fs/cgroup", cgroupOf("self")!);
    // 一个早就退出的进程号当主人（进程号 2^22 以上的不会有）、一个活着的（自己的父进程）当主人
    const stale = path.join(own, "ergo-job-4194305-1");
    const living = path.join(own, `ergo-job-${process.ppid}-999`);
    fs.mkdirSync(stale);
    fs.mkdirSync(living);
    onTestFinished(() => {
      // cgroup 目录只能 rmdir（里面的控制文件删不掉）
      for (const d of [stale, living]) {
        try {
          fs.rmdirSync(d);
        } catch {}
      }
    });
    const sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
    onTestFinished(() => forceKill(sleeper.pid!));
    fs.writeFileSync(path.join(stale, "cgroup.procs"), String(sleeper.pid));

    // 这个测试文件里第一次建 Job 时才收拾（每个守护进程第一次建 Job 时收拾一次）；前一条用例已经建过，所以另起一个进程来建。
    // 它多活 3 秒：进程走完之后才删得掉目录，删目录是隔一会儿重试的（守护进程一直活着，测试里的这个进程要等一下）
    const probe = spawn(process.execPath, ["--input-type=module", "-e", `import { createCgroupJob } from ${JSON.stringify(path.join(import.meta.dirname, "../src/process/cgroup-job.ts"))}; createCgroupJob().close(); setTimeout(() => {}, 3000);`], { stdio: "ignore" });
    await new Promise((resolve) => probe.once("exit", resolve));

    await waitUntil(() => !isProcessAlive(sleeper.pid!), { describe: () => `主人不在的 Job 里的进程还活着：${sleeper.pid}` });
    await waitUntil(() => !fs.existsSync(stale), { describe: () => `主人不在的 Job 没删掉：${stale}` });
    expect(fs.existsSync(living)).toBe(true);
  });
});

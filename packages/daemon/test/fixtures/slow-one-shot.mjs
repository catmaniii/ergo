// 测试用的一次性子进程（test/main/agent-limits.test.ts 的孤儿回收）：stdin 读一行请求，起一个跑 waitMs 毫秒的孙进程（像 Codex 的一次性进程起 app-server），
// 等它退出再在 stdout 写一行结果：孙进程的退出码。被当孤儿回收的话，自己没有结果、孙进程的退出码也不是 0。
import { spawn } from "node:child_process";

let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk;
  const end = input.indexOf("\n");
  if (end < 0) return;
  const { waitMs } = JSON.parse(input.slice(0, end));
  const child = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${Number(waitMs)})`], { stdio: "ignore", windowsHide: true });
  child.once("exit", (code) => process.stdout.write(`${JSON.stringify({ ok: true, result: { grandchildExit: code } })}\n`, () => process.exit(0)));
});

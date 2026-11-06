// 守卫按这台机器的路径写法判（和守护进程里一样：startDaemon 起动时设，guard/paths.ts 的 setGuardPathFlavor）。
// 碰真实文件系统（系统临时目录里的真文件）、又没起守护进程的测试在文件开头调一次 judgeHostPaths()：
// Linux 上路径是 /tmp/…，守卫要按 POSIX 语义算。Windows 上本来就是 Windows 语义，调了什么也不变。
// 纯判定的测试（写死 C:\… 的）不要用它：判定核心默认按 Windows 语义，那些用例在哪个系统上结果都一样。
import { setGuardPathFlavor } from "../../src/guard/paths.ts";

export function judgeHostPaths(): void {
  setGuardPathFlavor(process.platform === "win32" ? "win32" : "posix");
}

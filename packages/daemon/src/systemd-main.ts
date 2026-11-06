// Linux 上由 systemd 用户服务起二狗时的入口（单元文件见 deploy/systemd/ergo.service.example）：
//   <Node 22 的绝对路径> packages/daemon/src/systemd-main.ts
// Windows 上由服务管家（LSM）起二狗，它在拉起前把模型 key 从数据目录的密钥区注入环境（cli/service.ts 写的登记里 env.from: file）。
// Linux 上不经服务管家，这件事在这里做：服务商登记表（model-settings/providers.ts）里每个服务商的 secretFile 有就读进它的 keyEnv，
// 没有的跳过（和登记里的 optional 一样）；环境里已经设了的不覆盖（config/secrets.ts 的 keysFromSecretFiles）。然后照常加载 main.ts。
// 别的照 main.ts：数据目录是 ERGO_DATA_DIR，没设是主目录下的 .ergo；收到 SIGTERM（systemctl stop）优雅停止。
// systemd 的 Restart= 管挂了重起，单元里写 Delegate=yes：守护进程自己的 cgroup 归它管，Job（process/cgroup-job.ts）才建得了。
// @i18n-ignore-file log：进程入口只写日志
import os from "node:os";
import { resolveDataDir } from "./config/data-dir.ts";
import { keysFromSecretFiles } from "./config/secrets.ts";

Object.assign(process.env, keysFromSecretFiles(process.env, resolveDataDir(process.env, os.homedir())));

await import("./main.ts");

// 远程接手的中转进程怎么起（488）：找到这台电脑上的 ego-browser（和拉起 agent 同一份探测，web/ego-browser.ts），
// ego lite 没开着时先像用户自己打开那样替他打开（web/ego-open.ts，不在二狗的 Job 里），再直接起真的 ego-browser.exe
// 跑中转脚本——不经 agent PATH 上的那个 shim（它也只是先确保 ego lite 开着，这里自己做了）。
// 起不了的原因是给 agent 看的（工具结果里写，agent 接着按老办法 handOff）。
// @i18n-ignore-file model：给 agent 看的原因
import os from "node:os";
import { type EgoBrowserFound, ensureEgoOpen, realEgoOpenDeps } from "../web/index.ts";
import type { PhoneRelayLauncher } from "./relays.ts";

export function realPhoneRelayLauncher(input: {
  find: () => EgoBrowserFound | undefined;
  env: Readonly<Record<string, string | undefined>>;
  homeDir?: string;
  /** "正在开"的占位放哪（和 agent 的 shim 用同一个目录，几处同时要开时只开一次） */
  lockDir: string;
  platform?: NodeJS.Platform;
}): PhoneRelayLauncher {
  return {
    async prepare() {
      const found = input.find();
      if (!found) return { error: "这台电脑找不到 ego-browser（ego lite 没装，或者刚卸载、正在升级）" };
      if ((input.platform ?? process.platform) === "win32") {
        const opened = await ensureEgoOpen(realEgoOpenDeps({ found, env: input.env, homeDir: input.homeDir ?? os.homedir(), lockDir: input.lockDir }));
        if (opened.kind === "failed") return { error: "ego lite 没开着，二狗也没能替用户打开它" };
      }
      return { command: [found.path] };
    },
  };
}

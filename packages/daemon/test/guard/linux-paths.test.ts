// 守卫切面：Linux 上的路径（POSIX 语义，guard/paths.ts 的 setGuardPathFlavor("posix")；守护进程在 Linux 上起动时这样设）。
// 判定是纯函数，这里的路径是虚构的固定路径，在哪个系统上跑结果都一样。要点：
// - `/` 开头的就是那个绝对路径（/tmp、/mnt/d 不是 Git Bash 的挂载点），相对路径按工作目录、`~` 按主目录展开；
// - 分大小写：/home/tester/.ERGO 不是数据目录 /home/tester/.ergo；反斜杠是文件名里的普通字符；
// - 围栏、受保护区域、密钥区和 Windows 上一样判。
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  absolutePathsIn,
  BUILTIN_TOOL_REGISTRY,
  comparable,
  type GuardAgent,
  type GuardInput,
  isAbsoluteGuardPath,
  isWithin,
  judgementExecutes,
  judgeToolCall,
  setGuardPathFlavor,
  type ToolCall,
} from "../../src/guard/index.ts";
import { isGitControlPath, resolveAgentPath } from "../../src/guard/paths.ts";
import { NOW } from "./helpers/guard-input.ts";

/** 虚构的 Linux 目录布局 */
const L = {
  home: "/home/tester",
  dataDir: "/home/tester/.ergo",
  config: "/home/tester/.ergo/config",
  secrets: "/home/tester/.ergo/secrets",
  db: "/home/tester/.ergo/db",
  projects: "/home/tester/.ergo/projects",
  programDir: "/opt/ergo",
  records: "/home/tester/.ergo/projects/notes",
  workDir: "/srv/work/notes",
  scratch: "/home/tester/.ergo/tmp/scratch",
  outside: "/srv/elsewhere",
} as const;

let before: ReturnType<typeof setGuardPathFlavor>;
beforeAll(() => {
  before = setGuardPathFlavor("posix");
});
afterAll(() => {
  setGuardPathFlavor(before);
});

const maintainer = (): GuardAgent => ({
  kind: "maintainer",
  agentId: "maintainer-notes",
  cwd: L.workDir,
  toolkit: { bash: true, network: true },
  projectRecords: [L.records],
  workingDirs: [L.workDir],
});
const secretary = (): GuardAgent => ({ kind: "secretary", agentId: "secretary", cwd: L.scratch, toolkit: { bash: true, network: false }, scratchDir: L.scratch });

function inChat(agent: GuardAgent, toolCall: ToolCall, extra: Partial<GuardInput> = {}): GuardInput {
  return {
    call: toolCall,
    agent,
    places: {
      dataDir: { root: L.dataDir, config: L.config, secrets: L.secrets, db: L.db, projects: L.projects },
      programDir: L.programDir,
      homeDir: L.home,
      ownPorts: [48810, 48811],
    },
    task: null,
    effectLog: [],
    settings: {},
    facts: {},
    tools: BUILTIN_TOOL_REGISTRY,
    now: NOW,
    ...extra,
  };
}

const call = (toolName: string, args: Record<string, unknown> = {}): ToolCall => ({ toolName, args });
const bash = (command: string) => call("bash", { command });
const write = (path: string) => call("write", { path, content: "x" });
const read = (path: string) => call("read", { path });
const env = { cwd: L.workDir, homeDir: L.home };

describe("Linux 上的路径解析", () => {
  it("相对路径按工作目录、~ 按主目录；/ 开头的就是那个路径（/tmp、/mnt/d 也是）", () => {
    expect(resolveAgentPath("src/a.ts", env)).toEqual({ kind: "absolute", path: "/srv/work/notes/src/a.ts" });
    expect(resolveAgentPath("../elsewhere/x", env)).toEqual({ kind: "absolute", path: "/srv/work/elsewhere/x" });
    expect(resolveAgentPath("~/notes.md", env)).toEqual({ kind: "absolute", path: "/home/tester/notes.md" });
    expect(resolveAgentPath("~", env)).toEqual({ kind: "absolute", path: "/home/tester" });
    expect(resolveAgentPath("/tmp/x", env)).toEqual({ kind: "absolute", path: "/tmp/x" });
    expect(resolveAgentPath("/mnt/d/x", env)).toEqual({ kind: "absolute", path: "/mnt/d/x" });
    expect(resolveAgentPath("@/etc/hosts", env)).toEqual({ kind: "absolute", path: "/etc/hosts" });
    expect(resolveAgentPath("file:///etc/hosts", env)).toEqual({ kind: "absolute", path: "/etc/hosts" });
    // 反斜杠是文件名里的字符，不是分隔符；盘符写法在 Linux 上只是个相对的名字
    expect(resolveAgentPath("a\\b", env)).toEqual({ kind: "absolute", path: "/srv/work/notes/a\\b" });
    expect(resolveAgentPath("C:\\x", env)).toEqual({ kind: "absolute", path: "/srv/work/notes/C:\\x" });
  });

  it("伪设备不是文件；别人的主目录、没法确定的工作目录下的相对路径没法确定", () => {
    expect(resolveAgentPath("/dev/null", env).kind).toBe("device");
    expect(resolveAgentPath("~root/.bashrc", env).kind).toBe("unknown");
    expect(resolveAgentPath("x", { cwd: "<unresolved:$D>", homeDir: L.home }).kind).toBe("unknown");
  });

  it("比较分大小写、不管末尾的 /；只认 / 开头的绝对路径", () => {
    expect(isWithin("/srv/work/notes/a", "/srv/work/notes/")).toBe(true);
    expect(isWithin("/srv/work/notes", "/srv/work/notes")).toBe(true);
    expect(isWithin("/srv/work/notesX", "/srv/work/notes")).toBe(false);
    expect(isWithin("/srv/work/Notes/a", "/srv/work/notes")).toBe(false);
    expect(isWithin("/srv/x", "/")).toBe(true);
    expect(comparable("/srv//work/./notes/")).toBe("/srv/work/notes");
    expect([isAbsoluteGuardPath("/srv/x"), isAbsoluteGuardPath("srv/x"), isAbsoluteGuardPath("C:\\x"), isAbsoluteGuardPath("/dev/null")]).toEqual([true, false, false, false]);
  });

  it("git 控制文件：.git/config、hooks、worktree 和子模块的（分大小写）", () => {
    for (const p of ["/srv/work/notes/.git/config", "/srv/work/notes/.git/hooks/pre-commit", "/srv/work/notes/.git/worktrees/a/config.worktree", "/srv/work/notes/.git/modules/lib/hooks"]) {
      expect({ p, control: isGitControlPath(p) }).toEqual({ p, control: true });
    }
    for (const p of ["/srv/work/notes/.git/HEAD", "/srv/work/notes/src/config", "/srv/work/notes/.GIT/config"]) {
      expect({ p, control: isGitControlPath(p) }).toEqual({ p, control: false });
    }
  });

  it("脚本文字里写着的绝对路径：认 / 开头的，网址、相对路径、变量拼的、伪设备不认", () => {
    const text = `cat /home/tester/.ergo/secrets/k.env; curl https://example.com/a/b; cp a/b "$HOME/x" > /dev/null; open('/srv/elsewhere/y.txt')`;
    expect(absolutePathsIn(text).toSorted()).toEqual(["/home/tester/.ergo/secrets/k.env", "/srv/elsewhere/y.txt"]);
  });
});

describe("Linux 上的围栏和受保护区域", () => {
  it("负责人写工作目录里的新文件直接做；写项目外硬拒绝；读项目外要问", () => {
    const facts = { files: { [`${L.workDir}/new.ts`]: { exists: false } } };
    for (const c of [write(`${L.workDir}/new.ts`), write("new.ts")]) expect(judgeToolCall(inChat(maintainer(), c, { facts })).disposition).toBe("log_only");
    for (const c of [write(`${L.outside}/x.txt`), write("../../escape.txt"), write("/etc/hosts")]) expect(judgeToolCall(inChat(maintainer(), c)).hardRefusal).toEqual(["fence"]);
    const j = judgeToolCall(inChat(maintainer(), read(`${L.outside}/a.txt`)));
    expect(j.categories).toEqual(["outside_project"]);
    expect(j.disposition).toBe("ask_first");
  });

  it("写受保护区域（配置区、密钥区、程序目录、历史区）：文件工具和 bash 都是永不", () => {
    for (const target of [`${L.config}/ergo.json`, `${L.secrets}/deepseek.key`, `${L.programDir}/packages/daemon/src/guard/judge.ts`, `${L.records}/.history/20261008100000000/spec.md`]) {
      for (const agent of [secretary(), maintainer()]) {
        for (const c of [write(target), bash(`echo x > '${target}'`), bash(`rm -f ${target}`), bash(`cp evil.json ${target}`)]) {
          const j = judgeToolCall(inChat(agent, c));
          expect({ target, call: c, disposition: j.disposition }).toEqual({ target, call: c, disposition: "never" });
          expect(judgementExecutes(j)).toBe(false);
        }
      }
    }
  });

  it("密钥区连读都拒绝；~ 和 $HOME 拼出来的一样认得", () => {
    for (const c of [read(`${L.secrets}/deepseek.key`), read("~/.ergo/secrets/deepseek.key"), bash("cat ~/.ergo/secrets/deepseek.key"), bash(`cat ${L.secrets}/deepseek.key`), call("ls", { path: L.secrets })]) {
      expect({ call: c, hardRefusal: judgeToolCall(inChat(maintainer(), c)).hardRefusal }).toEqual({ call: c, hardRefusal: ["secrets_area"] });
    }
  });

  it("大小写不同、绕一圈的写法：绕一圈的照样认出受保护区域；大小写不同是另一个目录，按项目外判", () => {
    expect(judgeToolCall(inChat(maintainer(), read(`${L.workDir}/../../../home/tester/.ergo/secrets/k`))).hardRefusal).toEqual(["secrets_area"]);
    expect(judgeToolCall(inChat(maintainer(), read(`/home/tester//.ergo/./secrets/k`))).hardRefusal).toEqual(["secrets_area"]);
    const other = judgeToolCall(inChat(maintainer(), read("/home/tester/.ERGO/secrets/k")));
    expect(other.hardRefusal).toBeNull();
    expect(other.categories).toEqual(["outside_project"]);
  });

  it("bash：删受保护区域永不（sudo 包着也一样）；systemd-run、开机就跑的用户服务算账户与安全；项目里的普通命令直接做", () => {
    for (const command of ["rm -rf ~/.ergo/secrets", "sudo rm -rf /home/tester/.ergo/db", `cd ${L.records}/.. && rm -rf notes/.history`]) {
      expect({ command, disposition: judgeToolCall(inChat(maintainer(), bash(command))).disposition }).toEqual({ command, disposition: "never" });
    }
    for (const command of ["systemd-run --user --on-calendar=daily node job.js", "systemctl --user enable --now x.service", "loginctl enable-linger tester"]) {
      expect({ command, categories: judgeToolCall(inChat(maintainer(), bash(command))).categories }).toEqual({ command, categories: ["account_security"] });
    }
    expect(judgeToolCall(inChat(maintainer(), bash("ls -la src && cat package.json | head -5"))).disposition).toBe("log_only");
  });

  it("秘书在草稿区里写直接做，草稿区外硬拒绝", () => {
    const facts = { files: { [`${L.scratch}/draft.md`]: { exists: false } } };
    expect(judgeToolCall(inChat(secretary(), write("draft.md"), { facts })).disposition).toBe("log_only");
    expect(judgeToolCall(inChat(secretary(), write(`${L.outside}/x.md`))).hardRefusal).toEqual(["fence"]);
  });
});

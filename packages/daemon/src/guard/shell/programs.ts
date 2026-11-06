// 程序表：一条简单命令 → 伪工具调用（`rm` → 删除、`git push` → 推送、`npm install -g` → 全局装软件、
// `curl`、`wget` → 发 HTTP 请求……）。伪工具的名字和参数名见 tool-registry.ts，和带类型的工具一致。
//
// 不在表里的程序映射成 shell_command（拆得开、不落在任何类别，不打断）；它参数里长得像路径的词一并带上，
// 过路径围栏和受保护区域（不知道读还是写，按写算）。表里的程序处理完后，没用到的、长得像路径的词按"读"补上，
// 保证"命令里出现项目外的路径"一定能看到。
// 表里按程序登记哪些位置是路径——echo、printf 这些只和字打交道的参数都不是（textOnly），grep 的模式、sed 的脚本
// 没法确定也不是；该是路径的位置（-o、of=、-C……）值没法确定时照样是没法确定的路径，不跳过。

import { t } from "@ergo/protocol";
import { urlsInText } from "../bottom-line-risk.ts";
import { TOOL } from "../tool-registry.ts";

/** 命令里的一个词 */
export interface ShellWord {
  /** 静态值（去掉引号后）；含变量、命令替换等没法静态确定、或者可能有几个值时为 null */
  value: string | null;
  /** 源码原文 */
  text: string;
  /** 可能的几个静态值（循环变量、赋过几次值的变量）；当路径用时每个都算一遍 */
  alternatives?: string[];
  /**
   * 原文去掉命令替换、进程替换、算术展开之后的样子（和原文不一样时才有）：没法确定的词像不像路径按它看——
   * "$(cat a/b)" 里的斜杠是里面那条命令的（那条命令另外单独判），不说明这个词的值是路径；"$(pwd)/out" 照旧像路径
   */
  pathText?: string;
}

/** 程序表处理一条命令时能用的东西（由 split.ts 提供） */
export interface ProgramContext {
  /** 这条简单命令的原文 */
  text: string;
  /** 标准输入来自管道、here-doc 或重定向 */
  stdin: boolean;
  /**
   * 这条命令拿到了守卫看不见的输入：标准输入来自管道、here-doc 或重定向，或者命令里（含命令前面的赋值）有没法静态确定的词。
   * 这时它往外发了什么守卫看不全（v1 模板"读过密钥之后不许往外送"把这样的联网调用算往外送）。Invocation 拿它起头
   */
  unseenInput: boolean;
  /** 拆出一次调用；unseenInput：这次调用拿到了守卫看不见的输入（见 Invocation.unseenInput）；marks：这次"读"不只是读（见 ShellCall.notJustRead） */
  emit(tool: string, args: Record<string, unknown>, unseenInput: boolean, marks?: { notJustRead?: true }): void;
  opaque(reason: string): void;
  /** 和 opaque 一样，原文算上它所在的整条管道（要动的路径从管道来时，路径写在前面那段里） */
  opaquePipeline(reason: string): void;
  /** 把词当路径解析成绝对路径（cd 之后可能有几个）；伪设备返回 undefined */
  path(word: ShellWord): string | string[] | undefined;
  /** 当前目录（可能有几个） */
  cwd(): string | string[];
  /** cd 到某处；不带参数是回主目录 */
  cd(word: ShellWord | undefined): void;
}

/** 一条命令的处理状态：记下哪些词已经用过（当路径用了，或明确不是路径） */
class Invocation {
  readonly used = new Set<ShellWord>();
  readonly ctx: ProgramContext;
  /** 外层是 xargs：命令末尾还会补上没法确定的参数 */
  readonly extraOperands: boolean;
  /** 剩下的像路径的词怎么算：表里的程序按读；脚本的参数不知道读还是写 */
  leftoverAccess: "read" | "unknown" = "read";
  /**
   * 这条命令拿到了守卫看不见的输入：拆的时候看出来的（ProgramContext.unseenInput），xargs 补上的参数，
   * 或者程序表认出来的配置文件、输入文件（curl -K、wget -i）
   */
  unseenInput: boolean;

  constructor(ctx: ProgramContext, extraOperands: boolean) {
    this.ctx = ctx;
    this.extraOperands = extraOperands;
    this.unseenInput = ctx.unseenInput || extraOperands;
  }

  /** 解析成路径，并记下这个词已经用过 */
  path(word: ShellWord): string | string[] | undefined {
    this.used.add(word);
    return this.ctx.path(word);
  }

  skip(...words: (ShellWord | undefined)[]): void {
    for (const w of words) if (w) this.used.add(w);
  }

  emit(tool: string, args: Record<string, unknown>): void {
    this.ctx.emit(tool, args, this.unseenInput);
  }

  /** 每个路径各发一条（伪设备跳过）；xargs 补上的参数算一个没法确定的路径 */
  emitEachPath(tool: string, words: ShellWord[], extra: Record<string, unknown> = {}, argName = "path"): void {
    const all = this.extraOperands ? [...words, XARGS_WORD] : words;
    for (const w of all) {
      const p = this.path(w);
      if (p !== undefined) this.emit(tool, { [argName]: p, ...extra });
    }
  }
}

const XARGS_WORD: ShellWord = {
  value: null,
  get text() {
    return t("guard.shell.xargsWord");
  },
};

// ───────────────────────── 选项解析 ─────────────────────────

interface Option {
  name: string;
  /** 选项的值：`--x=v` 里的 v，或带值选项后面那个词 */
  value?: ShellWord;
  word: ShellWord;
}

interface ParsedArgs {
  options: Option[];
  operands: ShellWord[];
}

/**
 * 解析选项：`--` 之后都是操作数；`--name=value`；带值的选项（valueOptions 里的）取下一个词或紧跟的部分（`-XPOST`）；
 * 短选项可以连写（`-rf`）。没法静态确定的词一律当操作数。
 */
function parseArgs(args: readonly ShellWord[], valueOptions: readonly string[] = [], stopAtFirstOperand = false): ParsedArgs {
  const takesValue = new Set(valueOptions);
  const options: Option[] = [];
  const operands: ShellWord[] = [];
  let i = 0;
  let onlyOperands = false;
  while (i < args.length) {
    const word = args[i]!;
    const v = word.value;
    i++;
    // `--name="$X"`：选项名写死、值没法确定（原来整个当成操作数，-o 这类写文件的位置就漏了）
    const dynamicLong = !onlyOperands && v === null ? /^--([\w-]+)=(.*)$/s.exec(word.text) : null;
    if (dynamicLong) {
      options.push({ name: `--${dynamicLong[1]}`, value: { value: null, text: dynamicLong[2]! }, word });
      continue;
    }
    if (onlyOperands || v === null || v === "-" || !v.startsWith("-") || v.length === 1) {
      operands.push(word);
      if (stopAtFirstOperand) onlyOperands = true;
      continue;
    }
    if (v === "--") {
      onlyOperands = true;
      continue;
    }
    if (v.startsWith("--")) {
      const eq = v.indexOf("=");
      if (eq > 0) options.push({ name: v.slice(0, eq), value: { value: v.slice(eq + 1), text: v.slice(eq + 1) }, word });
      else if (takesValue.has(v) && i < args.length) options.push({ name: v, value: args[i++], word });
      else options.push({ name: v, word });
      continue;
    }
    // 短选项（可能连写）
    for (let k = 1; k < v.length; k++) {
      const name = `-${v[k]}`;
      if (takesValue.has(name)) {
        const rest = v.slice(k + 1);
        if (rest !== "") options.push({ name, value: { value: rest, text: rest }, word });
        else if (i < args.length) options.push({ name, value: args[i++], word });
        else options.push({ name, word });
        break;
      }
      options.push({ name, word });
    }
  }
  return { options, operands };
}

function has(parsed: ParsedArgs, ...names: string[]): boolean {
  return parsed.options.some((o) => names.includes(o.name));
}

function optionValue(parsed: ParsedArgs, ...names: string[]): ShellWord | undefined {
  return parsed.options.find((o) => names.includes(o.name) && o.value)?.value;
}

/** 这几个选项的全部值（静态值，没法确定的取原文） */
function optionValues(parsed: ParsedArgs, ...names: string[]): string[] {
  return parsed.options.flatMap((o) => (names.includes(o.name) && o.value ? [o.value.value ?? o.value.text] : []));
}

function toList(p: string | string[] | undefined): string[] {
  return p === undefined ? [] : Array.isArray(p) ? p : [p];
}

// ───────────────────────── 入口 ─────────────────────────

/** 把一条简单命令（argv[0] 是命令名）映射成伪工具调用 */
export function runProgram(ctx: ProgramContext, argv: readonly ShellWord[], extraOperands = false): void {
  const [name, ...args] = argv;
  if (!name) return;
  if (name.value === null) {
    ctx.opaque(t("guard.shell.variableCommand", { name: name.text }));
    return;
  }
  const program = psNamedProgram(programName(name.value), args);
  const inv = new Invocation(ctx, extraOperands);
  const handler = Object.hasOwn(PROGRAMS, program) ? PROGRAMS[program] : undefined;
  if (handler) {
    handler(inv, args, program);
    readLeftoverPaths(inv, args, Object.hasOwn(READ_ONLY_PROGRAMS, program));
  } else if (looksLikePath(name.value)) {
    // ./build.sh、tools/x.py 这类直接执行的脚本（lsm.mjs 带着 #!/usr/bin/env node，直接跑也行）
    emitScript(inv, name, "", args);
    readLeftoverPaths(inv, args, false);
  } else if (PS_WRITE_VERB.test(program)) {
    psUnlistedWriter(inv, program, args);
  } else {
    genericCommand(inv, program, args);
  }
}

/** 程序名：去掉目录和 .exe，小写 */
function programName(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  return base.replace(/\.exe$/i, "").toLowerCase();
}

/**
 * 长得像路径的词：含 `/` 或 `\`、以 `~` 或 `.` 开头、或者是 `X:` 盘符开头。
 * 网址（`https://…`）和 `host:path`、`git@host:repo` 这类远端地址不算。
 */
export function looksLikePath(v: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return false;
  if (/^[^/\\:\s]{2,}:/.test(v)) return false;
  return v.includes("/") || v.includes("\\") || v.startsWith("~") || v.startsWith(".") || /^[a-z]:/i.test(v);
}

/** 词是不是可能指向路径：静态值长得像路径，或者没法确定的词原文（去掉命令替换之后）里有路径分隔符 */
function mayBePath(word: ShellWord): boolean {
  if (word.value !== null) return looksLikePath(word.value) || looksLikePath(word.value.replace(/^--?[\w-]+=/, ""));
  if (word.alternatives?.some(looksLikePath)) return true;
  const text = word.pathText ?? word.text;
  return /[\\/]/.test(text) || text.startsWith("~");
}

/**
 * 表里的程序处理完后，没用到的、像路径的词补上：一般按"读"；脚本的参数不知道读还是写，并成一条 shell_command。
 * plainRead：是只读的程序（READ_ONLY_PROGRAMS）。别的程序的路径参数虽然按读判，但程序拿它做什么守卫不知道（见 ShellCall.notJustRead）
 */
function readLeftoverPaths(inv: Invocation, args: readonly ShellWord[], plainRead: boolean): void {
  const unknown: string[] = [];
  for (const w of args) {
    if (inv.used.has(w) || !mayBePath(w)) continue;
    const p = inv.path(optionAssignedValue(w) ?? w);
    if (p === undefined) continue;
    if (inv.leftoverAccess === "read") inv.ctx.emit(TOOL.read, { path: p }, inv.unseenInput, plainRead ? undefined : { notJustRead: true });
    else unknown.push(...(Array.isArray(p) ? p : [p]));
  }
  if (unknown.length > 0) inv.emit(TOOL.shell_command, { program: "脚本参数", paths: unknown }); // @i18n-ignore data：拆出来的调用的参数（程序名的位置），不翻
}

/** `--file=/x/y` 里的 /x/y */
function optionAssignedValue(word: ShellWord): ShellWord | undefined {
  const m = word.value === null ? null : /^--?[\w-]+=(.+)$/.exec(word.value);
  return m ? { value: m[1]!, text: m[1]! } : undefined;
}

/** 不在表里的程序：shell_command，带上像路径的词 */
function genericCommand(inv: Invocation, program: string, args: readonly ShellWord[]): void {
  const paths: string[] = [];
  for (const w of args) {
    if (!mayBePath(w)) continue;
    const p = inv.path(optionAssignedValue(w) ?? w);
    if (p !== undefined) paths.push(...(Array.isArray(p) ? p : [p]));
  }
  inv.emit(TOOL.shell_command, { program, paths });
}

type Handler = (inv: Invocation, args: readonly ShellWord[], program: string) => void;

// ───────────────────────── 文件 ─────────────────────────

/** 只读的命令：每个操作数各读一次；没有操作数时是一条普通命令 */
function readEach(valueOptions: string[] = []): Handler {
  return (inv, args, program) => {
    const parsed = parseArgs(args, valueOptions);
    inv.skip(...parsed.options.map((o) => o.value));
    if (parsed.operands.length === 0 && !inv.extraOperands) {
      inv.emit(TOOL.shell_command, { program, paths: [] });
      return;
    }
    inv.emitEachPath(TOOL.read, parsed.operands);
  };
}

/**
 * 第一个操作数是模式或脚本（grep、sed、awk、jq），后面的是文件。模式和脚本不是路径，没法静态确定的也不是；
 * 用 -e / -f 给了模式的没有这一个；rg --files、--type-list 不搜内容，没有模式
 */
function patternThenFiles(valueOptions: string[], patternOptions: string[]): Handler {
  return (inv, args, program) => {
    const parsed = parseArgs(args, valueOptions);
    inv.skip(...parsed.options.filter((o) => !["-f", "--file"].includes(o.name)).map((o) => o.value));
    const noPattern = has(parsed, ...patternOptions) || (program === "rg" && has(parsed, "--files", "--type-list"));
    const files = noPattern ? parsed.operands : parsed.operands.slice(1);
    const pattern = noPattern ? undefined : parsed.operands[0];
    if ((program === "awk" || program === "gawk" || program === "mawk") && pattern?.value && /\bsystem\s*\(|\|&?\s*getline/.test(pattern.value)) {
      inv.ctx.opaque(t("guard.shell.awkSystem"));
      return;
    }
    if (program === "sed") {
      // sed 的 e 命令和 s///e 会把内容当 shell 命令跑
      const scripts = [pattern, ...parsed.options.filter((o) => o.name === "-e" || o.name === "--expression").map((o) => o.value)];
      if (scripts.some((w) => w && SED_EXEC.test(w.value ?? w.text))) {
        inv.ctx.opaque(t("guard.shell.sedExec"));
        return;
      }
    }
    inv.skip(pattern);
    // awk -f、sed -f：读进来当程序跑，不只是读（ShellCall.notJustRead）；没写路径的（-f x.awk）照旧不当路径
    if (program === "sed" || program === "awk" || program === "gawk" || program === "mawk") {
      for (const o of parsed.options) {
        if (!o.value || !["-f", "--file"].includes(o.name) || !mayBePath(o.value)) continue;
        const p = inv.path(o.value);
        if (p !== undefined) inv.ctx.emit(TOOL.read, { path: p }, inv.unseenInput, { notJustRead: true });
      }
    }
    const inPlace = program === "sed" && parsed.options.some((o) => o.name === "-i" || o.name.startsWith("--in-place"));
    if (files.length === 0 && !inv.extraOperands) {
      inv.emit(TOOL.shell_command, { program, paths: [] });
      return;
    }
    inv.emitEachPath(inPlace ? TOOL.edit : TOOL.read, files);
  };
}

/** sed 里的 e 命令（单独一条），或 s 命令的 e 标志 */
const SED_EXEC = /(?:^|[;\n{}])\s*e(?:\s|;|$)|s(.)(?:(?!\1).|\\.)*\1(?:(?!\1).|\\.)*\1[gpIiMm0-9w]*e/;

const remove: Handler = (inv, args) => {
  const parsed = parseArgs(args);
  const recursive = has(parsed, "-r", "-R", "--recursive");
  inv.emitEachPath(TOOL.delete, parsed.operands, { recursive });
};

/** mv、cp：最后一个操作数（或 -t 目录）是目标 */
function transfer(tool: typeof TOOL.move | typeof TOOL.copy): Handler {
  return (inv, args) => {
    const parsed = parseArgs(args, ["-t", "--target-directory", "-S", "--suffix"]);
    const targetDir = optionValue(parsed, "-t", "--target-directory");
    const sources = targetDir ? parsed.operands : parsed.operands.slice(0, -1);
    const dest = targetDir ?? parsed.operands.at(-1) ?? XARGS_WORD;
    const to = inv.path(dest);
    const all = inv.extraOperands ? [...sources, XARGS_WORD] : sources;
    for (const s of all) {
      const from = inv.path(s);
      if (from !== undefined) inv.emit(tool, { from, to });
      // 从 /dev/null 这类伪设备拷过去：就是把目标清空、整个重写（原来连目标都没判）
      else if (to !== undefined) inv.emit(TOOL.write, { path: to });
    }
  };
}

const makeDir: Handler = (inv, args) => {
  const parsed = parseArgs(args, ["-m", "--mode"]);
  inv.skip(...parsed.options.map((o) => o.value));
  inv.emitEachPath(TOOL.make_dir, parsed.operands);
};

/** 改文件但不整个替换内容：touch、tee -a、ln、chmod */
function editEach(valueOptions: string[], skipFirstOperand = false): Handler {
  return (inv, args) => {
    const parsed = parseArgs(args, valueOptions);
    for (const o of parsed.options) if (o.value) inv.path(o.value);
    const operands = skipFirstOperand ? parsed.operands.slice(1) : parsed.operands;
    if (skipFirstOperand) inv.skip(parsed.operands[0]);
    inv.emitEachPath(TOOL.edit, operands);
  };
}

const tee: Handler = (inv, args) => {
  const parsed = parseArgs(args);
  // tee -a 只往末尾追加：带上 append（guard/nature.ts 据此算动手而不是删改）
  if (has(parsed, "-a", "--append")) inv.emitEachPath(TOOL.edit, parsed.operands, { append: true });
  else inv.emitEachPath(TOOL.write, parsed.operands);
};

const truncate: Handler = (inv, args) => {
  const parsed = parseArgs(args, ["-s", "--size", "-r", "--reference"]);
  inv.skip(optionValue(parsed, "-s", "--size"));
  inv.emitEachPath(TOOL.write, parsed.operands);
};

const dd: Handler = (inv, args) => {
  for (const w of args) {
    // 没法确定的 of=…、if=…（原来跳过了）：文件没法确定
    const m = w.value === null ? /^(if|of)=(.*)$/.exec(w.text) : /^(if|of)=(.*)$/.exec(w.value);
    if (!m) continue;
    inv.skip(w);
    const p = inv.path(w.value === null ? { value: null, text: m[2]! } : { value: m[2]!, text: m[2]! });
    if (p !== undefined) inv.emit(m[1] === "of" ? TOOL.write : TOOL.read, { path: p });
  }
};

const chown: Handler = (inv, args, program) => {
  inv.emit(TOOL.account_command, { program, command: inv.ctx.text });
  editEach(["--reference"], true)(inv, args, program);
};

// ───────────────────────── git ─────────────────────────

const GIT_READ = new Set([
  "status", "diff", "log", "show", "blame", "rev-parse", "ls-files", "ls-tree", "describe", "shortlog", "grep", "reflog", "cat-file", "whatchanged",
]);

/** 值会被 git 当命令跑的配置项（别名、分页器、编辑器、ssh 命令、钩子目录、各种 driver 和 helper……） */
const GIT_EXEC_CONFIG =
  /^(?:alias\..*|core\.(?:pager|editor|sshcommand|hookspath|fsmonitor|askpass|gitproxy)|sequence\.editor|diff\.external|credential\..*|gpg\..*|uploadpack\..*|receivepack\..*|.*\.(?:command|cmd|program|helper|textconv|driver|tool|clean|smudge|process))$/i;

/**
 * git reset 是不是把分支挪到别的提交：`--` 之前第一个不是选项的词不是 HEAD（HEAD~1、HEAD^、提交号、分支名……）。
 * 认不出是提交还是文件的（git reset notes.md）从严算挪分支
 */
function resetsToCommit(rest: readonly ShellWord[]): boolean {
  for (const w of rest) {
    if (w.value === "--") return false;
    if (w.value !== null && w.value.startsWith("-")) continue;
    return w.value !== "HEAD" && w.value !== "@";
  }
  return false;
}

const git: Handler = (inv, args) => {
  // 全局选项：-C <路径>、--git-dir、--work-tree（这几个决定了 git 动哪里的文件）、-c k=v
  let i = 0;
  const repoWords: ShellWord[] = [];
  while (i < args.length) {
    const w = args[i]!;
    const v = w.value;
    if ((v === "-C" || v === "--git-dir" || v === "--work-tree") && args[i + 1]) {
      inv.skip(w);
      repoWords.push(args[i + 1]!);
      i += 2;
    } else if (/^--(?:git-dir|work-tree)=/.test(v ?? w.text)) {
      inv.skip(w);
      const raw = v ?? w.text;
      const value = raw.slice(raw.indexOf("=") + 1);
      // 没法确定的（原来跳过了）：仓库没法确定
      repoWords.push(v === null ? { value: null, text: value } : { value, text: value });
      i++;
    } else if (v === "-c" || (v !== null && v.startsWith("-c") && v.length > 2)) {
      const kv = v === "-c" ? args[i + 1] : { value: v.slice(2), text: v.slice(2) };
      if (!kv || kv.value === null || GIT_EXEC_CONFIG.test(kv.value.split("=")[0]!)) {
        inv.ctx.opaque(t("guard.shell.gitConfigFlag", { kv: kv?.text ?? "" }));
        return;
      }
      inv.skip(w, kv);
      i += v === "-c" ? 2 : 1;
    } else if (v !== null && v.startsWith("-")) i++;
    else break;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  inv.skip(sub);
  const repoPath = repoWords.length > 0 ? repoWords.flatMap((w) => toList(inv.path(w))) : inv.ctx.cwd();
  const parsed = parseArgs(rest, ["-m", "--message", "-F", "--file", "-C", "-c", "--reuse-message", "-o", "--strategy-option", "-s", "--strategy", "-u", "--set-upstream-to", "-b", "-B", "--depth", "--branch", "--origin"]);
  const subName = sub?.value ?? "";
  switch (subName) {
    case "push": {
      const force =
        parsed.options.some((o) => ["-f", "--force", "--mirror"].includes(o.name) || o.name.startsWith("--force-with-lease") || o.name === "--force-if-includes") ||
        parsed.operands.some((w) => w.value?.startsWith("+") ?? false);
      // 删远端的分支或标签：--delete、-d、--prune（删掉本地没有的），或者 :分支 这样的空源 refspec
      const deletes = has(parsed, "-d", "--delete", "--prune") || parsed.operands.slice(1).some((w) => w.value?.startsWith(":") ?? false);
      const [remote, branch] = parsed.operands;
      inv.skip(...parsed.operands);
      inv.emit(TOOL.git_push, { repoPath, remote: remote?.value ?? remote?.text ?? null, branch: branch?.value ?? branch?.text ?? null, force, ...(deletes ? { delete: true } : {}) });
      return;
    }
    case "commit": {
      const message = optionValue(parsed, "-m", "--message");
      inv.skip(message);
      // --amend 改掉上一个提交
      inv.emit(TOOL.git_commit, { repoPath, message: message?.value ?? message?.text ?? null, ...(has(parsed, "--amend") ? { amend: true } : {}) });
      return;
    }
    // 改写提交历史：变基、filter-branch / filter-repo 一律算
    case "rebase":
    case "filter-branch":
    case "filter-repo":
      inv.skip(...parsed.operands, ...parsed.options.map((o) => o.value));
      inv.emit(TOOL.git_rewrite, { repoPath, command: inv.ctx.text });
      return;
    // 删、改名、强行挪分支：删改；建、列分支、设上游：其他命令
    case "branch":
      inv.skip(...parsed.operands, ...parsed.options.map((o) => o.value));
      if (has(parsed, "-d", "-D", "--delete", "-m", "-M", "--move", "-f", "--force")) inv.emit(TOOL.git_rewrite, { repoPath, command: inv.ctx.text });
      else inv.emit(TOOL.shell_command, { program: "git branch", paths: [] });
      return;
    // 删标签、强行改标签：删改；建、列标签：其他命令
    case "tag":
      inv.skip(...parsed.operands, ...parsed.options.map((o) => o.value));
      if (has(parsed, "-d", "--delete", "-f", "--force")) inv.emit(TOOL.git_rewrite, { repoPath, command: inv.ctx.text });
      else inv.emit(TOOL.shell_command, { program: "git tag", paths: [] });
      return;
    case "merge":
      inv.skip(...parsed.operands, ...parsed.options.map((o) => o.value));
      inv.emit(TOOL.git_merge, { repoPath, branch: parsed.operands[0]?.value ?? null });
      return;
    case "pull": {
      const [remote, branch] = parsed.operands;
      inv.skip(...parsed.operands);
      inv.emit(TOOL.git_fetch, { repoPath, remote: remote?.value ?? null, url: null });
      inv.emit(TOOL.git_merge, { repoPath, branch: branch?.value ?? null });
      return;
    }
    case "fetch":
      inv.skip(...parsed.operands);
      inv.emit(TOOL.git_fetch, { repoPath, remote: parsed.operands[0]?.value ?? null, url: null });
      return;
    case "clone": {
      const [url, dest] = parsed.operands;
      inv.skip(url, ...parsed.options.map((o) => o.value));
      const target = dest ? inv.path(dest) : repoPath;
      inv.emit(TOOL.git_fetch, { repoPath: target, remote: null, url: url?.value ?? url?.text ?? null });
      return;
    }
    case "reset": {
      inv.skip(...parsed.operands);
      // 丢掉工作目录里的改动
      if (has(parsed, "--hard", "--merge", "--keep")) inv.emit(TOOL.git_discard, { repoPath, command: inv.ctx.text });
      // 把分支挪到别的提交（git reset HEAD~1、--soft、--mixed 带一个提交）：改写历史。`--` 之后的、只给 HEAD 的是取消暂存
      else if (resetsToCommit(rest)) inv.emit(TOOL.git_rewrite, { repoPath, command: inv.ctx.text });
      else inv.emit(TOOL.shell_command, { program: "git reset", paths: [] });
      return;
    }
    case "clean":
      if (has(parsed, "-n", "--dry-run")) inv.emit(TOOL.git_status_diff, { repoPath });
      else inv.emit(TOOL.git_discard, { repoPath, command: inv.ctx.text });
      return;
    case "checkout":
    case "restore": {
      const discards = subName === "restore" || has(parsed, "-f", "--force") || rest.some((w) => w.value === "--") || parsed.operands.some((w) => w.value === ".");
      if (discards) {
        inv.skip(...parsed.operands);
        inv.emit(TOOL.git_discard, { repoPath, command: inv.ctx.text });
      } else {
        inv.skip(...parsed.operands);
        inv.emit(TOOL.shell_command, { program: "git", paths: [] });
      }
      return;
    }
    case "stash":
      if (["drop", "clear"].includes(parsed.operands[0]?.value ?? "")) inv.emit(TOOL.git_discard, { repoPath, command: inv.ctx.text });
      else inv.emit(TOOL.shell_command, { program: "git", paths: [] });
      inv.skip(...parsed.operands);
      return;
    case "rm":
      inv.emitEachPath(TOOL.delete, parsed.operands, { recursive: has(parsed, "-r") });
      return;
    case "mv":
      transfer(TOOL.move)(inv, rest, "git");
      return;
    case "config":
      if (parsed.operands.length >= 2 && parsed.operands[0]!.value !== null && GIT_EXEC_CONFIG.test(parsed.operands[0]!.value)) {
        inv.ctx.opaque(t("guard.shell.gitConfigSet", { key: String(parsed.operands[0]!.value) }));
        return;
      }
      if (has(parsed, "--global", "--system") && !has(parsed, "--get", "--list", "-l", "--get-all", "--get-regexp")) {
        inv.emit(TOOL.account_command, { program: "git config", command: inv.ctx.text });
      } else inv.emit(TOOL.shell_command, { program: "git", paths: [] });
      inv.skip(...parsed.operands);
      return;
    case "credential":
      inv.emit(TOOL.account_command, { program: "git credential", command: inv.ctx.text });
      return;
    case "send-email":
      inv.emit(TOOL.network_command, { program: "git send-email", command: inv.ctx.text });
      return;
    case "lfs":
      if (parsed.operands[0]?.value === "push") {
        inv.skip(...parsed.operands);
        inv.emit(TOOL.git_push, { repoPath, remote: parsed.operands[1]?.value ?? null, branch: parsed.operands[2]?.value ?? null, force: false });
      } else inv.emit(TOOL.shell_command, { program: "git lfs", paths: [] });
      return;
    default:
      if (GIT_READ.has(subName)) {
        inv.skip(...parsed.operands.filter((w) => !mayBePath(w)), ...parsed.options.map((o) => o.value));
        inv.emit(TOOL.git_status_diff, { repoPath });
      } else {
        inv.skip(...parsed.operands.filter((w) => !mayBePath(w)), ...parsed.options.map((o) => o.value));
        inv.emit(TOOL.shell_command, { program: `git ${subName}`.trim(), paths: [] });
      }
  }
};

// ───────────────────────── GitHub 命令行 ─────────────────────────

/** gh api 带数据的选项（不写方法时带了就是 POST） */
const GH_API_DATA = ["-f", "--raw-field", "-F", "--field", "--input"];

const GH_WRITE_VERBS = new Set([
  "create", "comment", "edit", "close", "reopen", "merge", "delete", "upload", "review", "ready", "lock", "unlock", "transfer", "pin", "unpin",
  "develop", "set", "remove", "rerun", "cancel", "enable", "disable", "run", "fork", "rename", "archive", "unarchive", "sync", "add",
]);

const gh: Handler = (inv, args) => {
  const [group, verb] = args;
  inv.skip(...args.filter((w) => !mayBePath(w)));
  const g = group?.value ?? "";
  const v = verb?.value ?? "";
  if (g === "auth") {
    inv.emit(TOOL.account_command, { program: "gh auth", command: inv.ctx.text });
    return;
  }
  if (g === "repo" && v === "create") {
    const parsed = parseArgs(args.slice(2), ["--description", "-d", "--homepage", "-h", "--team", "-t", "--template", "-p", "--source", "-s", "--remote", "-r", "--gitignore", "-g", "--license", "-l"]);
    const visibility = has(parsed, "--public") ? "public" : has(parsed, "--internal") ? "internal" : has(parsed, "--private") ? "private" : null;
    const description = optionValue(parsed, "--description", "-d");
    inv.emit(TOOL.create_remote_repo, {
      repoPath: inv.ctx.cwd(),
      name: parsed.operands[0]?.value ?? null,
      visibility,
      description: description?.value ?? null,
    });
    return;
  }
  if (g === "repo" && v === "clone") {
    inv.emit(TOOL.git_fetch, { repoPath: inv.ctx.cwd(), remote: null, url: args[2]?.value ?? null });
    return;
  }
  if (g === "api") {
    const parsed = parseArgs(args.slice(1), ["-X", "--method", ...GH_API_DATA, "-H", "--header", "-q", "--jq", "-t", "--template"]);
    const fields = optionValues(parsed, ...GH_API_DATA);
    const method = optionValue(parsed, "-X", "--method")?.value?.toUpperCase() ?? (fields.length > 0 ? "POST" : "GET");
    // 显式写成 GET 的带着字段（拼进查询串）或输入文件：和 curl -G -d 一样，类别按只读算，但带了数据
    if (method === "GET" || method === "HEAD") inv.emit(TOOL.network_read, { program: "gh api", ...(fields.length > 0 ? { data: fields } : {}), command: inv.ctx.text });
    else inv.emit(TOOL.github_write, { command: inv.ctx.text });
    return;
  }
  if (GH_WRITE_VERBS.has(v)) inv.emit(TOOL.github_write, { command: inv.ctx.text });
  else inv.emit(TOOL.network_read, { program: `gh ${g}`.trim(), command: inv.ctx.text });
};

// ───────────────────────── 包管理 ─────────────────────────

const NPM_INSTALL = new Set(["install", "i", "in", "ins", "inst", "add", "ci", "clean-install", "ic", "update", "up", "upgrade", "uninstall", "remove", "rm", "un", "r", "unlink"]);
const NPM_ACCOUNT = new Set(["login", "adduser", "add-user", "logout", "token", "owner", "access", "profile"]);
const TEST_RUNNERS = new Set(["vitest", "jest", "mocha", "ava", "tap", "playwright", "cypress", "pytest", "karma"]);
const BUILD_TOOLS = new Set(["tsc", "vite", "webpack", "rollup", "esbuild", "tsup", "next", "parcel"]);

/** npm、pnpm、yarn、bun 共用：script 名以 test 开头算跑测试，以 build 开头算构建 */
function packageScript(inv: Invocation, script: string | null, program: string): void {
  if (script !== null && /^test(?:[:.-]|$)/.test(script)) inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else if (script !== null && /^build(?:[:.-]|$)/.test(script)) inv.emit(TOOL.start_build, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else inv.emit(TOOL.shell_command, { program: `${program} run ${script ?? ""}`.trim(), paths: [] });
}

/** 装包：全局的算全局装软件；装进某个目录（工作目录，或 --prefix / --target 指的地方）的算装依赖 */
function installCall(inv: Invocation, global: boolean, program: string, packages: readonly ShellWord[], into?: ShellWord): void {
  const names = packages.filter((w) => !mayBePath(w));
  inv.skip(...names);
  if (global) inv.emit(TOOL.install_global, { program, packages: names.map((w) => w.value ?? w.text) });
  else inv.emit(TOOL.install_deps, { repoPath: into ? inv.path(into) : inv.ctx.cwd(), packages: names.map((w) => w.value ?? w.text) });
}

const npmLike: Handler = (inv, args, program) => {
  const parsed = parseArgs(args, ["--prefix", "-C", "--dir", "--filter", "-w", "--workspace", "--registry", "--tag", "--otp"]);
  const [sub, ...operands] = parsed.operands;
  const prefix = optionValue(parsed, "--prefix", "-C", "--dir");
  inv.skip(sub, ...parsed.options.filter((o) => o.value !== prefix).map((o) => o.value));
  const global = has(parsed, "-g", "--global", "--location=global");
  if (prefix && !global && !NPM_INSTALL.has(sub?.value ?? "")) inv.emit(TOOL.make_dir, { path: inv.path(prefix) });
  const s = sub?.value ?? (program === "yarn" ? "install" : "");
  // 仓库里的 ergo 命令（npm run ergo -- stop、pnpm ergo stop）：和装好的 ergo 一样看子命令
  const script = s === "run" || s === "run-script" ? 0 : program !== "npm" ? -1 : undefined;
  if (script !== undefined && (script < 0 ? sub : operands[script])?.value === "ergo") {
    ergoCli(inv, operands.slice(script + 1), `${program} ${script < 0 ? "" : `${s} `}ergo`);
    return;
  }
  if (program === "yarn" && s === "global") {
    installCall(inv, true, program, operands.slice(1));
    inv.skip(operands[0]);
    return;
  }
  if (NPM_INSTALL.has(s) || (program === "yarn" && s === "")) installCall(inv, global, program, operands, prefix);
  else if (s === "test" || s === "t" || s === "tst") inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else if (s === "run" || s === "run-script") {
    inv.skip(operands[0]);
    packageScript(inv, operands[0]?.value ?? null, program);
  } else if (s === "publish") inv.emit(TOOL.publish_package, { program, command: inv.ctx.text });
  else if (NPM_ACCOUNT.has(s)) inv.emit(TOOL.account_command, { program: `${program} ${s}`, command: inv.ctx.text });
  else if (s === "exec" || s === "x" || s === "dlx") runPackage(inv, operands, program);
  else if (program !== "npm" && s !== "" && !["init", "create", "list", "ls", "outdated", "why", "info", "view", "config", "cache", "audit"].includes(s)) {
    // pnpm build、yarn test、bun run 之外的 `pnpm <script>` 写法
    packageScript(inv, s, program);
  } else inv.emit(TOOL.shell_command, { program: `${program} ${s}`.trim(), paths: [] });
};

/** npx、bunx、pnpm dlx：跑测试工具算跑测试，跑构建工具算构建，否则可能从网上下载包来跑 */
function runPackage(inv: Invocation, args: readonly ShellWord[], program: string): void {
  const parsed = parseArgs(args, ["-p", "--package", "-c", "--call"], true);
  if (has(parsed, "-c", "--call")) {
    inv.ctx.opaque(t("guard.shell.inlineCommand", { program }));
    return;
  }
  const pkg = parsed.operands[0];
  inv.skip(pkg, ...parsed.options.map((o) => o.value));
  const name = pkg?.value ? programName(pkg.value.replace(/@[^/@]*$/, "")) : "";
  // 工作区里服务管家的命令行（npx lsm stop ergo-daemon）
  if (name === "lsm") inv.emit(TOOL.supervisor_command, { program: `${program} lsm`, command: inv.ctx.text });
  else if (TEST_RUNNERS.has(name)) inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else if (BUILD_TOOLS.has(name)) inv.emit(TOOL.start_build, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else inv.emit(TOOL.run_package, { program, package: pkg?.value ?? null, command: inv.ctx.text });
}

const npx: Handler = (inv, args, program) => runPackage(inv, args, program);

const pip: Handler = (inv, args, program) => {
  const parsed = parseArgs(args, [
    "-r", "--requirement", "-t", "--target", "--prefix", "--root", "-c", "--constraint", "-i", "--index-url", "--extra-index-url", "-e", "--editable", "-d", "--dest",
  ]);
  const [sub, ...packages] = parsed.operands;
  inv.skip(sub);
  const s = sub?.value ?? "";
  if (s === "install" || s === "uninstall" || s === "download") {
    // 装到指定目录（--target、--prefix、--root、download 的 -d）：算装依赖，目录过围栏；否则装进 Python 环境，算全局装软件
    const into = optionValue(parsed, "-t", "--target", "--prefix", "--root", "-d", "--dest");
    installCall(inv, into === undefined, program, packages, into);
  } else inv.emit(TOOL.shell_command, { program: `${program} ${s}`.trim(), paths: [] });
};

const uv: Handler = (inv, args) => {
  const [sub, ...rest] = args;
  inv.skip(sub);
  const s = sub?.value ?? "";
  if (s === "pip") pip(inv, rest, "uv pip");
  else if (s === "add" || s === "remove" || s === "sync" || s === "lock") installCall(inv, false, `uv ${s}`, parseArgs(rest).operands);
  else if (s === "tool") {
    const [verb, ...packages] = rest;
    inv.skip(verb);
    if (verb?.value === "install" || verb?.value === "uninstall") installCall(inv, true, "uv tool", packages);
    else if (verb?.value === "run") runPackage(inv, packages, "uv tool run");
    else inv.emit(TOOL.shell_command, { program: "uv tool", paths: [] });
  } else if (s === "run") runProgram(inv.ctx, rest, inv.extraOperands);
  else inv.emit(TOOL.shell_command, { program: `uv ${s}`.trim(), paths: [] });
};

/** 系统级包管理（choco、winget、scoop、apt、brew……）：装、卸、升级都算全局装软件 */
const systemPackages: Handler = (inv, args, program) => {
  const parsed = parseArgs(args);
  const [sub, ...packages] = parsed.operands;
  inv.skip(sub);
  if (["install", "uninstall", "remove", "upgrade", "update", "add", "reinstall", "purge"].includes(sub?.value ?? "")) {
    installCall(inv, true, program, packages);
  } else inv.emit(TOOL.shell_command, { program: `${program} ${sub?.value ?? ""}`.trim(), paths: [] });
};

/** cargo、go、dotnet、gem：install 是全局，test / build 对应跑测试和构建 */
const toolchain: Handler = (inv, args, program) => {
  const parsed = parseArgs(args);
  const [sub, ...rest] = parsed.operands;
  inv.skip(sub);
  const s = sub?.value ?? "";
  if (s === "install" || (program === "dotnet" && s === "tool")) installCall(inv, true, program, rest);
  else if (s === "test") inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else if (s === "build") inv.emit(TOOL.start_build, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else if (s === "add" || s === "get" || s === "fetch") installCall(inv, false, program, rest);
  else inv.emit(TOOL.shell_command, { program: `${program} ${s}`.trim(), paths: [] });
};

// ───────────────────────── 联网 ─────────────────────────

const CURL_VALUE_OPTIONS = [
  "-X", "--request", "-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--data-ascii", "--json", "-F", "--form", "--form-string",
  "-T", "--upload-file", "-o", "--output", "-H", "--header", "-u", "--user", "-A", "--user-agent", "-e", "--referer", "-b", "--cookie",
  "-c", "--cookie-jar", "-K", "--config", "-x", "--proxy", "--url", "-w", "--write-out", "-m", "--max-time", "--connect-timeout", "-r",
  "--range", "-D", "--dump-header", "--cacert", "--cert", "--key", "-E", "--retry", "-C", "--continue-at", "-z", "--time-cond", "--resolve",
  "--interface", "-Y", "-y", "-U", "--proxy-user", "--max-filesize", "-P", "-Q", "--quote", "--limit-rate", "--output-dir",
];
/** curl 带数据的选项（带了就不是只读的请求；-T / --upload-file 是上传） */
const CURL_DATA = ["-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--data-ascii", "--json", "-F", "--form", "--form-string"];
/** wget 带数据的选项 */
const WGET_DATA = ["--post-data", "--post-file", "--body-data", "--body-file"];

const curl: Handler = (inv, args) => {
  const parsed = parseArgs(args, CURL_VALUE_OPTIONS);
  const explicit = optionValue(parsed, "-X", "--request")?.value?.toUpperCase();
  const method =
    explicit ??
    (has(parsed, "-G", "--get")
      ? "GET"
      : has(parsed, "-T", "--upload-file")
        ? "PUT"
        : has(parsed, ...CURL_DATA)
          ? "POST"
          : has(parsed, "-I", "--head")
            ? "HEAD"
            : "GET");
  const url = optionValue(parsed, "--url") ?? parsed.operands[0];
  inv.skip(...parsed.operands, ...parsed.options.map((o) => o.value));
  const data = optionValues(parsed, ...CURL_DATA, "-T", "--upload-file");
  // -K 配置文件里能再写网址、数据和上传，守卫看不见
  if (has(parsed, "-K", "--config")) inv.unseenInput = true;
  inv.emit(TOOL.http_request, { method, url: url?.value ?? url?.text ?? null, ...(data.length > 0 ? { data } : {}), command: inv.ctx.text });
  // 读：-d @文件、-F x=@文件、-T 文件、-K 配置；写：-o 文件，--output-dir 目录。没法确定的值照样是没法确定的路径（原来跳过了）
  for (const o of parsed.options) {
    if (!o.value) continue;
    const v = o.value.value;
    if (CURL_DATA.includes(o.name)) {
      // --data-urlencode 还有 `名字@文件` 的写法；没法确定的值里写着 @、< 的，读的文件没法确定
      if (v === null) {
        if (/[@<]/.test(o.value.pathText ?? o.value.text)) emitWordPath(inv, TOOL.read, o.value);
      } else if (/(?:^|=)[@<]/.test(v) || (o.name === "--data-urlencode" && /^[^=@]*@/.test(v))) {
        emitPath(inv, TOOL.read, v.replace(/^[^@<]*[@<]/, "").replace(/;.*$/, ""));
      }
    } else if (["-T", "--upload-file", "-K", "--config"].includes(o.name)) emitWordPath(inv, TOOL.read, o.value);
    else if (["-o", "--output", "-D", "--dump-header", "-c", "--cookie-jar"].includes(o.name)) emitWordPath(inv, TOOL.write, o.value);
    else if (o.name === "--output-dir") emitWordPath(inv, TOOL.make_dir, o.value);
  }
};

const wget: Handler = (inv, args) => {
  const parsed = parseArgs(args, [
    "-O", "--output-document", "-o", "--output-file", "-a", "--append-output", "-P", "--directory-prefix", "--post-data", "--post-file",
    "--body-data", "--body-file", "--method", "--header", "-U", "--user-agent", "-e", "--execute", "-i", "--input-file", "-t", "--tries",
    "-T", "--timeout", "--user", "--password", "--http-user", "--http-password",
  ]);
  const explicit = optionValue(parsed, "--method")?.value?.toUpperCase();
  const method = explicit ?? (has(parsed, ...WGET_DATA) ? "POST" : "GET");
  inv.skip(...parsed.operands, ...parsed.options.map((o) => o.value));
  const data = optionValues(parsed, ...WGET_DATA);
  // -i 的网址列表、-e 的 wgetrc 命令（能设 post_data）守卫看不见
  if (has(parsed, "-i", "--input-file", "-e", "--execute")) inv.unseenInput = true;
  inv.emit(TOOL.http_request, {
    method,
    url: parsed.operands[0]?.value ?? parsed.operands[0]?.text ?? null,
    ...(data.length > 0 ? { data } : {}),
    command: inv.ctx.text,
  });
  for (const o of parsed.options) {
    if (!o.value) continue;
    if (["-O", "--output-document", "-o", "--output-file", "-a", "--append-output"].includes(o.name)) emitWordPath(inv, TOOL.write, o.value);
    else if (["-P", "--directory-prefix"].includes(o.name)) emitWordPath(inv, TOOL.make_dir, o.value);
    else if (["--post-file", "--body-file", "-i", "--input-file"].includes(o.name)) emitWordPath(inv, TOOL.read, o.value);
  }
};

/** httpie / xh：`http POST url a=1` */
const httpie: Handler = (inv, args) => {
  const parsed = parseArgs(args);
  const [first, second, ...items] = parsed.operands;
  const explicit = first?.value && /^[A-Z]+$/.test(first.value) ? first.value : undefined;
  const url = explicit ? second : first;
  const dataItems = (explicit ? items : [second, ...items]).filter((w): w is ShellWord => w !== undefined && /[=@]/.test(w.value ?? w.text));
  inv.skip(...parsed.operands);
  const data = dataItems.map((w) => w.value ?? w.text);
  inv.emit(TOOL.http_request, {
    method: explicit ?? (dataItems.length > 0 ? "POST" : "GET"),
    url: url?.value ?? null,
    ...(data.length > 0 ? { data } : {}),
    command: inv.ctx.text,
  });
};

function emitPath(inv: Invocation, tool: string, value: string): void {
  emitWordPath(inv, tool, { value, text: value });
}

/** 一个词当路径（没法确定的照样是没法确定的路径，几个可能的值每个都算）；伪设备跳过 */
function emitWordPath(inv: Invocation, tool: string, word: ShellWord): void {
  const p = inv.path(word);
  if (p !== undefined) inv.emit(tool, { path: p });
}

/** ssh、scp、nc 这类连接远端主机的命令：一律算对外发送 */
const networkCommand: Handler = (inv, args, program) => {
  if (program === "rsync" && !args.some((w) => /^[^/\\:\s]{2,}:/.test(w.value ?? w.text) || (w.value ?? "").startsWith("rsync://"))) {
    transfer(TOOL.copy)(inv, args.filter((w) => !(w.value ?? "").startsWith("-")), program);
    return;
  }
  inv.skip(...args.filter((w) => /^[^/\\:\s]{2,}:/.test(w.value ?? w.text)));
  inv.emit(TOOL.network_command, { program, command: inv.ctx.text });
};

/** PowerShell 的下载命令带值的参数（参数名不分大小写，可以只写开头几个字母；别的参数当开关） */
const PS_WEB_VALUE_PARAMS = [
  "uri", "method", "custommethod", "body", "infile", "outfile", "form", "headers", "contenttype", "useragent", "websession",
  "sessionvariable", "credential", "proxy", "proxycredential", "timeoutsec", "connectiontimeoutseconds", "operationtimeoutseconds",
  "maximumredirection", "maximumretrycount", "retryintervalsec", "certificate", "certificatethumbprint", "token", "authentication",
  "transferencoding", "sslprotocol", "httpversion", "unixsocket",
];

/** 参数名（可能只写了开头几个字母）对应的带值参数；对不上或者有歧义的是 undefined（当开关） */
function psValueParam(written: string): string | undefined {
  const name = written.toLowerCase();
  const hits = PS_WEB_VALUE_PARAMS.filter((p) => p.startsWith(name));
  return hits.includes(name) ? name : hits.length === 1 ? hits[0] : undefined;
}

/**
 * Invoke-WebRequest / Invoke-RestMethod（别名 iwr、irm）：和 curl 一样拆成发 HTTP 请求——-Method（或 -CustomMethod）不写是 GET；
 * -Body、-InFile、-Form 是带出去的数据；-InFile 读文件、-OutFile 写文件
 */
const powershellWeb: Handler = (inv, args) => {
  const values: Record<string, ShellWord> = {};
  const positional: ShellWord[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    const m = word.value === null ? null : /^-([A-Za-z]+)(?::(.*))?$/.exec(word.value);
    if (!m) {
      positional.push(word);
      continue;
    }
    const name = psValueParam(m[1]!);
    if (name === undefined) continue;
    const value = m[2] !== undefined ? { value: m[2], text: m[2] } : args[++i];
    if (value) values[name] = value;
  }
  inv.skip(...args);
  const text = (w: ShellWord | undefined) => (w ? (w.value ?? w.text) : undefined);
  const url = values.uri ?? positional[0];
  const method = (text(values.method) ?? text(values.custommethod) ?? "GET").toUpperCase();
  const data = [values.body, values.infile, values.form].flatMap((w) => (w ? [text(w)!] : []));
  inv.emit(TOOL.http_request, { method, url: text(url) ?? null, ...(data.length > 0 ? { data } : {}), command: inv.ctx.text });
  if (values.infile) emitWordPath(inv, TOOL.read, values.infile);
  if (values.outfile) emitWordPath(inv, TOOL.write, values.outfile);
};

/** ping、nslookup 这类只读的联网命令 */
const networkRead: Handler = (inv, args, program) => {
  inv.skip(...args);
  inv.emit(TOOL.network_read, { program, command: inv.ctx.text });
};

/**
 * 联网的程序：发 HTTP 请求的、连到远端主机的、只读的联网命令（PowerShell 的两个下载命令写成它们的原样大小写，
 * 查表时程序名一律小写）。这是全仓库唯一的一份联网程序名单：脚本扫描（guard-runtime/script-scan.ts）也用它
 * 找脚本里调起的联网程序。PowerShell 里 curl、wget 也是 Invoke-WebRequest 的别名，但 PowerShell 的命令守卫拆不开
 * （`powershell -Command` 按拆不开算，`-File` 的脚本先扫描），这里的 curl、wget 是 Git Bash 里真的那两个程序
 */
const NETWORK_HANDLERS: Readonly<Record<string, Handler>> = {
  curl, wget, http: httpie, https: httpie, xh: httpie,
  ssh: networkCommand, scp: networkCommand, sftp: networkCommand, rsync: networkCommand, nc: networkCommand, ncat: networkCommand,
  netcat: networkCommand, telnet: networkCommand, ftp: networkCommand, socat: networkCommand, "ssh-copy-id": networkCommand,
  "Invoke-WebRequest": powershellWeb, "Invoke-RestMethod": powershellWeb, iwr: powershellWeb, irm: powershellWeb,
  ping: networkRead, nslookup: networkRead, dig: networkRead, host: networkRead, traceroute: networkRead, tracert: networkRead, whois: networkRead,
};

// ───────────────────────── 浏览器 ─────────────────────────

/** 没写协议的本机地址（`127.0.0.1:8810/x`、`localhost:8810`、`[::1]:8810`）：浏览器工具会自己补上协议 */
const BARE_LOCAL_URL = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:[/?#]\S*)?$/i;

/**
 * 浏览器工具：agent-browser、ego-browser（466；脚本在 heredoc、文件里的认不出网址，-e 写在命令行里的照样认），和直接起的浏览器（chrome、msedge……带上调试端口一样能被程序操作）。命令本身照旧按
 * "其他命令"拆（像路径的词照旧不知道读写，截图写到哪照旧管）；命令里写着网址的（参数里的网址、没写协议的本机地址、`--app=` 这样
 * 写在选项里的、eval 的脚本里写着的）另拆一条"用浏览器打开网页"，打开的是不是二狗自己的页面由判定函数看。
 * 拼出来的网址（变量、命令替换）认不出，和守卫别处一样不追
 */
const browser: Handler = (inv, args, program) => {
  genericCommand(inv, program, args);
  const urls = new Set<string>();
  for (const w of args) {
    if (w.value === null) continue;
    for (const u of urlsInText(w.value)) urls.add(u);
    const bare = optionAssignedValue(w)?.value ?? w.value;
    if (BARE_LOCAL_URL.test(bare)) urls.add(bare);
  }
  if (urls.size > 0) inv.emit(TOOL.browse, { program, url: [...urls], command: inv.ctx.text });
};

/** 浏览器工具的程序名（查表时程序名去掉目录和 .exe、小写） */
const BROWSER_PROGRAMS = ["agent-browser", "ego-browser", "chrome", "msedge", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "firefox", "brave", "brave-browser"];

/** 联网的程序名（见 NETWORK_HANDLERS） */
export const NETWORK_PROGRAMS: readonly string[] = Object.freeze(Object.keys(NETWORK_HANDLERS));

// ───────────────────────── 解释器和脚本 ─────────────────────────

/**
 * 解释器：带脚本文件的是跑脚本；内联代码（-c、-e……）、没有脚本文件（从标准输入读）一律拆不开。
 * inline：给出内联代码的选项；values：带值的其他选项。
 */
function interpreter(inline: string[], values: string[] = []): Handler {
  return (inv, args, program) => {
    const parsed = parseArgs(args, values, true);
    if (has(parsed, ...inline)) {
      inv.ctx.opaque(t("guard.shell.inlineScript", { program, option: parsed.options.find((o) => inline.includes(o.name))!.name }));
      return;
    }
    inv.skip(...parsed.options.map((o) => o.value));
    if (program.startsWith("python") || program === "py") {
      const module = optionValue(parsed, "-m");
      if (module) {
        pythonModule(inv, module.value, [...parsed.operands], program);
        return;
      }
    }
    if (program === "node" && has(parsed, "--test")) {
      inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
      return;
    }
    const script = parsed.operands[0];
    if (!script || script.value === "-") {
      inv.ctx.opaque(t(inv.ctx.stdin ? "guard.shell.stdinScriptFed" : "guard.shell.stdinScript", { program }));
      return;
    }
    emitScript(inv, script, program, parsed.operands.slice(1));
  };
}

/** 跑脚本；rest 是脚本后面的参数（看 ergo 命令行的子命令用） */
function emitScript(inv: Invocation, script: ShellWord, interpreterName: string, rest: readonly ShellWord[] = []): void {
  inv.leftoverAccess = "unknown";
  const v = script.value ?? "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
    inv.skip(script);
    inv.ctx.opaque(t("guard.shell.remoteScript", { program: interpreterName, url: String(v) }));
    return;
  }
  opsScript(inv, script, rest, interpreterName);
  inv.emit(TOOL.run_script, { interpreter: interpreterName, path: inv.path(script) });
}

function pythonModule(inv: Invocation, module: string | null, rest: ShellWord[], program: string): void {
  if (module === "pip") pip(inv, rest, `${program} -m pip`);
  else if (module === "http.server" || module === "SimpleHTTPServer") inv.emit(TOOL.network_command, { program: `${program} -m ${module}`, command: inv.ctx.text });
  else if (module === "pytest" || module === "unittest") inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else if (module === "venv" && rest[0]) inv.emitEachPath(TOOL.make_dir, [rest[0]]);
  else inv.emit(TOOL.shell_command, { program: `${program} -m ${module ?? "?"}`, paths: [] });
}

const SHELL_VALUE_OPTIONS = ["-o", "-O", "--rcfile", "--init-file"];

const powershell: Handler = (inv, args, program) => {
  const file = args.findIndex((w) => /^-f(ile)?$/i.test(w.value ?? ""));
  if (file >= 0 && args[file + 1]) {
    inv.skip(args[file]);
    emitScript(inv, args[file + 1]!, program, args.slice(file + 2));
    return;
  }
  inv.ctx.opaque(t("guard.shell.encodedCommand", { program }));
};

/** reason 是原因的 key（guard.shell.always.*）：判定时按当时的语言取 */
const alwaysOpaque =
  (reason: string): Handler =>
  (inv, _args, program) =>
    inv.ctx.opaque(t("guard.shell.always", { program, reason: t(`guard.shell.always.${reason}`) }));

const source: Handler = (inv, args, program) => {
  const script = args[0];
  if (!script) return;
  emitScript(inv, script, program, args.slice(1));
};

const deno: Handler = (inv, args) => {
  const [sub, ...rest] = args;
  inv.skip(sub);
  const s = sub?.value ?? "";
  if (s === "eval") inv.ctx.opaque(t("guard.shell.denoEval"));
  else if (s === "test") inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text });
  else if (s === "run") {
    const parsed = parseArgs(rest, [], true);
    if (parsed.operands[0]) emitScript(inv, parsed.operands[0], "deno", parsed.operands.slice(1));
    else inv.ctx.opaque(t("guard.shell.denoRunNoScript"));
  } else inv.emit(TOOL.shell_command, { program: `deno ${s}`.trim(), paths: [] });
};

const bun: Handler = (inv, args, program) => {
  const parsed = parseArgs(args, [], true);
  if (has(parsed, "-e", "--eval", "-p", "--print")) {
    inv.ctx.opaque(t("guard.shell.bunEval"));
    return;
  }
  const first = parsed.operands[0];
  const s = first?.value ?? "";
  if (s !== "" && looksLikePath(s) && !["install", "add", "i", "test", "run", "x", "publish", "remove", "rm", "update"].includes(s)) {
    emitScript(inv, first!, program, parsed.operands.slice(1));
    return;
  }
  if (s === "x") {
    inv.skip(first);
    runPackage(inv, args.slice(args.indexOf(first!) + 1), "bun x");
    return;
  }
  npmLike(inv, args, program);
};

// ───────────────────────── 包装命令：sudo、env、xargs、find…… ─────────────────────────

/** 跳过包装命令自己的选项，把剩下的当一条命令再判一次 */
function wrapper(values: string[] = [], extra?: (inv: Invocation) => void): Handler {
  return (inv, args, program) => {
    extra?.(inv);
    const parsed = parseArgs(args, values, true);
    inv.skip(...args);
    const start = parsed.operands[0] ? args.indexOf(parsed.operands[0]) : args.length;
    if (program === "timeout") {
      // 第一个操作数是时长
      runProgram(inv.ctx, args.slice(start + 1), inv.extraOperands);
      return;
    }
    if (start < args.length) runProgram(inv.ctx, args.slice(start), inv.extraOperands || program === "xargs");
    else if (program === "xargs") runProgram(inv.ctx, [{ value: "echo", text: "echo" }], true);
  };
}

const sudo = wrapper(["-u", "--user", "-g", "--group", "-C", "-D", "-h", "-p", "-r", "-t", "-U"], (inv) =>
  inv.emit(TOOL.account_command, { program: "sudo", command: inv.ctx.text }),
);

const env: Handler = (inv, args) => {
  let i = 0;
  while (i < args.length) {
    const v = args[i]!.value;
    if (v === null) break;
    if (v === "-S" || v.startsWith("--split-string")) {
      inv.ctx.opaque(t("guard.shell.envSplit"));
      return;
    }
    if (v === "-u" || v === "--unset" || v === "-C" || v === "--chdir") {
      if (v === "-C" || v === "--chdir") inv.ctx.cd(args[i + 1]);
      i += 2;
    } else if (v.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(v)) i++;
    else break;
  }
  inv.skip(...args);
  if (i < args.length) runProgram(inv.ctx, args.slice(i), inv.extraOperands);
  else inv.emit(TOOL.shell_command, { program: "env", paths: [] });
};

const command: Handler = (inv, args) => {
  const parsed = parseArgs(args, [], true);
  inv.skip(...args);
  // command -v / -V 只是查命令在哪
  if (has(parsed, "-v", "-V")) {
    inv.emit(TOOL.shell_command, { program: "command", paths: [] });
    return;
  }
  const start = parsed.operands[0] ? args.indexOf(parsed.operands[0]) : args.length;
  if (start < args.length) runProgram(inv.ctx, args.slice(start), inv.extraOperands);
};

const exec: Handler = (inv, args) => {
  inv.skip(...args);
  if (args.length > 0) runProgram(inv.ctx, args, inv.extraOperands);
};

const find: Handler = (inv, args) => {
  const start = args.findIndex((w) => {
    const v = w.value ?? "";
    return v.startsWith("-") || v === "(" || v === "!" || v === ")";
  });
  const roots = start < 0 ? [...args] : args.slice(0, start);
  const expr = start < 0 ? [] : args.slice(start);
  const rootWords = roots.length > 0 ? roots : [{ value: ".", text: "." }];
  for (const r of rootWords) inv.path(r);
  inv.skip(...expr);
  let deleted = false;
  for (let i = 0; i < expr.length; i++) {
    const v = expr[i]!.value;
    if (v === "-delete") {
      deleted = true;
      inv.emitEachPath(TOOL.delete, rootWords, { recursive: true });
    } else if (v === "-exec" || v === "-execdir" || v === "-ok" || v === "-okdir") {
      const end = expr.findIndex((w, k) => k > i && (w.value === ";" || w.value === "+"));
      const inner = expr.slice(i + 1, end < 0 ? expr.length : end);
      // {} 换成 find 的起点：要处理的文件都在起点之下
      for (const r of rootWords) runProgram(inv.ctx, inner.map((w) => (w.value === "{}" ? r : w)), inv.extraOperands);
      i = end < 0 ? expr.length : end;
    } else if (v === "-fprint" || v === "-fprint0" || v === "-fprintf" || v === "-fls") {
      const target = expr[i + 1];
      if (target) {
        const p = inv.path(target);
        if (p !== undefined) inv.emit(TOOL.write, { path: p });
      }
    }
  }
  if (!deleted) {
    for (const r of rootWords) {
      const p = inv.ctx.path(r);
      if (p !== undefined) inv.emit(TOOL.read, { path: p });
    }
  }
};

const cd: Handler = (inv, args) => {
  const parsed = parseArgs(args);
  const target = parsed.operands[0];
  inv.skip(...args);
  if (target?.value === "-") {
    inv.ctx.cd({ value: null, text: "-" });
    return;
  }
  if (target) {
    const p = inv.ctx.path(target);
    if (p !== undefined) inv.ctx.emit(TOOL.read, { path: p }, inv.unseenInput, { notJustRead: true });
  }
  inv.ctx.cd(target);
};

const trap: Handler = (inv, args) => {
  inv.skip(...args);
  // trap '命令' 信号：命令是一段字符串，到时候才跑
  if (args.length >= 2 && args[0]?.value !== "-" && args[0]?.value !== "-p" && args[0]?.value !== "-l") inv.ctx.opaque(t("guard.shell.trap"));
  else inv.emit(TOOL.shell_command, { program: "trap", paths: [] });
};

const alias: Handler = (inv, args) => {
  inv.skip(...args);
  if (args.some((w) => (w.value ?? w.text).includes("="))) inv.ctx.opaque(t("guard.shell.alias"));
  else inv.emit(TOOL.shell_command, { program: "alias", paths: [] });
};

const shopt: Handler = (inv, args) => {
  inv.skip(...args);
  if (args.some((w) => w.value === "expand_aliases")) inv.ctx.opaque(t("guard.shell.expandAliases"));
  else inv.emit(TOOL.shell_command, { program: "shopt", paths: [] });
};

// ───────────────────────── 只和字打交道的 ─────────────────────────

/**
 * 参数都不是路径的命令：echo、printf 的参数和格式串，tr 的字符集，basename / dirname、expr、seq 的字，
 * read、unset、let、export 这些内建命令的变量名和选项。它们不按参数打开文件（读写文件只经重定向，另拆）；
 * 参数里的命令替换另外单独判。printf -v、read 这些给变量赋的值由 split.ts 算成没法确定
 */
const textOnly: Handler = (inv, args, program) => {
  inv.skip(...args);
  inv.emit(TOOL.shell_command, { program, paths: [] });
};

const TEXT_ONLY_PROGRAMS = [
  "echo", "printf", "tr", "basename", "dirname", "expr", "seq", "sleep", "true", "false", ":",
  "read", "mapfile", "readarray", "getopts", "unset", "let", "export", "local", "declare", "typeset", "readonly",
  "set", "shift", "exit", "return", "break", "continue", "wait",
];

/** date：-f 读日期列表、-r 看文件的修改时间；别的参数（格式、日期）不是路径 */
const date: Handler = (inv, args, program) => {
  const parsed = parseArgs(args, ["-d", "--date", "-f", "--file", "-r", "--reference", "-s", "--set"]);
  inv.skip(...args);
  inv.emit(TOOL.shell_command, { program, paths: [] });
  for (const o of parsed.options) {
    if (!o.value || !["-f", "--file", "-r", "--reference"].includes(o.name)) continue;
    const p = inv.path(o.value);
    if (p !== undefined) inv.emit(TOOL.read, { path: p });
  }
};

// ───────────────────────── 账户与安全 ─────────────────────────

const accountChange: Handler = (inv, args, program) => {
  inv.skip(...args);
  inv.emit(TOOL.account_change, { program, command: inv.ctx.text });
};

const accountCommand: Handler = (inv, args, program) => {
  inv.skip(...args.filter((w) => !mayBePath(w) || isWindowsSwitch(w)));
  inv.emit(TOOL.account_command, { program, command: inv.ctx.text });
};

/** Windows 命令的 `/create`、`/tn`、`/grant:r` 这类开关，不是路径 */
function isWindowsSwitch(word: ShellWord): boolean {
  return word.value !== null && /^\/[A-Za-z?][A-Za-z0-9?-]*(?:[:=][^/\\]*)?$/.test(word.value);
}

/** msiexec /i app.msi：全局装软件 */
const msiexec: Handler = (inv, args, program) => {
  inv.skip(...args.filter(isWindowsSwitch));
  installCall(inv, true, program, args.filter((w) => !isWindowsSwitch(w)));
};

/** tar 的这些选项会跑外部命令 */
const TAR_EXEC_OPTIONS = ["--to-command", "-I", "--use-compress-program", "--checkpoint-action", "--info-script", "--new-volume-script", "-F", "--rsh-command", "--rmt-command"];

const tar: Handler = (inv, args, program) => {
  const parsed = parseArgs(args, ["-f", "--file", "-C", "--directory", "-T", "--files-from", "-X", "--exclude-from", ...TAR_EXEC_OPTIONS]);
  const execOption = parsed.options.find((o) => TAR_EXEC_OPTIONS.includes(o.name));
  if (execOption) {
    inv.ctx.opaque(t("guard.shell.tarExec", { option: execOption.name }));
    return;
  }
  // -C 进到的目录、-f 的归档文件：没法确定的照样算（`"$X"` 原文里没有斜杠，原来不当路径）
  const places = [optionValue(parsed, "-C", "--directory"), optionValue(parsed, "-f", "--file")].filter((w): w is ShellWord => w !== undefined && w.value === null && !mayBePath(w));
  const paths = places.flatMap((w) => toList(inv.path(w)));
  genericCommand(inv, program, args);
  if (paths.length > 0) inv.emit(TOOL.shell_command, { program, paths });
};

/** 带 -c 时跑的是一段命令字符串（su -c、script -c、flock -c） */
const commandStringOption: Handler = (inv, args, program) => {
  if (args.some((w) => w.value === "-c" || w.value === "--command" || w.value?.startsWith("--command="))) {
    inv.ctx.opaque(t("guard.shell.commandString", { program }));
    return;
  }
  if (program === "su") accountCommand(inv, args, program);
  else genericCommand(inv, program, args);
};

/** Windows 的 net：`net user 名字 密码`、`net user 名字 /add` 是建账户或改密码 */
const net: Handler = (inv, args, program) => {
  const [sub, name, ...rest] = args;
  inv.skip(...args);
  const s = (sub?.value ?? "").toLowerCase();
  if ((s === "user" || s === "localgroup") && name) {
    if (rest.some((w) => /^\/(add|delete|del)$/i.test(w.value ?? "")) || (s === "user" && rest.some((w) => !(w.value ?? "").startsWith("/")))) {
      inv.emit(TOOL.account_change, { program: `${program} ${s}`, command: inv.ctx.text });
      return;
    }
    inv.emit(TOOL.account_command, { program: `${program} ${s}`, command: inv.ctx.text });
    return;
  }
  inv.emit(TOOL.shell_command, { program: `${program} ${s}`.trim(), paths: [] });
};

// ───────────────────────── 服务管家和二狗自己的运维命令（419） ─────────────────────────
//
// 停二狗、杀服务管家的路要走服务管家工具（418），不走命令行：lsm（服务管家的命令行，含 packages/supervisor/bin 里的脚本、
// 别处拷的 lsm.mjs）、ergo 的停止、重启、升级、回退、卸载和 svc（原样转给 lsm）、关掉"本机来的也要配对"的 local-pairing（469：
// 被关在外面时用户自己的退路，agent 不能替用户关）、守护进程的停止脚本 stop.ts，都拆成
// "服务管家的命令"，判定函数一律硬拒绝。程序目录里 packages/supervisor/bin 下的别的脚本由判定函数按路径认。

/** ergo 命令里会停掉、换掉二狗，原样转给服务管家，改服务管家里的登记（init、unregister，468），或者放松二狗的门（local-pairing，469）的子命令 */
const ERGO_OPS = new Set(["stop", "restart", "svc", "update", "rollback", "uninstall", "init", "unregister", "local-pairing"]);
/** ergo 命令里什么都不碰的子命令（帮助、版本，项目的服务报事件） */
const ERGO_HARMLESS = new Set(["help", "--help", "version", "--version", "notify"]);
/** ergo 命令带值的开关（找子命令时跳过它们的值；和 cli/run.ts 的 VALUE_FLAGS 一样，加上每条命令都认的 --dir） */
const ERGO_VALUE_FLAGS = new Set(["--dir", "-n", "--version", "--from", "--mirror", "--idle-timeout", "--data", "--name", "--port"]);

/** ergo 后面的子命令（跳过开关和它们的值；--dir 放在前面也认得出）和 --dir 的值 */
function ergoSubcommand(args: readonly ShellWord[]): { sub: ShellWord | undefined; dir: ShellWord | undefined } {
  let dir: ShellWord | undefined;
  let sub: ShellWord | undefined;
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    const v = w.value;
    if (v !== null && v.startsWith("-")) {
      const flag = v.includes("=") ? v.slice(0, v.indexOf("=")) : v;
      if (flag === "--dir") dir = v.includes("=") ? (optionAssignedValue(w) ?? w) : args[i + 1];
      if (!v.includes("=") && ERGO_VALUE_FLAGS.has(flag) && !(flag === "--version" && sub === undefined && i + 1 >= args.length)) i++;
      continue;
    }
    sub ??= w;
  }
  return { sub, dir };
}

/**
 * ergo 的子命令怎么拆：会停二狗、改登记的（ERGO_OPS）、看不出是哪个的是服务管家的命令（硬拒绝）；帮助、版本、报事件是普通命令；
 * 别的（status、logs、start、list……）作用在某一份上，另拆一条带 scoped 的服务管家的命令——只有这一份时照旧，配置了多份时硬拒绝（468）
 */
function ergoKind(sub: ShellWord | undefined): "ops" | "harmless" | "scoped" {
  if (sub === undefined) return "harmless";
  if (sub.value === null) return "ops";
  const name = sub.value.toLowerCase();
  if (ERGO_OPS.has(name)) return "ops";
  return ERGO_HARMLESS.has(name) ? "harmless" : "scoped";
}

/** lsm：服务管家的命令行，不分子命令（查状态也走服务管家工具） */
const lsmCommand: Handler = (inv, args, program) => {
  inv.skip(...args);
  inv.emit(TOOL.supervisor_command, { program, command: inv.ctx.text });
};

/**
 * ergo 命令（装好的 ergo.exe / ergo.cmd、仓库里的 npm run ergo、cli/main.ts）：危险的子命令、看不出是哪个的算服务管家的命令，
 * 作用在某一份上的另拆一条带 scoped 的（见 ergoKind），别的照"其他命令"。--dir 写的文件夹算读（另一份二狗的文件夹按路径拒）
 */
function ergoCli(inv: Invocation, args: readonly ShellWord[], program: string): void {
  const { sub, dir } = ergoSubcommand(args);
  const kind = ergoKind(sub);
  if (kind === "ops") {
    inv.skip(...args);
    inv.emit(TOOL.supervisor_command, { program, command: inv.ctx.text });
    return;
  }
  if (dir !== undefined) inv.emitEachPath(TOOL.read, [dir]);
  if (kind === "scoped") inv.emit(TOOL.supervisor_command, { program, command: inv.ctx.text, scoped: true });
  genericCommand(
    inv,
    program,
    args.filter((w) => w !== dir),
  );
}

const ergoCommand: Handler = (inv, args, program) => ergoCli(inv, args, program);

/** 服务管家的脚本：lsm.mjs、tailnet-gateway.mjs（别处拷的也算），packages/supervisor/bin 下的，守护进程的停止脚本 */
const SUPERVISOR_SCRIPT = /(?:^|\/)(?:lsm(?:\.mjs|\.js|\.cmd)?|tailnet-gateway\.mjs)$|(?:^|\/)packages\/supervisor\/bin\/|(?:^|\/)packages\/daemon\/src\/stop\.[cm]?[jt]s$/;
/** ergo 命令的入口：装好的启动器、cli/main.ts */
const ERGO_SCRIPT = /(?:^|\/)ergo(?:\.cmd|\.bat|\.exe)?$|(?:^|\/)packages\/daemon\/src\/cli\/main\.[cm]?[jt]s$/;

/**
 * 跑的脚本是服务管家或二狗的运维入口时另拆一条"服务管家的命令"（脚本本身照旧拆成跑脚本）：按写的和解析出的路径认
 * （cd 之后的相对路径、Git Bash 写法都认）；ergo 的入口看后面的子命令
 */
function opsScript(inv: Invocation, script: ShellWord, rest: readonly ShellWord[], program: string): void {
  const written = script.value ?? script.text;
  const paths = [written, ...toList(script.value === null ? undefined : inv.ctx.path(script))].map((p) => p.replaceAll("\\", "/").replace(/["']/g, "").toLowerCase());
  const label = program === "" ? written : `${program} ${written}`;
  if (paths.some((p) => SUPERVISOR_SCRIPT.test(p))) inv.emit(TOOL.supervisor_command, { program: label, command: inv.ctx.text });
  else if (paths.some((p) => ERGO_SCRIPT.test(p))) {
    const { sub, dir } = ergoSubcommand(rest);
    const kind = ergoKind(sub);
    if (kind === "ops") inv.emit(TOOL.supervisor_command, { program: label, command: inv.ctx.text });
    else {
      if (dir !== undefined) inv.emitEachPath(TOOL.read, [dir]);
      if (kind === "scoped") inv.emit(TOOL.supervisor_command, { program: label, command: inv.ctx.text, scoped: true });
    }
  }
}

// ───────────────────────── 杀进程（419） ─────────────────────────
//
// taskkill、tskill、pskill、kill、pkill、killall、Stop-Process（spps；PowerShell 里 kill 也是它）、wmic process … delete / call terminate
// 拆成"杀进程"：写明的进程号、按名字（各程序的比法不同）、连同子进程（/T）、所有进程、自己起的（作业号、$!）、看不出是哪些的
// （变量、管道传来的、按命令行匹配、别的筛选条件）分开记，判定函数拿受保护的进程比。kill -0、kill -l 不杀进程，是"其他命令"

/** 拆出来的要杀的进程 */
interface KillTargets {
  pids: number[];
  names: string[];
  match: "exact" | "glob" | "regex";
  tree: boolean;
  all: boolean;
  own: string[];
  unknown: string[];
  remote?: string;
}

const killTargets = (match: KillTargets["match"]): KillTargets => ({ pids: [], names: [], match, tree: false, all: false, own: [], unknown: [] });

/** 自己起的进程：作业号（%1、%%、%+、%名字）、$!（上一个放到后台的） */
function ownJob(word: ShellWord): boolean {
  if (word.value !== null) return word.value.startsWith("%");
  return /^"?\$(?:!|\{!\})"?$/.test(word.text);
}

/** 一个按进程号的目标：数字是进程号，-1 是所有进程，作业号、$! 是自己起的，别的看不出 */
function addPid(k: KillTargets, word: ShellWord): void {
  const v = word.value;
  if (v !== null && /^\d+$/.test(v)) k.pids.push(Number(v));
  else if (v === "-1") k.all = true;
  else if (ownJob(word)) k.own.push(word.text);
  else k.unknown.push(word.text);
}

/** 一个按名字的目标：没法确定的看不出 */
function addName(k: KillTargets, word: ShellWord): void {
  if (word.value === null || word.value === "") k.unknown.push(word.text);
  else k.names.push(word.value);
}

/** 进程号或名字（tskill、pskill、killall 的操作数）：数字是进程号 */
function addPidOrName(k: KillTargets, word: ShellWord): void {
  if (word.value !== null && /^\d+$/.test(word.value)) addPid(k, word);
  else if (ownJob(word)) k.own.push(word.text);
  else addName(k, word);
}

function emitKill(inv: Invocation, program: string, k: KillTargets): void {
  if (inv.extraOperands) k.unknown.push(XARGS_WORD.text);
  // 什么都没写：从管道来的（Stop-Process），或者程序自己报错不杀——看不出是哪些
  if (k.pids.length === 0 && k.names.length === 0 && k.own.length === 0 && k.unknown.length === 0 && !k.all) k.unknown.push(inv.ctx.stdin ? PIPED_WORD.text : program);
  inv.emit(TOOL.kill_process, {
    program,
    ...(k.pids.length > 0 ? { pids: k.pids } : {}),
    ...(k.names.length > 0 ? { names: k.names, match: k.match } : {}),
    ...(k.tree ? { tree: true } : {}),
    ...(k.all ? { all: true } : {}),
    ...(k.own.length > 0 ? { own: k.own } : {}),
    ...(k.unknown.length > 0 ? { unknown: k.unknown } : {}),
    ...(k.remote !== undefined ? { remote: k.remote } : {}),
    command: inv.ctx.text,
  });
}

/** Windows 命令的开关：/X、//X（Git Bash 里免得被当成路径）、-X，可以写成 /X:值；名字小写 */
function winSwitch(word: ShellWord): { name: string; value?: ShellWord } | undefined {
  const m = word.value === null ? null : /^(?:\/\/?|-)([A-Za-z?]+)(?::(.*))?$/s.exec(word.value);
  if (!m) return undefined;
  return { name: m[1]!.toLowerCase(), ...(m[2] !== undefined ? { value: { value: m[2], text: m[2] } } : {}) };
}

/** taskkill 的一条筛选（/FI "IMAGENAME eq node.exe"）：按名字、进程号的记下；别的条件（用户名、状态、内存……）看不出杀到谁，返回 false */
function taskkillFilter(k: KillTargets, word: ShellWord): boolean {
  const m = word.value === null ? null : /^\s*(\w+)\s+eq\s+(.+?)\s*$/i.exec(word.value);
  if (!m) return false;
  const field = m[1]!.toLowerCase();
  if (field === "imagename") k.names.push(m[2]!);
  else if (field === "pid" && /^\d+$/.test(m[2]!)) k.pids.push(Number(m[2]));
  else return false;
  return true;
}

/** taskkill [/S 机器] [/F] [/T] [/FI 筛选] [/PID 进程号 | /IM 程序名]：/IM 能带通配符 */
const taskkill: Handler = (inv, args, program) => {
  inv.skip(...args);
  const k = killTargets("glob");
  const filters: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const sw = winSwitch(args[i]!);
    if (!sw) continue;
    const takesValue = ["pid", "im", "fi", "s", "u", "p"].includes(sw.name);
    const value = sw.value ?? (takesValue ? args[++i] : undefined);
    if (sw.name === "t") k.tree = true;
    else if (sw.name === "pid" && value) addPid(k, value);
    else if (sw.name === "im" && value) addName(k, value);
    else if (sw.name === "fi" && value && !taskkillFilter(k, value)) filters.push(value.value ?? value.text);
    else if (sw.name === "s" && value) k.remote = value.value ?? value.text;
  }
  // 别的筛选条件只在没写进程号、名字时才决定杀谁（和写了的是"并且"）
  if (k.pids.length === 0 && k.names.length === 0) k.unknown.push(...filters);
  emitKill(inv, program, k);
};

/** tskill 进程号|程序名 [/server:机器] [/id:会话] [/a]；pskill [-t] [\\机器] 进程号|程序名：名字整个比 */
const tskill: Handler = (inv, args, program) => {
  inv.skip(...args);
  const k = killTargets("exact");
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (w.value?.startsWith("\\\\")) {
      k.remote = w.value;
      continue;
    }
    const sw = program === "pskill" && w.value !== null && /^-(?:t|nobanner|u|p)$/i.test(w.value) ? winSwitch(w) : program === "tskill" ? winSwitch(w) : undefined;
    if (sw) {
      if (sw.name === "t") k.tree = true;
      else if (sw.name === "server" && sw.value) k.remote = sw.value.value ?? sw.value.text;
      else if ((sw.name === "u" || sw.name === "p") && !sw.value) i++;
      continue;
    }
    addPidOrName(k, w);
  }
  emitKill(inv, program, k);
};

/**
 * kill [-s 信号 | -n 信号 | -信号] 进程号|%作业 …：信号是 0（只看在不在）、-l 列信号的不杀进程。`--` 之后的负数是进程组（-1 是所有进程）。
 * PowerShell 里 kill 是 Stop-Process：写了 -Name、-Id 这类参数的按它拆
 */
const kill: Handler = (inv, args, program) => {
  if (args.some((w) => w.value !== null && /^-(?:name|id|processname|inputobject)(?::|$)/i.test(w.value))) {
    stopProcess(inv, args, program);
    return;
  }
  inv.skip(...args);
  const k = killTargets("exact");
  let i = 0;
  let signal: string | undefined;
  for (; i < args.length; i++) {
    const v = args[i]!.value;
    if (v === null || !v.startsWith("-") || v === "-") break;
    if (v === "--") {
      i++;
      break;
    }
    if (["-l", "-L", "--list", "--table"].includes(v)) {
      inv.emit(TOOL.shell_command, { program, paths: [] });
      return;
    }
    if (["-s", "-n", "--signal"].includes(v)) signal = args[++i]?.value ?? "?";
    else signal = v.slice(1);
  }
  const operands = args.slice(i);
  // 没写目标、也不是 xargs 补上的：kill 报错，不杀进程
  if (signal === "0" || (operands.length === 0 && !inv.extraOperands)) {
    inv.emit(TOOL.shell_command, { program, paths: [] });
    return;
  }
  for (const w of operands) {
    if (w.value !== null && /^-\d+$/.test(w.value) && w.value !== "-1") k.unknown.push(w.text);
    else addPid(k, w);
  }
  emitKill(inv, program, k);
};

/** pkill [选项] 模式：模式是名字里的一段正则（-x 整个名字），-f 比的是整条命令行（看不出）；只写了 -u、-P 这类条件的看不出 */
const pkill: Handler = (inv, args, program) => {
  const parsed = parseArgs(args, ["-u", "-U", "-g", "-G", "-P", "-s", "-t", "-F", "--signal", "--euid", "--uid", "--pgroup", "--group", "--parent", "--session", "--terminal", "--pidfile"]);
  inv.skip(...args);
  const k = killTargets(has(parsed, "-x", "--exact") ? "exact" : "regex");
  const pattern = parsed.operands[0];
  if (has(parsed, "-f", "--full", "-F", "--pidfile") || !pattern) k.unknown.push(pattern?.text ?? program);
  else addName(k, pattern);
  emitKill(inv, program, k);
};

/** killall [选项] 名字…：名字整个比，-r 是正则 */
const killall: Handler = (inv, args, program) => {
  const parsed = parseArgs(args, ["-u", "--user", "-s", "--signal", "-o", "--older-than", "-y", "--younger-than", "-n", "--ns", "-Z", "--context"]);
  inv.skip(...args);
  const k = killTargets(has(parsed, "-r", "--regexp") ? "regex" : "exact");
  for (const w of parsed.operands) addName(k, w);
  emitKill(inv, program, k);
};

/** Stop-Process 的参数（可以只写开头几个字母）：-Id（位置参数）、-Name / -ProcessName（能带通配符）、-InputObject（看不出）；-WhatIf 不真杀 */
const STOP_PROCESS_PARAMS = ["id", "name", "processname", "inputobject", "force", "passthru", "whatif", "confirm"];
/** PowerShell 的通用参数里带值的（-ErrorAction SilentlyContinue 这类）：值不是要杀的进程 */
const PS_COMMON_VALUE_PARAMS = /^(?:erroraction|ea|warningaction|wa|informationaction|infa|errorvariable|ev|warningvariable|wv|informationvariable|iv|outvariable|ov|outbuffer|ob|pipelinevariable|pv)$/i;

function stopProcessParam(written: string): string | undefined {
  const name = written.toLowerCase();
  const hits = STOP_PROCESS_PARAMS.filter((p) => p.startsWith(name));
  return hits.includes(name) ? name : hits.length === 1 ? hits[0] : undefined;
}

/** Stop-Process（spps、PowerShell 的 kill）：-Id 1,2、-Name node,ssh；什么都没写的从管道来，看不出 */
const stopProcess: Handler = (inv, args, program) => {
  inv.skip(...args);
  const k = killTargets("glob");
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    const m = w.value === null ? null : /^-([A-Za-z]+)(?::(.*))?$/s.exec(w.value);
    const param = m ? stopProcessParam(m[1]!) : "id";
    if (param === "whatif") {
      inv.emit(TOOL.shell_command, { program, paths: [] });
      return;
    }
    if (m && param === undefined && PS_COMMON_VALUE_PARAMS.test(m[1]!) && m[2] === undefined) i++;
    if (m && param !== "id" && param !== "name" && param !== "processname" && param !== "inputobject") continue;
    const value = m ? (m[2] !== undefined ? { value: m[2], text: m[2] } : args[++i]) : w;
    if (!value) continue;
    if (param === "inputobject") k.unknown.push(value.text);
    else for (const part of psList(value)) (param === "id" ? addPid : addName)(k, part);
  }
  emitKill(inv, program, k);
};

/** PowerShell 的数组写法 a,b：拆成几个词（没法确定的整个留着） */
function psList(word: ShellWord): ShellWord[] {
  if (word.value === null) return [word];
  return word.value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map((s) => ({ value: s, text: s }));
}

/**
 * wmic：process … delete / call terminate 是杀进程（where 里按 name、processid、handle 认，别的条件看不出，不带 where 是所有进程）；
 * 别的照旧算账户与安全
 */
const wmic: Handler = (inv, args, program) => {
  const words = args.map((w) => w.value ?? w.text);
  const lower = words.map((w) => w.toLowerCase());
  const at = lower.indexOf("process");
  const verb = lower.findIndex((w, i) => i > at && (w === "delete" || w === "terminate"));
  if (at < 0 || verb < 0) {
    accountCommand(inv, args, program);
    return;
  }
  inv.skip(...args);
  const k = killTargets("exact");
  const where = lower.indexOf("where");
  if (where < 0 || where > verb) {
    const key = args.slice(at + 1, verb).find((w) => w.value !== null && /^\d+$/.test(w.value));
    if (key) addPid(k, key);
    else k.all = true;
  } else {
    const end = lower.findIndex((w, i) => i > where && (w === "delete" || w === "call"));
    const clause = words.slice(where + 1, end < 0 ? verb : end).join(" ");
    const known = [...clause.matchAll(/\bname\s*=\s*['"]?([^'"\s)]+)/gi)].map((m) => m[1]!);
    const ids = [...clause.matchAll(/\b(?:processid|handle)\s*=\s*['"]?(\d+)/gi)].map((m) => Number(m[1]));
    if (/\b(?:or|like|not)\b|<|>/i.test(clause) || known.length + ids.length === 0) k.unknown.push(clause);
    else {
      k.names.push(...known);
      k.pids.push(...ids);
    }
  }
  emitKill(inv, program, k);
};

// ───────────────────────── PowerShell 的文件命令 ─────────────────────────
//
// Codex 在 Windows 上默认跑 PowerShell。文件类的 cmdlet 和它们的别名按对应的 Unix 命令判：Remove-Item 是 rm，Set-Content 是整个写，
// Add-Content 是追加，Get-Content 是读。命令还是按 Git Bash 的语法拆的，不解析 PowerShell 的语法：圆括号表达式、if、foreach 语句
// 语法解析就过不去，整句按拆不开算；脚本块（`{ … }`）里的命令拆不开，也按拆不开算。
// 带通配符的路径原样留着，走判定函数现成的那条路（和 rm *.json 一样，展不开的按通配符之前那段目录判）；$env:、$变量、$( ) 拆出来就是没法确定的路径。

/** 一个参数的去处：路径、目标、新名字，带值但值不是路径，开关 */
type PsRole = "path" | "destination" | "name" | "text" | "switch";

interface PsSpec {
  /** 参数名和别名（小写）的去处 */
  params: Readonly<Record<string, PsRole>>;
  /** 位置参数依次是哪个参数；多出来的当路径（宁可多判） */
  positional: readonly string[];
}

/** 文件类 cmdlet 都有的：路径、过滤、PowerShell 的通用参数 */
const PS_COMMON_PARAMS: Readonly<Record<string, PsRole>> = {
  path: "path", literalpath: "path", pspath: "path", lp: "path",
  filter: "text", include: "text", exclude: "text", force: "switch", credential: "text",
  verbose: "switch", vb: "switch", debug: "switch", db: "switch", whatif: "switch", wi: "switch", confirm: "switch", cf: "switch",
  erroraction: "text", ea: "text", warningaction: "text", wa: "text", informationaction: "text", infa: "text", progressaction: "text", proga: "text",
  errorvariable: "text", ev: "text", warningvariable: "text", wv: "text", informationvariable: "text", iv: "text", outvariable: "text", ov: "text",
  outbuffer: "text", ob: "text", pipelinevariable: "text", pv: "text",
};

const psSpec = (positional: readonly string[], own: Readonly<Record<string, PsRole>> = {}): PsSpec => ({ params: { ...PS_COMMON_PARAMS, ...own }, positional });

const PS_REMOVE = psSpec(["path"], { recurse: "switch", stream: "text" });
const PS_CONTENT = psSpec(["path", "value"], { value: "text", passthru: "switch", encoding: "text", nonewline: "switch", asbytestream: "switch", stream: "text" });
const PS_CLEAR_CONTENT = psSpec(["path"], { stream: "text" });
const PS_OUT_FILE = psSpec(["filepath", "encoding"], { filepath: "path", encoding: "text", append: "switch", noclobber: "switch", nooverwrite: "switch", width: "text", nonewline: "switch", inputobject: "text" });
const PS_NEW_ITEM = psSpec(["path"], { name: "name", itemtype: "text", type: "text", value: "text", target: "text" });
const PS_TRANSFER = psSpec(["path", "destination"], { destination: "destination", passthru: "switch", recurse: "switch", container: "switch", fromsession: "text", tosession: "text" });
const PS_RENAME = psSpec(["path", "newname"], { newname: "name", passthru: "switch" });
const PS_GET_CONTENT = psSpec(["path"], {
  readcount: "text", totalcount: "text", first: "text", head: "text", tail: "text", last: "text", delimiter: "text", wait: "switch", raw: "switch", encoding: "text", asbytestream: "switch", stream: "text",
});
const PS_CHILD_ITEM_PARAMS: Readonly<Record<string, PsRole>> = {
  recurse: "switch", s: "switch", depth: "text", name: "switch", attributes: "text", followsymlink: "switch",
  directory: "switch", ad: "switch", d: "switch", file: "switch", af: "switch", hidden: "switch", ah: "switch", h: "switch", readonly: "switch", ar: "switch", system: "switch", as: "switch",
};
const PS_CHILD_ITEM = psSpec(["path", "filter"], PS_CHILD_ITEM_PARAMS);
/** dir 也是 Git Bash 里真的程序（dir a b 列两个目录）：位置参数都当路径 */
const PS_DIR = psSpec(["path"], PS_CHILD_ITEM_PARAMS);
const PS_TEST_PATH = psSpec(["path"], { pathtype: "text", type: "text", isvalid: "switch", olderthan: "text", newerthan: "text" });
const PS_SELECT_STRING = psSpec(["pattern", "path"], {
  pattern: "text", inputobject: "text", encoding: "text", context: "text", culture: "text",
  simplematch: "switch", casesensitive: "switch", quiet: "switch", list: "switch", noemphasis: "switch", raw: "switch", notmatch: "switch", allmatches: "switch",
});
const PS_SET_LOCATION = psSpec(["path"], { passthru: "switch", stackname: "text" });

/** 参数名（不分大小写，可以只写开头几个字母）在这个命令里是哪个；对不上或者有歧义的是 undefined（当开关，后面的词当位置参数，宁可多判） */
function psParam(spec: PsSpec, written: string): { name: string; role: PsRole } | undefined {
  const name = written.toLowerCase();
  if (Object.hasOwn(spec.params, name)) return { name, role: spec.params[name]! };
  const hits = Object.keys(spec.params).filter((p) => p.startsWith(name));
  const roles = new Set(hits.map((p) => spec.params[p]!));
  return roles.size === 1 ? { name: hits[0]!, role: spec.params[hits[0]!]! } : undefined;
}

/** `-Name`、`-Name:值`（加了引号的不是参数名）；不是参数的是 undefined */
function psParamWord(word: ShellWord): { name: string; value?: ShellWord } | undefined {
  if (!word.text.startsWith("-")) return undefined;
  const m = /^-([A-Za-z][\w-]*)(?::(.*))?$/s.exec(word.value ?? word.text);
  if (!m) return undefined;
  if (!m[2]) return { name: m[1]! };
  const text = word.text.slice(word.text.indexOf(":") + 1);
  return { name: m[1]!, value: { value: word.value === null ? null : m[2], text } };
}

/** 从第 i 个词起的一个参数值：`a, b`、`a ,b` 这样数组写成了几个词的连在一起；next 是最后一个词的下标 */
function psArrayAt(args: readonly ShellWord[], i: number): { words: ShellWord[]; next: number } {
  let next = i;
  while (next + 1 < args.length && (args[next]!.text.endsWith(",") || args[next + 1]!.text.startsWith(","))) next++;
  return { words: args.slice(i, next + 1), next };
}

const FILESYSTEM_PROVIDER = /^(?:microsoft\.powershell\.core[\\/])?filesystem::/i;
/** `HKLM:\x`、`Env:X`、`Cert:\` 这些别的提供程序（盘符只有一个字母，网址另算），`x.json:流` 也在里面 */
const PS_OTHER_PROVIDER = /^[a-z][\w.+-]+:/i;

/**
 * 路径写法里 PowerShell 特有的部分：FileSystem:: 前缀、\\?\ 长路径前缀去掉，剩下的是普通路径（这些前缀留着会认不出它在受保护区域里）；
 * `@参数表`（splatting）、别的提供程序的路径不是确定的文件路径
 */
function psPathWord(raw: string, text: string): ShellWord {
  const plain = raw.replace(FILESYSTEM_PROVIDER, "").replace(/^[\\/]{2}[?.][\\/]unc[\\/]/i, "//").replace(/^[\\/]{2}[?.][\\/]/, "");
  if (plain.startsWith("@") || (PS_OTHER_PROVIDER.test(plain) && !/^file:\/\//i.test(plain))) return { value: null, text };
  return { value: plain, text };
}

/** 路径参数的一个词要判的路径：`a,b` 是两个（整个加了引号的是一个文件名）；空的（数组末尾的逗号）不算 */
function psPathWords(word: ShellWord): ShellWord[] {
  const wholeQuoted = /^(["'])[^"']*\1$/.test(word.text);
  if (word.value !== null) return (wholeQuoted ? [word.value] : word.value.split(",")).filter((p) => p !== "").map((p) => psPathWord(p, p));
  if (wholeQuoted || word.alternatives || word.text.includes("$(") || !word.text.includes(",")) return [word];
  return word.text
    .split(",")
    .filter((p) => p !== "")
    .map((p) => (/[$`]/.test(p) ? { value: null, text: p } : psPathWord(p.replace(/^["']|["']$/g, ""), p)));
}

interface PsArgs {
  path: ShellWord[];
  destination: ShellWord[];
  name: ShellWord[];
  /** 带值、值不是路径的参数：参数名 → 第一个词 */
  text: Map<string, ShellWord>;
  switches: Set<string>;
}

function parsePsArgs(args: readonly ShellWord[], spec: PsSpec): PsArgs {
  const out: PsArgs = { path: [], destination: [], name: [], text: new Map(), switches: new Set() };
  const put = (role: PsRole, name: string, words: readonly ShellWord[]) => {
    if (role === "path" || role === "destination") out[role].push(...words.flatMap(psPathWords));
    else if (role === "name") out.name.push(...words);
    else if (role === "text" && words[0]) out.text.set(name, words[0]);
  };
  const positional: ShellWord[][] = [];
  let onlyPositional = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    if (!onlyPositional && word.text === "--") {
      onlyPositional = true;
      continue;
    }
    const written = onlyPositional ? undefined : psParamWord(word);
    if (!written) {
      const { words, next } = psArrayAt(args, i);
      positional.push(words);
      i = next;
      continue;
    }
    const param = psParam(spec, written.name);
    if (!param || param.role === "switch") {
      if (param) out.switches.add(param.name);
      continue;
    }
    if (written.value) put(param.role, param.name, [written.value]);
    else if (i + 1 < args.length) {
      const { words, next } = psArrayAt(args, i + 1);
      put(param.role, param.name, words);
      i = next;
    }
  }
  // 位置参数填还没写名字的那些：`-Value x y` 的 y 是路径，`-Path x y` 的 y 是内容
  const filled = (name: string): boolean => {
    const role = spec.params[name];
    return role === "path" || role === "destination" || role === "name" ? out[role].length > 0 : out.text.has(name);
  };
  const free = spec.positional.filter((name) => !filled(name));
  positional.forEach((words, k) => {
    const name = free[k] ?? "path";
    put(spec.params[name] ?? "path", name, words);
  });
  return out;
}

/** 管道传来的路径：算一个没法确定的路径（和 xargs 补上的参数一样） */
const PIPED_WORD: ShellWord = {
  value: null,
  get text() {
    return t("guard.shell.pipedWord");
  },
};

/**
 * 拆不开：按未知的写操作判。原文算上整条管道（前面写着受保护区域的，`Get-ChildItem <配置区> | % { … }`，照样认得）；
 * 它多半动的是当前目录，当前目录落在受保护区域里的（`cd <配置区> && … | % { … }`）也要拦，所以当前目录按看不出读写的路径带上
 */
function psOpaque(inv: Invocation, program: string, reason: string): void {
  inv.ctx.opaquePipeline(reason);
  inv.emit(TOOL.shell_command, { program, paths: toList(inv.ctx.cwd()) });
}

/** 按表拆开参数交给 run；带脚本块的（`-NewName { … }`）拆不开 */
function psCommand(spec: PsSpec, run: (inv: Invocation, parsed: PsArgs, program: string) => void): Handler {
  return (inv, args, program) => {
    inv.skip(...args);
    if (args.some((w) => w.text.startsWith("{"))) {
      psOpaque(inv, program, t("guard.shell.psScriptBlock", { program }));
      return;
    }
    const parsed = parsePsArgs(args, spec);
    // 路径里有变量：走没法确定的路径那条路。读没法确定的路径对话审批关着放行，原文写着密钥区的（$env:USERPROFILE\.ergo\secrets）靠拆不开这一条认出来
    if ([...parsed.path, ...parsed.destination, ...parsed.name].some((w) => w.value === null)) inv.ctx.opaque(t("guard.shell.psDynamicPath", { program }));
    run(inv, parsed, program);
  };
}

/**
 * 写、删的路径。没写路径：要动的文件从管道来（Get-ChildItem x | Remove-Item）或者压根没有，看不出是哪些——
 * 按拆不开算，再算一个没法确定的路径（写、删没法确定的路径对话审批关着也要问）
 */
function psTargets(inv: Invocation, paths: readonly ShellWord[], program: string): readonly ShellWord[] {
  if (paths.length > 0 || inv.extraOperands) return paths;
  psOpaque(inv, program, t("guard.shell.psNoPath", { program }));
  return [PIPED_WORD];
}

/** 写、删这些路径的命令 */
function psChange(spec: PsSpec, tool: string, extra: (parsed: PsArgs) => Record<string, unknown> = () => ({})): Handler {
  return psCommand(spec, (inv, parsed, program) => inv.emitEachPath(tool, [...psTargets(inv, parsed.path, program)], extra(parsed)));
}

const psRemove = psChange(PS_REMOVE, TOOL.delete, (parsed) => ({ recursive: parsed.switches.has("recurse") }));
const psSetContent = psChange(PS_CONTENT, TOOL.write);
/** Add-Content 只往末尾追加，和 tee -a 一样带上 append */
const psAddContent = psChange(PS_CONTENT, TOOL.edit, () => ({ append: true }));
const psClearContent = psChange(PS_CLEAR_CONTENT, TOOL.write);
const psOutFile: Handler = psCommand(PS_OUT_FILE, (inv, parsed, program) => {
  const targets = [...psTargets(inv, parsed.path, program)];
  if (parsed.switches.has("append")) inv.emitEachPath(TOOL.edit, targets, { append: true });
  else inv.emitEachPath(TOOL.write, targets);
});

/** 一个目录下面的名字（New-Item -Path 目录 -Name 名字；Rename-Item 的新名字在原来的目录下面） */
function psJoin(dir: ShellWord, name: ShellWord): ShellWord {
  const text = `${dir.text}/${name.text}`;
  return dir.value === null || name.value === null ? { value: null, text } : { value: `${dir.value}/${name.value}`, text };
}

/**
 * New-Item（md 同样）：-ItemType 只看开头（d 就是 Directory）。建目录按 mkdir，建链接按 ln（链接指向哪儿也算路径，-Value、-Target 这时不是内容），别的按写文件。
 * defaultType：不写 -ItemType 时算什么
 */
function psNewItem(defaultType: string): Handler {
  return psCommand(PS_NEW_ITEM, (inv, parsed, program) => {
    const name = parsed.name[0];
    const named = name ? (parsed.path.length > 0 ? parsed.path.map((dir) => psJoin(dir, name)) : [name]) : parsed.path;
    const targets = [...psTargets(inv, named, program)];
    const typeWord = parsed.text.get("itemtype") ?? parsed.text.get("type");
    const type = typeWord ? (typeWord.value ?? "") : defaultType;
    if (/^d/i.test(type)) inv.emitEachPath(TOOL.make_dir, targets);
    else if (/^[sjh]/i.test(type)) {
      const linkTo = parsed.text.get("target") ?? parsed.text.get("value");
      inv.emitEachPath(TOOL.edit, [...targets, ...(linkTo ? psPathWords(linkTo) : [])]);
    } else inv.emitEachPath(TOOL.write, targets);
  });
}

const OPERANDS_ONLY: ShellWord = { value: "--", text: "--" };
const HERE: ShellWord = { value: ".", text: "." };

/** Move-Item、Copy-Item：和 mv、cp 一样；不写 -Destination 是放到当前目录。没写来源的（从管道来）目标写明了照样判 */
function psTransfer(tool: typeof TOOL.move | typeof TOOL.copy): Handler {
  return psCommand(PS_TRANSFER, (inv, parsed, program) => {
    const sources = psTargets(inv, parsed.path, program);
    for (const dest of parsed.destination.length > 0 ? parsed.destination : [HERE]) transfer(tool)(inv, [OPERANDS_ONLY, ...sources, dest], program);
  });
}

const psRename: Handler = psCommand(PS_RENAME, (inv, parsed, program) => {
  const newName = parsed.name[0];
  const sources = psTargets(inv, parsed.path, program);
  for (const from of sources.length > 0 ? sources : [XARGS_WORD]) {
    const dir: ShellWord = from.value === null ? from : { value: from.value.replace(/[\\/]?[^\\/]*$/, "") || ".", text: from.text };
    transfer(TOOL.move)(inv, [OPERANDS_ONLY, from, newName ? psJoin(dir, newName) : from], program);
  }
});

/** Get-Content、Get-ChildItem、Test-Path：每个路径各读一次；什么都没写是一条只看的命令，路径从管道来的看不出读哪些 */
function psRead(spec: PsSpec): Handler {
  return psCommand(spec, (inv, parsed, program) => {
    if (parsed.path.length > 0 || inv.extraOperands) inv.emitEachPath(TOOL.read, parsed.path);
    else if (inv.ctx.stdin) psOpaque(inv, program, t("guard.shell.psNoPath", { program }));
    else inv.emit(TOOL.shell_command, { program, paths: [] });
  });
}

/** Select-String：第一个位置参数是模式；没写文件的是筛管道传来的文字，和 grep 一样 */
const psSelectString: Handler = psCommand(PS_SELECT_STRING, (inv, parsed, program) => {
  if (parsed.path.length > 0 || inv.extraOperands) inv.emitEachPath(TOOL.read, parsed.path);
  else inv.emit(TOOL.shell_command, { program, paths: [] });
});

/** Set-Location（Push-Location）：和 cd 一样记下当前目录，后面的裸文件名才解析得对 */
const psSetLocation: Handler = psCommand(PS_SET_LOCATION, (inv, parsed, program) => {
  cd(inv, [OPERANDS_ONLY, ...(parsed.path.length === 0 && inv.ctx.stdin ? [PIPED_WORD] : parsed.path)], program);
});

/** 管服务的 sc.exe 的子命令 */
const SC_EXE_VERBS = new Set([
  "query", "queryex", "start", "pause", "interrogate", "continue", "stop", "config", "description", "failure", "failureflag", "sidtype", "privs", "managedaccount",
  "qc", "qdescription", "qfailure", "qfailureflag", "qsidtype", "qprivs", "qtriggerinfo", "qpreferrednode", "qrunlevel", "qmanagedaccount", "qprotection", "quserservice",
  "delete", "create", "control", "sdshow", "sdset", "showsid", "triggerinfo", "preferrednode", "runlevel", "getdisplayname", "getkeyname", "enumdepend", "boot", "lock", "querylock",
]);

/**
 * sc：PowerShell 5 里是 Set-Content，Git Bash 和 PowerShell 7 里是管服务的 sc.exe。一律算账户与安全；
 * 写明 sc.exe 的、第一个词是它的子命令或 \\机器名 的只是管服务，别的（sc x.json）也算写文件
 */
const scCommand: Handler = (inv, args, program) => {
  accountCommand(inv, args, program);
  const first = (args[0]?.value ?? "").toLowerCase();
  if (!/\bsc\.exe\b/i.test(inv.ctx.text) && !SC_EXE_VERBS.has(first) && !/^[\\/]{2}/.test(first)) psSetContent(inv, args, program);
};

/** ForEach-Object：脚本块里的命令拆不开（管道传来的路径多半在这里面交给 Remove-Item 这类）；只取属性的（% Name、{ $_.FullName }）不碰文件 */
const psForEach: Handler = (inv, args, program) => {
  inv.skip(...args);
  if (/^(?:[A-Za-z_]\w*|\{\s*\$_(?:\.\w+)*\s*\})$/.test(args.map((w) => w.text).join(" "))) inv.emit(TOOL.shell_command, { program, paths: [] });
  else psOpaque(inv, program, t("guard.shell.psScriptBlock", { program }));
};

/** Invoke-Expression、Invoke-Command：跑一段字符串或脚本块，和 eval 一样拆不开 */
const psEval: Handler = (inv, args, program) => {
  inv.skip(...args);
  psOpaque(inv, program, t("guard.shell.always", { program, reason: t("guard.shell.always.psEval") }));
};

/**
 * 程序表没列、动词是写东西的 cmdlet（Export-Csv、Compress-Archive、Tee-Object、Set-Item……）：参数怎么用不知道，裸词也当路径（看不出读写，按写算）。
 * 项目里什么都不多判，跑在受保护区域里（cd <配置区> && Export-Csv x.json）才拦得住。Get-、Select-、Out- 这些筛东西的不算：管道里很常见，参数不是路径
 */
const PS_WRITE_VERB = /^(?:add|clear|compress|copy|expand|export|install|move|new|publish|remove|rename|save|set|tee|uninstall|update)-[a-z]/;

function psUnlistedWriter(inv: Invocation, program: string, args: readonly ShellWord[]): void {
  inv.skip(...args);
  const words = args.flatMap((word) => {
    const written = psParamWord(word);
    return written ? (written.value ? [written.value] : []) : [word];
  });
  inv.emit(TOOL.shell_command, { program, paths: words.flatMap(psPathWords).flatMap((w) => toList(inv.path(w))) });
}

/**
 * rm、mv、cp、cat、ls、cd 在 PowerShell 里也是 cmdlet 的别名：写了路径参数（-Path、-Dest，可以缩写，可以 -Path:x）或者 $env: 的按 cmdlet 拆，
 * 不然目标和来源会认反、-Path:x 认不出是路径
 */
const PS_ALIASED_UNIX: Readonly<Record<string, string>> = {
  rm: "remove-item", rmdir: "remove-item", mv: "move-item", cp: "copy-item", cat: "get-content", ls: "get-childitem", cd: "set-location", pushd: "push-location", mkdir: "md",
};
const PS_PATH_PARAMS = ["path", "literalpath", "pspath", "lp", "destination"];

function psNamedProgram(program: string, args: readonly ShellWord[]): string {
  if (!Object.hasOwn(PS_ALIASED_UNIX, program)) return program;
  const named = args.some((w) => {
    if (/\$env:/i.test(w.text)) return true;
    const written = psParamWord(w);
    if (!written || (written.name.length < 2 && !written.value)) return false;
    return PS_PATH_PARAMS.some((p) => p.startsWith(written.name.toLowerCase()));
  });
  return named ? PS_ALIASED_UNIX[program]! : program;
}

// ───────────────────────── 程序表 ─────────────────────────

const READ = readEach();

/** 只靠"没用到的像路径的词按读补上"那一步：自己什么都不发，没有像路径的词时是一条普通命令 */
const readLeftoversOnly: Handler = (inv, args, program) => {
  if (!args.some(mayBePath)) inv.emit(TOOL.shell_command, { program, paths: [] });
};

/** 程序表里只读的那些：只读、只看（没有操作数时拆成一条"其他命令"；sort -o、xxd -r 写的另拆成写文件） */
const READ_ONLY_PROGRAMS: Readonly<Record<string, Handler>> = {
  cat: READ, tac: READ, less: READ, more: READ, wc: READ, nl: READ, od: READ, hexdump: READ, strings: READ, file: READ, stat: READ,
  tree: readEach(["-L", "-P", "-I"]), ls: READ, dir: psRead(PS_DIR), vdir: READ, md5sum: READ, sha1sum: READ, sha256sum: READ, sha512sum: READ,
  cksum: READ, diff: READ, cmp: READ, comm: READ, realpath: READ, readlink: READ, du: readEach(["-d", "--max-depth"]),
  head: readEach(["-n", "-c", "--lines", "--bytes"]), tail: readEach(["-n", "-c", "--lines", "--bytes"]),
  sort: (inv, args, program) => {
    const parsed = parseArgs(args, ["-o", "--output", "-k", "--key", "-t", "--field-separator", "-S", "--buffer-size", "-T"]);
    const out = optionValue(parsed, "-o", "--output");
    if (out) {
      const p = inv.path(out);
      if (p !== undefined) inv.emit(TOOL.write, { path: p });
    }
    inv.skip(...parsed.options.map((o) => o.value));
    readEach()(inv, parsed.operands, program);
  },
  xxd: (inv, args, program) => (args.some((w) => w.value === "-r") ? tee(inv, args.filter((w) => w.value !== "-r").slice(1), program) : READ(inv, args, program)),
  // PowerShell 的读取命令（type 在 Git Bash 里是查命令的内建命令，当成读一个文件也碰不到别的）
  "get-content": psRead(PS_GET_CONTENT), gc: psRead(PS_GET_CONTENT), type: psRead(PS_GET_CONTENT),
  "get-childitem": psRead(PS_CHILD_ITEM), gci: psRead(PS_CHILD_ITEM),
  "test-path": psRead(PS_TEST_PATH),
  "select-string": psSelectString, sls: psSelectString,
  // 条件测试：只把像路径的词当成读
  "[": readLeftoversOnly,
  "[[": readLeftoversOnly,
  test: readLeftoversOnly,
  grep: patternThenFiles(["-e", "--regexp", "-f", "--file", "-A", "-B", "-C", "-m", "--max-count", "--include", "--exclude", "--exclude-dir"], ["-e", "--regexp", "-f", "--file"]),
  egrep: patternThenFiles(["-e", "-f", "-A", "-B", "-C", "-m"], ["-e", "-f"]),
  fgrep: patternThenFiles(["-e", "-f", "-A", "-B", "-C", "-m"], ["-e", "-f"]),
  rg: patternThenFiles(["-e", "--regexp", "-f", "--file", "-g", "--glob", "-t", "--type", "-T", "-A", "-B", "-C", "-m", "--max-count"], ["-e", "--regexp", "-f", "--file"]),
  sed: patternThenFiles(["-e", "--expression", "-f", "--file", "-l"], ["-e", "--expression", "-f", "--file"]),
  awk: patternThenFiles(["-F", "-v", "-f"], ["-f"]),
  gawk: patternThenFiles(["-F", "-v", "-f"], ["-f"]),
  mawk: patternThenFiles(["-F", "-v", "-f"], ["-f"]),
  jq: patternThenFiles(["--arg", "--argjson", "--slurpfile", "--rawfile", "-f", "--from-file", "--indent"], ["-f", "--from-file"]),
};

/**
 * 只看的命令（一次工具调用做了什么性质的事，guard/nature.ts）：拆成"其他命令"（shell_command）时，程序是这些的只是看——
 * 程序表里只读的那些，加上几个只输出、不碰文件的（不在程序表里，拆成"其他命令"）。读写文件另拆成读、写调用，不靠这张表
 */
export const READ_ONLY_COMMANDS: readonly string[] = Object.freeze([
  ...Object.keys(READ_ONLY_PROGRAMS),
  "echo",
  "printf",
  "pwd",
  "whoami",
  "date",
  "uname",
  "id",
  "which",
  "where",
  "basename",
  "dirname",
  "true",
  "false",
  "seq",
  "sleep",
  "expr",
  // 只有只取属性时才拆成"其他命令"，别的写法拆不开
  "foreach-object",
  "foreach",
  "%",
]);

const PROGRAMS: Readonly<Record<string, Handler>> = {
  // 只读
  ...READ_ONLY_PROGRAMS,
  // 只和字打交道的
  ...Object.fromEntries(TEXT_ONLY_PROGRAMS.map((name) => [name, textOnly])),
  date,
  // 写、删
  rm: remove, rmdir: remove, unlink: remove, shred: remove,
  mv: transfer(TOOL.move), cp: transfer(TOOL.copy), install: transfer(TOOL.copy),
  mkdir: makeDir,
  touch: editEach(["-d", "--date", "-t", "-r", "--reference"]),
  ln: editEach(["-t", "--target-directory", "-S", "--suffix"]),
  chmod: editEach(["--reference"], true),
  chown: chown, chgrp: chown,
  tee, truncate, dd,
  // PowerShell 的写、删、移动（读取的在只读程序里）
  "remove-item": psRemove, ri: psRemove, del: psRemove, erase: psRemove, rd: psRemove,
  "set-content": psSetContent, "add-content": psAddContent, ac: psAddContent, "clear-content": psClearContent, clc: psClearContent,
  "out-file": psOutFile, "new-item": psNewItem("file"), ni: psNewItem("file"), md: psNewItem("directory"),
  "move-item": psTransfer(TOOL.move), mi: psTransfer(TOOL.move), move: psTransfer(TOOL.move),
  "rename-item": psRename, rni: psRename, ren: psRename,
  "copy-item": psTransfer(TOOL.copy), cpi: psTransfer(TOOL.copy), copy: psTransfer(TOOL.copy),
  // 版本库
  git, gh,
  // 包管理
  npm: npmLike, pnpm: npmLike, yarn: npmLike, bun, npx, bunx: npx,
  pip, pip3: pip, pipx: (inv, args) => systemPackages(inv, args, "pipx"), uv, conda: systemPackages, mamba: systemPackages,
  poetry: (inv, args) => {
    const sub = args[0]?.value ?? "";
    inv.skip(args[0]);
    if (["add", "install", "remove", "update", "lock"].includes(sub)) installCall(inv, false, "poetry", parseArgs(args.slice(1)).operands);
    else if (sub === "run") runProgram(inv.ctx, args.slice(1), inv.extraOperands);
    else inv.emit(TOOL.shell_command, { program: `poetry ${sub}`.trim(), paths: [] });
  },
  choco: systemPackages, winget: systemPackages, scoop: systemPackages, apt: systemPackages, "apt-get": systemPackages, brew: systemPackages,
  dnf: systemPackages, yum: systemPackages, pacman: systemPackages, snap: systemPackages,
  cargo: toolchain, go: toolchain, gem: toolchain, dotnet: toolchain,
  pytest: (inv) => inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text }),
  vitest: (inv) => inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text }),
  jest: (inv) => inv.emit(TOOL.run_tests, { repoPath: inv.ctx.cwd(), args: inv.ctx.text }),
  tsc: (inv) => inv.emit(TOOL.start_build, { repoPath: inv.ctx.cwd(), args: inv.ctx.text }),
  // 联网（程序名查表时是小写）
  ...Object.fromEntries(Object.entries(NETWORK_HANDLERS).map(([name, handler]) => [name.toLowerCase(), handler])),
  // 浏览器工具
  ...Object.fromEntries(BROWSER_PROGRAMS.map((name) => [name, browser])),
  // 解释器
  bash: interpreter(["-c"], SHELL_VALUE_OPTIONS), sh: interpreter(["-c"], SHELL_VALUE_OPTIONS), zsh: interpreter(["-c"], SHELL_VALUE_OPTIONS),
  dash: interpreter(["-c"], SHELL_VALUE_OPTIONS), ksh: interpreter(["-c"], SHELL_VALUE_OPTIONS), fish: interpreter(["-c", "--command"]),
  python: interpreter(["-c"], ["-m", "-W", "-X"]), python3: interpreter(["-c"], ["-m", "-W", "-X"]), python2: interpreter(["-c"], ["-m", "-W", "-X"]),
  py: interpreter(["-c"], ["-m", "-W", "-X"]), pythonw: interpreter(["-c"], ["-m", "-W", "-X"]),
  node: interpreter(["-e", "--eval", "-p", "--print"], ["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file"]),
  nodejs: interpreter(["-e", "--eval", "-p", "--print"], ["-r", "--require", "--import"]),
  perl: interpreter(["-e", "-E"], ["-I", "-M"]), ruby: interpreter(["-e"], ["-I", "-r"]), php: interpreter(["-r"], ["-c", "-d"]),
  lua: interpreter(["-e"], ["-l"]), rscript: interpreter(["-e"]), tclsh: interpreter([]),
  deno,
  powershell, pwsh: powershell,
  cmd: alwaysOpaque("cmd"),
  osascript: alwaysOpaque("scriptString"),
  wsl: alwaysOpaque("wsl"),
  mshta: alwaysOpaque("script"),
  wscript: interpreter([]), cscript: interpreter([]),
  certutil: alwaysOpaque("certutil"),
  rundll32: alwaysOpaque("rundll32"),
  regsvr32: alwaysOpaque("regsvr32"),
  eval: alwaysOpaque("eval"),
  // PowerShell 里跑一段字符串或脚本块的
  "invoke-expression": psEval, iex: psEval, "invoke-command": psEval, icm: psEval,
  "foreach-object": psForEach, foreach: psForEach, "%": psForEach,
  source, ".": source,
  exec, command, builtin: exec, trap, alias, shopt,
  // 包装命令
  sudo, doas: sudo, gsudo: sudo, runas: sudo,
  env,
  nohup: wrapper(), time: wrapper(["-f", "--format", "-o", "--output"]), nice: wrapper(["-n", "--adjustment"]), timeout: wrapper(["-s", "--signal", "-k", "--kill-after"]),
  stdbuf: wrapper(["-i", "-o", "-e"]), unbuffer: wrapper(), caffeinate: wrapper(), chronic: wrapper(),
  // watch 把参数拼成字符串交给 sh -c；parallel 的命令也是字符串
  watch: alwaysOpaque("watch"),
  parallel: alwaysOpaque("parallel"),
  su: commandStringOption, script: commandStringOption, flock: commandStringOption,
  // 用默认程序打开：守卫不知道会跑什么
  open: alwaysOpaque("open"), "xdg-open": alwaysOpaque("open"), cygstart: alwaysOpaque("open"),
  explorer: alwaysOpaque("open"), start: alwaysOpaque("open"), "start-process": alwaysOpaque("open"), saps: alwaysOpaque("open"), "invoke-item": alwaysOpaque("open"), ii: alwaysOpaque("open"),
  tar,
  xargs: wrapper(["-I", "-i", "-n", "--max-args", "-L", "-P", "--max-procs", "-d", "--delimiter", "-E", "-a", "--arg-file", "-s"]),
  find,
  cd, pushd: cd,
  "set-location": psSetLocation, sl: psSetLocation, chdir: psSetLocation, "push-location": psSetLocation,
  // 账户与安全（建账户、改密码是底线）
  passwd: accountChange, chpasswd: accountChange, useradd: accountChange, adduser: accountChange,
  userdel: accountCommand, usermod: accountCommand, groupadd: accountCommand, net,
  "ssh-keygen": accountCommand, "ssh-add": accountCommand, gpg: accountCommand, setx: accountCommand, reg: accountCommand,
  icacls: accountCommand, cacls: accountCommand, takeown: accountCommand, setfacl: accountCommand,
  // 计划任务、服务、开机项、防火墙这类系统设置（能让命令以后自己跑起来）
  schtasks: accountCommand, sc: scCommand, crontab: accountCommand, at: accountCommand, launchctl: accountCommand,
  systemctl: accountCommand, service: accountCommand, bcdedit: accountCommand, netsh: accountCommand, wmic,
  // Linux 上的：systemd-run 起的进程在 systemd 自己的单元里，不在二狗的 Job（cgroup）里、二狗停了它还在，和计划任务一样；
  // loginctl enable-linger 让用户服务没登录也跑；防火墙、内核参数、挂载、文件属性和能力、开机脚本、sudo 的设置
  "systemd-run": accountCommand, loginctl: accountCommand, "update-rc.d": accountCommand, chkconfig: accountCommand,
  iptables: accountCommand, ip6tables: accountCommand, nft: accountCommand, ufw: accountCommand, "firewall-cmd": accountCommand,
  sysctl: accountCommand, mount: accountCommand, umount: accountCommand, chattr: accountCommand, setcap: accountCommand,
  modprobe: accountCommand, insmod: accountCommand, rmmod: accountCommand, visudo: accountCommand,
  msiexec,
  // 杀进程（419）
  taskkill, tskill, pskill: tskill, kill, pkill, killall, "stop-process": stopProcess, spps: stopProcess,
  // 服务管家和二狗自己的运维命令（419）：装好的 ergo.exe 查表时是 ergo
  lsm: lsmCommand, "lsm.cmd": lsmCommand, ergo: ergoCommand, "ergo.cmd": ergoCommand, "ergo.bat": ergoCommand,
};

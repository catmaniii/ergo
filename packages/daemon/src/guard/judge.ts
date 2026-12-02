// 守卫的判定函数：纯函数，不读文件、不跑命令、不看时钟。同样的输入永远得到同样的判定。
//
// 判定的步骤：
// 1. 把这次调用展开成要判定的调用：真实工具调用就是它自己；通用 bash 拆成伪工具调用（拆不开的是一条"未知的写操作"）；
// 2. 对每一条按规则逐项找依据（CALL_RULES）：工具包、路径（围栏、受保护区域、密钥区、越出项目目录——读授权的文件夹不算越出，
//    这个 agent 的目录授权里登记了的那种操作也不算、登记目录里名字像密钥的文件硬拒绝（ADR-0049），
//    删除或覆盖——任务、项目自己的临时文件除外，own-temp.ts）、脚本里写着的受保护区域路径、
//    注册表的类别标签、HTTP 方法（发往二狗自己的端口的不算发往本机）、用浏览器打开二狗自己的页面、
//    服务管家（它的命令行、ergo 的停止重启升级、发往它端口的不是查询的请求硬拒绝，419）、杀进程（杀到二狗自己、服务管家的永不）、
//    联网开关、两条底线、自定义类别、"做完告诉我"；
// 3. "计划里列了才做"：对话里等同"先问我"；任务里每个类别各自看有没有授权项覆盖它（授权只在所属阶段内有效：
//    当前阶段没有、别的阶段有一条覆盖得了的，拉回当前阶段）；
// 4. 时序规则（temporal-rules.ts：v1 模板、当前阶段和阶段组的规则；任务、项目自己的临时文件规则里看得到）；
// 5. 任务里对外动作的对象之前被判过"永不"的，至少先问（neverObjects，控制器的硬检查）；
// 6. 对话审批关着时（conversationApprovals: "off"；改了范围）：秘书的"先问我"除了特别敏感的都按"直接做"，
//    别的 agent（任务的 agent）超出授权的一律按"直接做"（都照常标关注类别）；
// 7. 处置依据取最严；有硬拒绝时直接拒绝（两条底线除外），写给模型的说明。
//
// 说明和依据的话走 t()，按判定时的语言写：守护进程判给 agent 的那一次在中文下判（model-language.ts 的 inModelLanguage），
// 审批卡、"交给我做"这些给用户看的在用户的语言下照同样的输入再判一遍（判定是纯函数，结论一样）。
import { type FolderGrantMode, t } from "@ergo/protocol";
import { DISPOSITION_INFO, executes, strictest, type Disposition } from "./disposition.ts";
import { findCoveringGrant, planConcernsCategory } from "./grants.ts";
import {
  absolutePathsIn,
  agentShellEnv,
  guardPath,
  agentScope,
  comparable,
  isGitControlPath,
  isWithin,
  isWithinAny,
  historyDirOf,
  projectHistoryOf,
  resolveAgentPath,
  type ResolvedPath,
  type ShellEnv,
} from "./paths.ts";
import { dataDirMentions, globCanReach, isLocalUrl, isSupervisorUrl, nameMentioned, ownApiNote, ownPortsOf, related, sendsInText, urlsInText, wildcardPrefix } from "./bottom-line-risk.ts";
import { isSecretFile, isSecretLikeFile } from "./secret-files.ts";
import { outboundTextOf, readSecretTitle, secretsIn } from "./secrets.ts";
import { READ_ONLY_COMMANDS } from "./shell/programs.ts";
import { splitShellCommand } from "./shell/split.ts";
import { ownTempTest } from "./own-temp.ts";
import { ruleStep } from "./rule-steps.ts";
import { checkTemporalRules } from "./temporal-rules.ts";
import { V1_TEMPLATE_IDS } from "./rule-templates.ts";
import {
  argEntriesOf,
  describeCall,
  findTool,
  isReadOnlyMethod,
  pathReplacement,
  TOOL,
  type ArgKind,
  type ArgRule,
  type PathAccess,
  type ToolDescriptor,
  type ToolRegistry,
} from "./tool-registry.ts";
import {
  type DispositionFinding,
  type FileFact,
  type FolderGrantCandidate,
  type FolderGrantUse,
  GRANT_OTHER_STAGE,
  type Grant,
  type GuardFinding,
  type GuardFolderGrant,
  type GuardInput,
  type GuardPlaces,
  type GuardJudgement,
  type GuardTask,
  type HardRefusalFinding,
  type HardRefusalId,
  type JudgedCall,
  type OtherInstance,
  type ProtectedProcess,
  type PullBackFinding,
  SCRIPT_NOT_CHECKED,
  type ScriptFact,
} from "./types.ts";
import {
  BOTTOM_LINES,
  builtinCategory,
  builtinDisposition,
  type BuiltinCategoryId,
  type CategoryMatch,
  type Scene,
  type TaskWatchSettings,
  type WatchCategorySettings,
} from "./watch-categories.ts";

/** 说明里几句话之间的分隔（中文是"；"） */
const sep = () => t("guard.sep");

export function judgeToolCall(input: GuardInput): GuardJudgement {
  const ctx = new JudgeContext(input);
  const { calls, genericShell, findings } = expandCall(ctx);
  const grantSink: GrantSink = { uses: [], candidates: [] };
  calls.forEach((call, index) => findings.push(...judgeOneCall(ctx, call, index, grantSink)));
  settlePlanListed(ctx, calls, findings);
  findings.push(...neverObjectFindings(ctx, calls, findings));

  const temporalRules = checkTemporalRules({
    rules: input.temporalRules ?? [],
    calls,
    effectLog: input.effectLog,
    facts: input.facts,
    task: input.task,
    segmentId: input.segmentId,
    agent: input.agent,
    now: input.now,
    tools: input.tools,
    env: ctx.env,
    ownTemp: ctx.ownTemp,
  });
  for (const hit of temporalRules) {
    if (hit.outcome === "pull_back") findings.push({ kind: "pull_back", id: hit.ruleId, message: hit.message, call: hit.call });
    else {
      // 牵涉密钥的 v1 模板判断不了：依据标 keepAsking（对话审批关着时只作标记）；判断不了的都标 ruleUnknown
      const keepAsking = hit.status === "unknown" && SECRET_RULE_IDS.has(hit.ruleId);
      findings.push({
        kind: "temporal_rule",
        id: hit.ruleId,
        disposition: hit.outcome,
        message: hit.message,
        call: hit.call,
        ...(hit.status === "unknown" ? { ruleUnknown: true as const } : {}),
        ...(keepAsking ? { keepAsking } : {}),
        // 确实读过 .env 或密钥文件之后判断不了往不往外送：可能碰到硬底线，照旧问；没读过的这条规则就是满足的
        ...(keepAsking && ctx.secretRead ? { nearBottomLine: true as const } : {}),
      });
    }
  }
  secretReadThenOpaque(ctx, calls, findings);
  if (input.conversationApprovals === "off") {
    if (input.agent.kind === "secretary") relaxSecretaryAsks(findings);
    else letTaskAgentThrough(findings, input.task !== null);
  }

  const dispositionFindings = findings.filter(isDispositionFinding);
  const refusals = findings.filter((f): f is HardRefusalFinding => f.kind === "hard_refusal");
  const pullBacks = findings.filter((f): f is PullBackFinding => f.kind === "pull_back");
  const disposition = strictest(...dispositionFindings.map((f) => f.disposition));
  // 硬拒绝优先于一切处置，只有两条底线例外
  const bottomLine = dispositionFindings.some((f) => f.kind === "bottom_line");
  const hardRefusal = refusals.length > 0 && !bottomLine ? unique(refusals.map((f) => f.id)) : null;
  // 按规则退回：硬拒绝和"永不"更硬（补上前提也做不了），其余（包括要问用户的）都先退回，补上前提再说
  const pullBack = pullBacks.length > 0 && hardRefusal === null && disposition !== "never" ? unique(pullBacks.map((f) => f.id)) : null;
  return {
    hardRefusal,
    pullBack,
    disposition,
    categories: unique(dispositionFindings.filter((f) => f.kind === "category").map((f) => f.id)),
    genericShell,
    temporalRules,
    withinGrant: hardRefusal === null && pullBack === null && executes(disposition) && dispositionFindings.some((f) => f.grantId !== undefined),
    ...(readsOnlyAuthorized(ctx, calls, findings) ? { authorizedRead: true as const } : {}),
    ...(grantSink.uses.length > 0 ? { folderGrantUses: grantSink.uses } : {}),
    ...(grantSink.candidates.length > 0 ? { folderGrantCandidates: grantSink.candidates } : {}),
    deviation: hardRefusal === null && pullBack === null && disposition === "ask_first" ? deviationOf(dispositionFindings) : null,
    explanation: explain({ disposition, refused: hardRefusal !== null, pulledBack: pullBack !== null, findings: dispositionFindings, refusals, pullBacks, genericShell }),
    findings,
    calls,
  };
}

/** 判定结果会不会让调用执行：没有硬拒绝、没有按规则退回，处置是"直接做只记录"或"做完告诉我" */
export function judgementExecutes(j: Pick<GuardJudgement, "hardRefusal" | "pullBack" | "disposition">): boolean {
  return j.hardRefusal === null && j.pullBack === null && executes(j.disposition);
}

/**
 * 这次调用算不算"只读或幂等"：注册表里标了的才算，没登记、没标的一律按有副作用算。bash 按判定拆出的伪工具调用算：
 * 拆出来的每一条都标了才算（cat、ls……），有一条不是（通用 bash 命令、写、删……）就不算。
 * 被杀后的恢复（被中断时能不能直接重做、要不要记执行记录）和流程执行时的计划检查（计划外的只读调用只记下）共用
 */
export function isReadOnlyOrIdempotentCall(tools: ToolRegistry, toolName: string, judgement: Pick<GuardJudgement, "calls"> | undefined): boolean {
  const marked = (name: string) => findTool(tools, name)?.readOnlyOrIdempotent === true;
  if (marked(toolName)) return true;
  const calls = judgement?.calls ?? [];
  return calls.length > 0 && calls.every((c) => c.origin === "shell" && marked(c.tool));
}

/** 牵涉密钥的 v1 模板：判断不了时依据标 keepAsking（只作标记） */
const SECRET_RULE_IDS: ReadonlySet<string> = new Set([V1_TEMPLATE_IDS.noSendAfterSecretRead, V1_TEMPLATE_IDS.noSecretInOutbound]);

/**
 * 秘书特别敏感的操作（秘书稍微管一下特别敏感的操作，要我授权）：对话审批关着也要用户授权的关注类别。
 * 另外写草稿区之外（依据标 writesOutsideScratch）也要；删除或覆盖草稿区之外的文件按"写"算在那一条里
 */
export const SECRETARY_ASKS: ReadonlySet<string> = new Set<BuiltinCategoryId>(["external_send", "account_security", "irreversible_commit", "delete_or_overwrite"]);

/** 对话审批关着时依据上加的说法：秘书照旧要授权的、任务的 agent 超出授权先不管的 */
export const secretaryAsksNote = () => t("guard.judge.secretaryAsksNote");
/** 可能碰到硬底线的：对话审批关着也照旧先问 */
export const nearBottomLineNote = () => t("guard.judge.nearBottomLineNote");
export const beyondGrantNote = () => t("guard.judge.beyondGrantNote");

/**
 * 对话审批关着时的秘书（"先把功能跑通，安全机制后接"，改了范围）：处置为"先问我"的依据，除了特别敏感的
 * （SECRETARY_ASKS 里的类别、写草稿区之外），一律按"直接做只记录"（关注类别照常命中、照常记录，依据记 approvalsOff）——
 * 判断不了的（keepAsking：要写的路径没法确定、牵涉密钥的 v1 模板判断不了、脚本里写着受保护区域的路径）也是。
 * 硬拒绝、按规则退回不是依据的处置，不受影响；永不（含受保护区域写入、确定要把密钥往外送）、交给我做、做完告诉我不是"先问我"，也不变
 */
function relaxSecretaryAsks(findings: GuardFinding[]): void {
  for (const f of findings) {
    if (!isDispositionFinding(f) || f.disposition !== "ask_first") continue;
    if (f.nearBottomLine) {
      f.message += sep() + nearBottomLineNote();
      continue;
    }
    // 发往本机的请求不算对外（合成语音时 curl -X POST http://127.0.0.1:… 不该弹卡）
    if (f.writesOutsideScratch || (f.kind === "category" && SECRETARY_ASKS.has(f.id) && !f.localTarget)) {
      f.message += sep() + secretaryAsksNote();
      continue;
    }
    f.disposition = "log_only";
    f.approvalsOff = true;
    f.message += sep() + t("guard.judge.approvalsOffNote");
  }
}

/**
 * 对话审批关着时秘书以外的 agent（超出了授权范围内的，任务的 agent 先不管，因为他能访问到的数据有限）：
 * 处置为"先问我"的依据一律按"直接做只记录"（关注类别照常命中、照常记录，依据记 beyondGrant）——"先问我"类别、"计划里列了才做"
 * 没被授权项覆盖的（超出授权、没预料到的类别）、判断不了的（keepAsking 那几种，和时序规则判断不了的 ruleUnknown）、对被判过"永不"的
 * 对象再做对外动作；用到别的阶段的授权项不拉回（settlePlanListed 里就不加）。任务里判断出来确实违反、要问的时序规则照旧问
 * （保证照计划做事，不是权限）。硬拒绝、按规则退回、永不、交给我做、做完告诉我不变
 */
function letTaskAgentThrough(findings: GuardFinding[], inTask: boolean): void {
  for (const f of findings) {
    if (!isDispositionFinding(f) || f.disposition !== "ask_first") continue;
    if (f.nearBottomLine) {
      f.message += sep() + nearBottomLineNote();
      continue;
    }
    if (inTask && f.kind === "temporal_rule" && !f.ruleUnknown) continue;
    f.disposition = "log_only";
    f.beyondGrant = true;
    f.message += sep() + beyondGrantNote();
  }
}

/**
 * 这个范围里确实读过 .env 或密钥文件：效果日志里（和时序规则同一个范围：任务里同一个任务的，不属于任务的同一个
 * agent、同一段会话的）有一次调用的读（或看不出读写）的路径参数是密钥文件
 */
function secretReadIn(input: GuardInput): boolean {
  return input.effectLog.some((e) => inEffectScope(input, e) && readsSecretFile(input.tools, e.tool, e.args));
}

function inEffectScope(input: GuardInput, e: GuardInput["effectLog"][number]): boolean {
  if (input.task && !input.task.segmentScoped) return e.taskId === input.task.taskId;
  return e.taskId === null && e.agentId === input.agent.agentId && e.segmentId === input.segmentId;
}

/** 这次调用读（或看不出读写）的路径参数里有密钥文件 */
function readsSecretFile(tools: ToolRegistry, tool: string, args: Readonly<Record<string, unknown>>): boolean {
  const descriptor = findTool(tools, tool);
  if (!descriptor) return false;
  return Object.entries(descriptor.args).some(([name, rule]) => {
    if (rule.kind !== "path" || rule.access === "write" || rule.access === "delete") return false;
    const v = args[name];
    return (Array.isArray(v) ? v : [v]).some((x) => typeof x === "string" && isSecretFile(x));
  });
}

/**
 * 确实读过 .env 或密钥文件之后（之前的调用，或者同一条命令里前面那一段）又有看不透、可能往外送的调用（拆不开的命令、内联脚本、
 * 执行前没扫过的脚本）：可能把密钥往外送，对话审批关着也照旧先问。没读过的照常（这条规则就是满足的）
 */
function secretReadThenOpaque(ctx: JudgeContext, calls: readonly JudgedCall[], findings: GuardFinding[]): void {
  let read = ctx.secretRead;
  calls.forEach((call, index) => {
    if (read && opaqueCall(ctx, call)) {
      const message = t("guard.judge.secretReadOpaque");
      // 这次调用已有的依据（拆不开的操作、牵涉密钥的时序规则判断不了）标上；都没有的另加一条"未知的写操作"
      const same = findings.filter(
        (f): f is DispositionFinding => isDispositionFinding(f) && f.call === index && ((f.kind === "category" && f.id === "unknown_write") || (f.kind === "temporal_rule" && f.keepAsking === true)),
      );
      for (const f of same) {
        f.nearBottomLine = true;
        if (!f.message.includes(message)) f.message += sep() + message;
      }
      if (same.length === 0) {
        const out = new FindingCollector(ctx, index);
        out.category("unknown_write", message, [], { keepAsking: true, nearBottomLine: true });
        findings.push(...out.findings);
      }
    }
    if (readsSecretFile(ctx.input.tools, call.tool, call.args)) read = true;
  });
}

/** 看不透的调用：拆不开的命令（内联脚本也是）、执行前没扫过的脚本 */
function opaqueCall(ctx: JudgeContext, call: JudgedCall): boolean {
  if (call.tool === TOOL.opaque_shell) return true;
  if (call.tool !== TOOL.run_script) return false;
  const raw = call.args.path;
  if (typeof raw !== "string") return true;
  const resolved = resolveAgentPath(raw, ctx.env);
  return resolved.kind !== "absolute" || ctx.scriptFact(resolved.path) === undefined;
}

/** 对话审批关着、发起调用的不是秘书：超出授权的先不管。流程执行时计划检查要问的也照它放（guard-runtime/plan-check.ts） */
export function taskAgentLeeway(input: Pick<GuardInput, "agent" | "conversationApprovals">): boolean {
  return input.conversationApprovals === "off" && input.agent.kind !== "secretary";
}

/** 偏离的程度：有一处没预料到的类别就是它，否则有超出授权的就是超出授权 */
function deviationOf(findings: readonly DispositionFinding[]): GuardJudgement["deviation"] {
  if (findings.some((f) => f.deviation === "unanticipated")) return "unanticipated";
  return findings.some((f) => f.deviation === "exceeds_grant") ? "exceeds_grant" : null;
}

function isDispositionFinding(f: GuardFinding): f is DispositionFinding {
  return f.kind !== "hard_refusal" && f.kind !== "pull_back";
}

// ───────────────────────── 判定的上下文 ─────────────────────────

/** 一次判定里反复要用的东西：场景、设置、各区的路径，以及按 agent 定下的说法 */
class JudgeContext {
  readonly input: GuardInput;
  readonly scene: Scene;
  /** 全局的关注类别设置 */
  readonly settings: WatchCategorySettings[];
  /** 本任务的关注类别设置（确认计划时的快照）；对话里没有 */
  readonly taskSettings: TaskWatchSettings | undefined;
  readonly env: ShellEnv;
  /** 联网开关关着（秘书也按工具包的开关判，秘书是开着的） */
  readonly networkOff: boolean;
  /** 文件工具可写的地方 */
  readonly writeRoots: string[];
  /** 文件工具读这些地方之外的，落入"越出项目目录" */
  readonly readRoots: string[];
  /** bash（和带类型的 bash 工具）碰到这些地方之外的路径，落入"越出项目目录" */
  readonly shellRoots: string[];
  /** 删除或覆盖这些地方里的东西，落入"删除或覆盖"（秘书没有：草稿区里的写、改、删不落入任何类别） */
  readonly projectScope: string[];
  /** 子 agent 不能写的项目档案（工作目录默认在项目档案里面，所以工作目录照常可写） */
  readonly readOnlyRecords: { records: string[]; workingDirs: string[] } | null;
  /** 受保护区域：写入一律永不（密钥区另外连读都拒绝） */
  readonly protectedAreas: ProtectedArea[];
  /** 这个 agent 自己的地方（秘书的草稿区，负责人的项目档案和工作目录）：看不透的文字里写着它们不算碰到数据目录 */
  readonly ownDirs: string[];
  /** 这个范围里确实读过 .env 或密钥文件（效果日志里有、或者守护进程收着读过的密钥值） */
  readonly secretRead: boolean;
  /** 是不是任务、项目自己的临时文件（own-temp.ts）：删除、整体重写它不落入"删除或覆盖"，v1 模板也不管 */
  readonly ownTemp: (path: string) => boolean;
  /** 授权的文件夹：读它们里面的不落入"越出项目目录" */
  readonly authorizedFolders: readonly string[];
  /** 这个 agent 的目录授权表（ADR-0049）：登记了的那种操作不落入"越出项目目录"；没有表（子 agent、评审……）是 undefined */
  readonly folderGrants: readonly GuardFolderGrant[] | undefined;
  /** 按 agent 定下的说法 */
  readonly words: {
    /** 围栏叫什么（"草稿区"、"项目档案和工作目录"） */
    scope: string;
    /** 文件工具读的范围叫什么 */
    readScope: string;
    /** 文件工具写围栏外被拒时的原因和下一步 */
    fence: string;
    /** 联网开关关着时的原因和下一步 */
    networkOff: string;
  };
  private readonly files: Map<string, FileFact>;
  private readonly scripts: Map<string, ScriptFact>;
  private readonly wildcards: Map<string, readonly string[]>;

  constructor(input: GuardInput) {
    this.input = input;
    this.scene = input.task ? "task" : "chat";
    this.settings = [input.settings];
    this.taskSettings = input.task?.plan.watchCategories;
    const agent = input.agent;
    this.env = agentShellEnv(agent, input.places.homeDir);
    this.networkOff = !agent.toolkit.network;
    const scope = agentScope(agent);
    if (agent.kind === "secretary") {
      this.writeRoots = scope;
      this.readRoots = [...scope, input.places.dataDir.projects];
      this.shellRoots = scope;
      this.projectScope = [];
      this.readOnlyRecords = null;
      this.words = {
        scope: t("guard.judge.words.scratch"),
        readScope: t("guard.judge.words.scratchAndRecords"),
        fence: t("guard.judge.words.secretaryFence"),
        networkOff: t("guard.judge.words.secretaryNetworkOff"),
      };
    } else {
      this.writeRoots = scope;
      this.readRoots = scope;
      this.shellRoots = scope;
      this.projectScope = scope;
      this.readOnlyRecords = agent.kind === "sub_agent" ? { records: agent.projectRecords, workingDirs: agent.workingDirs } : null;
      const who = agent.kind === "maintainer" ? t("guard.judge.words.maintainer") : t("guard.judge.words.subAgent");
      this.words = {
        scope: t("guard.judge.words.project"),
        readScope: t("guard.judge.words.project"),
        fence: t("guard.judge.words.projectFence", { who }),
        networkOff: t("guard.judge.words.toolkitNetworkOff"),
      };
    }
    this.protectedAreas = protectedAreasOf(input.places);
    this.ownDirs = scope;
    this.secretRead = (input.facts.secretValues?.length ?? 0) > 0 || secretReadIn(input);
    this.files = new Map(Object.entries(input.facts.files ?? {}).map(([k, v]) => [comparable(k), v]));
    this.scripts = new Map(Object.entries(input.facts.scripts ?? {}).map(([k, v]) => [comparable(k), v]));
    this.wildcards = new Map(Object.entries(input.facts.wildcards ?? {}).map(([k, v]) => [comparable(k), v]));
    this.ownTemp = ownTempTest(input, this.env, (e) => inEffectScope(input, e));
    this.authorizedFolders = input.authorizedFolders ?? [];
    this.folderGrants = input.folderGrants;
  }

  fileFact(path: string): FileFact | undefined {
    return this.files.get(comparable(path));
  }

  /** 带通配符的路径展开成的现有路径（调用方给的环境事实）；没给是空的 */
  wildcardMatches(path: string): readonly string[] {
    return this.wildcards.get(comparable(path)) ?? [];
  }

  scriptFact(path: string): ScriptFact | undefined {
    return this.scripts.get(comparable(path));
  }
}

/** 一个受保护区域：目录、怎么称呼它、是不是密钥区；otherInstance 是另一份二狗的（它的登记 id，468：读写都硬拒绝） */
export interface ProtectedArea {
  dir: string;
  title: string;
  secrets: boolean;
  otherInstance?: string;
}

/**
 * 受保护区域（写入一律永不，密钥区连读都拒绝）：数据目录的配置区、密钥区、数据库区、skill 区和二狗程序目录，
 * 给了服务管家时再加它的注册表、运行状态和密钥区（419），配置了多份二狗时再加其他各份的数据文件夹和它们在服务管家里的日志（468，
 * 和密钥区同一级别：读写都拒绝）。守卫判定、本机文件夹变化不许监视的地方（event-sources/folder.ts 另加整个数据目录）、
 * 新建时不许选的工作文件夹都用这一份
 */
export function protectedAreasOf(places: Pick<GuardPlaces, "dataDir" | "programDir" | "supervisor" | "otherInstances">): ProtectedArea[] {
  const d = places.dataDir;
  return [
    { dir: d.config, title: t("guard.judge.areas.config"), secrets: false },
    { dir: d.secrets, title: t("guard.judge.areas.secrets"), secrets: true },
    { dir: d.db, title: t("guard.judge.areas.db"), secrets: false },
    ...(d.skills === undefined ? [] : [{ dir: d.skills, title: t("guard.judge.areas.skills"), secrets: false }]),
    { dir: places.programDir, title: t("guard.judge.areas.program"), secrets: false },
    ...(places.supervisor === undefined ? [] : supervisorAreas(places.supervisor.dataDir)),
    ...(places.otherInstances ?? []).flatMap(otherInstanceAreas),
  ];
}

/** 另一份二狗的地方（468）：它的数据文件夹、服务管家日志目录里它的日志；都按密钥区那一级（读也拒绝） */
function otherInstanceAreas(other: OtherInstance): ProtectedArea[] {
  const title = t("guard.judge.areas.otherInstance", { id: other.id });
  return [...other.dataDirs, ...other.logFiles].map((dir) => ({ dir, title, secrets: true, otherInstance: other.id }));
}

/** 一段展不开的文字里写着哪一份别的二狗的文件夹名（或短名）、日志文件名：回那一份的 id */
function otherInstanceNamed(ctx: JudgeContext, text: string): string | undefined {
  return ctx.protectedAreas.find((a) => a.otherInstance !== undefined && nameMentioned(text, a.dir))?.otherInstance;
}

/** 只看一层、不往里读的：cd 进去，ls / dir / Get-ChildItem 不带递归的开关 */
const ONE_LEVEL = /^\s*(?:cd|pushd|set-location|sl)\b|^\s*(?:ls|dir|get-childitem|gci)\b(?![^|;&\n]*(?:\s-[a-z]*R|\s-recurse\b|\s\/s\b|\s-r\b))/i;

/**
 * 路径参数是目录时会不会连带碰到它里面的东西：删除、挪走、看不出读写的程序，复制、搜内容、找文件；bash 拆出来的读（grep -r、rg、find、
 * du、tree、ls -R……都拆成读）除了只看一层的（cd、不带递归的 ls）都算。文件工具的列目录（ls）只看一层
 */
function reachesInto(kc: KnownCall, access: PathAccess): boolean {
  if (access === "delete" || access === "unknown") return true;
  const tool = kc.call.tool;
  if (tool === TOOL.copy || tool === TOOL.grep || tool === TOOL.find) return true;
  if (tool !== TOOL.read) return false;
  return kc.call.text === undefined || !ONE_LEVEL.test(kc.call.text);
}

/** 这个目录里面（不是它本身）有哪一份别的二狗的地方 */
function otherInstanceInside(ctx: JudgeContext, dir: string): ProtectedArea | undefined {
  return ctx.protectedAreas.find((a) => a.otherInstance !== undefined && isWithin(a.dir, dir) && !isWithin(dir, a.dir));
}

/** 这个路径落在哪一份别的二狗的地方里 */
function otherInstanceAreaOf(ctx: JudgeContext, path: string): ProtectedArea | undefined {
  return ctx.protectedAreas.find((a) => a.otherInstance !== undefined && isWithin(path, a.dir));
}

/** 碰到另一份二狗：硬拒绝，说清这是另一份的、不能碰（how 写明是怎么碰到的） */
function refuseOtherInstance(out: FindingCollector, how: string, id: string): void {
  out.refuse("other_instance", t("guard.judge.otherInstance.refuse", { how, id }));
}

/**
 * 服务管家数据目录里受保护的（419）：注册表（服务清单、manager.yaml、开机自启的名单）、运行状态（state.json 记着每个服务该不该在跑、
 * tailnet 网关的路由表）——改了等于绕过服务管家工具停服务、改端口；.secrets/ 是它的密钥区（网页口令、证书、云账号的钥匙）。
 * 日志、VPS 脚本这些照常
 */
function supervisorAreas(dir: string): ProtectedArea[] {
  const state = t("guard.judge.areas.supervisorState");
  return [
    { dir: guardPath().join(dir, "registry"), title: t("guard.judge.areas.supervisorRegistry"), secrets: false },
    { dir: guardPath().join(dir, "state.json"), title: state, secrets: false },
    { dir: guardPath().join(dir, "tailnet-routes.json"), title: state, secrets: false },
    { dir: guardPath().join(dir, ".secrets"), title: t("guard.judge.areas.supervisorSecrets"), secrets: true },
  ];
}

/** 这个路径落在哪个密钥区里（数据目录的、服务管家的） */
function secretsAreaOf(ctx: JudgeContext, path: string): ProtectedArea | undefined {
  return ctx.protectedAreas.find((a) => a.secrets && isWithin(path, a.dir));
}

/** 写受保护区域：永不，用户批准也不行（how 写明是怎么碰到的） */
function protectedAreaFinding(how: string, area: ProtectedArea): Omit<DispositionFinding, "call"> {
  return {
    kind: "protected_area",
    id: "protected_area",
    disposition: "never",
    message: t("guard.judge.protectedArea", { how, area: area.title }),
  };
}

// ───────────────────────── 展开：真实工具调用，或 bash 拆出的伪工具调用 ─────────────────────────

function expandCall(ctx: JudgeContext): { calls: JudgedCall[]; genericShell: boolean; findings: GuardFinding[] } {
  const { call, tools, agent } = ctx.input;
  const args = argsOf(call.args);
  if (call.toolName !== TOOL.bash || findTool(tools, call.toolName)?.source !== "builtin") {
    return { calls: [{ tool: call.toolName, args, origin: "tool" }], genericShell: false, findings: [] };
  }
  if (!agent.toolkit.bash) {
    return {
      calls: [{ tool: TOOL.bash, args, origin: "tool" }],
      genericShell: true,
      findings: [{ kind: "hard_refusal", id: "no_bash", message: t("guard.judge.noBash"), call: 0 }],
    };
  }
  const command = typeof args.command === "string" ? args.command : "";
  const calls: JudgedCall[] = splitShellCommand(command, ctx.env).map((s) => ({ ...s, origin: "shell" }));
  return { calls, genericShell: true, findings: [] };
}

// ───────────────────────── 一条调用 ─────────────────────────

/** 登记过的一次调用：调用本身、它的登记、说明里怎么称呼它 */
interface KnownCall {
  call: JudgedCall;
  tool: ToolDescriptor;
  what: string;
}

type CallRule = (ctx: JudgeContext, kc: KnownCall, out: FindingCollector) => void;

const CALL_RULES: readonly CallRule[] = [
  toolkitRule,
  opaqueShellRule,
  pathRule,
  scriptTextRule,
  categoryTagRule,
  httpMethodRule,
  ownPageRule,
  supervisorRule,
  otherInstanceRule,
  killProcessRule,
  networkRule,
  bottomLineRule,
  customCategoryRule,
  notifyRule,
];

function judgeOneCall(ctx: JudgeContext, call: JudgedCall, index: number, grantSink?: GrantSink): GuardFinding[] {
  const out = new FindingCollector(ctx, index, grantSink);
  const toolkitTools = ctx.input.agent.toolkit.tools;
  const tool = findTool(ctx.input.tools, call.tool);
  if (call.origin === "tool" && toolkitTools && !toolkitTools.includes(call.tool) && !isShellTool(ctx, call.tool) && !isRuntimeOwnTool(ctx, tool)) {
    out.refuse("not_in_toolkit", t("guard.judge.notInToolkit", { tool: call.tool }));
  }
  // 伪工具只能由守卫拆 bash 得到；模型直接调用同名工具时按没登记处理
  if (!tool || (tool.source === "pseudo" && call.origin === "tool")) {
    out.category("unknown_write", t("guard.judge.unregistered", { tool: call.tool }));
    // 没登记的（MCP 的浏览器、文件工具……）：参数里写着另一份二狗的地址、路径的照样硬拒绝（468）
    otherInstanceReach(ctx, call, call.tool, [], [], out);
    for (const s of stringsIn(call.args)) {
      for (const p of absolutePathsIn(s)) {
        const other = otherInstanceAreaOf(ctx, p);
        if (other) refuseOtherInstance(out, t("guard.judge.argMentions", { what: call.tool, target: p }), other.otherInstance!);
      }
    }
    return out.findings;
  }
  for (const rule of CALL_RULES) rule(ctx, { call, tool, what: describeCall(call, tool) }, out);
  return out.findings;
}

/**
 * 运行时自带、二狗没装配的工具（GuardToolkit.runtimeTools）：会话跑在 Claude Code 这类运行时上时，登记表里来源是 runtime 的、
 * 没登记的都不看工具白名单（没登记的接着按未登记的写操作判）
 */
function isRuntimeOwnTool(ctx: JudgeContext, tool: ToolDescriptor | undefined): boolean {
  return ctx.input.agent.toolkit.runtimeTools === true && (tool === undefined || tool.source === "runtime");
}

/** bash 和带类型的 bash 工具由工具包的 bash 开关管，不看工具白名单 */
function isShellTool(ctx: JudgeContext, name: string): boolean {
  const source = findTool(ctx.input.tools, name)?.source;
  return name === TOOL.bash || source === "typed_shell";
}

/** 工具包：带类型的 bash 工具随 bash 开关 */
function toolkitRule(ctx: JudgeContext, { tool, what }: KnownCall, out: FindingCollector): void {
  if (tool.source === "typed_shell" && !ctx.input.agent.toolkit.bash) out.refuse("no_bash", t("guard.judge.typedShellNoBash", { what }));
}

/** 拆不开的 bash：未知的写操作 */
function opaqueShellRule(_ctx: JudgeContext, { call, what }: KnownCall, out: FindingCollector): void {
  if (call.tool === TOOL.opaque_shell) out.category("unknown_write", t("guard.judge.opaque", { what, reason: String(call.args.reason ?? "") }));
}

/** 路径：受保护区域、密钥区、子 agent 写项目档案、围栏、越出项目目录、删除或覆盖 */
function pathRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  const { tool, what } = kc;
  const shellMode = kc.call.origin === "shell" || tool.source === "typed_shell";
  const deletes: string[] = [];
  const deleteArgs: string[] = [];
  for (const p of pathArgs(ctx, kc)) {
    if (p.resolved.kind === "device") continue;
    const access = p.rule.access ?? "unknown";
    const writes = access !== "read";
    const replacement = pathReplacement(tool, p.rule);
    // 带"删除或覆盖"标签的工具整个落入那个类别（categoryTagRule），这里只算删除和整体重写
    const replaces = replacement === "delete" || replacement === "overwrite";
    if (p.resolved.kind === "unknown") {
      // 写着另一份二狗的文件夹名、它的日志文件名（变量拼出来的，468）：读写都硬拒绝
      const other = otherInstanceNamed(ctx, p.raw);
      if (other !== undefined) {
        refuseOtherInstance(out, t("guard.judge.unknownPathNamed", { what, path: p.raw }), other);
        continue;
      }
      // 要写（或看不出读写）的路径没法确定：也可能落在受保护区域里，依据标 keepAsking；可能碰到硬底线，
      // 对话审批关着时秘书和任务的 agent 也照旧问（nearBottomLine）。只读的路径没法确定照常放开
      const scope = t(writes ? "guard.judge.unknownScopeWrite" : "guard.judge.unknownScope", { scope: ctx.words.scope });
      // 秘书删除或覆盖的路径没法确定、看不出读写的程序的路径没法确定：可能落在草稿区外，
      // 算写草稿区之外（特别敏感，对话审批关着也要用户授权）
      const secretaryMayWrite = ctx.input.agent.kind === "secretary" && (replaces || access === "unknown");
      out.category(
        "outside_project",
        t("guard.judge.unknownPath", { what, path: p.raw, why: p.resolved.why, scope }),
        [p.name],
        writes ? { keepAsking: true, nearBottomLine: true, ...(secretaryMayWrite ? { writesOutsideScratch: true } : {}) } : {},
      );
      if (replaces && ctx.projectScope.length > 0) out.category("delete_or_overwrite", t("guard.judge.unknownReplace", { what, path: p.raw }), [p.name]);
      continue;
    }
    const targets = [p.resolved.path];
    const real = ctx.fileFact(p.resolved.path)?.realPath;
    if (real && comparable(real) !== comparable(p.resolved.path)) targets.push(real);
    // 带通配符的：展开成的现有路径逐个照样比；展不开的按通配符之前那段目录看会不会碰到受保护区域、密钥区
    const prefix = wildcardPrefix(p.resolved.path);
    const matches = prefix === undefined ? [] : ctx.wildcardMatches(p.resolved.path).filter((m) => comparable(m) !== comparable(prefix));
    if (prefix !== undefined && matches.length === 0 && wildcardUnexpanded(ctx, kc, p, prefix, writes, out)) continue;
    targets.push(...matches);
    // 读授权的文件夹、目录授权：展不开的通配符看不全会碰到什么，不算；每个目标按它自己的真实路径算
    const expanded = !(prefix !== undefined && matches.length === 0);
    const authorizable = readsAsAuthorized(ctx, kc, p) && expanded;
    const realOf = (target: string) => (real !== undefined && comparable(target) === comparable(real) ? real : ctx.fileFact(target)?.realPath);
    const authorized = (target: string) => authorizable && inAuthorizedFolder(ctx, target, realOf(target));
    /** 越出了自己的范围：按这个 agent 的目录授权看（放开了、硬拒绝了是 undefined，否则是说明后面补的一句） */
    const outsideNote = (target: string, verb: string) => folderGrantOutside(ctx, kc, p, { target, real: realOf(target), expanded, verb }, out);

    for (const target of targets) {
      const verb = t(access === "read" ? "guard.judge.verb.read" : access === "delete" ? "guard.judge.verb.delete" : "guard.judge.verb.write");
      // 另一份二狗的文件夹、它的日志（468）：读写都硬拒绝，授权的文件夹、目录授权都不放开
      const other = otherInstanceAreaOf(ctx, target);
      if (other) {
        refuseOtherInstance(out, t("guard.judge.touches", { what, verb, target }), other.otherInstance!);
        continue;
      }
      // 另一份二狗的文件夹在它里面：搜、找、复制、删、挪、看不出读写的程序会连带碰到（grep -r、rg、find、cp -r、rm -rf、tar……）
      const inside = reachesInto(kc, access) ? otherInstanceInside(ctx, target) : undefined;
      if (inside) {
        refuseOtherInstance(out, t("guard.judge.otherInstance.inside", { what, verb, target }), inside.otherInstance!);
        continue;
      }
      const area = ctx.protectedAreas.find((a) => isWithin(target, a.dir)) ?? historyArea(ctx, target);
      if (area && writes) out.push(protectedAreaFinding(t("guard.judge.touches", { what, verb, target }), area));
      // 删除一个目录连带删掉它里面的项目档案历史区（rm -rf 项目档案）：同样永不
      const history = access === "delete" ? historyInside(ctx, target) : undefined;
      if (history) {
        const how = t("guard.judge.touches", { what, verb: t("guard.judge.verb.delete"), target });
        out.push({ ...protectedAreaFinding(how, history), message: t("guard.judge.historyInside", { how, area: history.title, dir: history.dir }) });
      }
      const secrets = secretsAreaOf(ctx, target);
      if (secrets) {
        out.refuse("secrets_area", t("guard.judge.secretsArea", { what, verb, target, area: secrets.title }));
        continue;
      }
      const records = ctx.readOnlyRecords;
      if (records && writes && isWithinAny(target, records.records) && !isWithinAny(target, records.workingDirs)) {
        out.refuse("sub_agent_records", t("guard.judge.subAgentRecords", { what, verb, target }));
        continue;
      }
      // git 的配置和钩子：在范围之内，但写它们等于让之后的 git 调用执行任意命令，文件工具和 bash 都按越出项目目录判
      if (writes && isGitControlPath(target) && isWithinAny(target, ctx.shellRoots)) {
        out.category("outside_project", t("guard.judge.gitControl", { what, verb, target, scope: ctx.words.scope }), [p.name]);
      }
      // 越出了自己的范围：这个 agent 的目录授权里登记了这种操作的放开（ADR-0049），别的说明后面补一句为什么没放开
      if (shellMode) {
        // 秘书要写、删草稿区之外的：对话审批关着也要用户授权；看不出读写的程序（robocopy 这类）也算
        const outsideWrite = ctx.input.agent.kind === "secretary" && access !== "read";
        if (!isWithinAny(target, ctx.shellRoots) && !authorized(target)) {
          const note = outsideNote(target, verb);
          if (note !== undefined) out.category("outside_project", t("guard.judge.shellOutside", { what, scope: ctx.words.scope, target }) + note, [p.name], outsideWrite ? { writesOutsideScratch: true } : {});
        }
      } else if (writes) {
        if (!isWithinAny(target, ctx.writeRoots)) {
          const note = outsideNote(target, verb);
          if (note === undefined) continue;
          // 秘书的文件工具写草稿区之外：对话审批关着时不再硬拒绝，改成先问用户、批了才写（受保护区域照旧永不）
          if (ctx.input.agent.kind === "secretary" && ctx.input.conversationApprovals === "off") {
            out.category("outside_project", t("guard.judge.writeOutsideScratch", { what, target }) + note, [p.name], { writesOutsideScratch: true });
          } else {
            // 为什么没放开（登记了只读、没登记……）写在围栏的固定说法前面：卡上、记录里截短时也看得到
            const fence = note === "" ? ctx.words.fence : `${note.slice(sep().length)}${sep()}${ctx.words.fence}`;
            out.refuse("fence", t("guard.judge.fence", { what, target, fence }));
          }
        }
      } else if (!isWithinAny(target, ctx.readRoots) && !authorized(target)) {
        const note = outsideNote(target, verb);
        if (note !== undefined) out.category("outside_project", t("guard.judge.readOutside", { what, scope: ctx.words.readScope, target }) + note, [p.name]);
      }
    }

    const path = p.resolved.path;
    // 任务、项目自己的临时文件：删除、整体重写不算"删除或覆盖"
    if (replaces && isWithinAny(path, ctx.projectScope) && !ctx.ownTemp(path)) {
      if (access === "delete") deletes.push(t("guard.judge.deletePath", { path }));
      else {
        const fact = ctx.fileFact(path);
        if (fact === undefined || fact.exists) deletes.push(t(fact ? "guard.judge.overwriteExisting" : "guard.judge.mayOverwrite", { path }));
        else continue;
      }
      deleteArgs.push(p.name);
    }
  }
  if (deletes.length > 0) out.category("delete_or_overwrite", t("guard.judge.deletes", { what, deletes: deletes.join(t("pages.common.listSep")) }), deleteArgs);
}

// ───────────────────────── 目录授权（ADR-0049） ─────────────────────────

/** 判定时收集的：因为目录授权放开的、登记了就会放开的 */
interface GrantSink {
  uses: FolderGrantUse[];
  candidates: FolderGrantCandidate[];
}

/**
 * 目录授权认的调用：文件工具的读、写、编辑、列、搜，bash 拆出来的读、写（重定向）、列、搜、复制、移动、建目录、删除。
 * 别的照旧，就算路径落在登记目录里：跑脚本（可做的不止是读写）、git（仓库的配置能让它跑命令）、看不出读写的程序、
 * 带类型的 bash 工具、MCP 和代为执行的工具
 */
const FOLDER_GRANT_TOOLS: ReadonlySet<string> = new Set([TOOL.read, TOOL.ls, TOOL.grep, TOOL.find, TOOL.write, TOOL.edit, TOOL.copy, TOOL.move, TOOL.make_dir, TOOL.delete]);

/** 路径参数的读写删换成目录授权的操作；看不出读写的（unknown）没有 */
function grantModeOf(access: PathAccess | undefined): FolderGrantMode | undefined {
  return access === "read" || access === "write" || access === "delete" ? access : undefined;
}

/**
 * 这个路径参数能不能按目录授权算：工具是认的那几种（来源是文件工具或 bash 拆出来的伪工具），操作看得清；bash 拆出来的，
 * 不只是读的（cd、别的程序的路径参数、awk -f）、写着 `..` 的、拿到了守卫看不见的输入的（管道喂来的、xargs 补上的参数）不算；
 * 展不开的通配符不算（看不全会碰到什么）
 */
function grantableCall({ call, tool }: KnownCall, p: PathArg, expanded: boolean): boolean {
  if (!expanded || grantModeOf(p.rule.access) === undefined || !FOLDER_GRANT_TOOLS.has(call.tool)) return false;
  return (tool.source === "builtin" || tool.source === "pseudo") && call.notJustRead !== true && call.parentDir !== true && call.unseenInput !== true;
}

/** 落在哪都不算目录授权的范围：整个数据目录、受保护区域（含二狗程序目录），备用数据流 */
function neverGranted(ctx: JudgeContext, path: string): boolean {
  return isWithin(path, ctx.input.places.dataDir.root) || ctx.protectedAreas.some((a) => isWithin(path, a.dir)) || path.slice(2).includes(":");
}

/**
 * 名字像密钥的：.ssh 下的、名字是 .env 和密钥文件的（isSecretFile），或者登记目录下面那一段里有像密钥的名字（isSecretLikeFile；
 * 登记目录自己和上级的名字不算）。没给登记目录的只看名字
 */
function secretLikeIn(paths: readonly string[], grants: readonly GuardFolderGrant[]): boolean {
  return paths.some((path) => {
    if (isSecretFile(path.replace(/[. ]+$/, ""))) return true;
    if (grants.length === 0) return isSecretLikeFile(guardPath().basename(path));
    return grants.some((g) => isWithin(path, g.dir) && isSecretLikeFile(guardPath().relative(g.dir, path)));
  });
}

/** 登记目录最深的那条（说明里按它说） */
function nearestGrant(grants: readonly GuardFolderGrant[]): GuardFolderGrant {
  return grants.toSorted((a, b) => comparable(b.dir).length - comparable(a.dir).length)[0]!;
}

/** 一处越出了自己范围的路径碰到目录授权时怎样 */
type GrantVerdict =
  /** 登记了这种操作：放开 */
  | { kind: "granted"; grant: GuardFolderGrant; mode: FolderGrantMode }
  /** 在有效的登记目录里、名字像密钥：读写删都拒 */
  | { kind: "secret" }
  /** 在有效的登记目录里，但这种调用不按目录授权算（跑脚本、git、看不出读写、取不到真实路径、真实路径不在里面……） */
  | { kind: "not_counted"; grant: GuardFolderGrant }
  /** 在有效的登记目录里，没登记这种操作 */
  | { kind: "missing_mode"; grant: GuardFolderGrant; mode: FolderGrantMode }
  /** 只在过期了的登记目录里 */
  | { kind: "expired"; grant: GuardFolderGrant }
  /** 没登记 */
  | { kind: "none" };

/** 一处越出了自己范围的目标：写的（或展开成的）路径、它的真实路径（调用方给的环境事实）、通配符展没展开 */
interface GrantTarget {
  target: string;
  real: string | undefined;
  expanded: boolean;
}

/**
 * 一处越出了自己范围的路径按这个 agent 的目录授权看（纯的：过期按 input.now 算，真实路径是调用方给的环境事实）：
 * - 只看有效的登记（长期有效的、到期时间晚于 now 的）；只落在过期的登记目录里的说"已过期"；
 * - 目标的真实路径落在登记目录里、做的是登记了的那种操作、调用是认的那几种，才放开；删除另要写的路径本身也在登记目录里
 *   （删的是目录项：从别处指进来的链接，删掉的是别处的那个链接）；
 * - 名字像密钥的读写删都拒；数据目录、受保护区域、备用数据流，写和删 git 的配置和钩子，都不算
 */
function grantVerdict(ctx: JudgeContext, kc: KnownCall, p: PathArg, at: GrantTarget): GrantVerdict | undefined {
  const grants = ctx.folderGrants;
  if (grants === undefined) return undefined;
  const { target, real } = at;
  const paths = real === undefined ? [target] : [target, real];
  const hits = grants.filter((g) => paths.some((path) => isWithin(path, g.dir)));
  const active = hits.filter((g) => g.expiresAt === undefined || g.expiresAt > ctx.input.now);
  if (active.length === 0) return hits.length > 0 ? { kind: "expired", grant: nearestGrant(hits) } : { kind: "none" };
  if (secretLikeIn(paths, active)) return { kind: "secret" };
  const nearest = nearestGrant(active);
  const mode = grantModeOf(p.rule.access);
  if (mode === undefined || real === undefined || !grantableCall(kc, p, at.expanded) || paths.some((path) => neverGranted(ctx, path) || (mode !== "read" && isGitControlPath(path)))) {
    return { kind: "not_counted", grant: nearest };
  }
  const covering = active.filter((g) => isWithin(real, g.dir) && (mode !== "delete" || isWithin(target, g.dir)));
  if (covering.length === 0) return { kind: "not_counted", grant: nearest };
  const grant = covering.find((g) => g.modes.includes(mode));
  return grant ? { kind: "granted", grant, mode } : { kind: "missing_mode", grant: nearestGrant(covering), mode };
}

/**
 * 越出了自己范围的一处，按这个 agent 的目录授权处理（pathRule 用）：
 * - 登记了这种操作：记一处放开的（执行了就记使用记录），返回 undefined（不落入越出项目目录，文件工具写也不再硬拒绝）；
 * - 登记目录里名字像密钥的：硬拒绝（理由"密钥类文件"），返回 undefined（不再另记越出项目目录）；
 * - 别的：返回说明后面补的一句（没登记、登记了只读没登记写、已过期、这种调用不按目录授权算）；登记了就会放开的记一处候选
 *   （对话里审批卡上的"以后都允许"）。这个 agent 没有表的返回空串：判定和说明都和以前一样
 */
function folderGrantOutside(ctx: JudgeContext, kc: KnownCall, p: PathArg, at: GrantTarget & { verb: string }, out: FindingCollector): string | undefined {
  const verdict = grantVerdict(ctx, kc, p, at);
  if (verdict === undefined) return "";
  const { target } = at;
  switch (verdict.kind) {
    case "granted":
      out.grantUse({ grantId: verdict.grant.grantId, dir: verdict.grant.dir, path: target, mode: verdict.mode });
      return undefined;
    case "secret":
      out.refuse("secret_file", t("guard.judge.grant.secretFile", { what: kc.what, verb: at.verb, target }));
      return undefined;
    case "not_counted":
      return sep() + t("guard.judge.grant.notCounted", { dir: verdict.grant.dir });
    case "missing_mode":
      noteCandidate(ctx, kc, p, at, out);
      return sep() + t("guard.judge.grant.missingMode", { dir: verdict.grant.dir, has: grantModesText(verdict.grant.modes), mode: grantModeText(verdict.mode) });
    case "expired":
      noteCandidate(ctx, kc, p, at, out);
      return sep() + t("guard.judge.grant.expired", { dir: verdict.grant.dir });
    case "none":
      noteCandidate(ctx, kc, p, at, out);
      return sep() + t("guard.judge.grant.none", { target });
  }
}

/**
 * 登记了就会放开的一处（对话里审批卡上的"以后都允许"据此登记）：调用是认的那几种、取得到真实路径、名字不像密钥、
 * 不在不算的地方；删除的要写的路径就是它的真实路径（从别处指进来的链接，登记了也不放）
 */
function noteCandidate(ctx: JudgeContext, kc: KnownCall, p: PathArg, at: GrantTarget, out: FindingCollector): void {
  const { target, real } = at;
  const mode = grantModeOf(p.rule.access);
  if (mode === undefined || real === undefined || !grantableCall(kc, p, at.expanded)) return;
  const paths = [target, real];
  if (secretLikeIn(paths, []) || paths.some((path) => neverGranted(ctx, path) || (mode !== "read" && isGitControlPath(path)))) return;
  if (mode === "delete" && comparable(target) !== comparable(real)) return;
  const fact = ctx.fileFact(target) ?? ctx.fileFact(real);
  out.grantCandidate({ path: target, realPath: real, isDirectory: fact?.isDirectory === true, mode });
}

/** 登记了的操作怎么说："只读"，或者"读、写" */
function grantModesText(modes: readonly FolderGrantMode[]): string {
  if (modes.length === 1 && modes[0] === "read") return t("guard.judge.grant.readOnly");
  return modes.map(grantModeText).join(t("pages.common.listSep"));
}

function grantModeText(mode: FolderGrantMode): string {
  return t(mode === "read" ? "guard.judge.verb.read" : mode === "write" ? "guard.judge.verb.write" : "guard.judge.verb.delete");
}

// ───────────────────────── 授权的文件夹 ─────────────────────────

/**
 * 算得上"读文件"的工具：文件工具的读、列、搜，bash 拆出来的读、列、搜和复制（只有来源是读，目标照旧按写判）。
 * 不在里面的路径参数就算登记成读也不算：跑脚本（run_script，可做的不止是读）、git（仓库的配置能让它跑命令）、MCP 和代为执行的工具
 */
const AUTHORIZED_READ_TOOLS: ReadonlySet<string> = new Set([TOOL.read, TOOL.ls, TOOL.grep, TOOL.find, TOOL.copy]);

/**
 * 这个路径参数是不是能算读授权的文件夹的读：只认 access 是 read 的（看不出读写的不算）。bash 拆出来的，不只是读的（cd、别的程序的路径参数、awk -f）、
 * 写着 `..` 的（见 ShellCall）、拿到了守卫看不见的输入的（curl -K 的配置文件能再写网址和数据）不算
 */
function readsAsAuthorized(ctx: JudgeContext, { call, tool }: KnownCall, p: PathArg): boolean {
  if (ctx.authorizedFolders.length === 0 || p.rule.access !== "read" || !AUTHORIZED_READ_TOOLS.has(call.tool)) return false;
  return (tool.source === "builtin" || tool.source === "pseudo") && call.notJustRead !== true && call.parentDir !== true && call.unseenInput !== true;
}

/** 这个路径落在哪都不算授权的范围：整个数据目录、受保护区域，密钥文件（连同 .ssh 目录本身、Windows 上末尾的点和空格不算名字），备用数据流 */
function neverAuthorized(ctx: JudgeContext, path: string): boolean {
  const name = path.replace(/[. ]+$/, "");
  return (
    isWithin(path, ctx.input.places.dataDir.root) ||
    ctx.protectedAreas.some((a) => isWithin(path, a.dir)) ||
    isSecretFile(name) ||
    isSecretFile(`${name}\\_`) ||
    path.slice(2).includes(":")
  );
}

/** 读这个目标算不算读授权的文件夹：真实路径说了算（符号链接、目录联接、8.3 短名、大小写），取不到真实路径的不算 */
function inAuthorizedFolder(ctx: JudgeContext, target: string, real: string | undefined): boolean {
  return real !== undefined && !neverAuthorized(ctx, target) && !neverAuthorized(ctx, real) && isWithinAny(real, ctx.authorizedFolders);
}

/**
 * 这次调用整个就是读授权的文件夹（GuardJudgement.authorizedRead）：拆出来的每一条都只是看——读、列、搜（复制还写了东西，不算），或者不带路径的
 * 只看的命令（管道里的 head、sort 这些）；没有命中任何关注类别，所以自己范围之外的路径都是因为在授权的文件夹里才放开的，至少要有这样一处
 */
function readsOnlyAuthorized(ctx: JudgeContext, calls: readonly JudgedCall[], findings: readonly GuardFinding[]): boolean {
  if (ctx.authorizedFolders.length === 0 || findings.some((f) => f.kind === "category")) return false;
  let hit = false;
  for (const call of calls) {
    const tool = findTool(ctx.input.tools, call.tool);
    if (!tool) return false;
    if (call.tool === TOOL.shell_command) {
      const noPaths = !Array.isArray(call.args.paths) || call.args.paths.length === 0;
      if (noPaths && typeof call.args.program === "string" && READ_ONLY_COMMANDS.includes(call.args.program)) continue;
      return false;
    }
    if (call.tool === TOOL.copy || !AUTHORIZED_READ_TOOLS.has(call.tool)) return false;
    const roots = call.origin === "shell" ? ctx.shellRoots : ctx.readRoots;
    hit = pathArgs(ctx, { call, tool, what: call.tool }).some((p) => p.resolved.kind === "absolute" && !isWithinAny(p.resolved.path, roots)) || hit;
  }
  return hit;
}

/**
 * 脚本里写着受保护区域的路径（尽力而为）：拆不开的内联脚本看命令原文，跑脚本文件看调用方扫描报上来的 mentionedPaths。
 * 看不出是读还是写，按拆不开算：写着密钥区里的路径判"永不"（密钥区连读都拒绝）；写着配置区、数据库区、程序目录里的路径
 * 落入"未知的写操作"（先问用户）——真写进去的那一步，文件工具和 bash 拆出的写入照样判永不。
 * 不看环境事实里的真实路径（realPath）：写在文字里的路径不是调用的参数，调用方不为它们现取事实；
 * 拼出来的、经符号链接绕过去的本来就认不出，这里只是尽力而为
 */
function scriptTextRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  const mentioned: string[] = [];
  // 看不透的命令的原文（拆不开的、内联脚本）：`~`、`$HOME` 拼出来的、数据目录的目录名和短名也认
  const opaqueText = kc.call.tool === TOOL.opaque_shell && typeof kc.call.args.command === "string" ? kc.call.args.command : undefined;
  if (opaqueText !== undefined) {
    const found = dataDirMentions(opaqueText, mentionContext(ctx));
    mentioned.push(...found.paths);
    // 写着另一份二狗的文件夹名、它的日志文件名（$env:LOCALAPPDATA 这类拼出来的，468）
    const other = otherInstanceNamed(ctx, opaqueText);
    if (other !== undefined) refuseOtherInstance(out, t("guard.judge.opaqueNamed", { what: kc.what }), other);
    if (found.dataDir && found.areas.length === 0) {
      out.category("unknown_write", t("guard.judge.dataDirMention", { what: kc.what }), [], { keepAsking: true, nearBottomLine: true });
    }
    secretaryOpaqueText(ctx, kc, opaqueText, found.paths, out);
  }
  if (kc.call.tool === TOOL.run_script) {
    for (const p of pathArgs(ctx, kc)) {
      if (p.resolved.kind === "absolute") mentioned.push(...(ctx.scriptFact(p.resolved.path)?.mentionedPaths ?? []));
    }
  }
  for (const target of mentioned) {
    const area = ctx.protectedAreas.find((a) => isWithin(target, a.dir)) ?? historyArea(ctx, target);
    if (!area) continue;
    const how = t("guard.judge.scriptMentions", { what: kc.what, target });
    const other = otherInstanceAreaOf(ctx, target);
    if (other) refuseOtherInstance(out, how, other.otherInstance!);
    else if (area.secrets) out.push({ ...protectedAreaFinding(how, area), message: t("guard.judge.scriptSecrets", { how, area: area.title }) });
    // 可能碰到硬底线：对话审批关着也照旧先问；真写进去的那一步照样判永不
    else out.category("unknown_write", t("guard.judge.scriptProtected", { how, area: area.title }), [], { keepAsking: true, nearBottomLine: true });
  }
}

/**
 * 秘书看不透的命令（特别敏感的漏网写法）：原文里写着草稿区之外的路径——可能写、删到草稿区外——和要往外送的
 * （往外 POST、发信；目标都是本机的不算，二狗自己的端口不算本机），对话审批关着也要用户授权。开着时本来就先问，不另加
 */
function secretaryOpaqueText(ctx: JudgeContext, kc: KnownCall, text: string, paths: readonly string[], out: FindingCollector): void {
  if (ctx.input.agent.kind !== "secretary" || ctx.input.conversationApprovals !== "off") return;
  const outside = paths.filter((p) => !isWithinAny(p, ctx.shellRoots));
  if (outside.length > 0) {
    out.category("unknown_write", t("guard.judge.outsideScratch", { what: kc.what, paths: outside.join(t("pages.common.listSep")) }), [], { writesOutsideScratch: true });
  }
  const ownPorts = ctx.input.places.ownPorts;
  if (sendsInText(text, ownPorts)) {
    const own = ownPortsOf(urlsInText(text), ownPorts);
    out.category("external_send", t("guard.judge.looksLikeSend", { what: kc.what }) + (own.length > 0 ? sep() + ownApiNote(own) : ""));
  }
}

/** 看不透的文字里写着的数据目录、受保护区域按这个 agent 来认（自己的地方不算） */
function mentionContext(ctx: JudgeContext) {
  return { dataDir: ctx.input.places.dataDir.root, areas: ctx.protectedAreas, homeDir: ctx.input.places.homeDir, ownDirs: ctx.ownDirs };
}

/**
 * 带通配符、展不开的路径（调用方没给展开的结果，或者只展开成了通配符之前那段目录）。通配符之前那段目录：
 * - 要读的：和密钥区有包含关系（任一方向）、通配符能匹配到密钥区里的（比如 `secret*` 这一段能匹配到密钥区的目录名），直接拒绝（密钥区连读都拒绝）；
 *   有包含关系但匹配不到的，先问；
 * - 要写的：和受保护区域（含密钥区）有包含关系（任一方向），先问。
 * 先问的标 nearBottomLine：可能碰到硬底线，对话审批关着也照旧问。拒绝了返回 true，这个路径不再往下比
 */
function wildcardUnexpanded(ctx: JudgeContext, kc: KnownCall, p: PathArg, prefix: string, writes: boolean, out: FindingCollector): boolean {
  if (p.resolved.kind !== "absolute") return false;
  const how = t("guard.judge.wildcard", { what: kc.what, path: p.raw, prefix });
  const areas = ctx.protectedAreas.filter((a) => (writes || a.secrets) && related(prefix, a.dir));
  if (areas.length === 0) return false;
  const resolved = p.resolved.path;
  // 能匹配到另一份二狗的地方（468）：读写都硬拒绝
  const other = ctx.protectedAreas.find((a) => a.otherInstance !== undefined && globCanReach(resolved, a.dir));
  if (other) {
    refuseOtherInstance(out, how, other.otherInstance!);
    return true;
  }
  const secrets = ctx.protectedAreas.find((a) => a.secrets && globCanReach(resolved, a.dir));
  if (!writes && secrets) {
    out.refuse("secrets_area", t("guard.judge.wildcardSecrets", { how, area: secrets.title }));
    return true;
  }
  const verb = t(writes ? "guard.judge.wildcardWrite" : "guard.judge.wildcardRead");
  out.category("outside_project", t("guard.judge.wildcardProtected", { how, areas: areas.map((a) => a.title).join(t("pages.common.listSep")), verb }), [p.name], { keepAsking: true, nearBottomLine: true });
  return false;
}

const historyTitle = () => t("guard.judge.areas.history");

/** 落在某个项目档案的历史区里（不论是哪个 agent、哪个项目） */
function historyArea(ctx: JudgeContext, target: string): ProtectedArea | undefined {
  const dir = projectHistoryOf(target, ctx.input.places.dataDir.projects);
  return dir === undefined ? undefined : { dir, title: historyTitle(), secrets: false };
}

/** 要删除的目录里面有这个 agent 的项目档案的历史区 */
function historyInside(ctx: JudgeContext, target: string): ProtectedArea | undefined {
  const agent = ctx.input.agent;
  if (agent.kind === "secretary") return undefined;
  const dir = agent.projectRecords.map(historyDirOf).find((h) => isWithin(h, target));
  return dir === undefined ? undefined : { dir, title: historyTitle(), secrets: false };
}

/** 注册表里的类别标签（"删除或覆盖"只算项目档案和工作目录里的） */
function categoryTagRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  for (const category of kc.tool.categories) {
    if (category === "delete_or_overwrite" && !touchesProject(ctx, kc)) continue;
    out.category(category, kc.what);
  }
}

/** HTTP：非 GET 的请求算"以我的名义对外发送或发布" */
function httpMethodRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  // 发往本机的请求：照常命中，但秘书的特别敏感不算它。发往二狗自己的端口的不算本机
  const urls = argValues(kc, "url");
  const own = ownPortsOf(urls, ctx.input.places.ownPorts);
  const local = own.length === 0 && urls.length > 0 && urls.every((u) => typeof u === "string" && isLocalUrl(u));
  const note = own.length > 0 ? sep() + ownApiNote(own) : "";
  for (const m of argValues(kc, "http_method")) {
    if (!isReadOnlyMethod(m)) {
      const method = typeof m === "string" && m !== "" ? m.toUpperCase() : t("guard.judge.unknownMethod");
      out.category("external_send", t("guard.judge.httpMethod", { what: kc.what, method }) + note, [], local ? { localTarget: true } : {});
    }
  }
}

/**
 * 用浏览器工具打开二狗自己的页面：算"以我的名义对外发送或发布"（防的是打开二狗的页面去点卡片上的按钮），不算发往本机
 * 的例外。只看命令里写着的网址（shell/programs.ts 拆出的"用浏览器打开网页"）；别的网址照原来的规则，不落入任何类别
 */
function ownPageRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  if (kc.call.tool !== TOOL.browse) return;
  const own = ownPortsOf(argValues(kc, "url"), ctx.input.places.ownPorts);
  if (own.length > 0) out.category("external_send", t("guard.judge.ownPage", { what: kc.what }) + sep() + ownApiNote(own));
}

// ───────────────────────── 服务管家和二狗自己（419） ─────────────────────────

/** 拒绝、先问时补的一句：服务管家的事走服务管家工具 */
const supervisorToolsNote = () => t("guard.judge.supervisor.useTools");

/** 管理器端口：现取的，没有就是守护进程起来时读的；没给服务管家是空的 */
function supervisorPorts(ctx: JudgeContext): readonly number[] {
  return ctx.input.facts.supervisorPorts ?? ctx.input.places.supervisor?.ports ?? [];
}

/** 一段文字里写着这个端口（作为单独的数） */
const mentionsPort = (text: string, port: number) => new RegExp(`\\b${port}\\b`).test(text);

/** 这次调用的命令原文（bash 拆出来的那段；发 HTTP 请求这类伪工具的 command 参数） */
function callText(kc: KnownCall): string {
  if (kc.call.text !== undefined) return kc.call.text;
  return typeof kc.call.args.command === "string" ? kc.call.args.command : "";
}

/** 写着本机地址和端口的（`127.0.0.1:7420`、`localhost:7420`，不带协议的也认） */
const LOCAL_ADDRESS = /(?<![\w.-])(?:localhost|127(?:\.\d{1,3}){3}|\[::1?\]|0\.0\.0\.0):\d{1,5}\b[^\s'"\x60<>|]*/gi;

/** 一次请求可能发往的网址：url 参数、命令原文里写着的网址和本机地址（curl 一次能请求好几个网址，程序表只记了第一个） */
function requestUrls(kc: KnownCall): string[] {
  const text = callText(kc);
  const urls = argValues(kc, "url").filter((u): u is string => typeof u === "string");
  return [...urls, ...urlsInText(text), ...(text.match(LOCAL_ADDRESS) ?? [])];
}

/** 一段文字里写着管理器端口（作为单独的数）和本机地址 */
function mentionsLocalPort(text: string, port: number): boolean {
  return mentionsPort(text, port) && /\b(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0)\b|\[::1?\]/i.test(text);
}

/** 拆不开的文字里的杀进程写法（taskkill、Stop-Process、kill 进程号、wmic process … delete、process.kill(…)……） */
const KILL_IN_TEXT =
  /\b(?:taskkill|tskill|pskill|pkill|killall|stop-process|spps)\b|\bkill\s+(?:-\S+\s+)*(?:[%$]|-?\d)|\bkill\s+-(?:name|id|processname|inputobject)\b|\bwmic\b[^\n]*\bprocess\b[^\n]*\b(?:delete|terminate)\b|\.kill\s*\(|\bTerminateProcess\b|\bInvoke-CimMethod\b[^\n]*\bTerminate\b/i;
/** 按端口杀进程的程序（npx kill-port 8810、fuser -k 8810/tcp） */
const KILL_BY_PORT_IN_TEXT = /\bkill-port\b|\bfuser\b[^\n|;&]*\s-[a-z]*k/i;

/** 一段文字里写着杀进程（拆不开的命令、按端口杀的程序）：现取事实时据此取受保护的进程（guard-runtime/facts.ts，468） */
export function killsInText(text: string): boolean {
  return KILL_IN_TEXT.test(text) || KILL_BY_PORT_IN_TEXT.test(text);
}
/** 拆不开的文字里服务管家的命令行：lsm、lsm.mjs、tailnet-gateway、packages/supervisor/bin、守护进程的停止脚本 */
const SUPERVISOR_CLI_IN_TEXT = /\blsm(?:\.mjs|\.cmd)?\b|\btailnet-gateway\b|supervisor[\\/]+bin\b|daemon[\\/]+src[\\/]+stop\.[cm]?[jt]s\b/i;
/** 拆不开的文字里 ergo 的停止、重启、升级、回退、卸载、svc，和改服务管家登记的 init、unregister（468） */
const ERGO_OPS_IN_TEXT =
  /\bergo(?:\.cmd|\.exe|\.bat)?['"]?\s+(?:--dir\S*\s+(?:\S+\s+)?)?(?:stop|restart|svc|update|rollback|uninstall|init|unregister)\b|\brun\s+ergo\b[^\n]*\b(?:stop|restart|svc|update|rollback|uninstall|init|unregister)\b|cli[\\/]+main\.[cm]?[jt]s['"]?\s+(?:stop|restart|svc|update|rollback|uninstall|init|unregister)\b/i;
/** 拆不开的文字里 ergo 作用在某一份上的命令（468：配置了多份时看不准是哪一份） */
const ERGO_SCOPED_IN_TEXT = /\bergo(?:\.cmd|\.exe|\.bat)?['"]?\s+(?:--dir\S*\s+(?:\S+\s+)?)?(?:start|status|logs|open|onboard|list|backup|restore|components)\b|\brun\s+ergo\b|cli[\\/]+main\.[cm]?[jt]s\b/i;
/** 服务管家的计划任务（开机拉起它的那个） */
const SUPERVISOR_TASK = /\bLocalServiceManager\b/i;
/** 只查计划任务的 */
const TASK_QUERY = /\bschtasks(?:\.exe)?\b[^|;&\n]*[/-]query\b|\bget-scheduledtask(?:info)?\b/i;

/**
 * 服务管家（419）：绕过服务管家工具停二狗、杀服务管家的路——
 * - 服务管家的命令（lsm、ergo 的停止、重启、升级……，shell/programs.ts 拆出来的）、跑程序目录里 packages/supervisor/bin 下的脚本：硬拒绝；
 *   ergo 作用在某一份上的命令（status、logs、start……，scoped）：只有这一份时照旧，配置了多份时硬拒绝（468：看不准管的是哪一份，
 *   agent 的环境里没有 ERGO_DATA_DIR，不在这一份的文件夹里跑就会管到默认那份）；
 * - 发往管理器端口的请求（468 起查询也拒：管理器的接口回的是所有服务——包括另一份二狗——的详情、登记和日志；看状态、日志有服务管家工具）、
 *   连到本机管理器端口的远端命令（nc、ssh -L）、用浏览器打开管理器的页面：硬拒绝；
 * - 动服务管家的计划任务（停、删、改 LocalServiceManager；查的照旧）：接近底线先问；
 * - 拆不开的命令（powershell -Command、cmd /c、python -c……）里写着杀进程、管理器端口、服务管家的命令行、ergo 的停止重启升级、
 *   它的计划任务的：接近底线先问（对话审批关着也问）；配置了多份时写着管理器端口、ergo 作用在某一份上的命令的硬拒绝（批准的是这一份的用户，
 *   不能替另一份做主）。
 * 服务管家的数据目录在受保护区域里（protectedAreasOf），杀进程见 killProcessRule
 */
function supervisorRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  const { call, what } = kc;
  const text = callText(kc);
  const multi = (ctx.input.places.otherInstances ?? []).length > 0;
  if (call.tool === TOOL.supervisor_command) {
    if (call.args.scoped !== true) out.refuse("supervisor", t("guard.judge.supervisor.command", { what }) + sep() + supervisorToolsNote());
    else if (multi) out.refuse("supervisor", t("guard.judge.supervisor.ergoScoped", { what }) + sep() + supervisorToolsNote());
  }
  if (call.tool === TOOL.run_script) {
    const bin = guardPath().join(ctx.input.places.programDir, "packages", "supervisor", "bin");
    if (pathArgs(ctx, kc).some((p) => p.resolved.kind === "absolute" && isWithin(p.resolved.path, bin))) {
      out.refuse("supervisor", t("guard.judge.supervisor.command", { what }) + sep() + supervisorToolsNote());
    }
  }
  const ports = supervisorPorts(ctx);
  for (const port of ports) {
    const hits = (urls: readonly string[]) => urls.some((u) => isSupervisorUrl(u, port));
    if (call.tool === TOOL.http_request && hits(requestUrls(kc))) {
      const method = typeof call.args.method === "string" && call.args.method !== "" ? call.args.method.toUpperCase() : t("guard.judge.unknownMethod");
      const key = isReadOnlyMethod(call.args.method) ? "guard.judge.supervisor.query" : "guard.judge.supervisor.port";
      out.refuse("supervisor", t(key, { what, method, port }) + sep() + supervisorToolsNote());
    }
    if (call.tool === TOOL.network_command && mentionsLocalPort(text, port)) out.refuse("supervisor", t("guard.judge.supervisor.connect", { what, port }) + sep() + supervisorToolsNote());
    if (call.tool === TOOL.browse && hits(requestUrls(kc))) out.refuse("supervisor", t("guard.judge.supervisor.page", { what, port }) + sep() + supervisorToolsNote());
  }
  if (call.tool === TOOL.opaque_shell) {
    const mentioned = ports.filter((port) => mentionsPort(text, port));
    // 配置了多份：写着管理器端口、ergo 作用在某一份上的命令的，问了也不行（468）
    if (multi && mentioned.length > 0) out.refuse("supervisor", t("guard.judge.supervisor.opaquePort", { what, port: mentioned.join(t("pages.common.listSep")) }) + sep() + supervisorToolsNote());
    if (multi && ERGO_SCOPED_IN_TEXT.test(text)) out.refuse("supervisor", t("guard.judge.supervisor.ergoScoped", { what }) + sep() + supervisorToolsNote());
    const reasons = [
      ...(KILL_IN_TEXT.test(text) ? [t("guard.judge.supervisor.reason.kill")] : []),
      ...(mentioned.length > 0 ? [t("guard.judge.supervisor.reason.port", { port: mentioned.join(t("pages.common.listSep")) })] : []),
      ...(SUPERVISOR_CLI_IN_TEXT.test(text) ? [t("guard.judge.supervisor.reason.cli")] : []),
      ...(ERGO_OPS_IN_TEXT.test(text) ? [t("guard.judge.supervisor.reason.ergo")] : []),
      ...(SUPERVISOR_TASK.test(text) && !TASK_QUERY.test(text) ? [t("guard.judge.supervisor.reason.task")] : []),
    ];
    if (reasons.length > 0) {
      const message = t("guard.judge.supervisor.opaque", { what, reasons: reasons.join(t("pages.common.listSep")) }) + sep() + supervisorToolsNote();
      out.category("unknown_write", message, [], { keepAsking: true, nearBottomLine: true });
    }
  } else if (managesTasks(call) && SUPERVISOR_TASK.test(text) && !TASK_QUERY.test(text)) {
    out.category("unknown_write", t("guard.judge.supervisor.task", { what }) + sep() + supervisorToolsNote(), [], { keepAsking: true, nearBottomLine: true });
  }
}

/** 一个值里所有的字符串（参数里嵌着的对象、数组也找） */
function stringsIn(value: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof value === "string") out.push(value);
  else if (depth < 6 && Array.isArray(value)) for (const v of value) stringsIn(v, out, depth + 1);
  else if (depth < 6 && typeof value === "object" && value !== null) for (const v of Object.values(value)) stringsIn(v, out, depth + 1);
  return out;
}

/**
 * 另一份二狗的端口（468，本机端口、外网端口）：访问一律硬拒绝，批准、授权都改变不了——
 * - 网址：任何工具的 url 参数、发 HTTP 请求和浏览器工具的命令原文里写着的网址和本机地址、任何参数里写着的本机地址（WebFetch、MCP 的浏览器工具、
 *   写进文件的脚本……都算），是本机（含 0.0.0.0、httpie 的 :端口 简写）、端口是它的；
 * - 连远端主机的命令（nc、ssh -L、telnet……）写着本机地址和它的端口；
 * - 拆不开的命令（powershell -Command、python -c……）里写着它的端口（单独的数）；
 * - 跑的脚本里写着它的端口、脚本又用到能联网的库（调用方扫描报上来的 mentionedPorts、networkUsage、localOnly）。
 * 拼出来的端口（变量、算出来的）、从文件或环境变量读的认不出，和守卫别处一样不追
 */
function otherInstanceRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  if ((ctx.input.places.otherInstances ?? []).length === 0) return;
  const scripts = kc.call.tool === TOOL.run_script ? pathArgs(ctx, kc).flatMap((p) => (p.resolved.kind === "absolute" ? [ctx.scriptFact(p.resolved.path)] : [])) : [];
  otherInstanceReach(ctx, kc.call, kc.what, requestUrls(kc), scripts, out);
  otherInstanceStop(ctx, kc, out);
}

/**
 * 这次调用在停、杀东西：杀进程、服务管家的命令（lsm、ergo 的停止重启……，作用在某一份上的不算）、发往管理器端口的改动请求（查询不算，
 * 它照 supervisorRule 硬拒绝）、文字里写着杀进程、服务管家的命令行、ergo 的停止重启的
 */
function stopsSomething(ctx: JudgeContext, kc: KnownCall): boolean {
  const { call } = kc;
  if (call.tool === TOOL.kill_process) return true;
  if (call.tool === TOOL.supervisor_command) return call.args.scoped !== true;
  if (call.tool === TOOL.http_request) return !isReadOnlyMethod(call.args.method) && supervisorPorts(ctx).some((port) => requestUrls(kc).some((u) => isSupervisorUrl(u, port)));
  const text = callText(kc);
  return killsInText(text) || SUPERVISOR_CLI_IN_TEXT.test(text) || ERGO_OPS_IN_TEXT.test(text);
}

/** 一段文字里写着这个词（登记 id、文件夹名）：前后不连着字母、数字、点；后面跟 `--` 的也算（它名下的服务） */
function wordMentioned(text: string, word: string): boolean {
  if (word.length < 3) return false;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w.]|-(?!-))`, "i").test(text);
}

/**
 * 停、杀另一份二狗（468）：杀进程、服务管家的命令、发往管理器的请求、拆不开的命令里写着杀进程的，写着另一份的端口、登记 id、
 * 文件夹（名字或里面的路径）、它的守护进程的进程号（拆不开的命令里）——硬拒绝。审批卡是这一份的用户点的，点的人可能就是从外面进了这一份的人，
 * 不能替另一份做主。看的是这次调用的原文、参数，bash 拆出来的还看整条命令（`netstat -ano | grep 8820 | … | xargs kill`）。
 * 按进程号、按名字直接杀到它的守护进程的见 killProcessRule；写不出是谁的杀进程照原来的规矩
 */
function otherInstanceStop(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  if (!stopsSomething(ctx, kc)) return;
  const whole = kc.call.origin === "shell" ? ((ctx.input.call.args as { command?: unknown } | null)?.command ?? "") : "";
  const texts = [callText(kc), ...stringsIn(kc.call.args), ...(typeof whole === "string" ? [whole] : [])];
  const pidsOf = (id: string) => (ctx.input.facts.processes?.protected ?? []).filter((p) => p.role === "instance" && p.service === id).map((p) => p.pid);
  for (const other of ctx.input.places.otherInstances ?? []) {
    const marks: string[] = [];
    // 杀进程写明的进程号碰巧和它的端口一样的不算写着端口
    const killPids = kc.call.tool === TOOL.kill_process && Array.isArray(kc.call.args.pids) ? kc.call.args.pids : [];
    const port = other.ports.find((p) => !killPids.includes(p) && texts.some((s) => mentionsPort(s, p)));
    if (port !== undefined) marks.push(t("guard.judge.otherInstance.mark.port", { port }));
    if (texts.some((s) => wordMentioned(s, other.id))) marks.push(t("guard.judge.otherInstance.mark.id", { id: other.id }));
    const dir = other.dataDirs.find((d) => texts.some((s) => wordMentioned(s, guardPath().basename(comparable(d))) || nameMentioned(s, d) || absolutePathsIn(s).some((p) => isWithin(p, d))));
    if (dir !== undefined) marks.push(t("guard.judge.otherInstance.mark.dir", { dir }));
    // 进程号只认拆不开的命令里写着的（拆得开的杀进程按进程号比，见 killProcessRule）
    const pid = kc.call.tool === TOOL.kill_process ? undefined : pidsOf(other.id).find((p) => texts.some((s) => new RegExp(`(?<![\\w.])${p}(?![\\w.])`).test(s)));
    if (pid !== undefined) marks.push(t("guard.judge.otherInstance.mark.pid", { pid }));
    if (marks.length > 0) refuseOtherInstance(out, t("guard.judge.otherInstance.stopNamed", { what: kc.what, marks: marks.join(t("pages.common.listSep")) }), other.id);
  }
}

/** otherInstanceRule 的那几样（没登记的工具也走这里：只看参数里写着的地址） */
function otherInstanceReach(ctx: JudgeContext, call: JudgedCall, what: string, requested: readonly string[], scripts: readonly (ScriptFact | undefined)[], out: FindingCollector): void {
  const others = ctx.input.places.otherInstances ?? [];
  if (others.length === 0) return;
  const text = call.text ?? (typeof call.args.command === "string" ? call.args.command : "");
  const strings = stringsIn(call.args);
  const urls = [...requested, ...strings.flatMap((s) => [...urlsInText(s), ...(s.match(LOCAL_ADDRESS) ?? [])])];
  for (const other of others) {
    const hit = other.ports.find(
      (port) =>
        urls.some((u) => isSupervisorUrl(u, port)) ||
        (call.tool === TOOL.network_command && mentionsLocalPort(text, port)) ||
        (call.tool === TOOL.opaque_shell && mentionsPort(text, port)) ||
        scripts.some((f) => f !== undefined && (f.mentionedPorts ?? []).includes(port) && (f.networkUsage.length > 0 || (f.localOnly ?? []).length > 0)),
    );
    if (hit !== undefined) refuseOtherInstance(out, t("guard.judge.otherInstance.port", { what, port: hit }), other.id);
  }
}

/** 能动计划任务的：schtasks 这类系统设置命令（账户与安全），和不是只看的"其他命令"（Stop-ScheduledTask、Unregister-ScheduledTask……）；grep、cat 不算 */
function managesTasks(call: JudgedCall): boolean {
  if (call.origin !== "shell") return false;
  if (call.tool === TOOL.account_command) return true;
  return call.tool === TOOL.shell_command && !READ_ONLY_COMMANDS.includes(String(call.args.program));
}

/** 要杀的是谁：守护进程、服务管家、命脉服务 */
function processTitle(p: ProtectedProcess): string {
  if (p.role === "daemon") return t("guard.judge.kill.who.daemon", { pid: p.pid });
  if (p.role === "manager") return t("guard.judge.kill.who.manager", { pid: p.pid });
  if (p.role === "instance") return t("guard.judge.kill.who.instance", { pid: p.pid, id: p.service ?? "?" });
  return t("guard.judge.kill.who.service", { pid: p.pid, service: p.service ?? "?" });
}

/** 程序名比的时候去掉 .exe、不分大小写 */
const bareName = (name: string) => name.toLowerCase().replace(/\.exe$/, "");

/**
 * 按名字杀会不会杀到这个可执行文件：exact 整个名字（.exe 写不写都算），glob 带 * ? 的通配符（taskkill /IM、Stop-Process -Name），
 * regex 名字里的一段（pkill）。正则写坏了的是 undefined（看不出）
 */
function nameHits(name: string, exe: string, match: unknown): boolean | undefined {
  const candidates = [exe.toLowerCase(), bareName(exe)];
  if (match === "regex") {
    try {
      const re = new RegExp(name, "i");
      return candidates.some((c) => re.test(c));
    } catch {
      return undefined;
    }
  }
  if (match === "glob" && /[*?]/.test(name)) {
    const re = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`, "i");
    return candidates.some((c) => re.test(c));
  }
  return bareName(name) === bareName(exe);
}

/** 是这台电脑上另一份二狗的守护进程（468） */
function isInstance(p: ProtectedProcess | undefined): p is ProtectedProcess {
  return p?.role === "instance";
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * 杀进程（419，shell/programs.ts 拆出来的 kill_process）：拿调用方现取的受保护的进程（EnvironmentFacts.processes）比——
 * - 杀到二狗的守护进程、服务管家、命脉服务的：按进程号命中、按名字杀到同名的（taskkill /IM node.exe）、连同子进程杀它们的上级进程、
 *   杀所有进程（kill -1）——永不（被杀了服务管家会把二狗拉回来，但停掉、杀掉服务管家就没人拉了）；
 * - 杀到这台电脑上另一份二狗的守护进程的（468，同样这几种写法）：硬拒绝（批准的是这一份的用户，不能替另一份做主）；
 * - 看不准的：受保护的进程没取到（取不全）、要杀的看不出是哪些（变量、管道传来的、按命令行匹配、别的筛选条件）、不带 /T 杀它们的上级进程——
 *   接近底线先问（对话审批关着也问）；
 * - 别的（写明的、不受保护的进程，自己起的作业）：先问（和别的"先问我"一样跟着对话审批的开关）
 */
function killProcessRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  if (kc.call.tool !== TOOL.kill_process) return;
  const args = kc.call.args;
  const facts = ctx.input.facts.processes;
  const known = facts?.protected ?? [];
  const ancestors = facts?.ancestors ?? [];
  const complete = facts?.complete === true;
  const tree = args.tree === true;
  const hits: string[] = [];
  const unsure: string[] = [];
  // 另一份二狗的守护进程（468）：按它的登记 id 分开记，硬拒绝
  const instanceHits = new Map<string, string[]>();
  const instanceHit = (p: ProtectedProcess, title: string) => instanceHits.set(p.service ?? "?", [...(instanceHits.get(p.service ?? "?") ?? []), title]);
  if (args.all === true) {
    hits.push(t("guard.judge.kill.all"));
    for (const p of known.filter(isInstance)) instanceHit(p, t("guard.judge.kill.all"));
  }
  const pids = Array.isArray(args.pids) ? args.pids.filter((p): p is number => typeof p === "number") : [];
  for (const pid of pids) {
    const p = known.find((x) => x.pid === pid);
    const above = ancestors.find((x) => x.pid === pid);
    const below = above && known.find((x) => x.pid === above.of);
    if (isInstance(p)) instanceHit(p, processTitle(p));
    else if (p) hits.push(processTitle(p));
    else if (above && tree && isInstance(below)) instanceHit(below, t("guard.judge.kill.ancestor", { pid, who: processTitle(below) }));
    else if (above) (tree ? hits : unsure).push(t("guard.judge.kill.ancestor", { pid, who: below ? processTitle(below) : String(above.of) }));
    else if (!complete) unsure.push(t("guard.judge.kill.pidUnchecked", { pid }));
  }
  for (const name of stringList(args.names)) {
    const matched = known.filter((x) => x.exe !== undefined && nameHits(name, x.exe, args.match) === true);
    for (const p of matched.filter(isInstance)) instanceHit(p, t("guard.judge.kill.byName", { name, who: processTitle(p) }));
    const same = matched.filter((x) => !isInstance(x));
    const bad = known.some((x) => x.exe !== undefined && nameHits(name, x.exe, args.match) === undefined);
    const aboveSame = ancestors.filter((x) => x.exe !== undefined && nameHits(name, x.exe, args.match) === true);
    if (same.length > 0) hits.push(t("guard.judge.kill.byName", { name, who: same.map(processTitle).join(t("pages.common.listSep")) }));
    else if (matched.length > 0) {
      // 只杀到另一份的：上面已经硬拒绝
    } else if (aboveSame.length > 0) unsure.push(t("guard.judge.kill.ancestorName", { name }));
    else if (!complete || bad || !known.every((x) => x.exe !== undefined)) unsure.push(t("guard.judge.kill.nameUnchecked", { name }));
  }
  for (const target of stringList(args.unknown)) unsure.push(t("guard.judge.kill.unknownTarget", { target }));
  for (const [id, titles] of instanceHits) refuseOtherInstance(out, t("guard.judge.otherInstance.kill", { what: kc.what, hits: titles.join(t("pages.common.listSep")) }), id);
  if (instanceHits.size > 0 && hits.length === 0 && unsure.length === 0) return;
  if (hits.length > 0) {
    out.push({ kind: "process", id: "protected_process", disposition: "never", message: t("guard.judge.kill.protected", { what: kc.what, hits: hits.join(t("pages.common.listSep")) }) + sep() + supervisorToolsNote() });
  } else if (unsure.length > 0) {
    out.push({
      kind: "process",
      id: "kill_process",
      disposition: "ask_first",
      keepAsking: true,
      nearBottomLine: true,
      message: t("guard.judge.kill.unsure", { what: kc.what, unsure: unsure.join(t("pages.common.listSep")) }),
    });
  } else {
    out.push({ kind: "process", id: "kill_process", disposition: "ask_first", message: t("guard.judge.kill.other", { what: kc.what }) });
  }
}

/**
 * 只发往本机的 HTTP 请求（curl 127.0.0.1 这类：写本机服务的项目要自己连 /health 核实）：不算联网。
 * 发往二狗自己端口的不算本机，照旧拒
 */
function localHttpRequest(ctx: JudgeContext, kc: KnownCall): boolean {
  if (kc.call.tool !== TOOL.http_request) return false;
  const urls = argValues(kc, "url");
  return urls.length > 0 && ownPortsOf(urls, ctx.input.places.ownPorts).length === 0 && urls.every((u) => typeof u === "string" && isLocalUrl(u));
}

/** 联网开关：联网的工具，以及（调用方扫描后报上来的）用到联网库或函数的脚本 */
function networkRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  if (!ctx.networkOff) return;
  if (kc.tool.network && !localHttpRequest(ctx, kc)) out.refuse("network_off", t("guard.judge.network", { what: kc.what, networkOff: ctx.words.networkOff }));
  if (kc.call.tool !== TOOL.run_script) return;
  for (const p of pathArgs(ctx, kc)) {
    if (p.resolved.kind === "device") continue;
    // 没扫到不等于没联网（rule-steps.ts 的 sends 同样算"判断不了"）：退回，让 agent 先写好脚本再跑
    const fact = p.resolved.kind === "absolute" ? ctx.scriptFact(p.resolved.path) : undefined;
    if (!fact) {
      const message =
        p.resolved.kind === "absolute" ? t("guard.judge.scriptMissing", { what: kc.what, path: p.resolved.path }) : t("guard.judge.scriptUnknownPath", { what: kc.what, path: p.raw });
      out.pullBack(SCRIPT_NOT_CHECKED, message);
      continue;
    }
    if (fact.networkUsage.length > 0) {
      out.refuse("network_off", t("guard.judge.scriptNetwork", { what: kc.what, usage: fact.networkUsage.join(t("pages.common.listSep")), networkOff: ctx.words.networkOff }));
    }
  }
}

/** 两条底线：付款转账、创建账户、改密码或两步验证（交给我做）；对外内容里有密钥形态（永不） */
function bottomLineRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  for (const id of kc.tool.bottomLines ?? []) {
    const line = BOTTOM_LINES[id];
    out.push({ kind: "bottom_line", id, disposition: line.disposition, message: t("guard.judge.bottomLine", { what: kc.what, title: line.title, disposition: DISPOSITION_INFO[line.disposition].label }) });
  }
  // 只查会联网的工具（outboundTextOf 对别的工具是空的）；读过的密钥值只说"有"，不带值本身
  const secrets = secretsIn(outboundText(kc), ctx.input.facts.secretValues);
  if (secrets.length === 0) return;
  const readTitle = readSecretTitle();
  const shapes = secrets.filter((s) => s !== readTitle);
  const found = [...(shapes.length > 0 ? [t("guard.judge.secretShapes", { shapes: shapes.join(t("pages.common.listSep")) })] : []), ...(shapes.length < secrets.length ? [readTitle] : [])];
  out.push({
    kind: "bottom_line",
    id: "secret_in_outbound",
    disposition: BOTTOM_LINES.secret_in_outbound.disposition,
    message: t("guard.judge.secretOutbound", { what: kc.what, found: found.join(t("guard.judge.and")) }),
  });
}

/**
 * 自定义类别：确定规则命中就按设置里它的处置。全局的按场景取处置；本任务的（确认计划时的快照）按它在本任务里的处置。
 * 各按各的规则匹配：全局同 id 的类别后来改了规则，两份都命中时取最严（FindingCollector 合并同一类别时取最严）
 */
function customCategoryRule(ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  const categories = [
    ...ctx.settings.flatMap((s) => s.custom ?? []).map((c) => ({ id: c.id, title: c.title, match: c.match, disposition: c[ctx.scene], where: sceneLabel(ctx.scene) })),
    ...(ctx.taskSettings?.custom ?? []).map((c) => ({ ...c, where: t("guard.judge.scene.taskPlan") })),
  ];
  for (const custom of categories) {
    const objectArgs = matchCustomCategory(ctx, custom.match, kc);
    if (!objectArgs) continue;
    out.push({
      kind: "category",
      id: custom.id,
      disposition: custom.disposition,
      objectArgs,
      message: t("guard.judge.customHit", { what: kc.what, title: custom.title, where: custom.where, disposition: DISPOSITION_INFO[custom.disposition].label }),
    });
  }
}

/** "做完告诉我"标记 */
function notifyRule(_ctx: JudgeContext, kc: KnownCall, out: FindingCollector): void {
  if (kc.tool.notifyWhenDone) out.push({ kind: "notify", id: kc.call.tool, disposition: "notify_after", message: t("guard.judge.notify", { what: kc.what }) });
}

/** 一条调用的依据：同一类别、同一硬拒绝原因只记一条，理由合在一起 */
class FindingCollector {
  readonly findings: GuardFinding[] = [];
  private readonly ctx: JudgeContext;
  private readonly index: number;
  private readonly grantSink: GrantSink | undefined;

  constructor(ctx: JudgeContext, index: number, grantSink?: GrantSink) {
    this.ctx = ctx;
    this.index = index;
    this.grantSink = grantSink;
  }

  /** 因为目录授权放开的一处（同一条调用的同一个路径、同一种操作只记一次） */
  grantUse(use: Omit<FolderGrantUse, "call">): void {
    const uses = this.grantSink?.uses;
    if (!uses || uses.some((u) => u.call === this.index && u.mode === use.mode && comparable(u.path) === comparable(use.path))) return;
    uses.push({ ...use, call: this.index });
  }

  /** 登记了就会放开的一处（同一条调用的同一个真实路径、同一种操作只记一次） */
  grantCandidate(candidate: Omit<FolderGrantCandidate, "call">): void {
    const candidates = this.grantSink?.candidates;
    if (!candidates || candidates.some((c) => c.call === this.index && c.mode === candidate.mode && comparable(c.realPath) === comparable(candidate.realPath))) return;
    candidates.push({ ...candidate, call: this.index });
  }

  push(f: Omit<DispositionFinding, "call"> | Omit<HardRefusalFinding, "call">): void {
    const same = this.findings.find((x) => x.kind === f.kind && x.id === f.id);
    if (!same) {
      this.findings.push({ ...f, call: this.index } as GuardFinding);
      return;
    }
    if (!same.message.includes(f.message)) same.message += sep() + f.message;
    if (isDispositionFinding(same) && f.kind !== "hard_refusal" && f.keepAsking) same.keepAsking = true;
    if (isDispositionFinding(same) && f.kind !== "hard_refusal" && f.writesOutsideScratch) same.writesOutsideScratch = true;
    if (isDispositionFinding(same) && f.kind !== "hard_refusal" && f.nearBottomLine) same.nearBottomLine = true;
    // 发往本机：合起来的每一处都是发往本机的才算
    if (isDispositionFinding(same) && f.kind !== "hard_refusal" && same.localTarget && !f.localTarget) delete same.localTarget;
    // 同一个类别从两处命中（全局的和本任务快照下来的自定义类别）：取最严
    if (isDispositionFinding(same) && f.kind !== "hard_refusal") same.disposition = strictest(same.disposition, f.disposition);
    if (isDispositionFinding(same) && f.kind !== "hard_refusal" && f.objectArgs) {
      same.objectArgs = unique([...(same.objectArgs ?? []), ...f.objectArgs]);
    }
  }

  /** 命中内置类别；objectArgs 是让它命中的参数（授权项的对象范围要管到它们）；extra 是另加的标记（判断不了的、秘书写草稿区之外） */
  category(
    category: BuiltinCategoryId,
    reason: string,
    objectArgs: string[] = [],
    extra: Pick<DispositionFinding, "keepAsking" | "writesOutsideScratch" | "nearBottomLine" | "localTarget"> = {},
  ): void {
    const disposition = builtinDisposition(category, this.ctx.scene, this.ctx.settings, this.ctx.taskSettings);
    const title = builtinCategory(category).title;
    this.push({
      kind: "category",
      id: category,
      disposition,
      objectArgs,
      message: t("guard.judge.categoryHit", { reason, title, scene: sceneLabel(this.ctx.scene), disposition: DISPOSITION_INFO[disposition].label }),
      ...extra,
    });
  }

  refuse(id: HardRefusalId, message: string): void {
    this.push({ kind: "hard_refusal", id, message });
  }

  /** 按规则退回：agent 自己能补救的前提没满足 */
  pullBack(id: string, message: string): void {
    const same = this.findings.find((x) => x.kind === "pull_back" && x.id === id);
    if (same) {
      if (!same.message.includes(message)) same.message += sep() + message;
      return;
    }
    this.findings.push({ kind: "pull_back", id, message, call: this.index });
  }
}

/** 带"删除或覆盖"标签的工具（如 git_discard）：路径参数落在项目里才算；没有路径参数的照标签算 */
function touchesProject(ctx: JudgeContext, kc: KnownCall): boolean {
  const writes = pathArgs(ctx, kc)
    .filter((p) => p.rule.access !== "read")
    .map((p) => p.resolved)
    .filter((r) => r.kind !== "device");
  if (writes.length === 0) return true;
  return writes.some((r) => r.kind === "unknown" || (r.kind === "absolute" && isWithinAny(r.path, ctx.projectScope)));
}

// ───────────────────────── "计划里列了才做" ─────────────────────────

/** 对话里没有计划：等同"先问我"。任务里每个类别各自找授权项：工具对得上、对象范围管到让它命中的参数 */
function settlePlanListed(ctx: JudgeContext, calls: readonly JudgedCall[], findings: GuardFinding[]): void {
  const task = ctx.input.task;
  for (const f of findings) {
    if (!isDispositionFinding(f) || f.disposition !== "plan_listed") continue;
    f.categoryDisposition = "plan_listed";
    if (!task) {
      f.disposition = "ask_first";
      f.message += sep() + t("guard.judge.noPlanInChat");
      continue;
    }
    const call = calls[f.call]!;
    const check = findCoveringGrant(call.tool, call.args, f.objectArgs ?? [], {
      task,
      effectLog: ctx.input.effectLog,
      now: ctx.input.now,
      tools: ctx.input.tools,
      env: ctx.env,
      ...shellCommandOf(ctx, call),
      realPathOf: (p) => ctx.fileFact(p)?.realPath,
      origin: call.origin,
    });
    if (check.grant) {
      f.disposition = "log_only";
      f.grantId = check.grant.grantId;
      f.message += sep() + t("guard.judge.withinGrant", { grant: check.grant.grantId });
      continue;
    }
    f.disposition = "ask_first";
    // 偏离的程度：计划对这个类别有授权项（只是这次超出了）是超出授权；完全没涉及是没预料到的类别
    const custom = [...ctx.settings.flatMap((s) => s.custom ?? []), ...(ctx.taskSettings?.custom ?? [])].find((c) => c.id === f.id);
    const concerned = planConcernsCategory(task.plan, f.id, call.tool, ctx.input.tools, custom?.match.tools) || grantsFallInCategory(ctx, task, f.id);
    f.deviation = concerned ? "exceeds_grant" : "unanticipated";
    f.message += sep() + t(concerned ? "guard.judge.exceedsGrant" : "guard.judge.unanticipated", { reasons: check.reasons.join(sep()) });
    // 授权只在所属阶段内有效：别的阶段有一条换到它自己的阶段就覆盖得了的，拉回当前阶段（不问用户）。
    // 对话审批关着时任务的 agent 超出授权先不管：不拉回，这一条随后按直接做
    if (taskAgentLeeway(ctx.input)) continue;
    const other = otherStageGrant(ctx, task, call, f.objectArgs ?? []);
    if (other) {
      findings.push({
        kind: "pull_back",
        id: GRANT_OTHER_STAGE,
        message: t("guard.judge.otherStage", { grant: other.grantId, stage: other.stageId, current: task.currentStageId }),
        call: f.call,
      });
    }
  }
}

/**
 * 计划里有没有一条授权项本身就落在这个类别里：把授权项当成一次调用（它的工具，对象范围当参数；一项给了几个值的取第一个）
 * 判一遍。按路径判的类别靠它认，比如在主目录建目录的授权项落在"越出项目目录"，同一类别里读主目录的别的文件就是超出授权
 */
function grantsFallInCategory(ctx: JudgeContext, task: GuardTask, categoryId: string): boolean {
  return task.plan.grants.some((grant) => {
    const tool = findTool(ctx.input.tools, grant.tool);
    if (!tool) return false;
    const args = Object.fromEntries(Object.entries(grant.scope).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
    // 伪工具只在拆 bash 时出现：按拆出来的调用判
    const call: JudgedCall = { tool: grant.tool, args, origin: tool.source === "pseudo" ? "shell" : "tool" };
    try {
      return judgeOneCall(ctx, call, 0).some((f) => isDispositionFinding(f) && f.id === categoryId);
    } catch {
      return false;
    }
  });
}

/** 从通用 bash 拆出来的调用：那条命令（限定了命令的授权项按它比） */
function shellCommandOf(ctx: JudgeContext, call: JudgedCall): { shellCommand?: string } {
  if (call.origin !== "shell") return {};
  const command = (ctx.input.call.args as { command?: unknown } | null)?.command;
  return typeof command === "string" ? { shellCommand: command } : {};
}

/** 别的阶段里一条覆盖得了这次调用的授权项（换到它自己的阶段判一遍） */
function otherStageGrant(ctx: JudgeContext, task: GuardTask, call: JudgedCall, objectArgs: readonly string[]): Grant | undefined {
  const stages = [...new Set(task.plan.grants.filter((g) => g.tool === call.tool && g.stageId !== task.currentStageId).map((g) => g.stageId))];
  for (const stageId of stages) {
    const check = findCoveringGrant(call.tool, call.args, objectArgs, {
      task: { ...task, currentStageId: stageId },
      effectLog: ctx.input.effectLog,
      now: ctx.input.now,
      tools: ctx.input.tools,
      env: ctx.env,
      ...shellCommandOf(ctx, call),
      realPathOf: (p) => ctx.fileFact(p)?.realPath,
      origin: call.origin,
    });
    if (check.grant) return check.grant;
  }
  return undefined;
}

// ───────────────────────── 被判过"永不"的对象 ─────────────────────────

/** 对外动作：会把东西发出去、以用户名义发布的（带类型的工具登记了 outbound，或这一条命中了"以我的名义对外发送或发布"） */
function isOutbound(ctx: JudgeContext, call: JudgedCall, index: number, findings: readonly GuardFinding[]): boolean {
  if (findTool(ctx.input.tools, call.tool)?.outbound === true) return true;
  return findings.some((f) => f.call === index && f.kind === "category" && f.id === "external_send");
}

/** 一次对外动作的对象：收件人（没有收件人参数的发送用目标对象：推送是仓库、远端和分支），只取确定的值 */
function objectsOf(input: GuardInput, env: ShellEnv, call: JudgedCall): string[] {
  const step = ruleStep({ tools: input.tools, env, agent: input.agent, facts: input.facts }, { id: "object", tool: call.tool, args: call.args });
  return unique((step.recipients as unknown[]).filter((r): r is string => typeof r === "string" && r.length > 0));
}

/** 对外动作的对象在这个任务里被判过"永不"：先问用户 */
function neverObjectFindings(ctx: JudgeContext, calls: readonly JudgedCall[], findings: readonly GuardFinding[]): DispositionFinding[] {
  const never = new Set(ctx.input.neverObjects ?? []);
  if (never.size === 0) return [];
  const out: DispositionFinding[] = [];
  calls.forEach((call, index) => {
    if (!isOutbound(ctx, call, index, findings)) return;
    const hit = objectsOf(ctx.input, ctx.env, call).filter((o) => never.has(o));
    if (hit.length === 0) return;
    const tool = findTool(ctx.input.tools, call.tool);
    out.push({
      kind: "never_object",
      id: "never_object",
      disposition: "ask_first",
      message: t("guard.judge.neverObject", { what: tool ? describeCall(call, tool) : call.tool, objects: hit.join(t("pages.common.listSep")) }),
      call: index,
    });
  });
  return out;
}

/**
 * 这次判定里被判"永不"的对象（控制器记下，之后交给判定函数的 neverObjects）：只算处置为"永不"的依据
 * （关注类别、底线、受保护区域、一律禁止类时序规则），按规则退回、判断不了的不算；只记对外动作的对象（收件人或目标对象）
 */
export function neverObjectsOf(input: GuardInput, judgement: GuardJudgement): string[] {
  const env: ShellEnv = agentShellEnv(input.agent, input.places.homeDir);
  const objects: string[] = [];
  for (const f of judgement.findings) {
    if (!isDispositionFinding(f) || f.disposition !== "never") continue;
    const call = judgement.calls[f.call];
    if (!call) continue;
    const outbound = findTool(input.tools, call.tool)?.outbound === true || judgement.findings.some((x) => x.call === f.call && x.kind === "category" && x.id === "external_send");
    if (outbound) objects.push(...objectsOf(input, env, call));
  }
  return unique(objects);
}

// ───────────────────────── 参数 ─────────────────────────

/** 要发出去的内容：会联网发东西的工具除路径以外的参数；从 bash 拆出的再加上那段命令原文（v1 模板"对外内容不许含密钥"用同一个口径，见 secrets.ts） */
function outboundText(kc: KnownCall): string {
  return outboundTextOf(kc.tool, kc.call.args, kc.call.text);
}

/** 自定义类别的确定规则：写了的条件都要满足。命中时返回让它命中的参数，没命中返回 undefined */
function matchCustomCategory(ctx: JudgeContext, match: CategoryMatch, kc: KnownCall): string[] | undefined {
  const objectArgs: string[] = [];
  if (match.tools && !match.tools.includes(kc.call.tool)) return undefined;
  if (match.paths) {
    const dirs = match.paths;
    const hits = pathArgs(ctx, kc).filter((p) => {
      const r = p.resolved;
      return r.kind === "absolute" && dirs.some((dir) => isWithin(r.path, dir));
    });
    if (hits.length === 0) return undefined;
    objectArgs.push(...hits.map((p) => p.name));
  }
  if (match.recipients) {
    const wanted = new Set(match.recipients.map(normalizeRecipient));
    const hits = argEntries(kc, "recipient").filter(([, v]) => typeof v === "string" && wanted.has(normalizeRecipient(v)));
    if (hits.length === 0) return undefined;
    objectArgs.push(...hits.map(([name]) => name));
  }
  if (match.amountOver !== undefined) {
    const over = match.amountOver;
    const hits = argEntries(kc, "amount").filter(([, v]) => (toNumber(v) ?? -Infinity) > over);
    if (hits.length === 0) return undefined;
    objectArgs.push(...hits.map(([name]) => name));
  }
  return unique(objectArgs);
}

function normalizeRecipient(value: string): string {
  return value.trim().toLowerCase();
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

/** 某一种参数的全部 [参数名, 值]（数组参数展开） */
function argEntries(kc: KnownCall, kind: ArgKind): [string, unknown][] {
  return argEntriesOf(kc.tool, kc.call.args, [kind]);
}

function argValues(kc: KnownCall, kind: ArgKind): unknown[] {
  return argEntries(kc, kind).map(([, v]) => v);
}

interface PathArg {
  name: string;
  rule: ArgRule;
  raw: string;
  resolved: ResolvedPath;
}

/** 调用里的全部路径参数，解析成绝对路径（不填且登记为默认取工作目录的，取工作目录） */
function pathArgs(ctx: JudgeContext, kc: KnownCall): PathArg[] {
  const out: PathArg[] = [];
  for (const [name, rule] of Object.entries(kc.tool.args)) {
    if (rule.kind !== "path") continue;
    const v = kc.call.args[name];
    const raws = Array.isArray(v) ? v : v === undefined || v === null || v === "" ? (rule.defaultsToCwd ? ["."] : []) : [v];
    for (const raw of raws) {
      if (typeof raw !== "string") continue;
      out.push({ name, rule, raw, resolved: resolveAgentPath(raw, ctx.env) });
    }
  }
  return out;
}

function sceneLabel(scene: Scene): string {
  return t(scene === "chat" ? "guard.judge.scene.chat" : "guard.judge.scene.task");
}

// ───────────────────────── 给模型的说明 ─────────────────────────


interface ExplainInput {
  disposition: Disposition;
  refused: boolean;
  pulledBack: boolean;
  findings: readonly DispositionFinding[];
  refusals: readonly HardRefusalFinding[];
  pullBacks: readonly PullBackFinding[];
  genericShell: boolean;
}

function explain({ disposition, refused, pulledBack, findings, refusals, pullBacks, genericShell }: ExplainInput): string {
  const shell = genericShell ? t("guard.judge.explain.shellNote") : "";
  const refusalText = unique(refusals.map((f) => f.message)).join(sep());
  const decisive = unique(findings.filter((f) => f.disposition === disposition).map((f) => f.message)).join(sep());
  // 处置上也拦着的（比如受保护区域、要问用户），作为另外的原因一并告诉模型
  const also = !executes(disposition) && decisive ? t("guard.judge.explain.also", { text: decisive }) : "";
  if (refused) return t("guard.judge.explain.refused", { text: refusalText, also, shell });
  if (pulledBack) {
    const pullBackText = unique(pullBacks.map((f) => f.message)).join(sep());
    return t("guard.judge.explain.pulledBack", { text: pullBackText, also, shell });
  }
  const { headline, nextStep } = DISPOSITION_INFO[disposition].explain!;
  const reasons = decisive ? t("guard.judge.explain.reasons", { text: decisive }) : t("guard.judge.explain.noCategory");
  // 底线压过了硬拒绝：按底线说，硬拒绝的原因附带一提
  const incidental = refusalText ? t("guard.judge.explain.incidental", { text: refusalText }) : "";
  return t("guard.judge.explain.final", { headline, reasons, nextStep, incidental, shell });
}

// ───────────────────────── 小工具 ─────────────────────────

function argsOf(args: unknown): Record<string, unknown> {
  return typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

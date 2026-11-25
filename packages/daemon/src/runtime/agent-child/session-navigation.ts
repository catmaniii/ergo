// 会话树上挪（会话回退；切换分支），子进程这一侧。做法同 pi 的 navigateTree 不写摘要的那一种（只挪叶子），落到二狗的会话文件上
// 有几处不一样，所以不直接调 navigateTree，用 SessionManager 的零件拼（branch、appendCustomMessageEntry、appendCustomEntry，
// 最后 refreshContext 换掉内存里的上下文——navigateTree 自己也是这几步）：
// - 回到"某条输入之前"：叶子要落在这条输入的第一条条目的父条目上。一条输入在会话文件里是 [上下文块…][输入标记][用户消息]
//   （session.ts 的 prompt），navigateTree 按目标的种类决定叶子（用户消息、自定义消息取父条目，别的取它自己），前面那条是自定义消息
//   （换模型新开会话开头的交接摘要、上一轮没回复就被中止时跟着的上下文消息）、这条输入又没有上下文块时，没有哪个目标能让它落对；
// - 撤回不写分支摘要（477）：被放弃的那段在外面真做过事时，守护进程交来拼好的一段话（summary.written），在新叶子下面追加一条
//   ROLLBACK_NOTE_TYPE 的自定义消息——模型看到的就是这段话本身（用户角色），不像分支摘要条目那样被 pi 包上"下面是回来之前那条分支的摘要"，
//   跟"那段不算数、不用接着做"打架；什么都没做的不追加，新分支的上下文和回退点之前一模一样；
// - pi 只挪叶子的导航只在内存里挪，进程一退、重开文件时叶子回到文件的最后一条（session-manager.js 的 _buildIndex）：挪完一律
//   追加一条记号（SESSION_BRANCH_ENTRY）落盘，叶子就停在新分支上；
// - 回到根节点（叶子是 null）pi 带 label 会出错：二狗的会话开头总有模型、思考档位这些条目，回不到根之前，
//   真遇上了报"回不到会话开头之前"。
// 调用前守护进程已经停稳回合（手头这一轮以 turn_end 结束）；这里再看一眼，还在跑（或者在压缩）就先中止、等它停下。
// 回到压缩之前：那一支上没有这条压缩摘要，下一轮可能马上又自动压缩（pi 照常处理，不在这里管）。
import type { AgentSession, SessionEntry } from "@earendil-works/pi-coding-agent";
import { t } from "@ergo/protocol";
import { CONTEXT_BLOCK_TYPE, type HostCommand, ROLLBACK_NOTE_TYPE, SESSION_BRANCH_ENTRY, SESSION_INPUT_TAG, type SessionNavigatedReport } from "../host-protocol.ts";

type NavigateCommand = Extract<HostCommand, { type: "navigate_session" }>;

/** 挪不了的原因（报回守护进程，会话没动） */
class NavigationError extends Error {}

/**
 * 在会话树上挪：回到某条输入之前（或者某一条），守护进程交来撤回后要放进新分支上下文的那段话的，追加在新叶子下面（details 记着里面列了
 * 哪几次工具调用：彻底删除改写其中一次时整段换掉），再追加记号让叶子落盘，换掉内存里的上下文。结果（挪成了、没挪成）作为 session_navigated 交回
 */
export async function navigateSession(session: AgentSession, command: NavigateCommand): Promise<SessionNavigatedReport> {
  try {
    if (!session.isIdle) {
      await session.abort();
      await session.waitForIdle();
    }
    const sm = session.sessionManager;
    const from = sm.getLeafId();
    if (from === null) throw new NavigationError(t("runtime.navigate.empty"));
    const at = targetLeaf(sm.getBranch(), command.target, (id) => sm.getEntry(id));
    if (at === from) throw new NavigationError(t("runtime.navigate.alreadyHere"));
    sm.branch(at);
    const written = command.summary?.written.trim();
    if (written) sm.appendCustomMessageEntry(ROLLBACK_NOTE_TYPE, written, false, { callIds: command.summary?.callIds ?? [] });
    sm.appendCustomEntry(SESSION_BRANCH_ENTRY, command.marker);
    session.refreshContext();
    return { type: "session_navigated", requestId: command.requestId, ok: true, from, at };
  } catch (err) {
    const error = err instanceof NavigationError ? err.message : t("runtime.navigate.failed", { message: err instanceof Error ? err.message : String(err) });
    return { type: "session_navigated", requestId: command.requestId, ok: false, error };
  }
}

/**
 * 新叶子：回到某条输入之前——在当前这一支上找到这条输入的标记，往前跳过紧挨着它的上下文块（同一条输入注入的），落在第一条的父条目上；
 * 或者会话文件里给定的那一条；还有某次工具调用（beforeCall：它所在的那条 assistant 消息的父条目，即回退点那条
 * 条目的 parentId；afterCall：那条 assistant 消息后面紧跟着的最后一条工具结果，同一条回复里的几次调用都留着）
 */
function targetLeaf(branch: readonly SessionEntry[], target: NavigateCommand["target"], entry: (id: string) => SessionEntry | undefined): string {
  if ("entry" in target) {
    if (!entry(target.entry)) throw new NavigationError(t("runtime.navigate.noEntry", { entry: target.entry }));
    return target.entry;
  }
  if ("beforeCall" in target || "afterCall" in target) {
    const callId = "beforeCall" in target ? target.beforeCall : target.afterCall;
    const at = branch.findLastIndex((e) => e.type === "message" && e.message.role === "assistant" && e.message.content.some((c) => c.type === "toolCall" && c.id === callId));
    if (at < 0) throw new NavigationError(t("runtime.navigate.noCall"));
    if ("beforeCall" in target) {
      const parent = branch[at]!.parentId;
      if (parent === null) throw new NavigationError(t("runtime.navigate.beforeStart"));
      return parent;
    }
    let last = at;
    while (last + 1 < branch.length) {
      const next = branch[last + 1]!;
      if (next.type !== "message" || next.message.role !== "toolResult") break;
      last++;
    }
    return branch[last]!.id;
  }
  const tag = branch.findLastIndex((e) => e.type === "custom" && e.customType === SESSION_INPUT_TAG && (e.data as { inputId?: unknown } | undefined)?.inputId === target.beforeInput);
  if (tag < 0) throw new NavigationError(t("runtime.navigate.noMessage"));
  let first = tag;
  while (first > 0) {
    const prev = branch[first - 1]!;
    if (prev.type !== "custom_message" || prev.customType !== CONTEXT_BLOCK_TYPE) break;
    first--;
  }
  const parent = branch[first]!.parentId;
  if (parent === null) throw new NavigationError(t("runtime.navigate.beforeStart"));
  return parent;
}

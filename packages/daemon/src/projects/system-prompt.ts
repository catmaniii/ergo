// 项目负责人的系统提示：固定的一段，加上这个项目的事实（名字、目标、项目档案和工作目录在哪、现在的状态和工具包）。
// 项目的这些事实变了（立项书确认：类型、工作目录、工具包）时会话按新的装配重新拉起，提示随之更新。
// 文字在 md 文件里（本包的 prompts/project-maintainer.md，用户改的在数据目录配置区的 prompts/），这里只填值。
// 立项问答（grill-with-docs 式：一次问一两个，把结论写进项目档案，最后交出立项书）——立项书确认之前那一段。
// 负责人要做的事都以工单送达（起草计划、执行）；计划怎么写、执行怎么推进和任务自己的负责人插同一份片段
// （plan-writing.md、execution.md：计划变更、阈值也一样）；会话分段，每段开头的固定上下文
// （work-orders/fixed-context.ts，里面的项目规范是 project-standard.md）由项目负责人模块拼在这段后面。
// 定时作业的每次运行是一张工单。项目内部任务（立项书确认之后那一段）。
// agentId（项目负责人 id）给了，就带上用户在项目会话的 ⚙ 里给它单独写的提示词（设置跟着项目走，重置之后照旧用）。
// 项目改过名的（482），后面另附一段说明以前叫什么（renamedNote）：会话里以前的消息、档案、工作目录里还是旧名字，是同一个项目。
import { PROJECT_KIND_LABEL, PROJECT_STATE_LABEL, type Project, toolkitBashWording, forModel } from "@ergo/protocol";
import { thresholdValues } from "../maintainers/system-prompt.ts";
import type { PromptRenderer } from "../prompts/index.ts";
import type { TaskThresholds } from "../tasks/thresholds.ts";
import type { ProjectRecordsPaths } from "./records.ts";

/**
 * 改过名的项目给负责人的说明（系统提示末尾；没改过的是 undefined）："用户把项目从「旧名」改名为「新名」，只改了名字，别的不变"，
 * 每次改名一句，按先后。改名之后下一条输入之前负责人按新的系统提示重新拉起（maintainers.ts 的 shapeOf 带着名字）
 */
export function renamedNote(project: Pick<Project, "renames">): string | undefined {
  const renames = project.renames ?? [];
  if (renames.length === 0) return undefined;
  // @i18n-ignore-start model：交给负责人的系统提示
  return [
    "## 项目改过名",
    ...renames.map((r) => `- ${r.at.slice(0, 10)} 用户把项目从「${r.from}」改名为「${r.to}」，只改了名字，别的不变。`),
    "项目编号、工作目录（按旧名起的文件夹也不改名、不挪）、项目档案里的文件、服务、工具名都照旧；会话里以前的消息、档案里写的旧名字说的就是这个项目，不用去改。以后跟用户说起它用现在的名字。",
  ].join("\n");
  // @i18n-ignore-end
}

export function projectMaintainerSystemPrompt(prompts: PromptRenderer, project: Project, paths: ProjectRecordsPaths, workdir: string, thresholds: TaskThresholds, agentId?: string): string {
  const confirmed = project.charterConfirmed && project.kind !== undefined;
  const renamed = renamedNote(project);
  // 系统提示给模型看：引的协议包标签（项目状态、类型）在中文下取
  const prompt = forModel(() =>
    prompts.render("project-maintainer", {
    项目名: project.name,
    项目编号: project.id,
    项目目标: project.goal,
    档案目录: paths.root,
    工作目录: workdir,
    项目状态: PROJECT_STATE_LABEL[project.state],
    项目类型: confirmed ? PROJECT_KIND_LABEL[project.kind!] : undefined,
    工具包带不带bash: toolkitBashWording(project.toolkit?.bash === true),
    能不能联网: project.toolkit?.network ? "能" : "不能", // @i18n-ignore model：系统提示的占位符
    立项书已确认: confirmed,
    外部工作目录: project.workdir.external,
    ...thresholdValues(thresholds),
  }, agentId),
  );
  return renamed === undefined ? prompt : `${prompt}\n\n${renamed}`;
}

/**
 * 这一段的工单是流程时拼在系统提示后面（项目的负责人也起草、执行流程）：流程的工作方式和写参数、条件的规矩
 * 固定计划的工作方式（和任务自己的负责人插同一份 workflow-rules.md）
 */
export function projectWorkflowGuide(prompts: PromptRenderer): string {
  return prompts.render("project-workflow", {});
}

/**
 * 这一段的工单是项目内部的普通任务时拼在系统提示后面：直接做，不规划；做完这一轮任务自动完成，这一段照常收尾写回
 */
export function projectPlainGuide(prompts: PromptRenderer): string {
  return prompts.render("project-plain", {});
}

/** 每段会话开头固定上下文里的项目规范（第一阶段是一段内置的简短说明，完整的项目规范模板是第二阶段） */
export function projectStandard(prompts: PromptRenderer): string {
  return prompts.render("project-standard", {});
}

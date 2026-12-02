// 守卫判定核心。上层只从这里取东西。
export * from "./disposition.ts";
export * from "./types.ts";
export * from "./model-language.ts";
export {
  beyondGrantNote,
  isReadOnlyOrIdempotentCall,
  judgeToolCall,
  judgementExecutes,
  killsInText,
  neverObjectsOf,
  type ProtectedArea,
  protectedAreasOf,
  SECRETARY_ASKS,
  nearBottomLineNote,
  secretaryAsksNote,
  taskAgentLeeway,
} from "./judge.ts";
export { DEFAULT_GRANT_VALIDITY_MS, grantExpiresAt, grantUses, validateGrantChange, type GrantChangeResult, type GrantContext } from "./grants.ts";
export {
  absolutePathsIn,
  agentScope,
  agentShellEnv,
  comparable,
  fromShellDrivePath,
  guardPath,
  guardPathFlavor,
  type GuardPathFlavor,
  setGuardPathFlavor,
  historyDirOf,
  isAbsoluteGuardPath,
  isWindowsAbsolutePath,
  isWithin,
  isWithinAny,
  PROJECT_HISTORY_DIR,
  projectHistoryOf,
  type ShellEnv,
  unresolvedPath,
} from "./paths.ts";
export { rulesInEffect, type TemporalRule, type TemporalRuleHit } from "./temporal-rules.ts";
export { wildcardPrefix } from "./bottom-line-risk.ts";
export { WORK_TEMP_DIR } from "./own-temp.ts";
export { effectLogArgs, effectRecordsFor } from "./effect-log.ts";
export { CONTENT_DIGEST_KEY, type ContentDigest, type DigestedValue, isDigested } from "./content-digest.ts";
export { type ToolCallMark, toolCallMark, toolNature, TOOL_NATURES, type ToolNature } from "./nature.ts";
export { absolutePathArgs, normalizeArgs, replacedPaths } from "./rule-steps.ts";
export { isSecretFile, secretValuesIn } from "./secret-files.ts";
export { NETWORK_PROGRAMS, READ_ONLY_COMMANDS } from "./shell/programs.ts";
export type { ShellOrderStep } from "./shell/split.ts";
export { v1RuleTemplates, V1_TEMPLATE_IDS } from "./rule-templates.ts";
export { validateTemporalRules, type RuleValidationOptions, type RuleValidationResult } from "./rule-validation.ts";
export * from "./tool-registry.ts";
export * from "./watch-categories.ts";
export { loadWatchCategorySettings, parseWatchCategorySettings, readWatchCategoryFile } from "./watch-category-store.ts";
export { SECRET_PATTERNS, findSecretShapes, maskSecretArgValues, REDACTED_SECRET, redactSecretShapes, redactSecretValues, SECRET_NAME, type SecretPattern } from "./secrets.ts";
// 流程：计划的审查修补（planguard 的规划时审查）、步骤在守卫眼里的样子（能写的工具、拆成的调用、推出的工具包和授权项）
export {
  reviewWorkflow,
  WORKFLOW_REVIEW_BUDGET_MS,
  type ReviewAction,
  type ReviewedStep,
  type ReviewFinding,
  type ReviewStatus,
  type RuleProbe,
  type StepCondition,
  type WorkflowDraftStep,
  type WorkflowReviewInput,
  type WorkflowReviewOutcome,
  type WorkflowReviewResult,
} from "./workflow-review.ts";
// 流程执行时的计划检查：每次调用和已授权的计划比对，能修的自动修回
export {
  CONFORMANCE_KINDS,
  CORRECTION_PREFIX,
  evaluatePlanCall,
  findingKey,
  identityArgsOf,
  MAX_AUTO_FIX,
  NUDGE_PREFIX,
  planPending,
  type PlanAssessment,
  type PlanCheckInput,
  type PlanCheckOutcome,
  type PlanCorrection,
  type PlanExecutedCall,
  type PlanFinding,
} from "./plan-monitor.ts";
export {
  isUnknownArg,
  plainArgs,
  stepCalls,
  stepToolAllowed,
  workflowGrants,
  workflowStepTools,
  workflowToolkit,
  type StepCall,
  type WorkflowGrantDraft,
  type WorkflowGrantInput,
} from "./workflow-steps.ts";

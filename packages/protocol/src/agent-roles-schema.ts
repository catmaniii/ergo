// 角色：配置文件、接口请求体和响应体的 schema。形状和规矩在 agent-roles.ts（不引用 TypeBox）。
//
// config/agent-roles.json（数据目录配置区）：{ format: 1, defaultRoleId, roles: [{ id, name, voiceId? }], assignments: { "<agent id>": "<角色 id>" } }。
// - GET  /api/agent-roles                 默认角色、角色表（连同谁在用）、每个 agent 现在用哪个角色、参考音色（AgentRolesView）
// - POST /api/agent-roles                 新建一个角色（AgentRoleBody：name、voiceId?），回 AgentRolesView
// - PUT  /api/agent-roles/default         把某个角色设成默认（AgentDefaultRoleBody：roleId），回 AgentRolesView
// - PUT  /api/agent-roles/<角色 id>       改名 / 换音色（AgentRoleUpdateBody，只写要改的），回 AgentRolesView
// - DELETE /api/agent-roles/<角色 id>     删一个角色：默认角色、还有 agent 在用的回 400，写明是谁
// - PUT  /api/agent-roles/assignments/<agent id>  选一个角色（AgentRoleAssignmentBody：roleId，null = 跟默认），回 AgentRolesView
// - POST /api/agent-roles/<角色 id>/voice 给角色换一段录音（AgentRoleVoiceBody：录音 base64），回 AgentRolesView（471）
// 471：一个角色 = 名字 + 一段参考录音。用户不再给"音色"单独起名、再去角色里选：上传录音就是这个角色的声音（导入时内部名字取角色名），
// 换一段、删角色时旧的那段留着（475：没有角色在用的列在「没有角色在用的录音」里，改角色的 voiceId 就能给别的角色用上）；
// 新建角色可以直接带录音（AgentRoleBody.audioBase64），导入和建角色一起成、一起不成。
// 名字不合规、音色不存在、语音插件没启用时写音色都回 400 带原因；只读的 agent（任务结束了、项目归档了）分配角色回 400。
import { type Static, Type } from "typebox";
import { AGENT_SETTINGS_KINDS } from "./agent-settings.ts";
import { AGENT_PROFILE_VOICE_SOURCES } from "./agent-profiles.ts";
import { AgentIdentityView } from "./agent-profiles-schema.ts";
import { REFERENCE_VOICE_TEXT_MAX } from "./voice.ts";
import { ReferenceVoice } from "./voice-schema.ts";

/** 配置文件里的一个角色（roles 里的一项） */
export const AgentRoleStored = Type.Object({
  id: Type.String({ minLength: 1 }),
  /** 照规矩查过的名字（1–8 个字）；默认角色的名字以全局名字为准 */
  name: Type.String(),
  /** 参考音色的 id；没有 = 不指定、跟当前默认音色（全局选中的那个） */
  voiceId: Type.Optional(Type.String()),
});
export type AgentRoleStored = Static<typeof AgentRoleStored>;

/** 配置文件 config/agent-roles.json */
export const AgentRolesFile = Type.Object({
  format: Type.Literal(1),
  /** 默认角色的 id（roles 里的一项；跟默认的 agent 都用它） */
  defaultRoleId: Type.String({ minLength: 1 }),
  roles: Type.Array(AgentRoleStored),
  assignments: Type.Record(Type.String(), Type.String()),
});
export type AgentRolesFile = Static<typeof AgentRolesFile>;

/**
 * 新建一个角色（POST /api/agent-roles）：名字必填；声音三选一——带一段录音（audioBase64，471：导入成它自己的录音，导入不成角色也不建）、
 * 用一段已经导入的录音（voiceId：以前导入、现在没有角色在用的那些"用它建一个角色"）、都不给（跟默认角色的声音）
 */
export const AgentRoleBody = Type.Object({
  name: Type.String(),
  voiceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  /** 录音文件的内容，base64（常见音频都行，同导入参考音色） */
  audioBase64: Type.Optional(Type.String({ minLength: 1 })),
  /** 录音的逐字稿（不给就自动识别；同导入参考音色） */
  referenceText: Type.Optional(Type.String({ minLength: 1, maxLength: REFERENCE_VOICE_TEXT_MAX })),
});
export type AgentRoleBody = Static<typeof AgentRoleBody>;

/** 改一个角色（PUT /api/agent-roles/<角色 id>）：只写要改的那几项，null = 不指定音色（跟当前默认音色） */
export const AgentRoleUpdateBody = Type.Object({
  name: Type.Optional(Type.String()),
  voiceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});
export type AgentRoleUpdateBody = Static<typeof AgentRoleUpdateBody>;

/**
 * 给角色换一段录音（POST /api/agent-roles/<角色 id>/voice，471）：导入成参考录音（内部名字取角色名，用户看不到）、这个角色当场用上
 * （默认角色的录音就是全局选中的那段），旧的那段留着（475）；中途不成，刚导入的那段撤回
 */
export const AgentRoleVoiceBody = Type.Object({
  /** 录音文件的内容，base64（常见音频都行；长的自动截一段，同导入参考音色） */
  audioBase64: Type.String({ minLength: 1 }),
  referenceText: Type.Optional(Type.String({ minLength: 1, maxLength: REFERENCE_VOICE_TEXT_MAX })),
});
export type AgentRoleVoiceBody = Static<typeof AgentRoleVoiceBody>;

/** 设默认角色（PUT /api/agent-roles/default） */
export const AgentDefaultRoleBody = Type.Object({ roleId: Type.String({ minLength: 1 }) });
export type AgentDefaultRoleBody = Static<typeof AgentDefaultRoleBody>;

/** 给一个 agent 选角色（PUT /api/agent-roles/assignments/<agent id>）：null = 跟默认 */
export const AgentRoleAssignmentBody = Type.Object({ roleId: Type.Union([Type.String(), Type.Null()]) });
export type AgentRoleAssignmentBody = Static<typeof AgentRoleAssignmentBody>;

/** 角色表里的一行：名字、现在生效的音色、谁在用 */
export const AgentRoleView = Type.Object({
  id: Type.String({ minLength: 1 }),
  /** 默认角色的名字是全局的名字 */
  name: Type.String(),
  /** 是不是默认角色（跟默认的 agent 都用它） */
  isDefault: Type.Boolean(),
  /** 现在生效的参考音色（默认角色 = 全局选中的那个；语音插件没启用时没有） */
  voiceId: Type.Optional(Type.String()),
  voiceName: Type.Optional(Type.String()),
  /**
   * 声音从哪来（471）：own 有自己的录音（默认角色 = 全局选中的那段在）、default 跟默认角色的声音（没传过录音，或者传的那段被删了）、
   * none 一段录音都用不上（默认角色还没有录音、语音插件没启用）
   */
  voiceSource: Type.Enum(AGENT_PROFILE_VOICE_SOURCES),
  /** 谁在用（agent id；默认角色含所有没指定角色的 agent） */
  usedBy: Type.Array(Type.String()),
});
export type AgentRoleView = Static<typeof AgentRoleView>;

/** 角色下拉里的一个选项（⚙ 面板用；不含谁在用那么重的信息） */
export const AgentRoleOption = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String(),
  isDefault: Type.Boolean(),
});
export type AgentRoleOption = Static<typeof AgentRoleOption>;

/** 设置页那张表的一行：哪个 agent、它现在用哪个角色、它的名字和音色 */
export const AgentRoleAssignmentView = Type.Object({
  agentId: Type.String({ minLength: 1 }),
  kind: Type.Enum(AGENT_SETTINGS_KINDS),
  /** 给人看的：秘书是名字占位（界面上换成名字标签）、长程任务 t-3「…」的负责人、项目「…」的负责人 */
  label: Type.String(),
  readOnly: Type.Optional(Type.String()),
  identity: AgentIdentityView,
});
export type AgentRoleAssignmentView = Static<typeof AgentRoleAssignmentView>;

/** GET /api/agent-roles 的样子（增删改、分配角色之后也是它） */
export const AgentRolesView = Type.Object({
  /** 默认角色的 id */
  defaultRoleId: Type.String({ minLength: 1 }),
  /** 角色表（顺序就是文件里的顺序；默认角色在里头） */
  roles: Type.Array(AgentRoleView),
  /** 每个能配的 agent 一行 */
  agents: Type.Array(AgentRoleAssignmentView),
  /** 参考音色（角色里音色下拉的选项）；语音插件没启用时没有 */
  voices: Type.Optional(Type.Array(ReferenceVoice)),
  /** 全局默认用的那个参考音色的 id（"跟默认音色"后面写它的名字）；一个都没有时没有 */
  defaultVoiceId: Type.Optional(Type.String()),
  /** 语音插件没启用：音色改不了、名字和角色照常 */
  voiceUnavailable: Type.Optional(Type.String()),
});
export type AgentRolesView = Static<typeof AgentRolesView>;

// 前端状态层：角色——秘书指定的角色优先于全局的名字，
// 名字和声音写成话（"现在：小明（指定的角色）"、"声音：角色自己的录音"）、"跟随默认（<默认角色的名字>）"、改名边打边查、谁在用写成人话；
// 471：一个角色 = 名字 + 一段录音——角色自己的那段录音、没有角色在用的录音。
import { describe, expect, test } from "vitest";
import {
  type AgentIdentityView,
  type AgentRolesView,
  ASSISTANT_NAME_MARK,
  agentIdentityLine,
  agentIdentityOf,
  agentLabelText,
  agentNameNote,
  agentVoiceNote,
  assistantNameOf,
  canCreateRoleName,
  canSaveRoleName,
  CHANNELS,
  EVENT_TYPES,
  followDefaultOptionLabel,
  reduce,
  replay,
  roleNameProblem,
  roleRecording,
  roleUsageText,
  type UiInput,
  unusedRecordings,
} from "../../src/state/index.ts";
import { frame } from "./events.ts";

const named = (seq: number, name: string, source: "settings" | "config_file" = "settings") => frame(CHANNELS.assistantName, seq, EVENT_TYPES.assistantName, { name, source });

const identity = (overrides: Partial<AgentIdentityView> = {}): AgentIdentityView => ({
  roleId: "role-default",
  name: "二狗",
  defaultName: "二狗",
  nameSource: "default",
  voiceSource: "none",
  ...overrides,
});

/** 一份取回来的角色表：一个默认角色 + 给的那几个 agent */
const view = (overrides: Partial<AgentRolesView> = {}): AgentRolesView => ({
  defaultRoleId: "role-default",
  roles: [{ id: "role-default", name: "二狗", isDefault: true, voiceSource: "none", usedBy: ["secretary"] }],
  agents: [{ agentId: "secretary", kind: "secretary", label: ASSISTANT_NAME_MARK, identity: identity() }],
  ...overrides,
});

/** 角色表取回来（接口回的那一份进状态层） */
const withRoles = (next: AgentRolesView): UiInput => ({ kind: "agent_roles", view: next });

describe("秘书指定的角色优先于全局的名字", () => {
  test("没取过、跟默认：全局的名字（没收到过名字事件是默认的\"二狗\"）", () => {
    expect(assistantNameOf(replay([]))).toBe("二狗");
    expect(assistantNameOf(replay([named(1, "阿福")]))).toBe("阿福");
    expect(agentIdentityOf(replay([]), "secretary")).toBeUndefined();
  });

  test("秘书指定了角色：界面各处用它；跟默认还是全局的名字——它可能比取回的那份新", () => {
    const own = replay([
      withRoles(
        view({
          roles: [{ id: "role-xiaoming", name: "小明", isDefault: false, voiceSource: "default", usedBy: ["secretary"] }, { id: "role-default", name: "二狗", isDefault: true, voiceSource: "none", usedBy: [] }],
          agents: [{ agentId: "secretary", kind: "secretary", label: ASSISTANT_NAME_MARK, identity: identity({ roleId: "role-xiaoming", ownRoleId: "role-xiaoming", name: "小明", nameSource: "own" }) }],
        }),
      ),
    ]);
    expect(assistantNameOf(own)).toBe("小明");
    // 全局的名字后来改了（名字频道上来的），秘书还是自己那个角色的名字
    expect(assistantNameOf(reduce(own, { kind: "frame", frame: named(1, "阿福") }))).toBe("小明");

    const follows = replay([withRoles(view({ agents: [{ agentId: "secretary", kind: "secretary", label: ASSISTANT_NAME_MARK, identity: identity({ name: "阿福", defaultName: "阿福" }) }] }))]);
    expect(assistantNameOf(follows)).toBe("阿福");
    expect(assistantNameOf(reduce(follows, { kind: "frame", frame: named(1, "小美") }))).toBe("小美");
  });

  test("认这个 agent 现在的角色、名字和音色：别的 agent 的也在同一份里", () => {
    const state = replay([
      withRoles(
        view({
          roles: [
            { id: "role-default", name: "二狗", isDefault: true, voiceSource: "own", usedBy: ["secretary"], voiceId: "v-1", voiceName: "音色甲" },
            { id: "role-xiaoming", name: "小明", isDefault: false, voiceSource: "own", usedBy: ["pm-1"], voiceId: "v-2", voiceName: "音色乙" },
          ],
          agents: [
            { agentId: "secretary", kind: "secretary", label: ASSISTANT_NAME_MARK, identity: identity({ voiceId: "v-1", voiceName: "音色甲", voiceSource: "default" }) },
            { agentId: "pm-1", kind: "project", label: "项目「记账本」的负责人", identity: identity({ roleId: "role-xiaoming", ownRoleId: "role-xiaoming", name: "小明", nameSource: "own", voiceId: "v-2", voiceName: "音色乙", voiceSource: "own" }) },
          ],
        }),
      ),
    ]);
    expect(agentIdentityOf(state, "pm-1")).toMatchObject({ roleId: "role-xiaoming", name: "小明", voiceId: "v-2", voiceSource: "own" });
    expect(agentIdentityOf(state, "tm-9")).toBeUndefined();
  });
});

describe("写成话", () => {
  // 471：用户不再给录音起名，声音只写从哪来（角色自己的录音 / 跟默认角色的声音 / 还没有录音），不写录音的名字
  test("名字、声音的来源；一行\"现在：名字 · 声音：从哪来\"（语音插件停用了写原因）", () => {
    expect(agentNameNote(identity({ name: "小明", nameSource: "own" }))).toBe("现在：小明（指定的角色）");
    expect(agentNameNote(identity())).toBe("现在：二狗（跟默认角色）");
    expect(agentVoiceNote(identity({ voiceId: "v-1", voiceName: "二狗", voiceSource: "default" }))).toBe("声音：跟默认角色的声音");
    expect(agentVoiceNote(identity({ voiceId: "v-2", voiceName: "小明", voiceSource: "own" }))).toBe("声音：角色自己的录音");
    expect(agentVoiceNote(identity())).toBe("声音：还没有录音");
    expect(agentIdentityLine(identity({ name: "小明", voiceId: "v-2", voiceName: "小明", voiceSource: "own" }))).toBe("现在：小明 · 声音：角色自己的录音");
    expect(agentIdentityLine(identity({ voiceId: "v-1", voiceName: "二狗", voiceSource: "default" }))).toBe("现在：二狗 · 声音：跟默认角色的声音");
    expect(agentIdentityLine(identity())).toBe("现在：二狗 · 声音：还没有录音");
    expect(agentIdentityLine(identity(), "语音插件没启用")).toBe("现在：二狗 · 声音：语音插件没启用");
  });

  test("\"跟随默认\"那一项写默认角色的名字", () => {
    const list = view();
    expect(followDefaultOptionLabel(list)).toBe("跟随默认（二狗）");
    expect(followDefaultOptionLabel(undefined)).toBe("跟随默认");
  });

  test("谁在用：写出 agent 的叫法（秘书的名字占位换成现在的名字）；人多了只列前三个、写共几个；没人用也说明白", () => {
    const state = replay([
      named(1, "阿福"),
      withRoles(
        view({
          roles: [
            { id: "role-default", name: "阿福", isDefault: true, voiceSource: "none", usedBy: ["secretary"] },
            { id: "role-xiaoming", name: "小明", isDefault: false, voiceSource: "default", usedBy: ["pm-1", "tm-2"] },
            { id: "role-nobody", name: "小周", isDefault: false, voiceSource: "default", usedBy: [] },
            { id: "role-many", name: "阿满", isDefault: false, voiceSource: "default", usedBy: ["secretary", "pm-1", "tm-2", "pm-9", "tm-9"] },
          ],
          agents: [
            { agentId: "secretary", kind: "secretary", label: ASSISTANT_NAME_MARK, identity: identity({ name: "阿福", defaultName: "阿福" }) },
            { agentId: "pm-1", kind: "project", label: "项目「记账本」的负责人", identity: identity({ roleId: "role-xiaoming", ownRoleId: "role-xiaoming", name: "小明", nameSource: "own" }) },
            { agentId: "tm-2", kind: "task", label: "长程任务 t-2「整理笔记」的负责人", identity: identity({ roleId: "role-xiaoming", ownRoleId: "role-xiaoming", name: "小明", nameSource: "own" }) },
            { agentId: "pm-9", kind: "project", label: "项目「花店」的负责人", identity: identity({ roleId: "role-many", ownRoleId: "role-many", name: "阿满", nameSource: "own" }) },
            { agentId: "tm-9", kind: "task", label: "长程任务 t-9「做海报」的负责人", identity: identity({ roleId: "role-many", ownRoleId: "role-many", name: "阿满", nameSource: "own" }) },
          ],
        }),
      ),
    ]);
    const roles = state.agentRoles!.roles;
    expect(roleUsageText(state, roles[0]!)).toBe("谁在用：阿福");
    expect(roleUsageText(state, roles[1]!)).toBe("谁在用：项目「记账本」的负责人、长程任务 t-2「整理笔记」的负责人");
    expect(roleUsageText(state, roles[2]!)).toBe("还没有 agent 用");
    expect(roleUsageText(state, roles[3]!)).toBe("谁在用：阿福、项目「记账本」的负责人、长程任务 t-2「整理笔记」的负责人 等 5 个 agent");
    expect(agentLabelText(state, "secretary")).toBe("阿福");
    expect(agentLabelText(state, "nobody")).toBe("nobody");
  });

  // 名字频道上没有事件（没起过名）时，"谁在用"里的秘书是默认的名字，不是一段空白
  test("没起过名：秘书的叫法是默认的名字", () => {
    const state = replay([withRoles(view({ agents: [{ agentId: "secretary", kind: "secretary", label: ASSISTANT_NAME_MARK, identity: identity() }] }))]);
    expect(agentLabelText(state, "secretary")).toBe("二狗");
  });
});

// 471：一个角色 = 名字 + 一段录音。角色表"声音"那一格是角色自己的那段（默认角色的是全局选中的那段）；
// 以前导入、现在不是哪个角色自己的录音，列在下面兜底的那一块
describe("角色自己的录音、没有角色在用的录音", () => {
  const rec = (id: string) => ({ id, name: `录音${id}`, referenceText: "", durationMs: 3000, sha256: "", importedAt: "" });
  const roles = view({
    roles: [
      { id: "role-default", name: "阿福", isDefault: true, voiceId: "v-1", voiceName: "录音v-1", voiceSource: "own", usedBy: ["secretary"] },
      { id: "role-xiaoming", name: "小明", isDefault: false, voiceId: "v-2", voiceName: "录音v-2", voiceSource: "own", usedBy: [] },
      // 没传录音：跟默认角色的声音（voiceId 是默认角色那段）
      { id: "role-follow", name: "小周", isDefault: false, voiceId: "v-1", voiceName: "录音v-1", voiceSource: "default", usedBy: [] },
    ],
    voices: [rec("v-1"), rec("v-2"), rec("v-3"), rec("v-4")],
    defaultVoiceId: "v-1",
  });

  test("自己的录音：有的回那一段，跟默认角色的、没有录音的回 undefined", () => {
    expect(roleRecording(roles, roles.roles[0]!)?.id).toBe("v-1");
    expect(roleRecording(roles, roles.roles[1]!)?.id).toBe("v-2");
    expect(roleRecording(roles, roles.roles[2]!)).toBeUndefined();
    expect(roleRecording(undefined, roles.roles[1]!)).toBeUndefined();
  });

  test("没有角色在用的：不是哪个角色自己的那段，按导入的先后；跟默认的不算占着", () => {
    expect(unusedRecordings(roles).map((voice) => voice.id)).toEqual(["v-3", "v-4"]);
    expect(unusedRecordings(view({ ...roles, voices: [rec("v-1"), rec("v-2")] }))).toEqual([]);
  });

  test("角色表还没取到、语音插件没启用（没有录音清单）：一条都没有", () => {
    expect(unusedRecordings(undefined)).toEqual([]);
    expect(unusedRecordings(view({ ...roles, voices: undefined, voiceUnavailable: "语音插件没启用" }))).toEqual([]);
  });
});

describe("改角色名字边打边查", () => {
  test("空着不算改；不合规的当场说；和现在的名字一样就不存", () => {
    expect(roleNameProblem("")).toBeUndefined();
    expect(roleNameProblem("   ")).toBeUndefined();
    expect(roleNameProblem("小明")).toBeUndefined();
    expect(roleNameProblem("一二三四五六七八九")).toContain("最多 8 个字");
    expect(roleNameProblem("文\n翰")).toContain("换行");

    expect(canSaveRoleName("二狗", "小明")).toBe(true);
    expect(canSaveRoleName("二狗", "  ")).toBe(false);
    expect(canSaveRoleName("二狗", "一二三四五六七八九")).toBe(false);
    expect(canSaveRoleName("小明", " 小明 ")).toBe(false);

    expect(canCreateRoleName("小明")).toBe(true);
    expect(canCreateRoleName("  ")).toBe(false);
    expect(canCreateRoleName("一二三四五六七八九")).toBe(false);
  });
});

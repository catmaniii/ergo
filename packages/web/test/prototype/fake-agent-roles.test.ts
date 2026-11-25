// 原型里删在用的角色：报错和真的守护进程一样写 agent 的叫法（项目「记账本」的负责人），不写编号（project-ledger），秘书写名字不写占位。
import { describe, expect, test, vi } from "vitest";
import { FakeDaemonHttp } from "../../src/prototype/fake-http.ts";
import { ASSISTANT_NAME_MARK, unusedRecordings } from "../../src/state/index.ts";

vi.mock("../../src/app/build-info.ts", () => ({ APP_VERSION: "0.0.0-test", CHANGELOG: "", PAGE_WEB_VERSION: undefined }));

const refusal = async (run: Promise<unknown>): Promise<string> => {
  const err = await run.then(
    () => undefined,
    (e: unknown) => e as Error,
  );
  expect(err).toBeInstanceOf(Error);
  return err!.message;
};

/** 没有角色在用的录音（页面下方那一块、换一段框里"或者用以前的录音"列的）的 id */
const unused = (view: Awaited<ReturnType<FakeDaemonHttp["agentRoles"]>>) => unusedRecordings(view).map((voice) => voice.id);

describe("原型里删在用的角色", () => {
  test("负责人在用：写它的叫法，不写编号", async () => {
    const http = new FakeDaemonHttp();
    await http.assignAgentRole("project-ledger", "role-xiaoming");
    const message = await refusal(http.deleteAgentRole("role-xiaoming"));
    expect(message).toContain("项目「记账本」的负责人");
    expect(message).not.toContain("project-ledger");
  });

  test("秘书在用：写名字，不写占位，也不写 secretary", async () => {
    const http = new FakeDaemonHttp();
    await http.assignAgentRole("secretary", "role-xiaoming");
    const message = await refusal(http.deleteAgentRole("role-xiaoming"));
    expect(message).not.toContain(ASSISTANT_NAME_MARK);
    expect(message).not.toContain("secretary");
    expect(message).toContain("二狗");
  });
});

// 471：一个角色 = 名字 + 一段录音。原型和守护进程一样：传录音一步做完；带录音新建；换掉、删掉角色时旧的那段录音留着（475）
describe("原型里角色的录音", () => {
  const audio = () => new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" });
  const own = (view: Awaited<ReturnType<FakeDaemonHttp["agentRoles"]>>, name: string) => view.roles.find((role) => role.name === name)!;

  test("编的三个角色：二狗有自己的录音（全局选中的那段），小明跟默认角色的声音，小张有自己的；另有一段没有角色在用的", async () => {
    const view = await new FakeDaemonHttp().agentRoles();
    expect(view.roles.map((role) => [role.name, role.voiceSource, role.voiceId])).toEqual([
      ["二狗", "own", "v-sample"],
      ["小明", "default", "v-sample"],
      ["小张", "own", "v-sample-2"],
    ]);
    expect(view.voices!.map((voice) => voice.id)).toEqual(["v-sample", "v-sample-2", "v-proto-trimmed"]);
  });

  test("给小明传一段：用上自己的；给小张换一段：旧的那段留着、成了没有角色在用的；默认角色换一段 = 换全局选中的那段，旧的也留着", async () => {
    const http = new FakeDaemonHttp();
    const ming = await http.setAgentRoleVoice("role-xiaoming", audio());
    expect(own(ming, "小明")).toMatchObject({ voiceSource: "own" });
    expect(ming.voices!.find((voice) => voice.id === own(ming, "小明").voiceId)!.name).toBe("小明");
    const zhang = await http.setAgentRoleVoice("role-xiaozhang", audio());
    expect(zhang.voices!.map((voice) => voice.id)).toContain("v-sample-2");
    expect(zhang.roles.some((role) => role.voiceId === "v-sample-2")).toBe(false);
    const def = await http.setAgentRoleVoice("role-default", audio());
    expect(def.defaultVoiceId).toBe(own(def, "二狗").voiceId);
    expect(def.voices!.map((voice) => voice.id)).toContain("v-sample");
    // 没有角色在用的那段老录音不动
    expect(def.voices!.map((voice) => voice.id)).toContain("v-proto-trimmed");
  });

  // 475：换一段 / 上传录音框里的"或者用以前的录音"——点「用这段」就是改这个角色用哪段（updateAgentRole 的 voiceId），不用再传
  test("用一段没有角色在用的录音：二狗用上 = 换全局选中的那段，原来那段进没有角色在用的；小明再用上那段", async () => {
    const http = new FakeDaemonHttp();
    expect(unused(await http.agentRoles())).toEqual(["v-proto-trimmed"]);
    const def = await http.updateAgentRole("role-default", { voiceId: "v-proto-trimmed" });
    expect(own(def, "二狗")).toMatchObject({ voiceSource: "own", voiceId: "v-proto-trimmed" });
    expect(def.defaultVoiceId).toBe("v-proto-trimmed");
    // 小明跟默认角色的声音：跟着换
    expect(own(def, "小明")).toMatchObject({ voiceSource: "default", voiceId: "v-proto-trimmed" });
    expect(unused(def)).toEqual(["v-sample"]);
    const ming = await http.updateAgentRole("role-xiaoming", { voiceId: "v-sample" });
    expect(own(ming, "小明")).toMatchObject({ voiceSource: "own", voiceId: "v-sample" });
    expect(unused(ming)).toEqual([]);
    // 一段都没删
    expect(ming.voices!.map((voice) => voice.id)).toEqual(["v-sample", "v-sample-2", "v-proto-trimmed"]);
  });

  test("带录音新建角色：一步建好、用自己的录音；名字不合规不导入；删掉它时录音留着", async () => {
    const http = new FakeDaemonHttp();
    const before = (await http.agentRoles()).voices!.length;
    await refusal(http.createAgentRole({ name: "一二三四五六七八九", audio: audio() }));
    expect((await http.agentRoles()).voices).toHaveLength(before);
    const made = await http.createAgentRole({ name: "阿秀", audio: audio() });
    const xiu = own(made, "阿秀");
    expect(xiu.voiceSource).toBe("own");
    const after = await http.deleteAgentRole(xiu.id);
    expect(after.voices!.map((voice) => voice.id)).toContain(xiu.voiceId);
  });

  test("语音插件停用了：传录音被拒（说语音插件没启用）", async () => {
    const http = new FakeDaemonHttp();
    (http as unknown as { pluginOn(name: string): boolean }).pluginOn = () => false;
    expect(await refusal(http.setAgentRoleVoice("role-xiaoming", audio()))).toContain("语音插件没启用");
  });
});

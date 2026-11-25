// 设置 · 角色与语音的角色表（471：「角色与声音」「语音」两页并成一页；返工后一个角色 = 名字 + 一段录音，没有单独起名的"音色"、音色下拉）：
// - 语音插件在用：有声音那一列（语音插件画的）。有自己录音的写多长（截过的写从多长的录音里截了多少，472）、逐字稿、试听、换一段；
//   没有的写"跟默认角色的声音"、上传录音；默认角色没有录音写"还没有录音（agent 只发文字）"、上传录音；
//   守护进程那边拿不到录音（voiceUnavailable）时那一格写原因；
// - 语音插件停用：没有声音那一列，只剩名字。
// 给一份角色表直接画（RoleTableSection），插件宿主用真的网页插件清单。
import type { ComponentProps } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { Connection } from "../../src/app/connection.ts";
import type { DaemonHttp } from "../../src/app/daemon-http.ts";
import { StoreProvider } from "../../src/app/store.tsx";
import { RoleTableSection } from "../../src/pages/more/RolesPage.tsx";
import { createWebPluginHost } from "../../src/plugins/host.ts";
import { WEB_PLUGIN_MANIFEST } from "../../src/plugins/manifest.ts";
import { PluginHostProvider } from "../../src/plugins/react.tsx";
import { type AgentRolesView, type ReferenceVoice, t } from "../../src/state/index.ts";
import { ToastProvider } from "../../src/ui/toast.tsx";

vi.mock("../../src/app/build-info.ts", () => ({ APP_VERSION: "0.0.0-test", CHANGELOG: "", PAGE_WEB_VERSION: undefined }));
// 试听按钮读播放器（useSyncExternalStore，在 Node 里渲染不了）：当作没在放
vi.mock("../../src/app/page-voice.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../src/app/page-voice.ts")>()), useVoicePlaying: () => false }));

const voice = (id: string, name: string, extra: Partial<ReferenceVoice> = {}): ReferenceVoice => ({ id, name, referenceText: `${name}的逐字稿`, durationMs: 6400, sha256: "", importedAt: "2026-11-01T10:00:00+08:00", ...extra });

/** 一份角色表：默认角色"二狗"有自己的录音（全局选中的那段），"小明"跟默认角色的声音，"小张"有自己的一段（从长录音里截的） */
const roles = (overrides: Partial<AgentRolesView> = {}): AgentRolesView => ({
  defaultRoleId: "role-default",
  roles: [
    { id: "role-default", name: "二狗", isDefault: true, voiceId: "v-1", voiceName: "二狗", voiceSource: "own", usedBy: ["secretary"] },
    { id: "role-ming", name: "小明", isDefault: false, voiceId: "v-1", voiceName: "二狗", voiceSource: "default", usedBy: [] },
    { id: "role-zhang", name: "小张", isDefault: false, voiceId: "v-2", voiceName: "小张", voiceSource: "own", usedBy: [] },
  ],
  agents: [],
  voices: [voice("v-1", "二狗"), voice("v-2", "小张", { durationMs: 14_600, trimmedFromMs: 130_000 })],
  defaultVoiceId: "v-1",
  ...overrides,
});

/** 按真的插件清单装好的宿主；off 是停用了的 */
function host(...off: string[]) {
  const h = createWebPluginHost({ plugins: WEB_PLUGIN_MANIFEST, log: () => {} });
  h.apply(undefined);
  for (const name of off) h.disable(name);
  return h;
}

const offline = { connection: {} as Connection, http: {} as DaemonHttp } as ComponentProps<typeof StoreProvider>;
const draw = (h: ReturnType<typeof host>, view: AgentRolesView) =>
  renderToStaticMarkup(createElement(StoreProvider, offline, createElement(PluginHostProvider, { host: h }, createElement(ToastProvider, null, createElement(RoleTableSection, { view, voice: h.list("roleVoice")[0] })))));

/** 每一行声音那一格的字（去掉标签，按先后） */
const voiceCells = (html: string) => [...html.matchAll(/<td class="role-voice-td">(.*?)<\/td>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());

describe("设置 · 角色与语音的角色表", () => {
  test("语音插件在用：有声音那一列；没有音色下拉、没有「导入新音色…」", () => {
    const html = draw(host(), roles());
    expect(html).toContain(`<th class="col-voice">${t("pages.roles.voiceLabel")}</th>`);
    expect(html).not.toContain("<select");
    expect(html).not.toContain("导入新音色");
  });

  test("有自己的录音写多长、逐字稿、试听、换一段；截过的写从多长的录音里截了多少；跟默认的写一句、上传录音", () => {
    expect(voiceCells(draw(host(), roles()))).toEqual([
      "录音 6.4 秒 逐字稿：二狗的逐字稿 试听 换一段",
      "跟默认角色的声音 上传录音",
      "从 2 分 10 秒的录音里截了开头 14.6 秒 逐字稿：小张的逐字稿 试听 换一段",
    ]);
    // 逐字稿太长省略，悬停看全文
    expect(draw(host(), roles())).toContain('title="二狗的逐字稿"');
  });

  test("一段录音都没有：默认角色写还没有录音（agent 只发文字），别的跟默认角色的声音；都能上传", () => {
    const none = roles({
      roles: roles().roles.map(({ voiceId: _v, voiceName: _n, ...role }) => ({ ...role, voiceSource: "none" as const })),
      voices: [],
      defaultVoiceId: undefined,
    });
    expect(voiceCells(draw(host(), none))).toEqual(["还没有录音（agent 只发文字） 上传录音", "跟默认角色的声音 上传录音", "跟默认角色的声音 上传录音"]);
  });

  test("语音插件在用、守护进程那边拿不到录音：声音那一格写原因，什么按钮都没有", () => {
    const html = draw(host(), roles({ voices: undefined, voiceUnavailable: "语音插件没启用" }));
    expect(voiceCells(html)).toEqual(["语音插件没启用", "语音插件没启用", "语音插件没启用"]);
    expect(html).not.toContain(t("pages.voice.upload"));
  });

  test("语音插件停用：没有声音那一列，只剩名字（名字框、谁在用、删除照旧）", () => {
    const html = draw(host("voice"), roles({ voices: undefined, voiceUnavailable: "语音插件没启用" }));
    expect(html).not.toContain("col-voice");
    expect(html).toContain("no-voice");
    expect(voiceCells(html)).toEqual([]);
    expect(html).toContain('value="二狗"');
    expect(html).toContain('value="小明"');
    expect(html).toContain(`>${t("pages.roles.delete")}</button>`);
  });
});

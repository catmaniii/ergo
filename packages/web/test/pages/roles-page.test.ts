// 设置 · 角色与语音的角色表（471：「角色与声音」「语音」两页并成一页，名字和音色一起设）：
// - 语音插件在用：有音色那一列，每一行的音色下拉最后一项是「导入新音色…」（选了弹出导入框，不存）；默认角色没有"跟默认音色"，
//   别的角色第一项是它；一条参考音色都没有时默认角色停在一项灰掉的"还没有参考音色"上（这样选「导入新音色…」才算换了一项）；
//   守护进程那边拿不到参考音色（voiceUnavailable）时那一格写原因；
// - 语音插件停用：没有音色那一列，只剩名字。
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
import { type AgentRolesView, IMPORT_VOICE_OPTION, type ReferenceVoice, t } from "../../src/state/index.ts";
import { ToastProvider } from "../../src/ui/toast.tsx";

vi.mock("../../src/app/build-info.ts", () => ({ APP_VERSION: "0.0.0-test", CHANGELOG: "", PAGE_WEB_VERSION: undefined }));
// 试听按钮读播放器（useSyncExternalStore，在 Node 里渲染不了）：当作没在放
vi.mock("../../src/app/page-voice.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../src/app/page-voice.ts")>()), useVoicePlaying: () => false }));

const voice = (id: string, name: string): ReferenceVoice => ({ id, name, referenceText: "逐字稿", durationMs: 6000, sha256: "", importedAt: "2026-11-01T10:00:00+08:00" });

/** 一份角色表：默认角色"二狗"用音色甲（全局默认的那个），"小明"指定了音色乙 */
const roles = (overrides: Partial<AgentRolesView> = {}): AgentRolesView => ({
  defaultRoleId: "role-default",
  roles: [
    { id: "role-default", name: "二狗", isDefault: true, voiceId: "v-1", voiceName: "音色甲", usedBy: ["secretary"] },
    { id: "role-ming", name: "小明", isDefault: false, voiceId: "v-2", voiceName: "音色乙", usedBy: [] },
  ],
  agents: [],
  voices: [voice("v-1", "音色甲"), voice("v-2", "音色乙")],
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
  renderToStaticMarkup(
    createElement(StoreProvider, offline, createElement(PluginHostProvider, { host: h }, createElement(ToastProvider, null, createElement(RoleTableSection, { view, voice: h.list("roleVoice")[0], onVoicesChanged: () => {} })))),
  );

/** 每个音色下拉的选项：[值, 字, 灰没灰]，按先后 */
const selects = (html: string) =>
  [...html.matchAll(/<select[^>]*>(.*?)<\/select>/g)].map((m) => [...m[1]!.matchAll(/<option value="([^"]*)"([^>]*)>([^<]*)<\/option>/g)].map((o) => [o[1], o[3], o[2]!.includes("disabled")]));

const IMPORT = [IMPORT_VOICE_OPTION, "导入新音色…", false];

describe("设置 · 角色与语音的角色表", () => {
  test("语音插件在用：有音色那一列；每一行的音色下拉最后一项是「导入新音色…」，默认角色没有\"跟默认音色\"", () => {
    const html = draw(host(), roles());
    expect(html).toContain(`<th class="col-voice">${t("pages.roles.voiceLabel")}</th>`);
    expect(selects(html)).toEqual([
      [["v-1", "音色甲", false], ["v-2", "音色乙", false], IMPORT],
      [["", "跟默认音色（音色甲）", false], ["v-1", "音色甲", false], ["v-2", "音色乙", false], IMPORT],
    ]);
    // 选中的是现在生效的那个
    expect(html).toContain('<option value="v-2" selected="">音色乙</option>');
  });

  test("一条参考音色都没有：默认角色停在灰掉的\"还没有参考音色\"上，照样能选「导入新音色…」", () => {
    const html = draw(host(), roles({ roles: roles().roles.map(({ voiceId: _v, voiceName: _n, ...role }) => role), voices: [], defaultVoiceId: undefined }));
    expect(selects(html)).toEqual([
      [["", "还没有参考音色", true], IMPORT],
      [["", "跟默认音色（还没有参考音色）", false], IMPORT],
    ]);
  });

  test("语音插件在用、守护进程那边拿不到参考音色：音色那一格写原因，没有下拉", () => {
    const html = draw(host(), roles({ voices: undefined, voiceUnavailable: "语音插件没启用" }));
    expect(html).toContain("col-voice");
    expect(selects(html)).toEqual([]);
    expect(html).toContain("语音插件没启用");
  });

  test("语音插件停用：没有音色那一列，只剩名字（名字框、谁在用、删除照旧）", () => {
    const html = draw(host("voice"), roles({ voices: undefined, voiceUnavailable: "语音插件没启用" }));
    expect(html).not.toContain("col-voice");
    expect(selects(html)).toEqual([]);
    expect(html).toContain('value="二狗"');
    expect(html).toContain('value="小明"');
    expect(html).toContain(`>${t("pages.roles.delete")}</button>`);
  });
});

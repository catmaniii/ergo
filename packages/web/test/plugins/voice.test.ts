// 语音插件的网页这一半（ADR-0027 的网页插槽；照 assembly.test.ts 走真实的装配路径）：守护进程那边的主切面
// （packages/daemon/test/main/plugin-status.test.ts）经组合根和插件清单起真的守护进程、配置里停用语音插件，把网页收到的事件流
// 录成 recordings/plugins-voice-off.json；这里原样交给前端状态层，用真的网页插件清单建宿主、按状况装和停，再用 React 在 Node 里渲染：
// - 开着：输入框右边有"文字 / 语音"切换（话筒），设置 · 角色与语音里有语音那几块（角色表的声音那一列、新建角色的录音文件、
//   没有角色在用的录音、识别和合成、播放；471 起「语音」不再单独一页，一个角色 = 名字 + 一段录音），后台部件里有自动播放；
// - 停用：输入框里没有话筒（浏览器里记着的语音模式留着也一律打字），设置 · 角色与语音里只剩名字相关的部分，
//   没有自动播放；历史里的语音气泡是核心的（不归插件，不换成占位）。
import fs from "node:fs";
import path from "node:path";
import { type ComponentProps, createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Connection } from "../../src/app/connection.ts";
import type { DaemonHttp } from "../../src/app/daemon-http.ts";
import { StoreProvider } from "../../src/app/store.tsx";
import { settingsShown } from "../../src/pages/MorePage.tsx";
import { RolesPage } from "../../src/pages/more/RolesPage.tsx";
import { createWebPluginHost } from "../../src/plugins/host.ts";
import { WEB_PLUGIN_MANIFEST } from "../../src/plugins/manifest.ts";
import { PluginHostProvider } from "../../src/plugins/react.tsx";
import { replay, t, type UiInput } from "../../src/state/index.ts";
import { Composer } from "../../src/ui/conversation/Composer.tsx";
import { ToastProvider } from "../../src/ui/toast.tsx";

vi.mock("../../src/app/build-info.ts", () => ({ APP_VERSION: "0.0.0-test", CHANGELOG: "", PAGE_WEB_VERSION: undefined }));
// "自动播放"开关读这台设备的设置（useSyncExternalStore，在 Node 里渲染不了）：这里只看几块在不在，换成一个空的
vi.mock("../../src/plugins/voice/AutoplaySwitch.tsx", () => ({ AutoplaySwitch: () => null }));

const load = (name: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../state/recordings", `${name}.json`), "utf8")) as UiInput[];

/** 按真守护进程报的状况装好的网页插件宿主（不给录音是还没收到状况：全开） */
function assembled(recording?: string) {
  const host = createWebPluginHost({ plugins: WEB_PLUGIN_MANIFEST, log: () => {} });
  host.apply(recording === undefined ? undefined : replay(load(recording)).pluginStatus?.plugins);
  return host;
}

type Host = ReturnType<typeof assembled>;

const noop = () => {};
/** 不连线的 StoreProvider（渲染时不跑副作用，连接、HTTP 都用不到） */
const offline = { connection: {} as Connection, http: {} as DaemonHttp } as ComponentProps<typeof StoreProvider>;
const render = (host: Host, child: ReactElement) => renderToStaticMarkup(createElement(StoreProvider, offline, createElement(PluginHostProvider, { host }, child)));
const composer = (host: Host) => render(host, createElement(Composer, { conversation: "secretary", mode: "secretary", onSend: noop }));

const MIC = 'class="icon-btn voice-toggle" data-to="voice"';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("语音插件的网页这一半", () => {
  test("配置里停用语音插件（录下的事件流）：守护进程报它停用了，网页插件跟着停；三个位置交回\"语音\"", () => {
    const host = assembled("plugins-voice-off");
    expect(replay(load("plugins-voice-off")).pluginStatus?.plugins.map((p) => [p.name, p.state])).toEqual([
      ["reminders", "running"],
      ["memory", "running"],
      ["calendar", "running"],
      ["voice", "disabled"],
      ["browsing", "running"],
      ["claude-code", "running"],
      ["phone", "running"],
      ["google", "running"],
      ["looki", "running"],
      ["codex", "running"],
      ["map", "running"],
      ["openstreetmap", "running"],
      ["amap", "running"],
      ["google-maps", "running"],
    ]);
    expect(host.running("voice")).toBe(false);
    // 设置 · 角色与语音里语音那几块不在了；设置页本来就只有别的插件的（设置 · Claude Code、设置 · Codex）
    expect([host.list("composerVoice"), host.list("roleVoice"), host.list("settingsPages").map((e) => e.id)]).toEqual([[], [], ["claude-code", "codex"]]);
    // 后台部件里只剩别的插件的（手机插件同步手机日历；同步照片、位置）
    expect(host.list("background").map((e) => e.id)).toEqual(["phone-calendar-sync", "phone-media-sync"]);
    expect([host.unavailable("composerVoice", "voice"), host.unavailable("background", "voice-autoplay"), host.unavailable("roleVoice", "voice")]).toEqual(["语音", "语音", "语音"]);
    // 别的插件照常
    expect([host.running("reminders"), host.running("memory"), host.running("calendar"), host.running("browsing")]).toEqual([true, true, true, true]);
  });

  test("开着：登记了输入框的语音模式、自动播放、设置 · 角色与语音里语音那几块（不再有自己的设置页）", () => {
    const host = assembled();
    expect(host.running("voice")).toBe(true);
    expect(host.list("composerVoice").map((e) => e.id)).toEqual(["voice"]);
    expect(host.list("background").map((e) => e.id)).toEqual(["voice-autoplay", "phone-calendar-sync", "phone-media-sync"]);
    expect(host.list("roleVoice").map((e) => e.id)).toEqual(["voice"]);
    expect(host.list("settingsPages").map((e) => e.id)).toEqual(["claude-code", "codex"]);
  });

  test("输入框：开着时右边有话筒（切到语音）；停用时没有，一律打字", () => {
    expect(composer(assembled())).toContain(MIC);
    const off = composer(assembled("plugins-voice-off"));
    expect(off).not.toContain("voice-toggle");
    expect(off).toContain("<textarea");
  });

  test("浏览器里记着上次是语音模式，语音插件停用了：照打字的样子（没有按住说话、没有切换），启用回来照旧是语音模式", () => {
    const saved = new Map([["ergo.input_mode", "voice"]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
    const off = composer(assembled("plugins-voice-off"));
    expect(off).not.toContain("voice-hold");
    expect(off).not.toContain("voice-toggle");
    expect(off).toContain("<textarea");
    expect(saved.get("ergo.input_mode")).toBe("voice");
  });

  test("设置：开着、停用都只有一项\"角色与语音\"（471：没有单独的\"语音\"了）；开着时语音那几块由插件给，停用时没有", () => {
    const on = assembled();
    const off = assembled("plugins-voice-off");
    expect(settingsShown(on)).toContain("roles");
    expect(settingsShown(on)).not.toContain("voice");
    expect(settingsShown(off)).toEqual(settingsShown(on));
    expect(on.get("roleVoice", "voice")).toBeDefined();
    expect(off.get("roleVoice", "voice")).toBeUndefined();
    // 别的设置照常
    expect(settingsShown(off)).toContain("plugins");
  });

  test("设置 · 角色与语音（核心的页面）：开着时角色表有声音那一列，下面是插件画的识别和合成、播放；停用时只剩名字相关的部分", () => {
    // 没有角色在用的录音那一块只在有的时候出现（这里角色表还没取到，没有）
    const voiceTitles = ["pages.voice.models", "pages.voice.playback"].map((key) => `<h3>${t(key)}</h3>`);
    const page = createElement(ToastProvider, null, createElement(RolesPage));
    const on = render(assembled(), page);
    expect(on).toContain(`<th class="col-voice">${t("pages.roles.voiceLabel")}</th>`);
    for (const title of voiceTitles) expect(on).toContain(title);
    expect(on).not.toContain(`<h3>${t("pages.voice.unusedTitle")}</h3>`);
    expect(on).toContain(t("pages.roles.createHint"));
    const off = render(assembled("plugins-voice-off"), page);
    expect(off).not.toContain("col-voice");
    for (const title of voiceTitles) expect(off).not.toContain(title);
    // 角色表、新建角色、每个 agent 用哪个角色照旧（新建角色只填名字）
    for (const key of ["pages.roles.tableTitle", "pages.roles.createTitle", "pages.roles.agentsTitle"]) expect(off).toContain(`<h3>${t(key)}</h3>`);
    expect(off).toContain(t("pages.roles.createHintNoVoice"));
  });
});

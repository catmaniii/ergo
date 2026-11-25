// 主切面：通知里不显示内容（478）。GET / PUT /api/notify-settings 读、改（写进配置文件、马上生效）；
// 开着的页面经活动状态频道上的临时事件 notify_settings 拿到它——订阅时补推一条、改了再推一条（所有设备一样）；
// 视图带上这一份的名字（配置里的 webUi.title），没配置就不带。参数不对的拒收。
// 临时数据目录、系统挑的端口，不碰真的 ~/.ergo 和 8810 / 8811。
import fs from "node:fs";
import { CHANNELS, EVENT_TYPES, type NotifySettingsView } from "@ergo/protocol";
import { describe, expect, it } from "vitest";
import { dataDirLayout } from "../../src/config/data-dir.ts";
import { startTestDaemon } from "../helpers/daemon.ts";
import { TestFrontend } from "../helpers/frontend.ts";
import { notifySettingsApi } from "../helpers/http.ts";
import { waitUntil } from "../helpers/process.ts";

const configOf = (dataDir: string) => JSON.parse(fs.readFileSync(dataDirLayout(dataDir).configFile, "utf8")) as Record<string, unknown>;

describe("通知里不显示内容", () => {
  it("默认关；改了写进配置文件、接口回改好的；参数不对的拒收", async () => {
    const td = await startTestDaemon({});
    expect((await notifySettingsApi.view(td.url)).body).toEqual({ hideContent: false });
    const on = await notifySettingsApi.change(td.url, { hideContent: true });
    expect(on.status).toBe(200);
    expect(on.body).toEqual({ hideContent: true });
    expect(configOf(td.dataDir).notifications).toEqual({ hideContent: true });
    expect((await notifySettingsApi.view(td.url)).body).toEqual({ hideContent: true });
    expect((await notifySettingsApi.change(td.url, {})).status).toBe(400);
    expect((await notifySettingsApi.change(td.url, { hideContent: "yes" })).status).toBe(400);
    expect((await notifySettingsApi.change(td.url, { hideContent: true, extra: 1 })).status).toBe(400);
    await notifySettingsApi.change(td.url, { hideContent: false });
    expect(configOf(td.dataDir).notifications).toBeUndefined();
  });

  it("推给开着的页面：订阅活动状态频道时补推一条，改了再推（带这一份的名字）", async () => {
    const td = await startTestDaemon({ config: { webUi: { title: "记账本" }, notifications: { hideContent: true } } });
    const frontend = await TestFrontend.connect(td.url);
    await frontend.subscribe({ [CHANNELS.activity]: 0 });
    const views = () => frontend.events({ channel: CHANNELS.activity, type: EVENT_TYPES.notifySettings }).map((f) => f.payload as NotifySettingsView);
    await waitUntil(() => views().length === 1);
    expect(views()[0]).toEqual({ hideContent: true, title: "记账本" });
    await notifySettingsApi.change(td.url, { hideContent: false });
    await waitUntil(() => views().length === 2);
    expect(views()[1]).toEqual({ hideContent: false, title: "记账本" });
    // 没变的不推
    await notifySettingsApi.change(td.url, { hideContent: false });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(views()).toHaveLength(2);
  });
});

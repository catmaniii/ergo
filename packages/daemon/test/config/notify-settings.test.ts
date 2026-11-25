// 通知里不显示内容（478，配置 notifications.hideContent）：不写是关着；只认 true / false（写错拒绝启动）；
// 设置里改它时别的内容原样留着，关掉时这一项（节空了整节）去掉；改了叫订阅的（组合根推给开着的页面），没变不写不叫。
// 视图带上这一份的名字（配置里的 webUi.title）。守护进程上的接口和推送在主切面 test/main/notify-settings.test.ts。
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, writeNotificationsConfig } from "../../src/config/config.ts";
import { dataDirLayout } from "../../src/config/data-dir.ts";
import { createNotifySettings } from "../../src/config/notify-settings.ts";
import { makeTempDir } from "../helpers/temp-dir.ts";

function configIn(content: unknown): { dataDir: string; file: string } {
  const dataDir = makeTempDir("ergo-data-");
  const file = dataDirLayout(dataDir).configFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (content !== undefined) fs.writeFileSync(file, JSON.stringify(content));
  return { dataDir, file };
}

const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
const load = (content: unknown) => loadConfig({ env: { ERGO_DATA_DIR: configIn(content).dataDir }, homeDir: makeTempDir("h-") });

describe("配置文件里的通知里不显示内容", () => {
  it("不写、写 false 是关着，写 true 是开着；别的写法拒绝启动", () => {
    expect(load(undefined).notifications).toEqual({ hideContent: false });
    expect(load({ notifications: {} }).notifications).toEqual({ hideContent: false });
    expect(load({ notifications: { hideContent: true } }).notifications).toEqual({ hideContent: true });
    expect(() => load({ notifications: true })).toThrow("notifications 必须是一个对象");
    expect(() => load({ notifications: { hideContent: "yes" } })).toThrow("notifications.hideContent 必须是 true 或 false");
  });

  it("开、关只动这一项：别的内容原样留着；关掉时去掉这一项，节空了整节去掉", () => {
    const { file } = configIn({ ports: { local: 18810, external: 18811 }, notifications: { note: "留着" } });
    writeNotificationsConfig(file, { hideContent: true });
    expect(read(file)).toEqual({ ports: { local: 18810, external: 18811 }, notifications: { note: "留着", hideContent: true } });
    writeNotificationsConfig(file, { hideContent: false });
    expect(read(file)).toEqual({ ports: { local: 18810, external: 18811 }, notifications: { note: "留着" } });
    const only = configIn({ timeZone: "Asia/Shanghai", notifications: { hideContent: true } }).file;
    writeNotificationsConfig(only, { hideContent: false });
    expect(read(only)).toEqual({ timeZone: "Asia/Shanghai" });
  });
});

describe("设置里的开关", () => {
  it("改了写进配置、换掉内存里的、叫订阅的；没变不写不叫；写回的读得回来", () => {
    const { dataDir, file } = configIn({ approvals: { waitMinutes: 3 } });
    const logs: string[] = [];
    let changes = 0;
    const setting = createNotifySettings({ configFile: file, initial: { hideContent: false }, log: (line) => logs.push(line) });
    setting.onChange(() => changes++);
    expect(setting.view()).toEqual({ hideContent: false });
    expect(setting.change({ hideContent: false })).toEqual({ hideContent: false });
    expect(changes).toBe(0);
    expect(read(file)).toEqual({ approvals: { waitMinutes: 3 } });

    expect(setting.change({ hideContent: true })).toEqual({ hideContent: true });
    expect(read(file)).toEqual({ approvals: { waitMinutes: 3 }, notifications: { hideContent: true } });
    expect(changes).toBe(1);
    expect(logs).toHaveLength(1);
    expect(loadConfig({ env: { ERGO_DATA_DIR: dataDir }, homeDir: makeTempDir("h-") }).notifications).toEqual({ hideContent: true });

    setting.change({ hideContent: false });
    expect(read(file)).toEqual({ approvals: { waitMinutes: 3 } });
    expect(changes).toBe(2);
  });

  it("视图带上这一份的名字（配置里写了 webUi.title 才有）", () => {
    const { file } = configIn({});
    expect(createNotifySettings({ configFile: file, initial: { hideContent: true }, title: "记账本", log: () => undefined }).view()).toEqual({ hideContent: true, title: "记账本" });
    expect(createNotifySettings({ configFile: file, initial: { hideContent: true }, title: undefined, log: () => undefined }).view()).toEqual({ hideContent: true });
  });
});

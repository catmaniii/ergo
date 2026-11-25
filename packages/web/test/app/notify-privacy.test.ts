// 通知里不显示内容（478）在页面这一侧：守护进程推来的设置交到这里，出口每一条现取；这台设备记一份上次收到的，
// 页面刚打开、推送还没到时照它（开着的那一份打开页面的头几秒也不带内容）。存储换成假的。
import { describe, expect, test } from "vitest";
import { NOTIFY_PRIVACY_KEY, notifyPrivacyIn } from "../../src/app/notify-privacy.ts";

/** 假的 localStorage；broken 时一取就抛错（隐私模式、禁用了站点数据） */
function memoryStorage(initial: Record<string, string> = {}, broken = false) {
  const items = new Map(Object.entries(initial));
  const guard = () => {
    if (broken) throw new Error("SecurityError");
  };
  return {
    items,
    getItem: (key: string) => (guard(), items.get(key) ?? null),
    setItem: (key: string, value: string) => (guard(), void items.set(key, value)),
    removeItem: (key: string) => (guard(), void items.delete(key)),
  };
}

describe("通知里不显示内容：页面这一侧", () => {
  test("没记过：关着（照原样发）", () => {
    expect(notifyPrivacyIn(() => memoryStorage()).words()).toBeUndefined();
  });

  test("推来开着：之后每一条换成固定的两句，标题是这一份的名字；记在这台设备上（只记名字，不记通知内容）", () => {
    const storage = memoryStorage();
    const privacy = notifyPrivacyIn(() => storage);
    privacy.update({ hideContent: true, title: "记账本" });
    expect(privacy.words()).toEqual({ title: "记账本", body: "有一条新消息，打开看看" });
    expect(storage.items.get(NOTIFY_PRIVACY_KEY)).toBe(JSON.stringify({ title: "记账本" }));
  });

  test("下次打开、推送还没到：照记着的，已经是开着的", () => {
    const storage = memoryStorage();
    notifyPrivacyIn(() => storage).update({ hideContent: true });
    expect(notifyPrivacyIn(() => storage).words()).toEqual({ title: "二狗", body: "有一条新消息，打开看看" });
  });

  test("推来关着：照原样发，这台设备上的键去掉", () => {
    const storage = memoryStorage({ [NOTIFY_PRIVACY_KEY]: "{}" });
    const privacy = notifyPrivacyIn(() => storage);
    expect(privacy.words()).toBeDefined();
    privacy.update({ hideContent: false });
    expect(privacy.words()).toBeUndefined();
    expect(storage.items.has(NOTIFY_PRIVACY_KEY)).toBe(false);
  });

  test("记的写坏了算关着；存储用不了不抛错，这次打开照样按推来的", () => {
    expect(notifyPrivacyIn(() => memoryStorage({ [NOTIFY_PRIVACY_KEY]: "{坏的" })).words()).toBeUndefined();
    const broken = notifyPrivacyIn(() => memoryStorage({}, true));
    expect(broken.words()).toBeUndefined();
    expect(() => broken.update({ hideContent: true })).not.toThrow();
    expect(broken.words()).toEqual({ title: "二狗", body: "有一条新消息，打开看看" });
  });
});

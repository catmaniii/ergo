// 设置顶上"<名字>按钮跟着握手机的手换边"那一行（486，pages/more/NativeAppInfo.tsx 的 HandSettingRow）：开着、关着、这台手机不支持（灰着、写明）；
// 写用户起的名字，不出现秘书。只有鸿蒙 App 里有这一行由 test/app/native-hand.test.ts（认不认得出 hand）和 page-opens 查。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { HandSettingRow } from "../../src/pages/more/NativeAppInfo.tsx";

vi.mock("../../src/app/build-info.ts", () => ({ APP_VERSION: "0.0.0-test", CHANGELOG: "", PAGE_WEB_VERSION: undefined }));

/** 设置里那一行画成什么（名字是用户起的"旺财"） */
const row = (supported: boolean, enabled: boolean) => renderToStaticMarkup(createElement(HandSettingRow, { state: { supported, enabled, hand: "none" }, name: "旺财", onChange: () => {} }));

describe("设置里那一行", () => {
  test("开着：开关是开的，写着用户起的名字和说明；不出现秘书", () => {
    const html = row(true, true);
    expect(html).toContain("旺财按钮跟着握手机的手换边");
    expect(html).toContain("左手握手机时，地图和「浏览」里的旺财按钮挪到左下角");
    expect(html).toMatch(/<input[^>]*role="switch"[^>]*checked=""/);
    expect(html).not.toContain("disabled");
    expect(html).not.toContain("秘书");
  });

  test("关着：开关是关的", () => {
    const html = row(true, false);
    expect(html).not.toContain('checked=""');
    expect(html).not.toContain("disabled");
  });

  test("这台手机不支持：开关灰着、显示成关着，写这台手机不支持", () => {
    const html = row(false, true);
    expect(html).toContain("这台手机不支持");
    expect(html).toContain('data-unsupported=""');
    expect(html).toMatch(/<input[^>]*disabled=""/);
    expect(html).not.toContain('checked=""');
    expect(html).not.toContain("挪到左下角");
  });
});

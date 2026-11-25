// 复制一段文字（app/clipboard.ts，在 test/ui 里是因为要 DOM 的类型）：先用 navigator.clipboard；两个 App 的网页里（鸿蒙 ArkWeb、安卓 WebView）它可能没有或被拒，
// 就退回老办法——临时放一个看不见的只读文本框，选中，execCommand("copy")，用完拿掉。浏览器的东西换成假的。
import { afterEach, describe, expect, test, vi } from "vitest";
import { copyText } from "../../src/app/clipboard.ts";

/** 假的文本框：记下值、有没有选中、有没有拿掉 */
interface FakeArea {
  value: string;
  readonly: boolean;
  selected: [number, number] | undefined;
  attached: boolean;
  style: Record<string, string>;
}

/** 假的页面：execCommand("copy") 时记下选中的那段文字；copyWorks 是老办法成不成 */
function fakeDocument(copyWorks: boolean | "throws") {
  const areas: FakeArea[] = [];
  const commands: string[] = [];
  let copied: string | undefined;
  const doc = {
    createElement(tag: string) {
      expect(tag).toBe("textarea");
      const area: FakeArea & Record<string, unknown> = {
        value: "",
        readonly: false,
        selected: undefined,
        attached: false,
        style: {},
        setAttribute(name: string) {
          if (name === "readonly") area.readonly = true;
        },
        select() {
          area.selected = [0, area.value.length];
        },
        setSelectionRange(from: number, to: number) {
          area.selected = [from, to];
        },
        remove() {
          area.attached = false;
        },
      };
      areas.push(area);
      return area;
    },
    body: {
      appendChild(area: FakeArea) {
        area.attached = true;
      },
    },
    execCommand(command: string) {
      commands.push(command);
      if (copyWorks === "throws") throw new Error("不支持");
      const area = areas.find((a) => a.attached && a.selected);
      if (copyWorks && area) copied = area.value.slice(...area.selected!);
      return copyWorks;
    },
  };
  return { doc, areas, commands, copied: () => copied };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("复制一段文字", () => {
  test("有 navigator.clipboard：直接写进去，不碰老办法", async () => {
    const written: string[] = [];
    const page = fakeDocument(true);
    vi.stubGlobal("navigator", { clipboard: { writeText: async (t: string) => void written.push(t) } });
    vi.stubGlobal("document", page.doc);
    expect(await copyText("九月三张卡在吃上一共花了 ¥3,412.60")).toBe(true);
    expect(written).toEqual(["九月三张卡在吃上一共花了 ¥3,412.60"]);
    expect(page.commands).toEqual([]);
  });

  test("没有 navigator.clipboard（App 的网页里）：放一个只读文本框、选中整段、execCommand 复制，用完拿掉", async () => {
    const page = fakeDocument(true);
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("document", page.doc);
    expect(await copyText("第一段\n\n第二段")).toBe(true);
    expect(page.commands).toEqual(["copy"]);
    expect(page.copied()).toBe("第一段\n\n第二段");
    expect(page.areas).toHaveLength(1);
    expect(page.areas[0]).toMatchObject({ readonly: true, attached: false, style: { position: "fixed", opacity: "0" } });
  });

  test("clipboard 被拒（ArkWeb、http 页面）：退回老办法", async () => {
    const page = fakeDocument(true);
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")) } });
    vi.stubGlobal("document", page.doc);
    expect(await copyText("好，已暂停。")).toBe(true);
    expect(page.copied()).toBe("好，已暂停。");
  });

  test("老办法也不行（execCommand 回 false、抛错）：回 false，文本框照样拿掉", async () => {
    for (const works of [false, "throws"] as const) {
      const page = fakeDocument(works);
      vi.stubGlobal("navigator", {});
      vi.stubGlobal("document", page.doc);
      expect(await copyText("复制不了的一段")).toBe(false);
      expect(page.areas.every((a) => !a.attached)).toBe(true);
    }
  });
});

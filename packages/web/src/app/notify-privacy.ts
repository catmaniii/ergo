// 通知里不显示内容（478）在页面这一侧：守护进程推来的设置（活动状态频道上的临时事件 notify_settings，订阅时补推、改了再推）
// 交到这里，发系统通知的出口（system-notify.ts 的 hideContent）每一条现取。
// 这台设备另记一份上次收到的（localStorage）：页面刚打开、推送还没到时照它，开着的那一份不会在打开页面的头几秒里把内容发出去；
// 关着时不留这个键。记的只是"开着"和这一份的名字，不是通知内容。
// 不碰浏览器的全局变量（页面上那一份在 page-notify.ts），测试换成假的存储。
import type { NotifySettingsView } from "../state/index.ts";
import type { DeviceStorage } from "./device-storage.ts";
import { type HiddenNoticeWords, hiddenNoticeWords } from "./system-notify.ts";

/** 这台设备上记的键：开着时是 {"title"?: "…"}，关着时没有 */
export const NOTIFY_PRIVACY_KEY = "ergo-notify-hide-content";

export interface NotifyPrivacy {
  /** 开着时换成的两句；关着是 undefined */
  words(): HiddenNoticeWords | undefined;
  /** 守护进程推来的（设置里改完、接口回的也交过来）：换掉，并记在这台设备上 */
  update(view: NotifySettingsView): void;
}

/** 记的那一份读出来：没记过、读不出来、写坏了都算关着 */
function readStored(storage: () => DeviceStorage): NotifySettingsView | undefined {
  try {
    const text = storage().getItem(NOTIFY_PRIVACY_KEY);
    if (text === null) return undefined;
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null) return undefined;
    const title = (raw as { title?: unknown }).title;
    return { hideContent: true, ...(typeof title === "string" && title !== "" ? { title } : {}) };
  } catch {
    return undefined;
  }
}

export function notifyPrivacyIn(storage: () => DeviceStorage): NotifyPrivacy {
  let current = readStored(storage);
  return {
    words: () => (current?.hideContent ? hiddenNoticeWords(current.title) : undefined),
    update(view) {
      current = view;
      try {
        if (view.hideContent) storage().setItem(NOTIFY_PRIVACY_KEY, JSON.stringify(view.title === undefined ? {} : { title: view.title }));
        else storage().removeItem(NOTIFY_PRIVACY_KEY);
      } catch {
        // 存不了：这次打开里照样按它发，下次打开等推送到了再按它
      }
    },
  };
}

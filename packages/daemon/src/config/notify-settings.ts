// 通知里不显示内容（478，"通知不要暴露具体内容，具体内容要通过应用锁解锁之后才能看到"）：设置 · 数据与设备里一个开关，默认关。
// - 真相是配置文件 config/ergo.json 的 notifications.hideContent：起来时从配置读（loadConfig），设置里改了写回去（别的内容原样留着），
//   同时换掉内存里的；改了叫订阅的（组合根在活动状态频道上推临时事件 notify_settings，开着的页面马上按新的发通知）。
//   手改配置文件照旧要重启才读到。
// - 换标题、正文是网页的事（发系统通知的出口 app/system-notify.ts）：守护进程只管存、推，另外带上这一份的名字
//   （配置里的 webUi.title，470；没配置就不带，网页用语言文件里的名字）。
import type { NotifySettingsBody, NotifySettingsView } from "@ergo/protocol";
import { type NotificationsConfig, writeNotificationsConfig } from "./config.ts";

export interface NotifySettingsService {
  /** 给设置页、临时事件的 */
  view(): NotifySettingsView;
  /** 开或关：写进配置文件、换掉内存里的，回改好之后的 */
  change(body: NotifySettingsBody): NotifySettingsView;
  /** 改了叫 listener（组合根推给开着的页面）；返回取消订阅 */
  onChange(listener: () => void): () => void;
}

export function createNotifySettings(options: { configFile: string; initial: NotificationsConfig; title?: string | undefined; log: (line: string) => void }): NotifySettingsService {
  let current: NotificationsConfig = { ...options.initial };
  const listeners = new Set<() => void>();
  const view = (): NotifySettingsView => ({ hideContent: current.hideContent, ...(options.title === undefined ? {} : { title: options.title }) });
  return {
    view,
    change(body) {
      const changed = body.hideContent !== current.hideContent;
      if (changed) {
        writeNotificationsConfig(options.configFile, { hideContent: body.hideContent });
        current = { hideContent: body.hideContent };
        options.log(`设置里改了：通知里不显示内容 ${body.hideContent ? "开" : "关"}`); // @i18n-ignore log：改设置只进日志
        for (const listener of listeners) listener();
      }
      return view();
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

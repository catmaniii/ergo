// 通知里不显示内容（478，"通知不要暴露具体内容，具体内容要通过应用锁解锁之后才能看到"）：一个全局开关，默认关。
// 开着时网页发出去的每一条系统通知（手机 App 的通知栏、锁屏，电脑浏览器弹的）标题换成这一份的名字、正文换成一句固定的话，
// 不写是谁、哪一类、几点到期；点通知照旧去原来那一项。网页里顶上那条通知、对话、提醒本身不受影响。
// 设置接口 GET / PUT /api/notify-settings 的 schema。真相是数据目录的配置文件 config/ergo.json 的 notifications.hideContent
// （守护进程写），改了马上生效、不用重启；所有设备一样：活动状态频道上的临时事件 notify_settings，订阅时补推一条、改了再推一条。
import { type Static, Type } from "typebox";

/** GET /api/notify-settings、PUT 之后回的，也是临时事件 notify_settings 的负载 */
export const NotifySettingsView = Type.Object({
  /** 通知里不显示内容：true 是配置 notifications.hideContent 为 true */
  hideContent: Type.Boolean(),
  /**
   * 这一份的名字（配置里的 webUi.title，470）：藏了内容的通知标题写它；没配置就没有，网页用语言文件里的名字
   */
  title: Type.Optional(Type.String({ minLength: 1 })),
});
export type NotifySettingsView = Static<typeof NotifySettingsView>;

/** 改开关（PUT /api/notify-settings） */
export const NotifySettingsBody = Type.Object({ hideContent: Type.Boolean() }, { additionalProperties: false });
export type NotifySettingsBody = Static<typeof NotifySettingsBody>;

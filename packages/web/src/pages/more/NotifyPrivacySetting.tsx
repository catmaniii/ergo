// 设置 · 数据与设备里的"通知里不显示内容"（478，"通知不要暴露具体内容，具体内容要通过应用锁解锁之后才能看到"）：一行一个开关，默认关。
// 开着时发出去的每一条系统通知（手机 App 的通知栏、锁屏，电脑浏览器弹的）标题是这一份的名字、正文一句固定的话，
// 点通知照旧去那一项；网页里顶上那条通知、对话、提醒本身不变。存在守护进程（配置文件），所有设备一样：
// 现在的样子是守护进程推来的（活动状态频道上的临时事件，ui.notifySettings），还没推到时打开这一行现取一次 GET /api/notify-settings；
// 拨一下 PUT（存的路上开关先显示成拨到的、点不了），存好提示一句，接口回的马上交给发通知的出口（推送随后也到）。
// 样子照安全开关（.mem-setting）。
import { useEffect, useState } from "react";
import { updatePageNotifySettings } from "../../app/page-notify.ts";
import { useStore } from "../../app/store.tsx";
import { type NotifySettingsView, t } from "../../state/index.ts";
import { useToast } from "../../ui/toast.tsx";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** 那一行（纯渲染：view 还没取到时开关点不了） */
export function NotifyPrivacyRow({ view, failed, saving, onChange }: { view: NotifySettingsView | undefined; failed: string | undefined; saving: boolean; onChange(on: boolean): void }) {
  const title = t("pages.notifyPrivacy.title");
  return (
    <label className="menu-item mem-setting notify-privacy-setting" data-setting="notify-hide-content">
      <span className="menu-text">
        {title}
        <small>{failed ?? t("pages.notifyPrivacy.sub")}</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        className="mem-setting-switch"
        aria-label={title}
        checked={view?.hideContent ?? false}
        disabled={view === undefined || saving}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
    </label>
  );
}

export function NotifyPrivacySetting() {
  const { ui, http } = useStore();
  const toast = useToast();
  const [fetched, setFetched] = useState<NotifySettingsView>();
  const [failed, setFailed] = useState<string>();
  /** 正在存的那个值：存的路上开关先显示成它 */
  const [pending, setPending] = useState<boolean>();
  const pushed = ui.notifySettings;

  // 推送还没到（刚打开、旧的守护进程不推）：现取一次
  useEffect(() => {
    if (pushed) return;
    let live = true;
    http.notifySettings().then(
      (next) => {
        if (!live) return;
        setFetched(next);
        setFailed(undefined);
        updatePageNotifySettings(next);
      },
      (err: unknown) => live && setFailed(t("pages.notifyPrivacy.loadFailed", { reason: errorText(err) })),
    );
    return () => {
      live = false;
    };
  }, [http, pushed]);

  const change = (on: boolean) => {
    setPending(on);
    http
      .saveNotifySettings({ hideContent: on })
      .then(
        (next) => {
          setFetched(next);
          updatePageNotifySettings(next);
          toast(t(next.hideContent ? "pages.notifyPrivacy.on" : "pages.notifyPrivacy.off"));
        },
        (err: unknown) => toast(t("pages.notifyPrivacy.saveFailed", { reason: errorText(err) })),
      )
      .finally(() => setPending(undefined));
  };

  const view = pushed ?? fetched;
  return <NotifyPrivacyRow view={view && pending !== undefined ? { ...view, hideContent: pending } : view} failed={pushed ? undefined : failed} saving={pending !== undefined} onChange={change} />;
}

// 设置顶部的"在鸿蒙 App 里运行"：页面开在鸿蒙 App 里时显示 App 版本和"换地址"（回到 App 的地址页）；
// 新版 App 下面再一行"系统通知"：开没开，没开时"去打开"（没问过就弹系统的授权框，拒过的拉起系统的通知设置）；
// 开着、设置里"通知里不显示内容"也开着时，那一行补半句"不显示内容"（478）。
// 新版鸿蒙 App 里再一行"<名字>按钮跟着握手机的手换边"（486，智感握姿）：开关存在 App 的偏好里、默认开，这台手机不支持时灰着；
// 安卓 App、旧版鸿蒙 App 没有这一行。演示页带 ?demo-hand 时只有这一行（prototype/demo-hand.ts）。
// 在手机浏览器、电脑上什么都不显示。
import { useEffect, useState } from "react";
import type { HoldingHand, HoldingHandState } from "../../app/native-hand.ts";
import type { NativeNotify } from "../../app/native-notify.ts";
import { pageHoldingHand, useHoldingHand } from "../../app/page-hand.ts";
import { pageNativeApp } from "../../app/page-native.ts";
import { useStore } from "../../app/store.tsx";
import { t } from "../../state/index.ts";
import { useAssistantName } from "../../ui/assistant-name.tsx";

export function NativeAppInfo() {
  const app = pageNativeApp();
  const hand = pageHoldingHand();
  if (!app) return hand ? <HandSetting hand={hand} /> : null;
  return (
    <>
      <div className="menu-item">
        <span className="menu-text">
          {t("pages.nativeApp.title")}
          <small>{t("pages.nativeApp.version", { version: app.version })}</small>
        </span>
        <button type="button" className="btn ghost small" onClick={() => app.editServer()}>
          {t("pages.nativeApp.changeServer")}
        </button>
      </div>
      {app.notify && <NotifySetting notify={app.notify} />}
      {hand && <HandSetting hand={hand} />}
    </>
  );
}

/** 按钮跟着握手机的手换边：拨了交给 App（存在 App 的偏好里），App 回的样子马上换上 */
function HandSetting({ hand }: { hand: HoldingHand }) {
  const state = useHoldingHand();
  const name = useAssistantName();
  if (!state) return null;
  return <HandSettingRow state={state} name={name} onChange={(on) => hand.setEnabled(on)} />;
}

/** 那一行（纯渲染）：这台手机不支持时灰着（开关拨不动、显示成关着），写"这台手机不支持" */
export function HandSettingRow({ state, name, onChange }: { state: HoldingHandState; name: string; onChange(on: boolean): void }) {
  const title = t("pages.nativeApp.holdingHand", { name });
  return (
    <label className="menu-item mem-setting hand-setting" data-native="holding-hand" data-unsupported={state.supported ? undefined : ""}>
      <span className="menu-text">
        {title}
        <small>{state.supported ? t("pages.nativeApp.holdingHandSub", { name }) : t("pages.nativeApp.holdingHandUnsupported")}</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        className="mem-setting-switch"
        aria-label={title}
        checked={state.supported && state.enabled}
        disabled={!state.supported}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
    </label>
  );
}

/** App 的系统通知开没开；从系统设置回来（页面回到前台、拿回焦点）再看一眼 */
function NotifySetting({ notify }: { notify: NativeNotify }) {
  const [state, setState] = useState(() => notify.state());
  const hidden = useStore().ui.notifySettings?.hideContent === true;
  useEffect(() => {
    const again = () => setState(notify.state());
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, [notify]);
  if (!state) return null;
  return (
    <div className="menu-item" data-native="notify">
      <span className="menu-text">
        {t("pages.nativeApp.notifications")}
        <small>{state.enabled ? t(hidden ? "pages.nativeApp.notificationsOnHidden" : "pages.nativeApp.notificationsOn") : t("pages.nativeApp.notificationsOff")}</small>
      </span>
      {!state.enabled && (
        <button
          type="button"
          className="btn ghost small"
          onClick={() => {
            void notify.prepare(true).then((next) => setState(next ?? notify.state()));
          }}
        >
          {t("pages.nativeApp.turnOn")}
        </button>
      )}
    </div>
  );
}

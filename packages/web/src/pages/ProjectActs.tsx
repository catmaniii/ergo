// 项目状态动作（481）：项目档案里的按钮、项目一览卡片的长按 / 右键菜单走同一条路（useProjectActs）。
// - 归档（筹备中、建设中的是 abandon 那条迁移，按钮也叫"归档"）：项目还有在做的事（正在做、排队的任务，定时任务正在跑的一次）时
//   先在页面上弹确认（不进待办：归档能取消），写明会先停掉哪些（跨项目的任务整个取消、定时任务停掉这一次运行），
//   确认了把它们的编号带进请求（守护进程照它核对，确认之后又开始了新的会被拒、写明要停哪些）；没有在做的直接归档；
// - 删除：任何状态都能点，不马上删，往待办放二次确认（提示一句）；没归档的确认里写明会先停掉哪些、归档，再删；
// - 转入使用：只出确认卡（提示一句）；别的（开工、停用、重新启用、取消归档）直接做。
// 项目一览卡片的菜单（ProjectCardMenu）：贴着卡片弹出（ui/popup.tsx 的 PopupMenu，样子用待办行菜单的 .row-menu），
// 列这个项目现在能做的动作（和项目档案里的按钮同一份 view.actions），删除标红。
import { type ReactNode, type RefObject, useCallback, useState } from "react";
import { useStore } from "../app/store.tsx";
import { ARCHIVING_ACTIONS, archiveStopKeys, archiveStopsText, hasArchiveStops, PROJECT_ACTION_LABEL, type ProjectAction, type ProjectView, t } from "../state/index.ts";
import { Sheet } from "../ui/common.tsx";
import { PopupMenu } from "../ui/popup.tsx";
import { useToast } from "../ui/toast.tsx";

/** 项目状态动作：act 点了一个动作（要确认的先弹确认），dialog 放在页面上（确认框） */
export function useProjectActs(): { act(view: ProjectView, action: ProjectAction): void; dialog: ReactNode } {
  const { projectAction } = useStore();
  const toast = useToast();
  const [asking, setAsking] = useState<{ view: ProjectView; action: ProjectAction } | undefined>(undefined);
  const send = useCallback(
    (view: ProjectView, action: ProjectAction, stop?: readonly string[]) => {
      projectAction(view.project.id, action, stop);
      // 删除不马上删：二次确认在待办里
      if (action === "delete") toast(t("pages.projects.deleteToast", { name: view.project.name }));
      // 转入使用不马上转：确认卡出在"现在"里和待办里
      if (action === "go_live") toast(t("pages.projects.goLiveToast"));
    },
    [projectAction, toast],
  );
  const act = useCallback(
    (view: ProjectView, action: ProjectAction) => {
      // 归档时还有在做的事：先在页面上确认要先停掉哪些
      if (ARCHIVING_ACTIONS.includes(action) && hasArchiveStops(view.archiveStops)) setAsking({ view, action });
      else send(view, action);
    },
    [send],
  );
  const dialog = asking && (
    <Sheet title={t("pages.projects.acts.archiveTitle", { name: asking.view.project.name })} onClose={() => setAsking(undefined)} center>
      <div className="modal-body project-archive-confirm">
        <p>{t("pages.projects.acts.archiveBody", { stops: archiveStopsText(asking.view.archiveStops) })}</p>
        <p className="muted">{t("pages.projects.acts.archiveNote")}</p>
      </div>
      <div className="auth-actions">
        <button type="button" className="btn ghost" onClick={() => setAsking(undefined)}>
          {t("pages.projects.acts.keep")}
        </button>
        <button
          type="button"
          className="btn danger"
          onClick={() => {
            setAsking(undefined);
            send(asking.view, asking.action, archiveStopKeys(asking.view.archiveStops));
          }}
        >
          {t("pages.projects.acts.stopAndArchive")}
        </button>
      </div>
    </Sheet>
  );
  return { act, dialog };
}

/** 项目一览卡片的长按 / 右键菜单：这个项目现在能做的动作，点了一项先关菜单再做（和项目档案里的按钮同一条路） */
export function ProjectCardMenu({ view, anchor, onAct, onClose }: { view: ProjectView; anchor: RefObject<HTMLElement | null>; onAct(action: ProjectAction): void; onClose(): void }) {
  return (
    <PopupMenu anchor={anchor} align="start" className="row-menu task-menu project-menu" label={t("pages.projects.acts.menu", { name: view.project.name })} onClose={onClose}>
      <div className="menu-head muted">{view.project.name}</div>
      <div className="menu-sep" role="separator" />
      {view.actions.map((action) => (
        <button
          key={action}
          type="button"
          role="menuitem"
          className={action === "delete" ? "danger-text" : undefined}
          onClick={() => {
            onClose();
            onAct(action);
          }}
        >
          {PROJECT_ACTION_LABEL[action]}
        </button>
      ))}
    </PopupMenu>
  );
}

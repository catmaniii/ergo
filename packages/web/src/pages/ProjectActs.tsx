// 项目状态动作（481）：项目档案里的按钮、项目一览卡片的长按 / 右键菜单走同一条路（useProjectActs）。
// - 归档（筹备中、建设中的是 abandon 那条迁移，按钮也叫"归档"）：项目还有在做的事（正在做、排队的任务，定时任务正在跑的一次）时
//   先在页面上弹确认（不进待办：归档能取消），写明会先停掉哪些（跨项目的任务整个取消、定时任务停掉这一次运行），
//   确认了把它们的编号带进请求（守护进程照它核对，确认之后又开始了新的会被拒、写明要停哪些）；没有在做的直接归档；
// - 删除：任何状态都能点，不马上删，往待办放二次确认（提示一句）；没归档的确认里写明会先停掉哪些、归档，再删；
// - 转入使用：只出确认卡（提示一句）；别的（开工、停用、重新启用、取消归档）直接做。
// - 改名（482）：任何状态都有，弹页面里的框（预填现在的名字，"取消""改名"）。名字空的、和现在一样的"改名"点不了；和别的没删掉的
//   项目重名、太长的框里直接说（和守护进程同一份规矩）；改完不用确认、不进待办，马上生效，轻提示"已改名为「新名字」"。
//   守护进程拒绝的（比如同时别处起了同名的）原因写在框里，框不关。
// 项目一览卡片的菜单（ProjectCardMenu）：贴着卡片弹出（ui/popup.tsx 的 PopupMenu，样子用待办行菜单的 .row-menu），
// 列这个项目现在能做的（和项目档案里的按钮同一份 projectMenuItems：状态动作、改名、删除），删除标红。
import { type ReactNode, type RefObject, useCallback, useState } from "react";
import { useStore } from "../app/store.tsx";
import {
  ARCHIVING_ACTIONS,
  archiveStopKeys,
  archiveStopsText,
  hasArchiveStops,
  PROJECT_ACTION_LABEL,
  PROJECT_NAME_MAX,
  type ProjectMenuItem,
  projectMenuItems,
  projectNameDraft,
  projectRenameCheck,
  type ProjectView,
  t,
} from "../state/index.ts";
import { Sheet } from "../ui/common.tsx";
import { PopupMenu } from "../ui/popup.tsx";
import { useToast } from "../ui/toast.tsx";

/** 菜单项、按钮上的字：改名不是项目状态动作，字在网页这边 */
export function projectMenuLabel(item: ProjectMenuItem): string {
  return item === "rename" ? t("pages.projects.rename.action") : PROJECT_ACTION_LABEL[item];
}

/** 项目状态动作和改名：act 点了一项（要确认的先弹确认、改名弹改名框），dialog 放在页面上（确认框、改名框） */
export function useProjectActs(): { act(view: ProjectView, item: ProjectMenuItem): void; dialog: ReactNode } {
  const { projectAction } = useStore();
  const toast = useToast();
  const [asking, setAsking] = useState<{ view: ProjectView; action: Exclude<ProjectMenuItem, "rename"> } | undefined>(undefined);
  const [renaming, setRenaming] = useState<ProjectView | undefined>(undefined);
  const send = useCallback(
    (view: ProjectView, action: Exclude<ProjectMenuItem, "rename">, stop?: readonly string[]) => {
      projectAction(view.project.id, action, stop);
      // 删除不马上删：二次确认在待办里
      if (action === "delete") toast(t("pages.projects.deleteToast", { name: view.project.name }));
      // 转入使用不马上转：确认卡出在"现在"里和待办里
      if (action === "go_live") toast(t("pages.projects.goLiveToast"));
    },
    [projectAction, toast],
  );
  const act = useCallback(
    (view: ProjectView, item: ProjectMenuItem) => {
      if (item === "rename") return setRenaming(view);
      // 归档时还有在做的事：先在页面上确认要先停掉哪些
      if (ARCHIVING_ACTIONS.includes(item) && hasArchiveStops(view.archiveStops)) setAsking({ view, action: item });
      else send(view, item);
    },
    [send],
  );
  const dialog = (
    <>
      {asking && (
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
      )}
      {renaming && <RenameDialog key={renaming.project.id} view={renaming} onClose={() => setRenaming(undefined)} />}
    </>
  );
  return { act, dialog };
}

/**
 * 改名框：输入框预填现在的名字；"改名"在名字行的时候才能点（空的、没变的点不了，重名、太长的框里说）。
 * 点了等守护进程回话：成了关框、轻提示"已改名为「新名字」"；被拒的原因写在框里
 */
function RenameDialog({ view, onClose }: { view: ProjectView; onClose(): void }) {
  const { ui, renameProject } = useStore();
  const toast = useToast();
  const [draft, setDraft] = useState(view.project.name);
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const check = projectRenameCheck(ui, view.project.id, draft);
  const said = refused ?? check?.text;
  const submit = () => {
    if (check !== undefined || sending) return;
    setSending(true);
    void renameProject(view.project.id, projectNameDraft(draft)).then(
      (result) => {
        toast(t("pages.projects.rename.done", { name: result.name }));
        onClose();
      },
      (err: unknown) => {
        setSending(false);
        setRefused(err instanceof Error ? err.message : String(err));
      },
    );
  };
  return (
    <Sheet title={t("pages.projects.rename.title", { name: view.project.name })} onClose={onClose} center>
      <form
        className="modal-body project-rename"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="field">
          <span>{t("pages.projects.rename.label")}</span>
          <input
            value={draft}
            maxLength={PROJECT_NAME_MAX}
            onChange={(e) => {
              setDraft(e.target.value);
              setRefused(undefined);
            }}
            autoFocus
            aria-invalid={said !== undefined}
          />
        </label>
        {said !== undefined && (
          <p className="field-error project-rename-problem" role="alert">
            {said}
          </p>
        )}
        <p className="muted project-rename-note">{t("pages.projects.rename.note")}</p>
        <div className="auth-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            {t("pages.projects.rename.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={check !== undefined || sending}>
            {t("pages.projects.rename.submit")}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** 项目一览卡片的长按 / 右键菜单：这个项目现在能做的（状态动作、改名、删除），点了一项先关菜单再做（和项目档案里的按钮同一条路） */
export function ProjectCardMenu({ view, anchor, onAct, onClose }: { view: ProjectView; anchor: RefObject<HTMLElement | null>; onAct(item: ProjectMenuItem): void; onClose(): void }) {
  return (
    <PopupMenu anchor={anchor} align="start" className="row-menu task-menu project-menu" label={t("pages.projects.acts.menu", { name: view.project.name })} onClose={onClose}>
      <div className="menu-head muted">{view.project.name}</div>
      <div className="menu-sep" role="separator" />
      {projectMenuItems(view).map((item) => (
        <button
          key={item}
          type="button"
          role="menuitem"
          className={item === "delete" ? "danger-text" : undefined}
          onClick={() => {
            onClose();
            onAct(item);
          }}
        >
          {projectMenuLabel(item)}
        </button>
      ))}
    </PopupMenu>
  );
}

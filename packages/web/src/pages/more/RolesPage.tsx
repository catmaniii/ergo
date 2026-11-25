// 设置 · 角色与语音（471：原来的「角色与声音」「语音」两页并成这一页，用户："设置角色名称和音色是同时的，现在是分开的，有点割裂"）。
// 角色就是名字 + 音色绑一起：设很多个，每个 agent 选一个，选中就同时启用它的名字和音色。从上到下：
// 1. 角色表（新建、改名、换音色、试听、删除、谁是默认、谁在用）：音色下拉最后一项「导入新音色…」，选了弹出导入框（名字 + 录音文件），
//    导入成了这个角色当场用上新音色；
// 2. 新建角色：名字和音色在同一个框里一次设好，音色下拉同样能当场导入，导入完自动选上；
// 3. 每个 agent 用哪个角色；
// 4–6. 音色库、识别和合成、播放：语音插件画的（roleVoice 插槽，plugins/voice/VoicePage.tsx）。
// 插件边界（ADR-0027）：角色是内核的，音色归语音插件。插件在用时登记一条 roleVoice（导入框 + 下面那几块），有它才有音色那一列和音色下拉；
// 插件停用时这一页照样能设角色的名字，音色那一列、音色库、识别和合成、播放都不出现，守护进程给的 voiceUnavailable 照旧写在下面。
// 默认角色的名字就是设置顶上那个全局名字、音色就是全局选中的参考音色：这一页改默认角色等于改那两样，不会两边打架。
// 删一个还有 agent 在用的角色会被拒（400，说清是谁在用）；删除按钮要点两下。
// 旧地址 #/more/voice（书签、体检、待办、文档里的链接）认作这一页（app/route-hash.ts 的 RENAMED_MORE_PAGES）。
import { useCallback, useEffect, useState } from "react";
import { toggleVoice, useVoicePlaying } from "../../app/page-voice.ts";
import { useStore } from "../../app/store.tsx";
import { type RoleVoiceSlot, usePlugins } from "../../plugins/api.ts";
import {
  agentActivity,
  activityNote,
  type AgentRoleView,
  type AgentRolesView,
  canCreateRoleName,
  canSaveRoleName,
  defaultVoiceOptionLabel,
  followDefaultRoleLabel,
  IMPORT_VOICE_OPTION,
  type ReferenceVoice,
  roleNameProblem,
  roleUsageCount,
  roleUsageText,
  t,
} from "../../state/index.ts";
import { ActivityDot, Section } from "../../ui/common.tsx";
import { NamedText } from "../../ui/assistant-name.tsx";
import { useToast } from "../../ui/toast.tsx";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * 设置 · 角色与语音：角色表、新建角色、每个 agent 用哪个角色（内核），下面是语音插件的几块。
 * 打开时经状态层取一次（App 里也取过一回）；每次改完接口回的是整份，直接换掉；导入、删除了音色之后重取一次。
 */
export function RolesPage() {
  const { ui, loadAgentRoles } = useStore();
  // 语音插件在用时登记的那一条（导入框、音色库、识别和合成、播放）；停用了是 undefined
  const voice = usePlugins().list("roleVoice")[0];
  const view = ui.agentRoles;
  const [failed, setFailed] = useState<string>();
  const load = useCallback(() => {
    loadAgentRoles().then(
      () => setFailed(undefined),
      (err: unknown) => setFailed(t("pages.roles.failed", { reason: errorText(err) })),
    );
  }, [loadAgentRoles]);
  useEffect(load, [load]);

  return (
    <>
      <RoleTableSection view={view} voice={voice} onVoicesChanged={load} />
      <CreateRoleSection view={view} voice={voice} />
      <AgentAssignmentSection view={view} />
      {failed && <div className="sys-note">{failed}</div>}
      {!view && !failed && <div className="muted">{t("pages.roles.loading")}</div>}
      {view?.voiceUnavailable && <div className="hint">{view.voiceUnavailable}</div>}
      {voice && <voice.Sections view={view} onVoicesChanged={load} />}
    </>
  );
}

/**
 * 音色下拉（角色表的每一行、新建角色共用）：跟默认音色（默认角色没有这一项：它的音色就是全局选中的那个）、各个参考音色，
 * 最后一项「导入新音色…」——选了不存，交给 onImport 弹出导入框（下拉照旧停在原来那一项）。
 * 一条参考音色都没有时默认角色停在一项灰掉的"还没有参考音色"上，这样选「导入新音色…」才算换了一项
 */
function VoiceSelect({
  view,
  value,
  withDefault,
  disabled,
  label,
  onPick,
  onImport,
}: {
  view: AgentRolesView | undefined;
  value: string;
  withDefault: boolean;
  disabled: boolean;
  label: string;
  onPick(value: string): void;
  onImport(): void;
}) {
  const voices = view?.voices ?? [];
  return (
    <select
      className="input"
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => {
        const picked = e.currentTarget.value;
        if (picked === IMPORT_VOICE_OPTION) onImport();
        else onPick(picked);
      }}
    >
      {withDefault ? (
        <option value="">{defaultVoiceOptionLabel(view)}</option>
      ) : (
        value === "" && (
          <option value="" disabled>
            {t("pages.roles.voiceNoneYet")}
          </option>
        )
      )}
      {voices.map((voice) => (
        <option key={voice.id} value={voice.id}>
          {voice.name}
        </option>
      ))}
      <option value={IMPORT_VOICE_OPTION}>{t("pages.roles.importVoiceOption")}</option>
    </select>
  );
}

/**
 * 角色表：一张规整的表（2026-10-23 用户："做成规整的表格，现在都没对齐，太随意了"）。
 * 列：默认（单选钮，点哪个哪个就是默认角色）｜角色（名字输入框）｜音色（下拉；语音插件停用时没有这一列）｜谁在用（个数，悬停看是哪些）｜操作。
 * 默认角色**不写文字标签**（用户："默认角色不要用文字来标注，用文字标注让默认角色的名称栏和其它角色的名称栏对不齐了"）——
 * 单独一列放单选钮，每行的名字框、音色框都在同一竖线上。
 * 某一行的音色下拉选了「导入新音色…」：导入框画在表外面（表格里不放弹层），导入成了这个角色当场换上新音色。
 * 导出给测试（test/pages/roles-page.test.ts：给一份角色表直接画）
 */
export function RoleTableSection({ view, voice, onVoicesChanged }: { view: AgentRolesView | undefined; voice: RoleVoiceSlot | undefined; onVoicesChanged(): void }) {
  const { updateAgentRole } = useStore();
  const toast = useToast();
  // 正在给哪个角色导入新音色
  const [importFor, setImportFor] = useState<AgentRoleView>();

  const imported = (role: AgentRoleView, next: ReferenceVoice) => {
    setImportFor(undefined);
    updateAgentRole(role.id, { voiceId: next.id }).then(
      () => toast(t("pages.roles.voiceSaved", { name: role.name, voice: next.name })),
      (err: unknown) => {
        // 音色已经导进来了，只是没换上：重取一次，音色下拉、音色库里都有它
        toast(t("pages.roles.failed", { reason: errorText(err) }));
        onVoicesChanged();
      },
    );
  };

  return (
    <Section title={t("pages.roles.tableTitle")}>
      <div className="muted agent-note">{t("pages.roles.tableHint")}</div>
      <div className="tbl-scroll">
        <table className={`tbl role-table${voice ? "" : " no-voice"}`}>
          <thead>
            <tr>
              <th className="col-default">{t("pages.roles.colDefault")}</th>
              <th className="col-role">{t("pages.roles.colRole")}</th>
              {voice && <th className="col-voice">{t("pages.roles.voiceLabel")}</th>}
              <th className="col-used">{t("pages.roles.colUsedBy")}</th>
              <th className="col-actions">{t("pages.roles.colActions")}</th>
            </tr>
          </thead>
          <tbody>
            {view?.roles.map((role) => (
              <RoleRow key={role.id} view={view} role={role} withVoice={voice !== undefined} onImportVoice={() => setImportFor(role)} />
            ))}
          </tbody>
        </table>
      </div>
      {voice && importFor && <voice.ImportVoice onClose={() => setImportFor(undefined)} onImported={(next) => imported(importFor, next)} />}
    </Section>
  );
}

function RoleRow({ view, role, withVoice, onImportVoice }: { view: AgentRolesView; role: AgentRoleView; withVoice: boolean; onImportVoice(): void }) {
  const { ui, updateAgentRole, deleteAgentRole, setDefaultAgentRole, http } = useStore();
  const toast = useToast();
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState<string>();
  const name = draft ?? role.name;
  const problem = roleNameProblem(name);
  const playing = useVoicePlaying(`agent-role-voice:${role.id}`);
  const voices = view.voices;

  const act = (run: () => Promise<AgentRolesView>, done: string) => {
    setBusy(true);
    setFailed(undefined);
    run().then(
      () => {
        setDraft(undefined);
        setConfirming(false);
        toast(done);
      },
      (err: unknown) => setFailed(t("pages.roles.failed", { reason: errorText(err) })),
    ).finally(() => setBusy(false));
  };

  const saveName = () => act(() => updateAgentRole(role.id, { name: name.trim() }), t("pages.roles.nameSaved", { name: name.trim() }));

  const saveVoice = (value: string) => {
    // 默认角色的音色就是全局选中的那个：给它换音色等于换全局默认的那个
    const picked = voices?.find((voice) => voice.id === value);
    act(
      () => updateAgentRole(role.id, { voiceId: value === "" ? null : value }),
      picked ? t("pages.roles.voiceSaved", { name: role.name, voice: picked.name }) : t("pages.roles.voiceRestored", { name: role.name }),
    );
  };

  return (
    <tr className="role-row">
      {/* 默认角色用单选钮标（不写文字标签，免得把名字那一列挤歪）；点它 = 把这个角色设成默认 */}
      <td className="col-default">
        <input
          type="radio"
          name="role-default"
          checked={role.isDefault}
          disabled={busy || role.isDefault}
          aria-label={role.isDefault ? t("pages.roles.isDefault") : t("pages.roles.makeDefaultAria", { name: role.name })}
          onChange={() => act(() => setDefaultAgentRole(role.id), t("pages.roles.defaultChanged", { name: role.name }))}
        />
      </td>
      <td>
        <input
          className="input"
          value={name}
          disabled={busy}
          aria-label={`${role.name} · ${t("pages.roles.nameLabel")}`}
          aria-invalid={problem !== undefined}
          placeholder={t("pages.roles.namePlaceholder")}
          onChange={(e) => {
            setDraft(e.currentTarget.value);
            setFailed(undefined);
          }}
        />
        {problem && (
          <div className="field-error" role="alert">
            {problem}
          </div>
        )}
        {failed && (
          <div className="sys-note" role="alert">
            {failed}
          </div>
        )}
      </td>
      {/* 音色那一列只在语音插件在用时有；守护进程那边拿不到参考音色时写原因 */}
      {withVoice && (
        <td>
          {voices === undefined ? (
            <span className="muted agent-note">{view.voiceUnavailable ?? t("pages.roles.voiceNone")}</span>
          ) : (
            <VoiceSelect
              view={view}
              value={role.voiceId ?? ""}
              withDefault={!role.isDefault}
              disabled={busy}
              label={`${role.name} · ${t("pages.roles.voiceLabel")}`}
              onPick={saveVoice}
              onImport={onImportVoice}
            />
          )}
        </td>
      )}
      {/* 谁在用只写个数，是哪些 agent 悬停看（roleUsageText） */}
      <td className="muted" title={roleUsageText(ui, role)}>
        {roleUsageCount(role)}
      </td>
      <td>
        <div className="role-actions-cell">
          {/* "保存名字"只在名字改过之后才出现 */}
          {canSaveRoleName(role.name, name) && (
            <button type="button" className="btn primary small" disabled={busy} onClick={() => void saveName()}>
              {t("pages.roles.saveName")}
            </button>
          )}
          {role.voiceId !== undefined && (
            <button
              type="button"
              className="btn ghost small"
              disabled={busy}
              onClick={() => {
                // 原型里没有这段录音（地址是 undefined）：点了没声，不报错
                const url = http.referenceVoiceAudioUrl(role.voiceId!);
                if (url !== undefined) toggleVoice(`agent-role-voice:${role.id}`, url);
              }}
            >
              {playing ? t("pages.roles.stop") : t("pages.roles.listen")}
            </button>
          )}
          {!role.isDefault &&
            (confirming ? (
              <button type="button" className="btn ghost small danger" disabled={busy} onClick={() => act(() => deleteAgentRole(role.id), t("pages.roles.deleted", { name: role.name }))}>
                {t("pages.roles.confirmDelete")}
              </button>
            ) : (
              <button type="button" className="btn ghost small" disabled={busy} onClick={() => setConfirming(true)}>
                {t("pages.roles.delete")}
              </button>
            ))}
        </div>
      </td>
    </tr>
  );
}

/**
 * 新建角色：名字和音色在同一个框里一次设好（不选音色就跟当前默认音色）。音色下拉里选「导入新音色…」当场导入，
 * 导入成了重取一次角色表（新音色进下拉）、自动选上它。语音插件停用时只填名字
 */
function CreateRoleSection({ view, voice }: { view: AgentRolesView | undefined; voice: RoleVoiceSlot | undefined }) {
  const { createAgentRole, loadAgentRoles } = useStore();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [voiceId, setVoiceId] = useState("");
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const problem = roleNameProblem(name);
  const voices = view?.voices;

  const create = () => {
    setBusy(true);
    setFailed(undefined);
    createAgentRole({ name: name.trim(), voiceId: voice === undefined || voiceId === "" ? null : voiceId }).then(
      () => {
        toast(t("pages.roles.created", { name: name.trim() }));
        setName("");
        setVoiceId("");
        setOpen(false);
      },
      (err: unknown) => setFailed(t("pages.roles.failed", { reason: errorText(err) })),
    ).finally(() => setBusy(false));
  };

  const imported = (next: ReferenceVoice) => {
    setImporting(false);
    setBusy(true);
    // 先重取，新音色进了下拉的选项再选上它（不然下拉停在一个没有的选项上）
    loadAgentRoles().then(
      () => {
        setVoiceId(next.id);
        toast(t("pages.roles.voiceImportedPicked", { voice: next.name }));
      },
      (err: unknown) => setFailed(t("pages.roles.failed", { reason: errorText(err) })),
    ).finally(() => setBusy(false));
  };

  return (
    <Section
      title={t("pages.roles.createTitle")}
      extra={
        !open && (
          <button type="button" className="btn primary small" onClick={() => setOpen(true)}>
            {t("pages.roles.create")}
          </button>
        )
      }
    >
      <div className="muted agent-note">{voice ? t("pages.roles.createHint") : t("pages.roles.createHintNoVoice")}</div>
      {open && (
        <>
          <div className="agent-role-line">
            <label className="inline-field">
              <span>{t("pages.roles.nameLabel")}</span>
              <input
                className="input"
                value={name}
                disabled={busy}
                aria-label={t("pages.roles.nameLabel")}
                aria-invalid={problem !== undefined}
                placeholder={t("pages.roles.namePlaceholder")}
                onChange={(e) => {
                  setName(e.currentTarget.value);
                  setFailed(undefined);
                }}
              />
            </label>
            {voice && (
              <label className="inline-field">
                <span>{t("pages.roles.voiceLabel")}</span>
                {voices === undefined ? (
                  <span className="muted agent-note">{view?.voiceUnavailable ?? t("pages.roles.voiceNone")}</span>
                ) : (
                  <VoiceSelect view={view} value={voiceId} withDefault disabled={busy} label={t("pages.roles.voiceLabel")} onPick={setVoiceId} onImport={() => setImporting(true)} />
                )}
              </label>
            )}
          </div>
          {problem && (
            <pre className="field-error" role="alert">
              {problem}
            </pre>
          )}
          <div className="auth-actions role-create-actions">
            <button type="button" className="btn primary small" disabled={busy || !canCreateRoleName(name)} onClick={() => void create()}>
              {t("pages.roles.create")}
            </button>
            <button
              type="button"
              className="btn ghost small"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setFailed(undefined);
              }}
            >
              {t("pages.roles.cancel")}
            </button>
          </div>
          {failed && (
            <div className="sys-note" role="alert">
              {failed}
            </div>
          )}
        </>
      )}
      {voice && importing && <voice.ImportVoice onClose={() => setImporting(false)} onImported={imported} />}
    </Section>
  );
}

/**
 * 每个 agent 用哪个角色：也是一张规整的表（2026-10-23 用户："有哪些 agent、分别用的哪个音色、agent 当前状态也搞成另一个表格"，
 * 随后又说"显示角色就行了，不用显示角色名称和音色"）。列：agent（叫法，秘书那段是名字标签）｜角色（下拉：跟随默认 / 各个角色）｜当前状态（活动状态那个小圆点）。
 */
function AgentAssignmentSection({ view }: { view: AgentRolesView | undefined }) {
  return (
    <Section title={t("pages.roles.agentsTitle")}>
      <div className="muted agent-note">{t("pages.roles.agentsHint")}</div>
      {view && view.agents.length === 0 && <div className="page-placeholder">{t("pages.roles.agentsEmpty")}</div>}
      {view && view.agents.length > 0 && (
        <div className="tbl-scroll">
          <table className="tbl agent-role-table">
            <thead>
              <tr>
                <th className="col-agent">{t("pages.roles.colAgent")}</th>
                <th className="col-role">{t("pages.roles.colRole")}</th>
                <th className="col-status">{t("pages.roles.colStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {view.agents.map((entry) => (
                <AgentAssignmentRow key={entry.agentId} view={view} agentId={entry.agentId} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function AgentAssignmentRow({ view, agentId }: { view: AgentRolesView; agentId: string }) {
  const { ui, assignAgentRole } = useStore();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const entry = view.agents.find((item) => item.agentId === agentId);
  if (entry === undefined) return null;
  const { identity } = entry;
  const others = view.roles.filter((role) => !role.isDefault);
  const activity = agentActivity(ui, agentId);

  const pick = (value: string) => {
    setBusy(true);
    setFailed(undefined);
    assignAgentRole(agentId, value === "" ? null : value).then(
      () => toast(value === "" ? t("pages.roles.agentRestored") : t("pages.roles.agentSaved", { role: view.roles.find((role) => role.id === value)?.name ?? value })),
      (err: unknown) => setFailed(t("pages.roles.failed", { reason: errorText(err) })),
    ).finally(() => setBusy(false));
  };

  return (
    <tr>
      <td>
        <b>
          <NamedText text={entry.label} />
        </b>
        {entry.readOnly && <div className="hint">{entry.readOnly}</div>}
        {failed && (
          <div className="sys-note" role="alert">
            {failed}
          </div>
        )}
      </td>
      <td>
        <select className="input" value={identity.ownRoleId ?? ""} disabled={busy || entry.readOnly !== undefined} aria-label={t("pages.roles.colRole")} onChange={(e) => pick(e.currentTarget.value)}>
          <option value="">{followDefaultRoleLabel(identity.defaultName)}</option>
          {others.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
      </td>
      <td>
        <ActivityDot state={activity.state} note={activityNote(activity)} />
      </td>
    </tr>
  );
}

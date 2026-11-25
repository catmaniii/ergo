// 设置 · 角色与语音（471：原来的「角色与声音」「语音」两页并成这一页，用户："设置角色名称和音色是同时的，现在是分开的，有点割裂"）。
// 一个角色 = 名字 + 一段录音（返工时用户又说："你就上传一个音频文件，然后直接输一个角色名就够了，没必要中间再转一次"）：
// 不再有单独起名的"音色"、音色下拉、音色库。设很多个角色，每个 agent 选一个，选中就同时启用它的名字和声音。从上到下：
// 1. 角色表：默认（单选）｜角色名｜声音｜谁在用｜操作。声音那一格是语音插件画的（多长、试听、换一段 / 上传录音）；
// 2. 新建角色：名字 + 录音文件（可选，不传就跟默认角色的声音），"新建角色"一步完成（守护进程导入录音、建角色，一起成一起不成）；
// 3. 每个 agent 用哪个角色；
// 4–6. 没有角色在用的录音（有才出现）、识别和合成、播放：语音插件画的。
// 插件边界（ADR-0027）：角色（名字）是内核的，录音归语音插件。插件在用时登记一条 roleVoice（声音那一格、新建角色的录音文件、下面几块），
// 有它才有声音那一列；插件停用时这一页照样能设角色的名字，声音那一列和下面几块都不出现，守护进程给的 voiceUnavailable 照旧写在下面。
// 默认角色的名字就是设置顶上那个全局名字、录音就是全局选中的那段：这一页改默认角色等于改那两样，不会两边打架。
// 删一个还有 agent 在用的角色会被拒（400，说清是谁在用）；删除按钮要点两下；删掉的角色自己的录音留着（475），列在没有角色在用的录音里。
// 旧地址 #/more/voice（书签、体检、待办、文档里的链接）认作这一页（app/route-hash.ts 的 RENAMED_MORE_PAGES）。
import { useCallback, useEffect, useState } from "react";
import { useStore } from "../../app/store.tsx";
import { type RoleVoiceSlot, usePlugins } from "../../plugins/api.ts";
import {
  agentActivity,
  activityNote,
  type AgentRoleView,
  type AgentRolesView,
  canCreateRoleName,
  canSaveRoleName,
  followDefaultRoleLabel,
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
 * 打开时经状态层取一次（App 里也取过一回）；每次改完接口回的是整份，直接换掉。
 */
export function RolesPage() {
  const { ui, loadAgentRoles } = useStore();
  // 语音插件在用时登记的那一条（声音那一格、新建角色的录音文件、下面几块）；停用了是 undefined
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
      <RoleTableSection view={view} voice={voice} />
      <CreateRoleSection voice={voice} />
      <AgentAssignmentSection view={view} />
      {failed && <div className="sys-note">{failed}</div>}
      {!view && !failed && <div className="muted">{t("pages.roles.loading")}</div>}
      {view?.voiceUnavailable && <div className="hint">{view.voiceUnavailable}</div>}
      {voice && <voice.Sections view={view} />}
    </>
  );
}

/**
 * 角色表：一张规整的表（2026-10-23 用户："做成规整的表格，现在都没对齐，太随意了"）。
 * 列：默认（单选钮，点哪个哪个就是默认角色）｜角色（名字输入框）｜声音（语音插件画；插件停用时没有这一列）｜谁在用（个数，悬停看是哪些）｜操作。
 * 默认角色**不写文字标签**（用户："默认角色不要用文字来标注，用文字标注让默认角色的名称栏和其它角色的名称栏对不齐了"）——
 * 单独一列放单选钮，每行的名字框都在同一竖线上。导出给测试（test/pages/roles-page.test.ts：给一份角色表直接画）
 */
export function RoleTableSection({ view, voice }: { view: AgentRolesView | undefined; voice: RoleVoiceSlot | undefined }) {
  return (
    <Section title={t("pages.roles.tableTitle")}>
      <div className="muted agent-note">{voice ? t("pages.roles.tableHint") : t("pages.roles.tableHintNoVoice")}</div>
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
          <tbody>{view?.roles.map((role) => <RoleRow key={role.id} view={view} role={role} voice={voice} />)}</tbody>
        </table>
      </div>
    </Section>
  );
}

function RoleRow({ view, role, voice }: { view: AgentRolesView; role: AgentRoleView; voice: RoleVoiceSlot | undefined }) {
  const { ui, updateAgentRole, deleteAgentRole, setDefaultAgentRole } = useStore();
  const toast = useToast();
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState<string>();
  const name = draft ?? role.name;
  const problem = roleNameProblem(name);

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
      {/* 声音那一格是语音插件画的（多长、试听、换一段 / 上传录音），插件停用时没有这一列 */}
      {voice && (
        <td className="role-voice-td">
          <voice.Cell view={view} role={role} />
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
 * 新建角色：名字 + 录音文件（可选，语音插件画的那一格），"新建角色"一步完成——带录音时守护进程先导入再建，导入不成角色也不建；
 * 不传录音就跟默认角色的声音。语音插件停用时只填名字
 */
function CreateRoleSection({ voice }: { voice: RoleVoiceSlot | undefined }) {
  const { createAgentRole } = useStore();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File>();
  // 建好一个之后换一个新的录音框（文件框清不掉选过的文件，只能换一个）
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const problem = roleNameProblem(name);
  const audio = voice === undefined ? undefined : file;

  const create = () => {
    setBusy(true);
    setFailed(undefined);
    createAgentRole({ name: name.trim(), ...(audio === undefined ? {} : { audio }) }).then(
      () => {
        toast(audio === undefined ? t("pages.roles.created", { name: name.trim() }) : t("pages.roles.createdWithRecording", { name: name.trim() }));
        setName("");
        setFile(undefined);
        setRound((n) => n + 1);
        setOpen(false);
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
            {voice && <voice.Pick key={round} file={file} onFile={setFile} disabled={busy} />}
          </div>
          {problem && (
            <pre className="field-error" role="alert">
              {problem}
            </pre>
          )}
          <div className="auth-actions role-create-actions">
            <button type="button" className="btn primary small" disabled={busy || !canCreateRoleName(name)} onClick={() => void create()}>
              {busy && audio !== undefined ? t("pages.roles.creatingWithRecording") : t("pages.roles.create")}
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

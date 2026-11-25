// 设置 · 角色与语音里语音插件画的几块（471：「角色与声音」「语音」两页并成一页「角色与语音」；页面是核心的 pages/more/RolesPage.tsx，
// 经 roleVoice 插槽放进去，插件停用时都不出现）。返工后一个角色 = 名字 + 一段录音（用户："你就上传一个音频文件，然后直接输一个角色名就够了，
// 没必要中间再转一次"）：不再有单独起名的"音色"、音色下拉、音色库。这里画的：
// - 角色表"声音"那一格（RoleVoiceCell）：有自己的录音写多长（截过的写"从 2 分 10 秒的录音里截了开头 14.6 秒"，472）、逐字稿小字一行
//   （太长省略，悬停看全文）、试听、换一段；没有自己的录音写"跟默认角色的声音"、上传录音；默认角色没有录音写"还没有录音（agent 只发文字）"。
//   换一段、上传录音弹一个选录音文件的框（RecordingUpload，说明照 472 的导入说明），成了这个角色当场用上（守护进程一步做完：导入、用上；
//   旧的那段留着，475）。框里选文件下面还有"或者用以前的录音"（475，有没有角色在用的录音才出现）：每段试听、「用这段」——
//   就是改这个角色用哪段录音（store 的 updateAgentRole，默认角色 = 换成全局选中的那段），不用再传一遍；用户："那只是二狗跟那个新的文件关联上了，
//   小满那个声音文件还在，我下次还可以把它导入进来，关键别的角色呀"；
// - 新建角色框里的录音文件（RoleRecordingPick）：只选文件，核心建角色时一起交上去，不传就跟默认角色的声音；
// - 下面几块（VoiceSections）：以前导入、换下来、删掉的角色留下的，现在没有角色在用的录音（有才出现：试听、删除、用它建一个角色——
//   不让它们不声不响地没了；给已有的角色用走上面那个框）；
//   识别和合成（两个模型的状态、组件没装时的"要先装…· 去装 ›"）；播放（"自动播放 agent 的语音"开关）。
// 识别引擎显示成一个选项（单选），清单由守护进程给，现在只有在用的那一项（faster-whisper 或 Fun-ASR Nano）、选中，选不了别的。
// 两个模型的状态：打开页面时经 HTTP 取一次（/api/voice-models，并进状态层），之后的变化经活动状态频道推来（UiState.voiceModels）。
// 录音就是核心取回的角色表里那一份（AgentRolesView.voices：页面由守护进程提供时是数据目录里的，演示页是原型的假数据）；
// 改了录音回的是整份角色表（store 的 setAgentRoleVoice、updateAgentRole、createAgentRole），删老录音之后核心重取一次。
import { useEffect, useState } from "react";
import { useStore } from "../../app/store.tsx";
import { toggleVoice, useVoicePlaying } from "../../app/page-voice.ts";
import {
  type AgentRoleView,
  type AgentRolesView,
  canCreateRoleName,
  COMPONENT_FEATURES,
  recordingSummary,
  referenceVoiceImportHint,
  type ReferenceVoice,
  roleNameProblem,
  roleRecording,
  roleRecordingSavedNote,
  t,
  unusedRecordings,
  type VoiceModelState,
  type VoiceModelsView,
  voiceModelSummary,
} from "../../state/index.ts";
import { Section, Sheet } from "../../ui/common.tsx";
import { ComponentMissing, useComponentGate } from "../../ui/component-gate.tsx";
import { useToast } from "../../ui/toast.tsx";
import { timeLabel } from "../../util/time.ts";
import type { RoleVoiceCellProps, RoleVoicePickProps, RoleVoiceSectionsProps } from "../api.ts";
import { AutoplaySwitch } from "./AutoplaySwitch.tsx";

/** 录音文件收哪些（守护进程用本机 ffmpeg 转成 WAV） */
const AUDIO_ACCEPT = "audio/*,.wav,.mp3,.m4a,.aac,.opus,.ogg,.flac,.webm";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** 试听一段录音（参考录音本身）：再点一下停；原型里没有录音本身，说一句 */
function useListen(key: string, voiceId: string | undefined) {
  const { http } = useStore();
  const toast = useToast();
  const playing = useVoicePlaying(key);
  const play = () => {
    if (voiceId === undefined) return;
    const url = http.referenceVoiceAudioUrl(voiceId);
    if (url) toggleVoice(key, url);
    else toast(t("pages.voice.noAudioInPrototype"));
  };
  return { playing, play };
}

/** 角色表"声音"那一格：有自己的录音写多长、逐字稿、试听、换一段；没有的写跟默认角色的声音（默认角色写还没有录音）、上传录音 */
export function RoleVoiceCell({ view, role }: RoleVoiceCellProps) {
  const [uploading, setUploading] = useState(false);
  const recording = roleRecording(view, role);
  const { playing, play } = useListen(`agent-role-voice:${role.id}`, recording?.id);
  // 语音插件在用、守护进程那边却拿不到录音（voiceUnavailable）：写原因，什么都改不了
  if (view.voices === undefined) return <span className="muted agent-note">{view.voiceUnavailable}</span>;
  return (
    <div className="role-voice-cell">
      {recording ? (
        <>
          <div className="role-voice-line">{recordingSummary(recording)}</div>
          {/* 逐字稿小字一行，长了省略，悬停看全文 */}
          <div className="muted role-voice-text" title={recording.referenceText}>
            {t("pages.voice.transcriptLine", { text: recording.referenceText })}
          </div>
        </>
      ) : (
        <div className="muted role-voice-line">{role.isDefault ? t("pages.voice.noRecording") : t("pages.voice.followsDefault")}</div>
      )}
      <div className="role-voice-actions">
        {recording && (
          <button type="button" className="btn ghost small" onClick={play}>
            {playing ? t("pages.voice.stop") : t("pages.voice.listen")}
          </button>
        )}
        <button type="button" className="btn ghost small" onClick={() => setUploading(true)}>
          {recording ? t("pages.voice.replace") : t("pages.voice.upload")}
        </button>
      </div>
      {uploading && <RecordingUpload view={view} role={role} replacing={recording !== undefined} onClose={() => setUploading(false)} />}
    </div>
  );
}

/**
 * 给角色上传 / 换一段录音的框：选录音文件（不用起名），成了这个角色当场用上；
 * 下面"或者用以前的录音"（有没有角色在用的录音才出现）：点「用这段」这个角色当场用上那段。两样都是原来那段留着（475）
 */
function RecordingUpload({ view, role, replacing, onClose }: { view: AgentRolesView; role: AgentRoleView; replacing: boolean; onClose(): void }) {
  const { setAgentRoleVoice, updateAgentRole } = useStore();
  const toast = useToast();
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = (save: () => Promise<AgentRolesView>, done: (next: AgentRolesView) => string) => {
    setBusy(true);
    setError(undefined);
    save().then(
      (next) => {
        toast(done(next));
        onClose();
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  const submit = () => {
    if (!file) return;
    run(
      () => setAgentRoleVoice(role.id, file),
      (next) => {
        const updated = next.roles.find((item) => item.id === role.id);
        const recording = updated === undefined ? undefined : roleRecording(next, updated);
        return recording === undefined ? t("pages.voice.recordingSaved", { name: role.name }) : roleRecordingSavedNote(role.name, recording);
      },
    );
  };
  // 用一段以前的录音：只改这个角色用哪段（默认角色 = 换成全局选中的那段），不用再传一遍
  const reuse = (voice: ReferenceVoice) => run(() => updateAgentRole(role.id, { voiceId: voice.id }), () => t("pages.voice.reused", { name: role.name }));
  return (
    <Sheet title={replacing ? t("pages.voice.replaceTitle", { name: role.name }) : t("pages.voice.uploadTitle", { name: role.name })} onClose={onClose} center>
      <label className="field">
        <span>{t("pages.voice.audio")}</span>
        <input type="file" accept={AUDIO_ACCEPT} disabled={busy} onChange={(e) => setFile(e.target.files?.[0])} />
      </label>
      <div className="hint">{referenceVoiceImportHint()}</div>
      <EarlierRecordings view={view} role={role} replacing={replacing} busy={busy} onUse={reuse} />
      {error && <div className="sys-note">{error}</div>}
      <div className="auth-actions">
        <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
          {t("pages.voice.cancel")}
        </button>
        <button type="button" className="btn primary" disabled={file === undefined || busy} onClick={submit}>
          {busy ? t("pages.voice.importing") : t("pages.voice.uploadConfirm")}
        </button>
      </div>
    </Sheet>
  );
}

/**
 * 换一段 / 上传录音框里的"或者用以前的录音"（475）：现在没有角色在用的录音（就是页面下方「没有角色在用的录音」那几段），没有就不出现。
 * 每段一行：怎么称呼（和下面那一块一样写）、多长、逐字稿一小行（长了省略，悬停看全文）、试听、用这段
 */
function EarlierRecordings({ view, role, replacing, busy, onUse }: { view: AgentRolesView; role: AgentRoleView; replacing: boolean; busy: boolean; onUse(voice: ReferenceVoice): void }) {
  const list = unusedRecordings(view);
  if (list.length === 0) return null;
  return (
    <div className="voice-reuse">
      <div className="voice-sub-head">{t("pages.voice.reuseTitle")}</div>
      <div className="muted">{replacing ? t("pages.voice.reuseHintReplace", { name: role.name }) : t("pages.voice.reuseHint", { name: role.name })}</div>
      {list.map((voice) => (
        <EarlierRecordingRow key={voice.id} voice={voice} busy={busy} onUse={() => onUse(voice)} />
      ))}
    </div>
  );
}

function EarlierRecordingRow({ voice, busy, onUse }: { voice: ReferenceVoice; busy: boolean; onUse(): void }) {
  const { playing, play } = useListen(`reference-voice:${voice.id}`, voice.id);
  return (
    <div className="voice-reuse-row">
      <div className="voice-reuse-info">
        <b>{voice.name}</b>
        <div className="muted">{recordingSummary(voice)}</div>
        <div className="muted voice-reuse-text" title={voice.referenceText}>
          {t("pages.voice.transcriptLine", { text: voice.referenceText })}
        </div>
      </div>
      <div className="voice-ref-actions">
        <button type="button" className="btn ghost small" onClick={play}>
          {playing ? t("pages.voice.stop") : t("pages.voice.listen")}
        </button>
        <button type="button" className="btn primary small" disabled={busy} onClick={onUse}>
          {t("pages.voice.useThis")}
        </button>
      </div>
    </div>
  );
}

/** 新建角色框里的录音文件：只选文件，核心建角色时一起交上去；不选就跟默认角色的声音 */
export function RoleRecordingPick({ onFile, disabled }: RoleVoicePickProps) {
  return (
    <label className="inline-field role-recording-pick">
      <span>{t("pages.voice.pickLabel")}</span>
      <input type="file" accept={AUDIO_ACCEPT} disabled={disabled} aria-label={t("pages.voice.pickLabel")} onChange={(e) => onFile(e.target.files?.[0])} />
      <small className="muted">{t("pages.voice.pickHint")}</small>
    </label>
  );
}

/** 角色那几块下面的：没有角色在用的录音（有才出现）、识别和合成、播放 */
export function VoiceSections({ view }: RoleVoiceSectionsProps) {
  return (
    <>
      <UnusedRecordings view={view} />
      <VoiceModels />
      <Section title={t("pages.voice.playback")}>
        <AutoplaySwitch />
      </Section>
    </>
  );
}

/** 以前导入、现在没有角色在用的录音：只在有的时候出现。试听、删除、用它建一个角色 */
function UnusedRecordings({ view }: RoleVoiceSectionsProps) {
  const list = unusedRecordings(view);
  if (list.length === 0) return null;
  return (
    <Section title={t("pages.voice.unusedTitle")}>
      <div className="muted">{t("pages.voice.unusedHint")}</div>
      {list.map((voice) => (
        <UnusedRecordingRow key={voice.id} voice={voice} />
      ))}
    </Section>
  );
}

/** 一段没有角色在用的录音：名字（以前导入时起的）、多长、什么时候导入的、逐字稿；试听、用它建一个角色（填名字就建）、删除（点两下） */
function UnusedRecordingRow({ voice }: { voice: ReferenceVoice }) {
  const { http, createAgentRole, loadAgentRoles } = useStore();
  const toast = useToast();
  const { playing, play } = useListen(`reference-voice:${voice.id}`, voice.id);
  const [confirming, setConfirming] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const problem = roleNameProblem(name);

  const remove = () => {
    setBusy(true);
    http
      .removeReferenceVoice(voice.id)
      .then(
        () => {
          toast(t("pages.voice.removed", { name: voice.name }));
          return loadAgentRoles();
        },
        (err: unknown) => toast(t("pages.voice.failed", { reason: errorText(err) })),
      )
      .finally(() => setBusy(false));
  };

  const makeRole = () => {
    setBusy(true);
    createAgentRole({ name: name.trim(), voiceId: voice.id }).then(
      () => toast(t("pages.voice.roleMade", { name: name.trim() })),
      (err: unknown) => {
        setBusy(false);
        toast(t("pages.voice.failed", { reason: errorText(err) }));
      },
    );
  };

  return (
    <div className="skill-row voice-ref-row">
      <div>
        <b>{voice.name}</b>
        <div className="muted">
          {recordingSummary(voice)}
          {voice.importedAt ? ` · ${t("pages.voice.importedAt", { time: timeLabel(voice.importedAt) })}` : ""}
        </div>
        <div className="muted voice-ref-text">{t("pages.voice.transcriptLine", { text: voice.referenceText })}</div>
        {naming && (
          <div className="voice-make-role">
            <input
              className="input"
              value={name}
              disabled={busy}
              aria-label={t("pages.voice.roleNameLabel")}
              aria-invalid={problem !== undefined}
              placeholder={t("pages.voice.roleNamePlaceholder")}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <button type="button" className="btn primary small" disabled={busy || !canCreateRoleName(name)} onClick={makeRole}>
              {t("pages.voice.makeRoleConfirm")}
            </button>
            <button type="button" className="btn ghost small" disabled={busy} onClick={() => setNaming(false)}>
              {t("pages.voice.cancel")}
            </button>
            {problem && (
              <div className="field-error" role="alert">
                {problem}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="voice-ref-actions">
        <button type="button" className="btn ghost small" onClick={play}>
          {playing ? t("pages.voice.stop") : t("pages.voice.listen")}
        </button>
        {!naming && (
          <button type="button" className="btn ghost small" disabled={busy} onClick={() => setNaming(true)}>
            {t("pages.voice.makeRole")}
          </button>
        )}
        {confirming ? (
          <button type="button" className="btn danger small" disabled={busy} onClick={remove}>
            {t("pages.voice.confirmDelete")}
          </button>
        ) : (
          <button type="button" className="link danger-text" disabled={busy} onClick={() => setConfirming(true)}>
            {t("pages.voice.delete")}
          </button>
        )}
      </div>
    </div>
  );
}

/** 识别和合成：两个模型的状态；组件没装时各写一行"要先装…· 去装 ›" */
function VoiceModels() {
  const { ui, loadVoiceModels } = useStore();
  const [modelsError, setModelsError] = useState<string>();
  const models = ui.voiceModels;

  // 两个模型的状态：打开页面时取一次，之后的变化推来
  useEffect(() => {
    loadVoiceModels().then(
      () => setModelsError(undefined),
      (err: unknown) => setModelsError(errorText(err)),
    );
  }, [loadVoiceModels]);

  // 语音识别、语音合成的组件没装（别处也没有）时各写一行"要先装…· 去装 ›"
  const asrOff = useComponentGate(COMPONENT_FEATURES.voiceInput);
  const ttsOff = useComponentGate(COMPONENT_FEATURES.voiceReply);
  const modelsPending = !models && <div className="muted">{modelsError ? t("pages.voice.modelsFailed", { reason: modelsError }) : t("pages.voice.modelsLoading")}</div>;

  return (
    <Section title={t("pages.voice.models")}>
      <div className="voice-sub-head">{t("pages.voice.recognition")}</div>
      <div className="muted">{t("pages.voice.recognitionHint")}</div>
      {asrOff && <ComponentMissing gate={asrOff} />}
      {models ? <RecognizerEngines models={models} /> : modelsPending}
      <div className="voice-sub-head">{t("pages.voice.synthesis")}</div>
      <div className="muted">{t("pages.voice.synthesisHint")}</div>
      {ttsOff && <ComponentMissing gate={ttsOff} />}
      {models ? (
        <div className="skill-row voice-model-row">
          <div>
            <b>audio.cpp</b>
            <ModelStatus state={models.speech} />
          </div>
        </div>
      ) : (
        modelsPending
      )}
    </Section>
  );
}

/** 识别引擎：单选，清单由守护进程给（现在只有在用的那一项）；选中的旁边是识别模型的状态 */
function RecognizerEngines({ models }: { models: VoiceModelsView }) {
  return (
    <div className="voice-engines" role="radiogroup" aria-label={t("pages.voice.engines")}>
      {models.recognizerEngines.map((engine) => (
        <label key={engine} className="check-row radio-row">
          <input type="radio" name="recognizer-engine" value={engine} checked={engine === models.recognizerEngine} readOnly />
          <span>
            <b>{engine}</b>
            {engine === models.recognizerEngine && <ModelStatus state={models.recognizer} />}
          </span>
        </label>
      ))}
      {models.recognizerEngines.length === 1 && <div className="muted">{t("pages.voice.onlyEngine")}</div>}
    </div>
  );
}

/** 小签的样子：已就绪绿、等待和加载中蓝、没开和出错红、已卸载灰 */
const TONE_CHIP = { ok: "chip-ok", pending: "chip-op", problem: "chip-no", idle: "chip-quiet" } as const;

/** 一个模型的状态：小签（加载中、已就绪……）加说明（用的模型、设备、加载耗时；没开、出错的原因） */
function ModelStatus({ state }: { state: VoiceModelState }) {
  const summary = voiceModelSummary(state);
  return (
    <div className="voice-model-status">
      <span className={`chip ${TONE_CHIP[summary.tone]}`}>{summary.label}</span>
      <span className="muted">{summary.detail}</span>
    </div>
  );
}

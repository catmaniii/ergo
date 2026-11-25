// 设置 · 角色与语音里语音插件画的几块（471：「角色与声音」「语音」两页并成一页「角色与语音」。页面是核心的 pages/more/RolesPage.tsx：
// 角色表、新建角色、每个 agent 用哪个角色在核心，名字照常在那里设；下面这几块经 roleVoice 插槽放进去，插件停用时都不出现）。从上到下：
// - 音色库（VoiceLibrary）：导入过的参考音色，试听（参考录音本身）、删除，每一条写哪些角色在用；顶上"＋ 导入参考音色"。
//   原来的"用这个"去掉了：默认角色的音色就是全局选中的那个，在角色表里给默认角色换音色就是它。
//   删一个还有角色在用的音色照守护进程原来的规矩：删得掉，用它的角色退回跟默认音色（全局选中的被删了退回最早导入的那条）。
//   参考音色是个人数据，存在数据目录里；导入收 WAV、MP3、M4A、AAC、OPUS、OGG、FLAC、WebM 等常见音频（守护进程用本机 ffmpeg 转成 WAV），
//   逐字稿不用自己写：导入时自动识别，识别中显示"正在转换并识别逐字稿…"，成了直接列出来、失败显示原因；
//   不列出 audio.cpp 自带的音色库，要用其中某个就在这里导入；
// - 识别和合成（VoiceModels）：识别引擎显示成一个选项（单选），清单由守护进程给，现在只有在用的那一项（faster-whisper 或 Fun-ASR Nano）、
//   选中，选不了别的；旁边是识别模型的状态（用的模型、设备、加载中 / 已就绪 / 出错……），以后加引擎时再加切换和存储。
//   合成模型（本机 LSM 托管的 audio.cpp）的状态。语音识别、语音合成的组件没装（别处也没有）时，那一块写一行"要先装「X」· 去装 ›"，
//   点了去设置 · 组件；
// - 播放："自动播放 agent 的语音"开关（行为不变）。
// 导入框（ImportVoice）也由这里给：角色表、新建角色里音色下拉最后的「导入新音色…」弹出的是它，音色库顶上的按钮也是它。
// 两个模型的状态：打开页面时经 HTTP 取一次（/api/voice-models，并进状态层），之后的变化经活动状态频道推来（UiState.voiceModels）。
// 参考音色就是核心取回的角色表里那一份（AgentRolesView.voices：页面由守护进程提供时是数据目录里的，演示页是原型的假数据）；
// 导入、删除之后叫核心重取（onVoicesChanged），角色表里的音色下拉和这里一起变。
import { useEffect, useState } from "react";
import { useStore } from "../../app/store.tsx";
import { toggleVoice, useVoicePlaying } from "../../app/page-voice.ts";
import {
  COMPONENT_FEATURES,
  REFERENCE_VOICE_MAX_MS,
  REFERENCE_VOICE_MIN_MS,
  REFERENCE_VOICE_NAME_MAX,
  type ReferenceVoice,
  type VoiceModelState,
  type VoiceModelsView,
  t,
  voiceModelSummary,
  voiceUsageText,
} from "../../state/index.ts";
import { Section, Sheet } from "../../ui/common.tsx";
import { ComponentMissing, useComponentGate } from "../../ui/component-gate.tsx";
import { useToast } from "../../ui/toast.tsx";
import { timeLabel } from "../../util/time.ts";
import type { RoleVoiceImportProps, RoleVoiceSectionsProps } from "../api.ts";
import { AutoplaySwitch } from "./AutoplaySwitch.tsx";

/** 角色那几块下面的三块：音色库、识别和合成、播放 */
export function VoiceSections({ view, onVoicesChanged }: RoleVoiceSectionsProps) {
  return (
    <>
      <VoiceLibrary view={view} onVoicesChanged={onVoicesChanged} />
      <VoiceModels />
      <Section title={t("pages.voice.playback")}>
        <AutoplaySwitch />
      </Section>
    </>
  );
}

/** 音色库：导入过的参考音色（角色表里那一份），试听、删除，写哪些角色在用；顶上"＋ 导入参考音色" */
function VoiceLibrary({ view, onVoicesChanged }: RoleVoiceSectionsProps) {
  const { http } = useStore();
  const toast = useToast();
  const [importing, setImporting] = useState(false);
  // 语音插件在用、守护进程那边却拿不到参考音色时（voiceUnavailable，核心在页面上写了原因）没有这一份
  const voices = view?.voices;

  const remove = (voice: ReferenceVoice) =>
    http.removeReferenceVoice(voice.id).then(
      () => {
        toast(t("pages.voice.removed", { name: voice.name }));
        onVoicesChanged();
      },
      (err: unknown) => toast(t("pages.voice.failed", { reason: err instanceof Error ? err.message : String(err) })),
    );

  return (
    <Section
      title={t("pages.voice.library")}
      extra={
        <button type="button" className="btn primary small" onClick={() => setImporting(true)}>
          {t("pages.voice.importButton")}
        </button>
      }
    >
      <div className="muted">{t("pages.voice.libraryIntro")}</div>
      {voices && voices.length === 0 && <div className="page-placeholder">{t("pages.voice.noReference")}</div>}
      {voices?.map((voice) => (
        <VoiceRow key={voice.id} voice={voice} usage={voiceUsageText(view, voice.id)} onRemove={() => void remove(voice)} />
      ))}
      <div className="hint">{t("pages.voice.libraryHint")}</div>
      {importing && (
        <ImportVoice
          onClose={() => setImporting(false)}
          onImported={(voice) => {
            setImporting(false);
            toast(t("pages.voice.imported", { name: voice.name }));
            onVoicesChanged();
          }}
        />
      )}
    </Section>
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
      (err: unknown) => setModelsError(err instanceof Error ? err.message : String(err)),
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

/** 音色库里的一条：名字、时长、导入时间、逐字稿、哪些角色在用；试听、删除（点两下） */
function VoiceRow({ voice, usage, onRemove }: { voice: ReferenceVoice; usage: string; onRemove(): void }) {
  const { http } = useStore();
  const toast = useToast();
  const playKey = `reference-voice:${voice.id}`;
  const playing = useVoicePlaying(playKey);
  const [confirming, setConfirming] = useState(false);
  const play = () => {
    const url = http.referenceVoiceAudioUrl(voice.id);
    if (url) toggleVoice(playKey, url);
    else toast(t("pages.voice.noAudioInPrototype"));
  };
  return (
    <div className="skill-row voice-ref-row">
      <div>
        <b>{voice.name}</b>
        <div className="muted">
          {voice.durationMs > 0 ? t("pages.voice.seconds", { seconds: (voice.durationMs / 1000).toFixed(1) }) : t("pages.voice.durationUnknown")}
          {voice.importedAt ? ` · ${t("pages.voice.importedAt", { time: timeLabel(voice.importedAt) })}` : ""}
        </div>
        <div className="muted voice-ref-text">{t("pages.voice.transcriptLine", { text: voice.referenceText })}</div>
        <div className="muted voice-ref-usage">{usage}</div>
      </div>
      <div className="voice-ref-actions">
        <button type="button" className="btn ghost small" onClick={play}>
          {playing ? t("pages.voice.stop") : t("pages.voice.listen")}
        </button>
        {confirming ? (
          <button type="button" className="btn danger small" onClick={onRemove}>
            {t("pages.voice.confirmDelete")}
          </button>
        ) : (
          <button type="button" className="link danger-text" onClick={() => setConfirming(true)}>
            {t("pages.voice.delete")}
          </button>
        )}
      </div>
    </div>
  );
}

/** 导入新音色的框：名字 + 录音文件（逐字稿自动识别）；导入成了交回新的参考音色（谁打开的谁接着用：音色库刷新、角色当场用上） */
export function ImportVoice({ onClose, onImported }: RoleVoiceImportProps) {
  const { http } = useStore();
  const [name, setName] = useState("");
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // 逐字稿不用自己写（导入时自动识别），名字和录音有就能导
  const ready = name.trim() !== "" && file !== undefined && !busy;
  const submit = () => {
    if (!file) return;
    setBusy(true);
    setError(undefined);
    http.importReferenceVoice({ name: name.trim(), audio: file }).then(onImported, (err: unknown) => {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    });
  };
  return (
    <Sheet title={t("pages.voice.importTitle")} onClose={onClose} center>
      <label className="field">
        <span>{t("pages.voice.name")}</span>
        <input value={name} maxLength={REFERENCE_VOICE_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder={t("pages.voice.namePlaceholder")} />
      </label>
      <label className="field">
        <span>{t("pages.voice.audio")}</span>
        <input type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.opus,.ogg,.flac,.webm" onChange={(e) => setFile(e.target.files?.[0])} />
      </label>
      <div className="hint">
        {t("pages.voice.importHint", { min: REFERENCE_VOICE_MIN_MS / 1000, max: REFERENCE_VOICE_MAX_MS / 1000 })}
      </div>
      {error && <div className="sys-note">{error}</div>}
      <div className="auth-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          {t("pages.voice.cancel")}
        </button>
        <button type="button" className="btn primary" disabled={!ready} onClick={submit}>
          {busy ? t("pages.voice.importing") : t("pages.voice.import")}
        </button>
      </div>
    </Sheet>
  );
}

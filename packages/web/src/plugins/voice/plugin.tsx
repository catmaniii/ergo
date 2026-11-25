// 语音插件的网页这一半（ADR-0027 的网页插槽；守护进程那一半是 packages/daemon/src/voice/plugin.ts）。
// 插件名和守护进程的一样（voice）：守护进程报它在运行就装，停用了、没装上就停。登记的：
// - 输入框的语音模式（composerVoice，VoiceInput.tsx：输入框右边的"文字 / 语音"切换，语音模式下"按住 说话"）；
// - 后台部件"自动播放 agent 的语音"（background，Autoplay.tsx）；
// - 设置 · 角色与语音里语音的那几块（roleVoice，VoicePage.tsx，471 起：「角色与声音」「语音」两页并成一页，页面是核心的；
//   一个角色 = 名字 + 一段录音）：角色表"声音"那一格（多长、试听、换一段 / 上传录音）、新建角色框里的录音文件、
//   角色那几块下面的没有角色在用的录音、识别和合成、播放（"自动播放"开关）。
// 停用时：输入框里没有话筒、一律打字（浏览器里记着的语音模式留着，启用回来照旧）；新到的 agent 语音不自动播放；设置 · 角色与语音里
// 只剩名字相关的部分（角色表没有声音那一列，新建角色只填名字，下面几块都不出现）。历史里的语音气泡（ui/conversation/VoiceBubble.tsx）是核心的：照样显示识别出的文字，
// 录音和合成好的音频照样点着听（只是读文件）。鸿蒙 App 的原生录音器不动，网页照插件的状况决定用不用。
// 录音、播放的底层（app/voice-session.ts、voice-recorder.ts、voice-native-recorder.ts、page-voice.ts 的播放器……）留在核心：
// 浏览的悬浮按钮上按住说话（内置浏览器插件）也用同一套录音器，插件之间不互相 import。
import { t } from "../../state/index.ts";
import type { WebPluginDefinition } from "../api.ts";
import { AgentVoiceAutoplay } from "./Autoplay.tsx";
import { VoiceInput } from "./VoiceInput.tsx";
import { RoleRecordingPick, RoleVoiceCell, VoiceSections } from "./VoicePage.tsx";

export const voiceWebPlugin: WebPluginDefinition = {
  name: "voice",
  get title() {
    return t("ui.plugins.voice.title");
  },
  owns: { composerVoice: ["voice"], background: ["voice-autoplay"], roleVoice: ["voice"] },
  // 设置 · 插件里列的网页上的栏目
  get brings() {
    return [t("ui.plugins.voice.brings.holdToTalk"), t("ui.plugins.voice.brings.autoplay"), t("ui.plugins.voice.brings.settings")];
  },
  setup(ctx) {
    ctx.register("composerVoice", { id: "voice", Input: VoiceInput });
    ctx.register("background", { id: "voice-autoplay", Run: AgentVoiceAutoplay });
    ctx.register("roleVoice", { id: "voice", Cell: RoleVoiceCell, Pick: RoleRecordingPick, Sections: VoiceSections });
  },
};

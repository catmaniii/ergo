// 语音相关的名字里属于数据契约的：会话里的调用记录、历史分页按它认，语音插件停用了也照样认得。
// 发语音工具本身（说明、参数、结果）是语音插件的（voice/send-voice.ts、voice/push-voice.ts、voice/texts.ts）。

/** "发语音"工具，和它在调用记录里的名字：历史分页按它带上这次调用建出的 agent 语音，秘书的通知里写它 */
export const SEND_VOICE_TOOL = "send_voice";

/** "往主线发语音"工具（定时、事件触发的任务运行时用），和它在调用记录里的名字：任务做完的通知、执行它的 agent 的系统提示里写它 */
export const PUSH_VOICE_TOOL = "push_voice";

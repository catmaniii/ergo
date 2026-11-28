// 远程接手（488）：agent 在 ego 浏览器里遇到要用户动手的页面时，请用户在手机上看着那一页亲手点、拖、输字，二狗把手势转过去，
// agent 停着等。别处只从这里取东西。
export { phoneRelayCardType, phoneRelayText } from "./card.ts";
export { realPhoneRelayLauncher } from "./launcher.ts";
export { phoneRelayArgs, phoneRelayScript, type PhoneRelayScriptConfig } from "./relay-script.ts";
export {
  clearPhoneRelayScripts,
  createPhoneRelays,
  PHONE_RELAY_BACKLOG_BYTES,
  PHONE_RELAY_DEFAULT_MINUTES,
  PHONE_RELAY_GAP_MS,
  PHONE_RELAY_MAX_MINUTES,
  PHONE_RELAY_READY_MS,
  type PhoneRelayAsk,
  type PhoneRelayBox,
  type PhoneRelayLauncher,
  type PhoneRelayPeer,
  type PhoneRelayResult,
  type PhoneRelays,
  type PhoneRelaysOptions,
  siteOf,
} from "./relays.ts";
export { cssSelectorOf, EGO_ASK_USER_TOOL, egoAskUserText, egoAskUserTool } from "./tool.ts";

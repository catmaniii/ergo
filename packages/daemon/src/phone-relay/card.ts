// 远程接手卡（phone_relay，488）：agent 请用户在手机上处理 ego 里的一页时放进它的对话——谁、哪个网站、要你做什么，
// 网页上"去处理"打开那一页（不是卡片动作：卡上没有要守护进程做的按钮）；结束后守护进程改卡写明结局（relays.ts）：
// 处理好了是已处理，别的（没弄、超时、被取消、在电脑上接手了、接不上）是作废，作废说明照结局写。
// 负载里没有用户的原话（要做什么是 agent 写的），彻底删除不用改写。
import { type PhoneRelayCardPayload, PhoneRelayCardPayload as PhoneRelaySchema, t } from "@ergo/protocol";
import { defineCardType } from "../cards/registry.ts";

/** 纯文本降级（生成时按当时的语言写） */
export const phoneRelayText = (p: PhoneRelayCardPayload): string =>
  p.outcome === undefined
    ? t("phoneRelay.card.text", { agent: p.agentName, site: p.site || t("phoneRelay.siteUnknown"), ask: p.ask })
    : t("phoneRelay.card.ended", { agent: p.agentName, site: p.site || t("phoneRelay.siteUnknown"), outcome: t(`phoneRelay.outcome.${p.outcome}`) });

export function phoneRelayCardType() {
  return defineCardType({
    type: "phone_relay",
    version: 1,
    payload: PhoneRelaySchema,
    actions: {},
    toText: phoneRelayText,
  });
}

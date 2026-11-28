/**
 * 远程接手卡（488）：agent 在电脑上的 ego 里遇到要你动手的页面（验证码、滑块、要你自己登录），请你在手机上亲手处理——
 * 负载是 PhoneRelayCardPayload。卡上写谁、在哪个网站、要你做什么；「去处理」打开那一页（#/relay/<编号>，不是卡片动作）。
 * 结束后守护进程改卡写明结局（处理好了 / 没弄 / 超时……），「去处理」就没了；过了点还没改过来的也不再给去处理。
 */
import { useState } from "react";
import { pushHash } from "../../app/history-nav.ts";
import { PHONE_RELAY_OUTCOME_LABEL, type PhoneRelayCardPayload, phoneRelayOpen, phoneRelayRoute, t } from "../../state/index.ts";
import { NamedText } from "../assistant-name.tsx";
import { T } from "../i18n.tsx";
import { type CardProps, CardShell } from "./CardShell.tsx";
import { Btn } from "./cards.tsx";

export function PhoneRelayCard({ state, payload: p }: CardProps<PhoneRelayCardPayload>) {
  const [now] = useState(() => Date.now());
  const open = state.card.status === "pending" && phoneRelayOpen(p, now);
  const site = p.site || t("ui.cards.phoneRelay.someSite");
  return (
    <CardShell
      state={state}
      title={<T k="ui.cards.phoneRelay.title" params={{ agent: <NamedText text={p.agentName} />, site }} />}
      doneLabel={p.outcome ? PHONE_RELAY_OUTCOME_LABEL[p.outcome] : PHONE_RELAY_OUTCOME_LABEL.timeout}
      actions={
        open ? (
          <Btn kind="primary" onClick={() => pushHash(window, phoneRelayRoute(p.relayId))}>
            {t("ui.cards.phoneRelay.go")}
          </Btn>
        ) : (
          <span className="muted">{t("ui.cards.phoneRelay.expired")}</span>
        )
      }
    >
      <div className="agent-says">{p.ask}</div>
      {open && <div className="muted relay-card-hint">{t("ui.cards.phoneRelay.hint")}</div>}
    </CardShell>
  );
}

// 通知里不显示内容（478）：活动状态频道上的临时事件 notify_settings 整份换掉 ui.notifySettings；还没收到时没有。
// 本机快照里也留它（打开时先照上次的，补推的一到就换掉）；活动状态频道从头补发时不清掉（订阅时守护进程总会补推一条）。
import { describe, expect, test } from "vitest";
import { CHANNELS, EVENT_TYPES, initialUiState, isEphemeralEventType, type NotifySettingsView, reduce, replay, snapshotOf } from "../../src/state/index.ts";

const pushed = (payload: NotifySettingsView, seq = 0) => ({ channel: CHANNELS.activity, seq, type: EVENT_TYPES.notifySettings, payload });

describe("通知里不显示内容：状态层", () => {
  test("是临时事件；还没收到时没有，收到了整份换掉", () => {
    expect(isEphemeralEventType(EVENT_TYPES.notifySettings)).toBe(true);
    expect(initialUiState.notifySettings).toBeUndefined();
    expect(replay([pushed({ hideContent: true, title: "记账本" })]).notifySettings).toEqual({ hideContent: true, title: "记账本" });
    expect(replay([pushed({ hideContent: true, title: "记账本" }), pushed({ hideContent: false })]).notifySettings).toEqual({ hideContent: false });
  });

  test("本机快照里留着；活动状态频道从头补发不清掉它", () => {
    const state = replay([pushed({ hideContent: true })]);
    expect(snapshotOf(state).notifySettings).toEqual({ hideContent: true });
    const resent = reduce(state, { kind: "resync", channel: CHANNELS.activity });
    expect(resent.notifySettings).toEqual({ hideContent: true });
  });
});

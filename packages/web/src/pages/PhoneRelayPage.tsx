// 远程接手（488）：agent 在电脑上的 ego 里遇到验证码、滑块、短信验证码、要你自己登录的页面，请你在这里亲手处理——
// - 上面一句写谁、在哪个网站、要你做什么；中间是那一页的实时画面，默认放大到要处理的那块（agent 给了的话），右上角能切到整页；
//   画面上的点、拖直接转过去（按下要落在画面里，拖到画面外面贴着边走；合并过来的几下照各自的时间发，守护进程照原来的节奏重放）；
// - 下面一个输入框，加「发送」、退格、回车（输短信验证码这类用）；最底下「好了，接着做」「弄不了」。
// 同一时间只有一处在看、在点：别的设备打开了，这里写"已在另一台设备上处理"，能点"在这台设备上处理"拿回来（不自动抢回去）。
// 画面、敲的字只经这条连接走（Store 的 phoneRelay），不进状态层、不存；切到后台、离开这一页时说一声不看了（不再截图），回来再看。
// 坐标换算是 state/phone-relay.ts 的纯函数，发手势的节奏在 app/relay-gestures.ts。
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { backToHash, cameFrom } from "../app/history-nav.ts";
import { createRelayGestures } from "../app/relay-gestures.ts";
import { toHash } from "../app/route.ts";
import { useStore } from "../app/store.tsx";
import { PHONE_RELAY_OUTCOME_LABEL, PHONE_RELAY_TEXT_MAX, type PhoneRelayInfo, type PhoneRelayKey, type PhoneRelayView, relayPointOf, t } from "../state/index.ts";
import { NamedText } from "../ui/assistant-name.tsx";
import { TopBar } from "../ui/common.tsx";
import { T } from "../ui/i18n.tsx";

/** 这一页现在的样子：连着看、别的设备在看、结束了、没有这一次、连接不认远程接手 */
type Status = "loading" | "open" | "elsewhere" | "ended" | "gone" | "unsupported";

/** 画面的一帧 */
interface Frame {
  readonly seq: number;
  readonly view: PhoneRelayView;
  readonly src: string;
}

/** 回到点进来的那一页；直接打开的（通知、刷新、别的设备）回秘书页 */
function back(): void {
  backToHash(window, cameFrom(window) ?? toHash({ tab: "secretary" }));
}

const visibleNow = () => typeof document === "undefined" || document.visibilityState === "visible";
/** 手势的时间（和指针事件的 timeStamp 同一个起点）、攒一会儿再发的定时器 */
const pageNow = () => performance.now();
const pageSchedule = (fn: () => void, ms: number) => {
  const id = window.setTimeout(fn, ms);
  return () => window.clearTimeout(id);
};

export function PhoneRelayPage({ relayId, wide }: { relayId: string; wide: boolean }) {
  const { ui, phoneRelay } = useStore();
  // 原型的假连接不报"连上了"（一直是 connecting），照体检页的写法当作连着
  const online = import.meta.env.MODE === "demo" || ui.connection === "online";
  const [info, setInfo] = useState<PhoneRelayInfo>();
  const [status, setStatus] = useState<Status>(phoneRelay ? "loading" : "unsupported");
  const [error, setError] = useState<string>();
  const [view, setView] = useState<PhoneRelayView>("focus");
  const [frame, setFrame] = useState<Frame>();
  const [visible, setVisible] = useState(visibleNow);
  /** 点了"在这台设备上处理"几次（再看一次） */
  const [claims, setClaims] = useState(0);
  const [text, setText] = useState("");
  const [finishing, setFinishing] = useState(false);
  /** 别的设备在看、结束了、没有这一次：不再自己去看（不和别的设备抢） */
  const stopped = useRef(false);
  const imgRef = useRef<HTMLImageElement>(null);
  /** 正按着的那一下：哪根手指（鼠标）、按下时看着的那一帧 */
  const drag = useRef<{ pointerId: number; frame: number } | undefined>(undefined);
  const frameSeq = useRef(0);

  useEffect(() => {
    const onChange = () => setVisible(visibleNow());
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  // 看：打开时、连上（重连）时、切回前台时、换了看哪一块时、点了"在这台设备上处理"时
  useEffect(() => {
    if (!phoneRelay || !online || !visible || stopped.current) return;
    let alive = true;
    phoneRelay.watch({ relayId, view }).then(
      (got) => {
        if (!alive) return;
        setInfo(got);
        if (got.state === "ended") {
          stopped.current = true;
          setStatus("ended");
        } else setStatus("open");
      },
      (err: unknown) => {
        if (!alive) return;
        stopped.current = true;
        setError(err instanceof Error ? err.message : String(err));
        setStatus("gone");
      },
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react/exhaustive-effect-dependencies -- claims：点了"在这台设备上处理"，再看一次
  }, [phoneRelay, relayId, view, online, visible, claims]);

  // 不看了：切到后台、离开这一页
  useEffect(() => {
    if (!phoneRelay || !visible) return;
    return () => phoneRelay.leave({ relayId });
  }, [phoneRelay, relayId, visible]);

  // 推来的：画面、别的设备打开了、结束了
  useEffect(() => {
    if (!phoneRelay) return;
    return phoneRelay.on((event) => {
      if (event.relayId !== relayId) return;
      if (event.kind === "frame") {
        frameSeq.current = event.seq;
        setFrame({ seq: event.seq, view: event.view, src: `data:image/jpeg;base64,${event.data}` });
        return;
      }
      stopped.current = true;
      if (event.kind === "elsewhere") return setStatus("elsewhere");
      setStatus("ended");
      setInfo((i) => (i ? { ...i, state: "ended", outcome: event.outcome } : i));
    });
  }, [phoneRelay, relayId]);

  const gestures = useMemo(
    () =>
      phoneRelay
        ? createRelayGestures({
            send: (seq, events) => phoneRelay.input({ relayId, frame: seq, events }),
            now: pageNow,
            schedule: pageSchedule,
          })
        : undefined,
    [phoneRelay, relayId],
  );

  const live = status === "open" && online;
  const pointOf = (e: { clientX: number; clientY: number }, clamp: boolean) => {
    const img = imgRef.current;
    if (!img) return undefined;
    const r = img.getBoundingClientRect();
    return relayPointOf({ left: r.left, top: r.top, width: r.width, height: r.height }, { width: img.naturalWidth, height: img.naturalHeight }, e.clientX, e.clientY, clamp);
  };
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!live || !gestures || !frame || drag.current) return;
    const point = pointOf(e, false);
    if (!point) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointerId: e.pointerId, frame: frame.seq };
    gestures.pointer("down", point, frame.seq, e.timeStamp);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId || !gestures) return;
    // 合并过来的几下（手指动得快时浏览器一帧只报一次）各按各的位置、时间发，轨迹不丢
    const steps = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const step of steps.length > 0 ? steps : [e.nativeEvent]) {
      const point = pointOf(step, true);
      if (point) gestures.pointer("move", point, d.frame, step.timeStamp);
    }
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId || !gestures) return;
    drag.current = undefined;
    const point = pointOf(e, true);
    if (point) gestures.pointer("up", point, d.frame, e.timeStamp);
    else gestures.flush();
  };

  const key = (k: PhoneRelayKey) => gestures?.key(k, frameSeq.current);
  const sendText = () => {
    if (!gestures || text === "") return;
    gestures.text(text, frameSeq.current);
    setText("");
  };
  const finish = (outcome: "done" | "cannot") => {
    if (!phoneRelay || finishing) return;
    setFinishing(true);
    phoneRelay.finish({ relayId, outcome }).then(
      () => {
        stopped.current = true;
        setStatus("ended");
        setInfo((i) => (i ? { ...i, state: "ended", outcome } : i));
      },
      (err: unknown) => {
        setFinishing(false);
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  };
  const claim = () => {
    stopped.current = false;
    setError(undefined);
    setStatus("loading");
    setClaims((n) => n + 1);
  };

  const focusable = info?.focus === true;
  const toggle = focusable && status === "open" && (
    <button type="button" className="btn ghost small" onClick={() => setView((v) => (v === "focus" ? "page" : "focus"))}>
      {view === "focus" ? t("pages.phoneRelay.wholePage") : t("pages.phoneRelay.zoomIn")}
    </button>
  );
  const shownFrame = frame && (frame.view === view || !focusable) ? frame : undefined;
  const note =
    status === "unsupported"
      ? t("pages.phoneRelay.unsupported")
      : status === "gone"
        ? (error ?? t("pages.phoneRelay.gone"))
        : status === "ended"
          ? t("pages.phoneRelay.ended", { outcome: info?.outcome ? PHONE_RELAY_OUTCOME_LABEL[info.outcome] : PHONE_RELAY_OUTCOME_LABEL.done })
          : status === "elsewhere"
            ? t("pages.phoneRelay.elsewhere")
            : !online
              ? t("pages.phoneRelay.offline")
              : status === "loading"
                ? t("pages.phoneRelay.connecting")
                : !shownFrame
                  ? t("pages.phoneRelay.waitingFrame")
                  : undefined;
  return (
    <div className={`chat-col relay-page${wide ? " relay-wide" : ""}`}>
      <TopBar title={t("pages.phoneRelay.title")} onBack={back}>
        {toggle}
      </TopBar>
      <div className="relay-body">
        {info && (
          <p className="relay-ask">
            <T k="pages.phoneRelay.ask" params={{ agent: <NamedText text={info.agentName} />, site: <b>{info.site || t("pages.phoneRelay.someSite")}</b>, ask: info.ask }} />
          </p>
        )}
        <div
          className={`relay-screen${live && shownFrame ? " relay-live" : ""}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onContextMenu={(e) => e.preventDefault()}
        >
          {shownFrame && status !== "ended" && status !== "gone" && <img ref={imgRef} className="relay-frame" src={shownFrame.src} alt={t("pages.phoneRelay.frameAlt")} draggable={false} />}
          {note && (
            <div className="relay-note" role="status">
              <span>{note}</span>
              {status === "elsewhere" && (
                <button type="button" className="btn small" onClick={claim}>
                  {t("pages.phoneRelay.claim")}
                </button>
              )}
              {(status === "ended" || status === "gone") && (
                <button type="button" className="btn small" onClick={back}>
                  {t("pages.phoneRelay.back")}
                </button>
              )}
            </div>
          )}
        </div>
        {status === "open" && (
          <>
            <form
              className="relay-type"
              onSubmit={(e) => {
                e.preventDefault();
                sendText();
              }}
            >
              <input
                className="input"
                value={text}
                maxLength={PHONE_RELAY_TEXT_MAX}
                autoComplete="off"
                enterKeyHint="send"
                placeholder={t("pages.phoneRelay.typePlaceholder")}
                aria-label={t("pages.phoneRelay.typePlaceholder")}
                onChange={(e) => setText(e.target.value)}
              />
              <button type="submit" className="btn" disabled={!live || text === ""}>
                {t("pages.phoneRelay.send")}
              </button>
              <button type="button" className="btn ghost" disabled={!live} onClick={() => key("Backspace")}>
                {t("pages.phoneRelay.backspace")}
              </button>
              <button type="button" className="btn ghost" disabled={!live} onClick={() => key("Enter")}>
                {t("pages.phoneRelay.enter")}
              </button>
            </form>
            {error && <div className="error relay-error">{error}</div>}
            <div className="relay-finish">
              <button type="button" className="btn primary" disabled={finishing || !online} onClick={() => finish("done")}>
                {t("pages.phoneRelay.done")}
              </button>
              <button type="button" className="btn ghost" disabled={finishing || !online} onClick={() => finish("cannot")}>
                {t("pages.phoneRelay.cannot")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

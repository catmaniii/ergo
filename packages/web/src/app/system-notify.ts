// 系统通知的统一出口：到点的提醒这类"马上告诉用户"的事，除了页面顶上的框，另外发一条系统通知——
// 鸿蒙 App 里（新版 App，原生桥有通知这一组方法）交给 App 发到系统通知栏（native-notify.ts；App 在前台时 App 不发，顶上已经有了）；
// 别的地方（浏览器、旧版 App）照旧弹浏览器通知（Notification，用户允许了才弹）。两条路二选一，调用方不用管走哪条：
// 只给一条（id、标题、正文、点了去哪）。
// - 同一件事只发一条：页面里按 id 记着发过的（重渲染、重连不再发）；浏览器通知的 tag、App 的通知编号也用它
//   （几个窗口里只出一条，App 那边同一件事换掉旧的、不再响）。
// - 点了通知：浏览器里把窗口拉到前面；App 里 App 自己到了前台、把这一条交回网页——都去那一项的地址，并告诉订阅的
//   （顶上的框据此把这一条收起）。
// 不碰浏览器的全局变量（页面上那一份在 page-notify.ts），测试在 Node 里用假的 Notification、假的原生桥。
// 每一条的结果交给 record（Debug 工具集的通知记录）：走哪条路、已发 / 前台不发 / 没授权 / 重复跳过 / 出错 /
// App 没回结果 / 浏览器不支持；Debug 工具集"前台也强制发"的经 show 的 force 交给 App。
// 通知里不显示内容（478，设置 · 数据与设备的开关）：开着时每一条在这一层换掉标题、正文（hideContent 每条现取），
// 两条路都一样——标题是这一份的名字，正文一句固定的话，不写是谁、哪一类、几点到期；id、地址不变（同一件事照旧只发一条、
// 点了照旧去那一项）。记录里写的是实际发出去的那两句。以后别处加的通知也走这里，自动不带内容。
import { type NotifyOutcome, type NotifyRecord, type NotifyVia, nowIso, type PageAlert, t } from "../state/index.ts";
import type { NativeNotifyShown } from "./native-notify.ts";
import { toHash } from "./route-hash.ts";

/** 要发的一条 */
export interface SystemNotice {
  /** 去重用：同一件事只发一条 */
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** 点了去哪：页面地址（#/inbox/<事项>、#/secretary/at/<消息>……） */
  readonly route: string;
  /** 通知里不显示内容开着时正文换成的那句（远程接手写"有个网页要你来一下"，488）；不给用固定的那句 */
  readonly hiddenBody?: string;
}

/** 标题、正文最多多少字（含末尾的省略号）：通知栏里本来也只露一两行，太长的截短 */
export const NOTICE_TITLE_MAX = 60;
export const NOTICE_BODY_MAX = 200;
/** 地址最长多少 */
const NOTICE_ROUTE_MAX = 512;

/** 是不是页面地址（#/ 开头）：App 交回来的只认这种 */
export function isNoticeRoute(route: unknown): route is string {
  return typeof route === "string" && route.startsWith("#/") && route.length <= NOTICE_ROUTE_MAX;
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

/** 标题、正文去掉首尾空白，太长的截短 */
export function clipNotice(notice: SystemNotice): SystemNotice {
  return { ...notice, title: clip(notice.title, NOTICE_TITLE_MAX), body: clip(notice.body, NOTICE_BODY_MAX) };
}

/** 通知里不显示内容开着时，换成的两句（478） */
export interface HiddenNoticeWords {
  readonly title: string;
  readonly body: string;
}

/**
 * 换成哪两句：标题是这一份的名字（配置里的 webUi.title，470；没配置用语言文件里的名字），正文一句固定的话。
 * 每次现取（换了语言跟着换）
 */
export function hiddenNoticeWords(title: string | undefined): HiddenNoticeWords {
  return { title: title ?? t("app.systemNotify.hiddenTitle"), body: t("app.systemNotify.hiddenBody") };
}

/** 换掉标题、正文（这一条自己给了换成哪句的用它的）；id、地址不变（同一件事照旧只发一条，点了照旧去那一项） */
export function hideNoticeContent(notice: SystemNotice, words: HiddenNoticeWords): SystemNotice {
  return { ...notice, title: words.title, body: notice.hiddenBody ?? words.body };
}

/**
 * 顶上的通知（到点的提醒这些，守护进程的 notify 事件）对应的一条：点了去待办里那一项，没有对应事项的去待办列表
 * （同顶上框里的"查看"）；秘书新消息（界面自己出的）去秘书会话里那一条（#/secretary/at/<那一条>）；
 * 名字占位换成名字本身（plain）
 */
export function alertNotice(alert: PageAlert, plain: (text: string) => string): SystemNotice {
  const route = alert.secretary
    ? toHash({ tab: "secretary", at: alert.secretary.at })
    : alert.route && isNoticeRoute(alert.route)
      ? alert.route
      : toHash(alert.itemId ? { tab: "inbox", itemId: alert.itemId } : { tab: "inbox" });
  return { id: alert.id, title: plain(alert.title), body: plain(alert.body ?? ""), route, ...(alert.hiddenBody ? { hiddenBody: alert.hiddenBody } : {}) };
}

/** 浏览器通知用到的那一点（页面上是 window.Notification） */
export interface BrowserNotifications {
  /** 用户给没给：granted / denied / default */
  permission(): string;
  /** 弹一条（new Notification）；有的浏览器只许在 Service Worker 里发，会抛错 */
  show(title: string, options: { body: string; tag: string }): { onClick(listener: () => void): void; close(): void };
}

export interface SystemNotifyEnv {
  /** 鸿蒙 App 的通知（新版 App 才有）：有就走它。回 App 说的结果；什么都不回（旧版 App 的样子）记"App 没回结果" */
  readonly app?: { show(notice: SystemNotice, options?: { force?: boolean }): Promise<NativeNotifyShown | undefined> | void };
  /** 浏览器通知；浏览器不支持时没有 */
  readonly browser?: BrowserNotifications;
  /** 浏览器通知被点了：把窗口拉到前面 */
  focus(): void;
  /** 去这个页面地址 */
  go(route: string): void;
  /**
   * 通知里不显示内容（478）：每一条发之前现取，开着时回换成的两句，关着回 undefined；不给就照原样发
   */
  hideContent?(): HiddenNoticeWords | undefined;
  /** 每一条的结果记下来（Debug 工具集的通知记录）；不给就不记 */
  record?(entry: NotifyRecord): void;
  /** 记录上的时间；不给用现在 */
  now?(): string;
}

export interface SystemNotifier {
  /** 发一条；同一个 id 只发一次。force（Debug 工具集）：鸿蒙 App 在前台也发 */
  show(notice: SystemNotice, options?: { force?: boolean }): void;
  /** 用户点开了一条（浏览器通知被点了，或者 App 交回来的）：去它的地址，告诉订阅的 */
  open(id: string, route: string): void;
  /** 订阅"点开了哪一条"；返回退订 */
  onOpen(listener: (id: string) => void): () => void;
}

/** 接连出现时只记一次的结果 */
const QUIET_REPEATS: ReadonlySet<NotifyOutcome> = new Set(["duplicate", "denied", "unsupported"]);

export function createSystemNotifier(env: SystemNotifyEnv): SystemNotifier {
  const sent = new Set<string>();
  /** 每个 id 最近记的结果（接连的重复跳过、没授权只记一次） */
  const recorded = new Map<string, NotifyOutcome>();
  const listeners = new Set<(id: string) => void>();
  const open = (id: string, route: string) => {
    env.go(route);
    for (const listener of listeners) listener(id);
  };
  return {
    show(raw, options = {}) {
      const app = env.app;
      const via: NotifyVia | undefined = app ? "app" : env.browser ? "browser" : undefined;
      // 实际发出去的：通知里不显示内容开着时先换掉标题、正文，再截短（两条路、记录都用这一份）
      const words = env.hideContent?.();
      const notice = clipNotice(words ? hideNoticeContent(raw, words) : raw);
      const record = (outcome: NotifyOutcome, detail?: string) => {
        // 顶上的通知每变一次，还在的几条都会再交过来一遍：同一条接连的"重复跳过""没授权"只记一次，不把记录刷满
        if (QUIET_REPEATS.has(outcome) && recorded.get(raw.id) === outcome) return;
        recorded.set(raw.id, outcome);
        env.record?.({
          at: env.now?.() ?? nowIso(),
          id: raw.id,
          title: notice.title,
          ...(notice.body ? { body: notice.body } : {}),
          ...(via ? { via } : {}),
          outcome,
          ...(options.force ? { forced: true } : {}),
          ...(detail ? { detail } : {}),
        });
      };
      if (sent.has(raw.id)) return record("duplicate");
      if (app) {
        sent.add(notice.id);
        const reply = app.show(notice, options.force ? { force: true } : undefined);
        // 旧版 App 不回结果；新版 App 回的是 Promise（发完、或者没发的原因）
        if (!reply) return record("no_reply");
        reply.then(
          (shown) => (shown ? record(shown.outcome, shown.detail) : record("no_reply")),
          (err: unknown) => record("error", err instanceof Error ? err.message : String(err)),
        );
        return;
      }
      const browser = env.browser;
      if (!browser) return record("unsupported", t("app.systemNotify.unsupported"));
      // 用户还没允许：先不记，之后允许了还挂着的这一条照样能弹
      const permission = browser.permission();
      if (permission !== "granted") return record("denied", t("app.systemNotify.denied", { permission }));
      sent.add(notice.id);
      try {
        const n = browser.show(notice.title, { body: notice.body, tag: notice.id });
        n.onClick(() => {
          env.focus();
          open(notice.id, notice.route);
          n.close();
        });
        record("sent");
      } catch (err) {
        // 有的浏览器（比如手机上）只允许在 Service Worker 里发通知：那就只有页面内提示
        record("error", err instanceof Error ? err.message : String(err));
      }
    },
    open,
    onOpen(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

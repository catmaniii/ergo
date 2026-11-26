// 网关发哪一份网页、它是哪一版（484 起管"发哪一份"，原来的 web-version.ts 只看版本号）。
// 网页是单文件 index.html，npm run build:web 换掉它、守护进程不重启。构建时 <head> 里写着两样（写法和认法在协议包的 web-version.ts）：
// 网页的版本号（构建产物内容的哈希），和这一版是按哪套协议构建的（协议的指纹，协议包的 protocol-fingerprint.ts）。
// - 启动时读盘上那份、记在内存里发。它的指纹和守护进程自己的对不上（比如先起了守护进程、后切了代码再构建；以前构建的没有指纹）
//   也照发，日志里写清楚，不因为这个起不来；
// - 之后盘上的换了一版（按修改时间和大小认变没变，变了才重新读）：
//   · 现在发的这份指纹和自己的对得上：盘上新的那份指纹也对得上（只改了界面）才换上，照旧推 web_version、不用重启；
//     对不上（协议改了，守护进程还没重启——两份二狗共用一份构建产物，忙的那份排队重启）不换，照旧发记着的那份，日志里写一句
//     "网页换了新版但协议不对，重启后再用新版"。不然新网页里的新方法旧守护进程不认，用户点了就是"不认识的方法"；
//     盘上那份没有指纹（以前构建的、写到一半的）同样不换；
//   · 现在发的这份本来就对不上：照以前，盘上是什么发什么；
// - 文件不在、读不了（正在重新构建：Vite 先清空 dist/）：照旧发记着的那份；从来没读到过是 undefined（网关回 503 说还没构建）；
// - 每隔一会儿（默认 2 秒）看一眼，发的那份换成了另一个版本号就告诉网关（onChange），网关在活动状态频道上推给开着的页面——
//   build:web 之后几秒内推到。发的那份没有版本号（以前构建的）是不知道，不推。发页面、订阅的响应、GET /api/web-version 都现看一眼，
//   不等下一轮。
import fs from "node:fs";
import { protocolFingerprintInHtml, webVersionInHtml } from "@ergo/protocol";

/** 默认多久看一眼 index.html 换没换 */
export const DEFAULT_WEB_VERSION_POLL_MS = 2000;

/** 正在发的那份网页 */
export interface ServedPage {
  readonly page: Buffer;
  /** 版本号；没有（以前构建的、测试页）是 undefined */
  readonly version: string | undefined;
  /** 按哪套协议构建的；没有是 undefined */
  readonly fingerprint: string | undefined;
}

export interface WebPage {
  /** 现在发哪一份（现看一眼盘上）；从来没读到过是 undefined */
  current(): ServedPage | undefined;
  close(): void;
}

export interface WebPageOptions {
  /** 守护进程自己的协议指纹（协议包的 protocolFingerprint()） */
  fingerprint: string;
  pollMs: number;
  /** 发的那份换成了另一个版本号 */
  onChange(version: string): void;
  log(line: string): void;
}

const said = (page: ServedPage) => `版本 ${page.version ?? "没写"}、协议指纹 ${page.fingerprint ?? "没写"}`; // @i18n-ignore log

export function openWebPage(indexFile: string, options: WebPageOptions): WebPage {
  const own = options.fingerprint;
  /** 上次读的时候文件的修改时间和大小 */
  let stamp: string | undefined;
  let served: ServedPage | undefined;

  const current = (): ServedPage | undefined => {
    let page: Buffer;
    try {
      const stat = fs.statSync(indexFile);
      const next = `${stat.mtimeMs}:${stat.size}`;
      if (next === stamp) return served;
      page = fs.readFileSync(indexFile);
      stamp = next;
    } catch {
      // 文件不在（还没构建、正在重新构建）、读不了：照旧发上一份
      return served;
    }
    const html = page.toString("utf8");
    const found: ServedPage = { page, version: webVersionInHtml(html), fingerprint: protocolFingerprintInHtml(html) };
    if (served === undefined || served.fingerprint !== own || found.fingerprint === own) {
      served = found;
      return served;
    }
    options.log(`网页换了新版（${said(found)}），但协议和正在运行的守护进程对不上（守护进程的协议指纹 ${own}）：照旧发原来那一版（${said(served)}），重启后再用新版`); // @i18n-ignore log
    return served;
  };

  const first = current();
  if (first !== undefined && first.fingerprint !== own) {
    options.log(`启动时盘上的网页（${said(first)}）和守护进程的协议（指纹 ${own}）对不上：照旧发这份；按这份代码重新构建网页（npm run build:web）后才对得上`); // @i18n-ignore log
  }

  // 开始时的这一版不推（连上的页面在订阅的响应里拿到）
  let pushed = first?.version;
  const timer = setInterval(() => {
    const now = current()?.version;
    if (now === undefined || now === pushed) return;
    pushed = now;
    options.onChange(now);
  }, options.pollMs);
  timer.unref();

  return { current, close: () => clearInterval(timer) };
}

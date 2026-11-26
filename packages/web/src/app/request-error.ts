// 请求被守护进程拒了，给用户看的那句话（484）。
// 网页和守护进程不是同一版时会碰上协议层的拒绝：盘上的网页换了新版、守护进程还没重启（网关一般不发这样的新网页，见守护进程的
// gateway/web-page.ts，但手机 App 里缓存着的页面、开着没刷新的页面照样会碰上），或者反过来旧页面连上了新守护进程。
// 这几种的原话是给开发看的（"不认识的方法：rename_project"、"rename_project 的参数不对：/name …"），换成一句人话：
// - 方法不认识：页面要的守护进程不认——守护进程比页面旧，等它重启换上新版；
// - 参数没过 schema、帧不对、少了幂等键、协议版本对不上：形状对不上，哪边新哪边旧说不准，刷新页面或等重启。
// 认哪些算协议层的在协议包的 request-rejection.ts（旧守护进程回来的也认得出）。业务上的拒绝（重名、"消息是空的"、卡片已被处理……）
// 是守护进程写给人看的，原样。
import { type ErrorBody, isProtocolRejection, t } from "../state/index.ts";

export function requestErrorText(error: Pick<ErrorBody, "code" | "message">): string {
  if (!isProtocolRejection(error)) return error.message;
  return t(error.code === "unknown_method" ? "app.ws.daemonBehind" : "app.ws.versionMismatch");
}

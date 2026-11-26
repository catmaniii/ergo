// 协议层的拒绝（484）：守护进程解析请求帧时（request.ts 的 parseRequest）、网关认订阅的协议版本时回的那几种错误——
// 方法不认识、帧不对、参数没过 schema、少了幂等键、协议版本对不上。网页和守护进程不是同一版时（盘上的网页换了新版、守护进程还没重启；
// 手机 App 里缓存着旧页面）碰上的就是这几种，网页把原话（方法名、schema 的路径）换成一句人话（packages/web 的 app/request-error.ts）。
// 处理请求的模块拒绝时也用 bad_params（"消息是空的""这个音色不存在"），那是写给人看的，不算：bad_params 只认参数没过 schema 时的原话。
// 原话的格式在这里定一次，parseRequest 照它写；484 以前的守护进程也是这个格式，网页连上旧守护进程时一样认得出——别改。
// 不引用 TypeBox（网页要用，打包时 schema 和 TypeBox 摇掉）。

/** 参数没过 schema 时守护进程回的原话（bad_params）：`<方法> 的参数不对：<哪里不对>` */
export function paramsRejectedMessage(method: string, why: string): string {
  return `${method} 的参数不对：${why}`; // @i18n-ignore log：给开发看的原话，网页换成人话
}

/** 方法名是小写字母、数字、下划线（constants.ts 的 METHODS） */
const PARAMS_REJECTED = /^[a-z][a-z0-9_]* 的参数不对：/; // @i18n-ignore log：认原话的格式

/** 协议层的错误码：只有解析帧、认协议版本时才回 */
const PROTOCOL_CODES: ReadonlySet<string> = new Set(["unknown_method", "bad_frame", "idempotency_key_required", "protocol_mismatch"]);

/** 是不是协议层的拒绝（网页和守护进程不是同一版时碰上的那几种）；业务上的拒绝不算 */
export function isProtocolRejection(error: { readonly code: string; readonly message: string }): boolean {
  if (PROTOCOL_CODES.has(error.code)) return true;
  return error.code === "bad_params" && PARAMS_REJECTED.test(error.message);
}

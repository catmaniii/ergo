// 前端协议的指纹（484）：网页和守护进程是不是按同一套协议做的。
// - 用在哪：网页构建时写进 index.html 的 <head>（<meta name="ergo-protocol">，写法和认法在 web-version.ts）；守护进程启动时算出自己的。
//   盘上的 index.html 换了一版、指纹和自己的不一样（协议改了，守护进程还没重启）时，网关照旧发启动时那一版（daemon 的 gateway/web-page.ts），
//   体检的"网页文件"一项标出来。不然新网页里的新方法旧守护进程不认，用户点了就是"不认识的方法"。
// - 算进去的：前端协议的版本号、每个方法的名字和参数 schema（request.ts 的 PARAM_SCHEMAS，TypeBox 的 JSON 形状）、哪些方法要带幂等键、
//   事件类型的名字。都是协议包源码里定下的值：同样的源码算出同样的指纹，和什么时候构建、在哪台机器上无关；只改网页（packages/web）不变。
// - 怎么算：上面这些写成一段键按字典序排好的 JSON（canonicalJson），取 UTF-8 字节的 FNV-1a 64 位哈希，写成 16 位十六进制。
//   只认"变没变"，不防篡改；纯 JS，不引 node:crypto（协议包也打进网页，网页不调它，摇掉）。
import { EVENT_TYPES, FRONTEND_PROTOCOL_VERSION, METHODS_REQUIRING_IDEMPOTENCY_KEY } from "./constants.ts";
import { PARAM_SCHEMAS } from "./request.ts";

/** 算指纹的那一份协议的样子 */
export interface ProtocolShape {
  protocolVersion: number;
  /** 方法名 → 参数 schema（JSON 形状） */
  methods: Record<string, unknown>;
  /** 要带幂等键的方法 */
  idempotent: readonly string[];
  /** 事件类型的名字 */
  eventTypes: readonly string[];
}

/** 现在这份源码的协议 */
export function protocolShape(): ProtocolShape {
  return {
    protocolVersion: FRONTEND_PROTOCOL_VERSION,
    methods: { ...PARAM_SCHEMAS },
    idempotent: METHODS_REQUIRING_IDEMPOTENCY_KEY.toSorted(),
    eventTypes: Object.values(EVENT_TYPES).toSorted(),
  };
}

/** 一份协议的指纹：16 位十六进制 */
export function fingerprintOf(shape: ProtocolShape): string {
  return fnv1a64(canonicalJson(shape));
}

let own: string | undefined;

/** 这份源码的协议指纹（算一次记着） */
export function protocolFingerprint(): string {
  own ??= fingerprintOf(protocolShape());
  return own;
}

/**
 * 写成一段确定的 JSON：对象的键按字典序排，值是 undefined、函数的键不写（和 JSON.stringify 一样）；不可枚举的键
 * （TypeBox 的 ~kind）、符号键本来就不在 Object.keys 里
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined || typeof item === "function" ? "null" : canonicalJson(item))).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const fields: string[] = [];
    for (const key of Object.keys(record).toSorted()) {
      const item = record[key];
      if (item === undefined || typeof item === "function") continue;
      fields.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
    }
    return `{${fields.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** FNV-1a 64 位（偏移基 0xcbf29ce484222325，乘数 0x100000001b3 = 2^40 + 0x1b3），按 UTF-8 字节，写成 16 位十六进制 */
export function fnv1a64(text: string): string {
  // 64 位的状态拆成高低两个 32 位算：乘 2^40 + 0x1b3 = 乘 0x1b3 再加上左移 40 位（低 32 位左移 8 位进到高 32 位）
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  const feed = (byte: number) => {
    lo = (lo ^ byte) >>> 0;
    const product = lo * 0x1b3;
    hi = (Math.imul(hi, 0x1b3) + Math.floor(product / 0x1_0000_0000) + (lo << 8)) >>> 0;
    lo = product >>> 0;
  };
  // 自己按码点编成 UTF-8（不用 TextEncoder：网页的状态层只有 ES 的库，没有它的类型）
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (cp < 0x80) feed(cp);
    else if (cp < 0x800) {
      feed(0xc0 | (cp >> 6));
      feed(0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      feed(0xe0 | (cp >> 12));
      feed(0x80 | ((cp >> 6) & 0x3f));
      feed(0x80 | (cp & 0x3f));
    } else {
      feed(0xf0 | (cp >> 18));
      feed(0x80 | ((cp >> 12) & 0x3f));
      feed(0x80 | ((cp >> 6) & 0x3f));
      feed(0x80 | (cp & 0x3f));
    }
  }
  return `${hi.toString(16).padStart(8, "0")}${lo.toString(16).padStart(8, "0")}`;
}

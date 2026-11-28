// 鸿蒙 App：签名材料只在本机，不进仓库（整个仓库都查）；构建脚本找得到 DevEco、从模板生成本机的 build-profile.json5，
// WebView 调试默认关。
// 真正构建要装 DevEco（`npm run build:harmony`），不在这里跑。
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transformWithOxc } from "vite";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  BUILD_PROFILE,
  BUILD_PROFILE_TEMPLATE,
  devEcoToolsAt,
  ensureBuildProfile,
  findDevEco,
  HARMONY_DIR,
  harmonyTexts,
  hvigorArgs,
  LOCALES_DIR,
  parseBuildArgs,
  SIGNING_FILE_EXTENSIONS,
  signingMaterialIn,
  webviewDebugIn,
} from "../scripts/harmony.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: REPO, encoding: "utf8" });
}

/** 整个仓库里会进 git 的文件：已经跟踪的，加上没跟踪、也没被忽略的（git add 会带上） */
function filesThatWouldBeCommitted(): string[] {
  return git("ls-files", "--cached", "--others", "--exclude-standard").split("\n").filter(Boolean);
}

/** 按内容查的文本文件 */
const TEXT_FILE = /\.(json5?|ets|tsx?|[cm]?js|md|txt|ya?ml|properties|html)$/i;

/** 检查器自己：里面有签名材料的样子（认材料用的扩展名、编的签名样本），不按内容查 */
const CHECKER_FILES = new Set(["frontend/scripts/harmony.ts", "frontend/test/harmony.test.ts"]);

/** DevEco 点了"自动生成签名"之后 build-profile.json5 里的样子（路径、口令都是编的） */
const SIGNED_PROFILE = `{
  "app": {
    "signingConfigs": [
      {
        "name": "default",
        "type": "HarmonyOS",
        "material": {
          "certpath": "C:\\\\Users\\\\someone\\\\.ohos\\\\config\\\\default_ergo_x.cer",
          "keyAlias": "debugKey",
          "keyPassword": "0000001A2B3C",
          "profile": "C:\\\\Users\\\\someone\\\\.ohos\\\\config\\\\default_ergo_x.p7b",
          "signAlg": "SHA256withECDSA",
          "storeFile": "C:\\\\Users\\\\someone\\\\.ohos\\\\config\\\\default_ergo_x.p12",
          "storePassword": "0000001A4D5E"
        }
      }
    ],
    "products": [{ "name": "default", "signingConfig": "default" }]
  }
}`;

describe("认出签名材料", () => {
  test("DevEco 自动生成签名后的 build-profile.json5：认出来", () => {
    const found = signingMaterialIn(SIGNED_PROFILE);
    expect(found).toEqual(
      expect.arrayContaining([
        "signingConfigs 不是空的",
        "有 storePassword 字段",
        "有 keyPassword 字段",
        "有 storeFile 字段",
        "有 certpath 字段",
        "有指向 .p12 文件的路径",
        "有指向 .p7b 文件的路径",
        "有指向 .cer 文件的路径",
      ]),
    );
  });

  test("不含签名的模板：干净（说明签名的注释不算）", () => {
    const template = readFileSync(path.join(HARMONY_DIR, BUILD_PROFILE_TEMPLATE), "utf8");
    expect(template).toMatch(/"signingConfigs":\s*\[\]/);
    expect(signingMaterialIn(template)).toEqual([]);
  });
});

describe("签名材料不进仓库", () => {
  test("整个仓库里会进 git 的文件都不带签名材料，也没有证书、描述文件、密钥库、证书请求", () => {
    const files = filesThatWouldBeCommitted();
    expect(files).toContain(`frontend/harmony/${BUILD_PROFILE_TEMPLATE}`);
    expect(files).toContain("package.json");
    const offenders: string[] = [];
    for (const file of files) {
      if (SIGNING_FILE_EXTENSIONS.some((ext) => file.toLowerCase().endsWith(ext))) {
        offenders.push(`${file}：签名材料文件`);
        continue;
      }
      if (file === `frontend/harmony/${BUILD_PROFILE}`) offenders.push(`${file}：本机的 build-profile.json5 不该进仓库`);
      if (CHECKER_FILES.has(file) || !TEXT_FILE.test(file)) continue;
      for (const finding of signingMaterialIn(readFileSync(path.join(REPO, file), "utf8"))) offenders.push(`${file}：${finding}`);
    }
    expect(offenders).toEqual([]);
  });

  test.each([
    `frontend/harmony/${BUILD_PROFILE}`,
    "frontend/harmony/oh_modules/x",
    "frontend/harmony/build/x",
    "frontend/harmony/entry/build/x",
    "frontend/harmony/.hvigor/x",
    "frontend/harmony/.idea/x",
    "frontend/harmony/local.properties",
    "frontend/harmony/sign/default.p12",
    "release.p12",
    "packages/daemon/x.p7b",
    "docs/x.cer",
    "deploy/x.csr",
  ])("%s 被 .gitignore 忽略", (file) => {
    const ignored = spawnSync("git", ["check-ignore", "-q", "--no-index", file], { cwd: REPO });
    expect(ignored.status).toBe(0);
  });
});

describe("构建参数", () => {
  const tools = devEcoToolsAt("D:\\DevEco", "win32");

  test("默认 WebView 调试关着（-p webviewDebug=false 交给 entry/hvigorfile.ts）", () => {
    expect(parseBuildArgs([])).toEqual({ webviewDebug: false });
    expect(hvigorArgs(tools, { webviewDebug: false })).toEqual(expect.arrayContaining(["-p", "webviewDebug=false", "assembleHap"]));
  });

  test("显式加 --webview-debug 才开", () => {
    expect(parseBuildArgs(["--webview-debug"])).toEqual({ webviewDebug: true });
    expect(hvigorArgs(tools, { webviewDebug: true })).toContain("webviewDebug=true");
  });

  test("不认识的参数（比如拼错了）报错，不悄悄当成没开", () => {
    expect(parseBuildArgs(["--webview-debgu"])).toEqual({ error: expect.stringContaining("--webview-debgu") });
  });

  test("从 hvigor 生成的 BuildProfile 认出这次开没开 WebView 调试（发布时据此拒收调试包）", () => {
    const generated = (value: string) => `export const DEBUG = true;
export const WEBVIEW_DEBUG = ${value};
export default class BuildProfile {
	static readonly WEBVIEW_DEBUG = WEBVIEW_DEBUG;
}
`;
    expect(webviewDebugIn(generated("false"))).toBe(false);
    expect(webviewDebugIn(generated("true"))).toBe(true);
    expect(webviewDebugIn("export const DEBUG = true;")).toBeUndefined();
  });
});

describe("从模板生成本机的 build-profile.json5", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  test("还没有：照模板生成", () => {
    dir = mkdtempSync(path.join(tmpdir(), "ergo-harmony-"));
    writeFileSync(path.join(dir, BUILD_PROFILE_TEMPLATE), '{ "app": { "signingConfigs": [] } }');
    expect(ensureBuildProfile(dir)).toBe("created");
    expect(readFileSync(path.join(dir, BUILD_PROFILE), "utf8")).toBe('{ "app": { "signingConfigs": [] } }');
  });

  test("已经有了（DevEco 写进了签名）：不动", () => {
    dir = mkdtempSync(path.join(tmpdir(), "ergo-harmony-"));
    writeFileSync(path.join(dir, BUILD_PROFILE_TEMPLATE), '{ "app": { "signingConfigs": [] } }');
    writeFileSync(path.join(dir, BUILD_PROFILE), SIGNED_PROFILE);
    expect(ensureBuildProfile(dir)).toBe("kept");
    expect(readFileSync(path.join(dir, BUILD_PROFILE), "utf8")).toBe(SIGNED_PROFILE);
  });
});

/** DevEco 装在 home：它的 Node 和 hvigor 都在 */
function installed(home: string, platform: NodeJS.Platform): Set<string> {
  const tools = devEcoToolsAt(home, platform);
  return new Set([tools.node, tools.hvigorw]);
}

describe("找 DevEco Studio", () => {
  test("设了 DEVECO_HOME：用它；Node、hvigor、SDK 都在它下面", () => {
    const home = "E:\\Tools\\DevEco Studio";
    const files = installed(home, "win32");
    const tools = findDevEco({ DEVECO_HOME: home }, "win32", (f) => files.has(f));
    expect(tools).toEqual({
      home,
      node: "E:\\Tools\\DevEco Studio\\tools\\node\\node.exe",
      hvigorw: "E:\\Tools\\DevEco Studio\\tools\\hvigor\\bin\\hvigorw.js",
      sdk: "E:\\Tools\\DevEco Studio\\sdk",
      javaHome: "E:\\Tools\\DevEco Studio\\jbr",
      pathDirs: ["E:\\Tools\\DevEco Studio\\tools\\node", "E:\\Tools\\DevEco Studio\\tools\\ohpm\\bin"],
    });
  });

  test("没设：在默认安装位置找", () => {
    const files = installed("C:\\Program Files\\Huawei\\DevEco Studio", "win32");
    const tools = findDevEco({}, "win32", (f) => files.has(f));
    expect(tools).toMatchObject({ home: "C:\\Program Files\\Huawei\\DevEco Studio" });
  });

  test("macOS：Node 在 tools/node/bin 下", () => {
    const home = "/Applications/DevEco-Studio.app/Contents";
    const files = installed(home, "darwin");
    expect(findDevEco({}, "darwin", (f) => files.has(f))).toMatchObject({ node: "/Applications/DevEco-Studio.app/Contents/tools/node/bin/node" });
  });

  test("哪儿都没有：说清楚看过哪些位置、怎么办", () => {
    const result = findDevEco({ DEVECO_HOME: "E:\\nowhere" }, "win32", () => false);
    expect(result).toEqual({ error: expect.stringContaining("E:\\nowhere") });
    expect(result).toEqual({ error: expect.stringContaining("DEVECO_HOME") });
  });
});

describe("App 原生的字", () => {
  test("自带的每种语言的 harmony.json 收成一份：中文、英文都有，key 一样，只有 harmony.*", () => {
    const texts = harmonyTexts(LOCALES_DIR);
    expect(Object.keys(texts)).toEqual(expect.arrayContaining(["zh-CN", "en"]));
    expect(texts["zh-CN"]!["harmony.address.heading"]).toBe("填二狗的地址");
    expect(texts.en!["harmony.address.heading"]).toBe("Enter ergo's address");
    expect(Object.keys(texts.en!).toSorted()).toEqual(Object.keys(texts["zh-CN"]!).toSorted());
    for (const messages of Object.values(texts)) expect(Object.keys(messages).every((k) => k.startsWith("harmony."))).toBe(true);
  });

  test("没有 harmony.json 的语言目录跳过，别的区域的 key、不是字符串的不收", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ergo-harmony-texts-"));
    try {
      mkdirSync(path.join(dir, "fr"));
      writeFileSync(path.join(dir, "fr", "harmony.json"), '﻿{"harmony.index.retry":"Réessayer","shell.nav.x":"y","harmony.n":1}');
      mkdirSync(path.join(dir, "de"));
      expect(harmonyTexts(dir)).toEqual({ fr: { "harmony.index.retry": "Réessayer" } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("原生桥开着 setTexts，网页认的也是这个名字；生成的 rawfile 不进仓库", () => {
    const bridge = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/bridge/NativeBridge.ets"), "utf8");
    expect(/NATIVE_BRIDGE_METHODS: string\[\] = \[[^\]]*'setTexts'/.test(bridge)).toBe(true);
    const web = readFileSync(path.join(REPO, "packages/web/src/app/native-app.ts"), "utf8");
    expect(web).toContain('"setTexts"');
    const ignored = spawnSync("git", ["check-ignore", "-q", "frontend/harmony/entry/src/main/resources/rawfile/harmony-texts.json"], { cwd: REPO });
    expect(ignored.status).toBe(0);
  });
});

/**
 * phone/ 下某个文件里不引用别的东西的函数，单拿出来去掉类型跑（在模拟器上核对出来的 PhoneData.ets 的 birthdayOf、localDayStart；
 * PhoneGeocode.ets 的 addressOf、nearestIndex）
 */
async function phoneFunction<T>(file: string, name: string): Promise<T> {
  const source = readFileSync(path.join(HARMONY_DIR, `entry/src/main/ets/phone/${file}`), "utf8");
  const text = new RegExp(`\\nfunction ${name}\\([\\s\\S]*?\\n\\}\\r?\\n`).exec(source)?.[0];
  if (!text) throw new Error(`${file} 里没有 function ${name}`);
  const { code } = await transformWithOxc(text, `${name}.ts`);
  return new Function(`${code}\nreturn ${name};`)() as T;
}
const phoneDataFunction = <T,>(name: string) => phoneFunction<T>("PhoneData.ets", name);

describe("读本机", () => {
  test("原生桥开着读本机这一组方法（只给主界面），名字和网页一侧 NATIVE_PHONE_METHODS 一样；只要读全部日历的权限，不要通讯录权限", () => {
    const bridge = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/bridge/NativeBridge.ets"), "utf8");
    const main = /NATIVE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const side = /NATIVE_SIDE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const web = readFileSync(path.join(REPO, "packages/web/src/app/native-phone.ts"), "utf8");
    const names = /NATIVE_PHONE_METHODS = \[([^\]]*)\]/.exec(web)![1]!.match(/"[A-Za-z]+"/g)!.map((n) => n.slice(1, -1));
    expect(names).toEqual(["phoneContactsPick", "phoneCalendarState", "phoneCalendarPrepare", "phoneCalendarRead"]);
    for (const name of names) {
      expect(main).toContain(`'${name}'`);
      expect(side).not.toContain(`'${name}'`);
      expect(bridge).toContain(`  ${name}(`);
    }
    const module = readFileSync(path.join(HARMONY_DIR, "entry/src/main/module.json5"), "utf8");
    expect(module).toContain('"ohos.permission.READ_WHOLE_CALENDAR"');
    expect(module).not.toContain("READ_CONTACTS");
  });

  test("照片、位置两组方法（只给主界面）名字和网页一侧一样；权限是读相册、读照片位置、定位、长时任务，后台定位走位置类的长时任务", () => {
    const bridge = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/bridge/NativeBridge.ets"), "utf8");
    const main = /NATIVE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const side = /NATIVE_SIDE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const web = readFileSync(path.join(REPO, "packages/web/src/app/native-phone.ts"), "utf8");
    const group = (name: string) => new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(web)![1]!.match(/"[A-Za-z]+"/g)!.map((n) => n.slice(1, -1));
    expect(group("NATIVE_PHONE_PHOTOS_METHODS")).toEqual(["phonePhotosState", "phonePhotosPrepare", "phonePhotosRead"]);
    expect(group("NATIVE_PHONE_LOCATION_METHODS")).toEqual(["phoneLocationState", "phoneLocationPrepare", "phoneLocationRecord", "phoneLocationRead", "phoneLocationAck"]);
    for (const name of [...group("NATIVE_PHONE_PHOTOS_METHODS"), ...group("NATIVE_PHONE_LOCATION_METHODS")]) {
      expect(main).toContain(`'${name}'`);
      expect(side).not.toContain(`'${name}'`);
      expect(bridge).toContain(`  ${name}(`);
    }
    const module = readFileSync(path.join(HARMONY_DIR, "entry/src/main/module.json5"), "utf8");
    for (const permission of ["READ_IMAGEVIDEO", "MEDIA_LOCATION", "APPROXIMATELY_LOCATION", "LOCATION", "KEEP_BACKGROUND_RUNNING"]) expect(module).toContain(`"ohos.permission.${permission}"`);
    expect(module).not.toContain("LOCATION_IN_BACKGROUND");
    expect(module).toMatch(/"backgroundModes": \[\s*"location"\s*\]/);
    // 读照片位置、定位的授权说明两种语言都有
    for (const lang of ["base", "en_US"]) {
      const strings = readFileSync(path.join(HARMONY_DIR, `entry/src/main/resources/${lang}/element/string.json`), "utf8");
      for (const name of ["photos_reason", "photo_location_reason", "location_reason"]) expect(strings).toContain(`"${name}"`);
    }
    // 系统的位置开关关着时报 switchOff（网页写明记不到），开关打开时重新订（在模拟器上碰到：模拟器默认关着）
    const location = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/phone/PhoneLocation.ets"), "utf8");
    expect(location).toContain("geoLocationManager.isLocationEnabled()");
    expect(location).toContain("geoLocationManager.on('locationEnabledChange'");
    expect(location).toMatch(/state\.switchOff = !locationEnabled\(\)/);
    // 用户划掉长时任务的通知（系统停了长时任务）：回到只在 App 开着时记
    expect(location).toContain("backgroundTaskManager.on('continuousTaskCancel'");
    expect(location).toContain("this.settings.setLocationRecording(true, false);");
  });

  test("生日按系统通讯录的写法认：labelName 是生日的、没写 labelName 的认 1，不认 SDK 常量 3（那是周年纪念），农历生日不要", async () => {
    const birthdayOf = await phoneDataFunction<(events: { eventDate?: string; labelName?: string; labelId?: number }[] | undefined) => string | undefined>("birthdayOf");
    // 模拟器上通讯录界面里建的一个人原样交回来的（生日 1、周年纪念 3、农历生日 2）
    expect(
      birthdayOf([
        { eventDate: "2025-09-25", labelName: "生日", labelId: 1 },
        { eventDate: "2025-10-25", labelName: "周年纪念", labelId: 3 },
        { eventDate: "2025-11-05", labelName: "农历生日", labelId: 2 },
      ]),
    ).toBe("2025-09-25");
    expect(birthdayOf([{ eventDate: "2025-10-25", labelName: "周年纪念", labelId: 3 }])).toBeUndefined();
    expect(birthdayOf([{ eventDate: "2025-11-05", labelName: "农历生日", labelId: 2 }])).toBeUndefined();
    expect(birthdayOf([{ eventDate: " 1990-03-14 ", labelName: "Birthday", labelId: 7 }])).toBe("1990-03-14");
    expect(birthdayOf([{ eventDate: "2001-07-21", labelId: 1 }])).toBe("2001-07-21");
    expect(birthdayOf([{ eventDate: "2001-07-21", labelId: 3 }])).toBeUndefined();
    expect(birthdayOf([{ eventDate: "", labelName: "生日", labelId: 1 }])).toBeUndefined();
    expect(birthdayOf(undefined)).toBeUndefined();
  });

  test("常去的地方那一组（只给主界面）名字和网页一侧一样；照片、位置读出来时转地名，状态里报 geocoder；不加权限", () => {
    const bridge = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/bridge/NativeBridge.ets"), "utf8");
    const main = /NATIVE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const side = /NATIVE_SIDE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const web = readFileSync(path.join(REPO, "packages/web/src/app/native-phone.ts"), "utf8");
    const names = /NATIVE_PHONE_PLACE_METHODS = \[([^\]]*)\]/.exec(web)![1]!.match(/"[A-Za-z]+"/g)!.map((n) => n.slice(1, -1));
    expect(names).toEqual(["phonePlaceHere", "phonePlaceFind"]);
    for (const name of names) {
      expect(main).toContain(`'${name}'`);
      expect(side).not.toContain(`'${name}'`);
      expect(bridge).toContain(`  ${name}(`);
    }
    const geocode = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/phone/PhoneGeocode.ets"), "utf8");
    expect(geocode).toContain("geoLocationManager.getAddressesFromLocation(request)");
    expect(geocode).toContain("geoLocationManager.isGeocoderAvailable()");
    for (const file of ["PhonePhotos.ets", "PhoneLocation.ets"]) expect(readFileSync(path.join(HARMONY_DIR, `entry/src/main/ets/phone/${file}`), "utf8")).toContain("this.geocoder.addressesOf(spots)");
    expect(readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/phone/PhoneLocation.ets"), "utf8")).toContain("state.geocoder = this.geocoder.usable();");
  });

  test("系统给的地址取城市、区县、街道或地标（每段最多 30 个字，一段都没有是 undefined）；缓存里 200 米以内最近的那一处", async () => {
    const addressOf = await phoneFunction<(geo: Record<string, unknown>) => Record<string, string> | undefined>("PhoneGeocode.ets", "addressOf");
    expect(addressOf({ administrativeArea: "浙江省", subAdministrativeArea: "杭州市", locality: "杭州市", subLocality: "西湖区", roadName: "北山街", premises: "84号", placeName: "浙江省杭州市西湖区北山街84号" })).toEqual({
      city: "杭州市",
      district: "西湖区",
      spot: "北山街",
    });
    expect(addressOf({ administrativeArea: "北京市", subLocality: "朝阳区", premises: " 望京  SOHO " })).toEqual({ city: "北京市", district: "朝阳区", spot: "望京 SOHO" });
    expect(addressOf({ locality: "杭州市", descriptions: ["西湖文化广场"] })).toEqual({ city: "杭州市", spot: "西湖文化广场" });
    // 只给省市区县和详细地址的（模拟器上看到的那几样）：详细地址去掉开头的国家省市区县当街道或地标
    expect(addressOf({ countryName: "中国", administrativeArea: "浙江省", subAdministrativeArea: "杭州市", locality: "杭州市", subLocality: "西湖区", placeName: "中国浙江省杭州市西湖区 北山街道断桥残雪" })).toEqual({
      city: "杭州市",
      district: "西湖区",
      spot: "北山街道断桥残雪",
    });
    expect(addressOf({ administrativeArea: "台湾省", locality: "苗栗县", subLocality: "西湖乡", placeName: "台湾省苗栗县西湖乡" })).toEqual({ city: "苗栗县", district: "西湖乡" });
    expect(addressOf({ roadName: "路".repeat(40) })?.spot).toHaveLength(30);
    expect(addressOf({ countryName: "中国" })).toBeUndefined();
    const nearestIndex = await phoneFunction<(cache: Array<{ lat: number; lon: number }>, lat: number, lon: number, maxM: number) => number>("PhoneGeocode.ets", "nearestIndex");
    const cache = [
      { lat: 30.28, lon: 120.1 },
      { lat: 30.259, lon: 120.13 },
      { lat: 30.2595, lon: 120.13 },
    ];
    expect(nearestIndex(cache, 30.2801, 120.1001, 200)).toBe(0);
    expect(nearestIndex(cache, 30.2596, 120.13, 200)).toBe(2);
    expect(nearestIndex(cache, 30.27, 120.115, 200)).toBe(-1);
    expect(nearestIndex([], 30.28, 120.1, 200)).toBe(-1);
  });

  test("全天日程系统按 UTC 零点存，换成本机那一天的零点；不是 UTC 零点的原样不动", async () => {
    const localDayStart = await phoneDataFunction<(ms: number) => number>("localDayStart");
    expect(localDayStart(Date.UTC(2026, 9, 29))).toBe(new Date(2026, 9, 29).getTime());
    expect(localDayStart(Date.UTC(2026, 10, 5))).toBe(new Date(2026, 10, 5).getTime());
    const timed = Date.UTC(2026, 9, 28, 11, 30);
    expect(localDayStart(timed)).toBe(timed);
  });
});

/**
 * 包名只有一个：二狗的鸿蒙 App 是 com.catmaniii.ergo。另一次没落地的名字
 * 都不许再出现在代码、工程、文档、脚本里——包名在 AGC 建完就改不了，写错一处就是让人照着敲错的命令装不上。
 */
test("包名只认 com.catmaniii.ergo：仓库里（除了调研笔记）不许再出现旧包名", () => {
  // 废掉的包名在这里拼出来：不然这条用例自己就是一处"出现"
  const stale = [["io", "github", "catmaniii", "ergo"].join(".")];
  const bad = filesThatWouldBeCommitted()
    .filter((f) => TEXT_FILE.test(f) && !f.startsWith("docs/architecture/research/"))
    .filter((f) => {
      const content = readFileSync(path.join(REPO, f), "utf8");
      return stale.some((name) => content.includes(name));
    });
  expect(bad).toEqual([]);
  expect(readFileSync(path.join(HARMONY_DIR, "AppScope", "app.json5"), "utf8")).toContain('"bundleName": "com.catmaniii.ergo"');
});

describe("用手机地图导航（票 434）", () => {
  test("原生桥开着 openNavigation（只给主界面），名字和网页一侧 NATIVE_NAVIGATION_METHOD 一样；回 Promise，先过 allowed()", () => {
    const bridge = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/bridge/NativeBridge.ets"), "utf8");
    const main = /NATIVE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const side = /NATIVE_SIDE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const web = readFileSync(path.join(REPO, "packages/web/src/app/native-navigation.ts"), "utf8");
    const name = /NATIVE_NAVIGATION_METHOD = "([A-Za-z]+)"/.exec(web)![1]!;
    expect(name).toBe("openNavigation");
    expect(main).toContain(`'${name}'`);
    expect(side).not.toContain(`'${name}'`);
    expect(bridge).toMatch(/ {2}openNavigation\(lat: number, lon: number, name: string, mode: string\): Promise<string> \{\s*if \(!this\.allowed\('openNavigation'\)\) \{\s*return refused\(\);/);
    const panel = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/navigation/NavigationPanel.ets"), "utf8");
    expect(panel).toContain("this.context.startAbilityByType('navigation', want, callback)");
  });

  test("系统面板的参数：开车（和不认得的走法）是导航 sceneType 2、不带走法；步行、公交是路线规划 sceneType 1 带 vehicleType；名字空的不写、太长截掉；坐标不对不拉", async () => {
    const source = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/navigation/NavigationPanel.ets"), "utf8");
    const text = /\nfunction navigationWant\([\s\S]*?\n\}\r?\n/.exec(source)?.[0];
    if (!text) throw new Error("NavigationPanel.ets 里没有 function navigationWant");
    const nameMax = /const NAME_MAX = \d+;/.exec(source)![0];
    const { code } = await transformWithOxc(`${nameMax}\n${text}`, "navigationWant.ts");
    const want = new Function(`${code}\nreturn navigationWant;`)() as (lat: number, lon: number, name: string, mode: string) => Record<string, unknown> | undefined;
    expect(want(30.2529, 120.2101, "西湖边", "driving")).toEqual({ sceneType: 2, destinationLatitude: 30.2529, destinationLongitude: 120.2101, destinationName: "西湖边" });
    expect(want(30.2529, 120.2101, "", "")).toEqual({ sceneType: 2, destinationLatitude: 30.2529, destinationLongitude: 120.2101 });
    expect(want(1.3, 103.85, " Maxwell ", "walking")).toEqual({ sceneType: 1, vehicleType: 1, destinationLatitude: 1.3, destinationLongitude: 103.85, destinationName: "Maxwell" });
    expect(want(30.25, 120.21, "公司", "transit")).toMatchObject({ sceneType: 1, vehicleType: 3 });
    expect((want(30.25, 120.21, "名".repeat(80), "driving")!.destinationName as string).length).toBe(60);
    expect(want(Number.NaN, 120, "x", "driving")).toBeUndefined();
    expect(want(91, 120, "x", "driving")).toBeUndefined();
    expect(want("30" as unknown as number, 120, "x", "driving")).toBeUndefined();
  });
});

/**
 * 票 486：智感握姿。motion/HandFollow.ets 不 import 东西，整个文件拿来跑（系统那一头 HandSensor 是假的：记下订、退订，
 * 订阅回什么由测试定，系统报握持手由测试调）；原生桥的两个方法、推给网页的函数名、权限、开关默认开查源码
 */
/** 推给网页的样子 */
const handState = (supported: boolean, enabled: boolean, hand: string) => ({ supported, enabled, hand });

describe("智感握姿（票 486）", () => {
  interface Follow {
    setForeground(on: boolean): void;
    setEnabled(on: boolean): string;
    state(): string;
  }
  interface Fake {
    follow: Follow;
    calls: string[];
    pushed: unknown[];
    logs: string[];
    /** 下一次订阅回什么（0 订上，801 不支持，别的是错误码）；订上时系统马上报的握持手（undefined 不报） */
    result: number;
    immediate: number | undefined;
    enabled: boolean;
    /** 系统报握持手（订着的那个回调） */
    report(status: number): void;
  }
  let module: Record<string, unknown> | undefined;

  async function fake(enabled = true): Promise<Fake> {
    if (!module) {
      const source = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/motion/HandFollow.ets"), "utf8").replace(/^export /gm, "");
      const { code } = await transformWithOxc(source, "HandFollow.ts");
      module = new Function(`${code}\nreturn { HandFollow, handOf, SUBSCRIBED, UNSUPPORTED };`)() as Record<string, unknown>;
    }
    let callback: ((status: number) => void) | undefined;
    const f = { calls: [] as string[], pushed: [] as unknown[], logs: [] as string[], result: 0, immediate: undefined, enabled } as Fake;
    const sensor = {
      subscribe(onStatus: (status: number) => void): number {
        f.calls.push("subscribe");
        if (f.result !== 0) return f.result;
        callback = onStatus;
        if (f.immediate !== undefined) onStatus(f.immediate);
        return 0;
      },
      unsubscribe(): void {
        f.calls.push("unsubscribe");
        callback = undefined;
      },
    };
    f.report = (status) => callback?.(status);
    const Ctor = module.HandFollow as new (...args: unknown[]) => Follow;
    f.follow = new Ctor(
      sensor,
      () => f.enabled,
      (on: boolean) => {
        f.calls.push(`save ${on}`);
        f.enabled = on;
      },
      (json: string) => f.pushed.push(JSON.parse(json)),
      (text: string) => f.logs.push(text),
    );
    return f;
  }
  const state = handState;

  test("系统的握持手换成网页认的：只有左手握是 left、右手握是 right，双手握、没握着、不知道都是 none", async () => {
    await fake();
    const handOf = module!.handOf as (status: number) => string;
    // motion.HoldingHandStatus：NOT_HELD 0、LEFT_HAND_HELD 1、RIGHT_HAND_HELD 2、BOTH_HANDS_HELD 3、UNKNOWN_STATUS 16
    expect([0, 1, 2, 3, 16, 99].map(handOf)).toEqual(["none", "left", "right", "none", "none", "none"]);
    expect(module!.UNSUPPORTED).toBe(801);
  });

  test("开着、到前台才订；报的手推给网页（一样的不推）；到后台退订、回到 none；回到前台再订", async () => {
    const f = await fake();
    expect(f.calls).toEqual([]);
    f.follow.setForeground(true);
    expect(f.calls).toEqual(["subscribe"]);
    expect(f.pushed).toEqual([state(true, true, "none")]);
    f.report(1);
    f.report(1);
    f.report(3);
    f.report(2);
    expect(f.pushed.slice(1)).toEqual([state(true, true, "left"), state(true, true, "none"), state(true, true, "right")]);
    expect(JSON.parse(f.follow.state())).toEqual(state(true, true, "right"));
    f.follow.setForeground(false);
    expect(f.calls).toEqual(["subscribe", "unsubscribe"]);
    expect(f.pushed.at(-1)).toEqual(state(true, true, "none"));
    // 退订之后系统再报的不认
    f.report(1);
    expect(f.pushed.at(-1)).toEqual(state(true, true, "none"));
    f.follow.setForeground(true);
    expect(f.calls).toEqual(["subscribe", "unsubscribe", "subscribe"]);
  });

  test("订上时系统马上报的一次也认", async () => {
    const f = await fake();
    f.immediate = 1;
    f.follow.setForeground(true);
    expect(f.pushed.at(-1)).toEqual(state(true, true, "left"));
  });

  test("网页里拨开关：关掉存下来、退订、按钮回右下角（回的样子是关着、none）；再打开订上；在后台拨只存不订", async () => {
    const f = await fake();
    f.follow.setForeground(true);
    f.report(1);
    expect(JSON.parse(f.follow.setEnabled(false))).toEqual(state(true, false, "none"));
    expect(f.calls).toEqual(["subscribe", "save false", "unsubscribe"]);
    expect(f.pushed.at(-1)).toEqual(state(true, false, "none"));
    expect(JSON.parse(f.follow.setEnabled(true))).toEqual(state(true, true, "none"));
    expect(f.calls.slice(3)).toEqual(["save true", "subscribe"]);
    f.follow.setForeground(false);
    f.follow.setEnabled(false);
    f.follow.setEnabled(true);
    expect(f.calls.slice(5)).toEqual(["unsubscribe", "save false", "save true"]);
  });

  test("开关关着（偏好里是关）：到前台也不订", async () => {
    const f = await fake(false);
    f.follow.setForeground(true);
    expect(f.calls).toEqual([]);
    expect(f.pushed).toEqual([state(true, false, "none")]);
  });

  test("这台手机不支持（订阅回 801）：记下不支持、推给网页，之后回到前台、拨开关都不再订；别的错误下次回到前台再试", async () => {
    const f = await fake();
    f.result = 801;
    f.follow.setForeground(true);
    expect(f.pushed).toEqual([state(false, true, "none")]);
    expect(f.logs.join("\n")).toContain("not supported");
    f.follow.setForeground(false);
    f.follow.setForeground(true);
    f.follow.setEnabled(true);
    expect(f.calls).toEqual(["subscribe", "save true"]);
    const g = await fake();
    g.result = 31500002;
    g.follow.setForeground(true);
    expect(g.pushed).toEqual([state(true, true, "none")]);
    expect(g.logs.join("\n")).toContain("31500002");
    g.result = 0;
    g.follow.setForeground(false);
    g.follow.setForeground(true);
    expect(g.calls).toEqual(["subscribe", "subscribe"]);
  });

  test("原生桥开着 holdingHand、holdingHandFollow（只给主界面，先过 allowed()），名字和网页一侧一样；推给网页的是 __ergoHand；权限只要 DETECT_GESTURE；开关默认开", () => {
    const bridge = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/bridge/NativeBridge.ets"), "utf8");
    const main = /NATIVE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const side = /NATIVE_SIDE_BRIDGE_METHODS: string\[\] = \[([^\]]*)\]/.exec(bridge)![1]!;
    const web = readFileSync(path.join(REPO, "packages/web/src/app/native-hand.ts"), "utf8");
    const names = /NATIVE_HAND_METHODS = \[([^\]]*)\]/.exec(web)![1]!.match(/"[A-Za-z]+"/g)!.map((n) => n.slice(1, -1));
    expect(names).toEqual(["holdingHand", "holdingHandFollow"]);
    for (const name of names) {
      expect(main).toContain(`'${name}'`);
      expect(side).not.toContain(`'${name}'`);
      expect(bridge).toMatch(new RegExp(` {2}${name}\\([^)]*\\): string \\{\\s*if \\(!this\\.allowed\\('${name}'\\)`));
    }
    const push = /NATIVE_HAND_PUSH = "([A-Za-z_]+)"/.exec(web)![1]!;
    const index = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/pages/Index.ets"), "utf8");
    expect(index).toContain(`webCallScript('${push}', JSON.stringify(json))`);
    expect(index).toContain("this.holdingHand.setForeground(true);");
    expect(index).toContain("this.holdingHand.setForeground(false);");
    const motion = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/motion/HoldingHand.ets"), "utf8");
    expect(motion).toContain("motion.on('holdingHandChanged', callback)");
    expect(motion).toContain("motion.off('holdingHandChanged', callback)");
    const moduleJson = readFileSync(path.join(HARMONY_DIR, "entry/src/main/module.json5"), "utf8");
    expect(moduleJson).toContain('"ohos.permission.DETECT_GESTURE"');
    expect(moduleJson).not.toContain("ACTIVITY_MOTION");
    const settings = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/common/AppSettings.ets"), "utf8");
    expect(settings).toContain("return this.get(KEY_HOLDING_HAND_FOLLOW) !== '0';");
  });
});

/**
 * 票 389：后台放久了系统把 ArkWeb 的渲染进程收掉，App 停在最后一帧点不动。common/RenderWatch.ets 不 import 东西，整个文件拿来跑
 * （日志、探测、重载、重建、结束渲染进程都是假的，计时用 vitest 的假时钟）
 */
describe("网页渲染进程看护（票 389）", () => {
  interface Watch {
    shown(): void;
    hidden(): void;
    pageBegin(): void;
    pageEnd(): void;
    exited(reason: number): void;
    notResponding(detail: string): void;
    responding(): void;
  }
  interface Fake {
    watch: Watch;
    calls: string[];
    logs: string[];
    /** 下一次探测怎么回：answer 马上回、hang 不回、fail 出错、skip 探不了 */
    probe: "answer" | "hang" | "fail" | "skip";
    refreshOk: boolean;
    terminateOk: boolean;
  }
  let watchClass: (new (...args: unknown[]) => Watch) | undefined;
  let constants: Record<string, number> = {};

  async function fake(): Promise<Fake> {
    if (!watchClass) {
      const source = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/common/RenderWatch.ets"), "utf8").replace(/^export /gm, "");
      const { code } = await transformWithOxc(source, "RenderWatch.ts");
      const module = new Function(
        `${code}\nreturn { RenderWatch, PROBE_DELAY_MS, PROBE_TIMEOUT_MS, EXIT_WAIT_MS, VERIFY_MS, NOT_RESPONDING_GRACE_MS, MAX_ATTEMPTS };`,
      )() as Record<string, unknown>;
      watchClass = module.RenderWatch as typeof watchClass;
      constants = module as Record<string, number>;
    }
    const f = { calls: [] as string[], logs: [] as string[], probe: "answer", refreshOk: true, terminateOk: false } as Fake;
    f.watch = new watchClass!(
      "main",
      (text: string) => f.logs.push(text),
      () => {
        if (f.probe === "skip") return undefined;
        f.calls.push("probe");
        if (f.probe === "answer") return Promise.resolve("1");
        if (f.probe === "fail") return Promise.reject(new Error("no frame"));
        return new Promise<string>(() => {});
      },
      () => {
        f.calls.push("refresh");
        return f.refreshOk;
      },
      () => f.calls.push("rebuild"),
      () => {
        f.calls.push("terminate");
        return f.terminateOk;
      },
    );
    return f;
  }

  /** 打开之后加载完过一次（没加载完过的不探） */
  async function loaded(): Promise<Fake> {
    const f = await fake();
    f.watch.pageBegin();
    f.watch.pageEnd();
    return f;
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  test("在前台时渲染进程没了：马上重载（已经没了就不用结束、不用等），加载完算救回来", async () => {
    vi.useFakeTimers();
    const f = await loaded();
    f.terminateOk = true;
    f.watch.exited(1);
    expect(f.calls).toEqual(["refresh"]);
    f.watch.pageBegin();
    f.watch.pageEnd();
    expect(f.logs.at(-1)).toBe("main web: recovered");
    // 救回来了：之后不再自己去探
    await vi.advanceTimersByTimeAsync(constants.VERIFY_MS! * 2);
    expect(f.calls).toEqual(["refresh"]);
  });

  test("在后台时没了（用户手机上就是这样）：先不动，回到前台再重载", async () => {
    vi.useFakeTimers();
    const f = await loaded();
    f.watch.hidden();
    f.watch.exited(0);
    expect(f.calls).toEqual([]);
    f.watch.shown();
    expect(f.calls).toEqual(["refresh"]);
    expect(f.logs.some((l) => l.includes("render process exited, reason 0"))).toBe(true);
  });

  test("回到前台自检：网页回了就什么都不做", async () => {
    vi.useFakeTimers();
    const f = await loaded();
    f.watch.hidden();
    f.watch.shown();
    expect(f.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(constants.PROBE_DELAY_MS!);
    expect(f.calls).toEqual(["probe"]);
    await vi.advanceTimersByTimeAsync(constants.PROBE_TIMEOUT_MS! * 2);
    expect(f.calls).toEqual(["probe"]);
  });

  test("回到前台自检：系统没报回调、网页几秒不回（卡住）：结束渲染进程，等它的回调再重载，只重载一次", async () => {
    vi.useFakeTimers();
    const f = await loaded();
    f.probe = "hang";
    f.terminateOk = true;
    f.watch.hidden();
    f.watch.shown();
    await vi.advanceTimersByTimeAsync(constants.PROBE_DELAY_MS! + constants.PROBE_TIMEOUT_MS!);
    expect(f.calls).toEqual(["probe", "terminate"]);
    f.watch.exited(1);
    expect(f.calls).toEqual(["probe", "terminate", "refresh"]);
    // 等回调的计时器不会再重载一次
    await vi.advanceTimersByTimeAsync(constants.EXIT_WAIT_MS!);
    expect(f.calls).toEqual(["probe", "terminate", "refresh"]);
  });

  test("结束了渲染进程却等不到回调：到点直接重载", async () => {
    vi.useFakeTimers();
    const f = await loaded();
    f.probe = "fail";
    f.terminateOk = true;
    f.watch.hidden();
    f.watch.shown();
    await vi.advanceTimersByTimeAsync(constants.PROBE_DELAY_MS!);
    expect(f.calls).toEqual(["probe", "terminate"]);
    await vi.advanceTimersByTimeAsync(constants.EXIT_WAIT_MS!);
    expect(f.calls).toEqual(["probe", "terminate", "refresh"]);
  });

  test("重载了还是没加载完、网页也不回：重建整个网页框；救 MAX_ATTEMPTS 回还不行就停，下次回前台再来", async () => {
    vi.useFakeTimers();
    const f = await loaded();
    f.probe = "hang";
    f.watch.exited(2);
    expect(f.calls).toEqual(["refresh"]);
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(constants.VERIFY_MS! + constants.PROBE_TIMEOUT_MS!);
    expect(f.calls).toEqual(["refresh", "probe", "terminate", "rebuild", "probe", "terminate", "rebuild", "probe"]);
    expect(constants.MAX_ATTEMPTS).toBe(3);
    expect(f.logs.at(-1)).toContain("gave up after 3 tries");
    await vi.advanceTimersByTimeAsync(constants.VERIFY_MS! * 3);
    expect(f.calls.filter((c) => c === "rebuild")).toHaveLength(2);
    // 下次回到前台：重新探、重新救
    f.calls.length = 0;
    f.watch.hidden();
    f.watch.shown();
    await vi.advanceTimersByTimeAsync(constants.PROBE_DELAY_MS! + constants.PROBE_TIMEOUT_MS!);
    expect(f.calls).toEqual(["probe", "terminate", "refresh"]);
  });

  test("重载不了（网页框没接上）：改成重建", async () => {
    vi.useFakeTimers();
    const f = await loaded();
    f.refreshOk = false;
    f.watch.exited(4);
    expect(f.calls).toEqual(["refresh", "rebuild"]);
  });

  test("还没加载完过（刚打开）、探不了：不探；切到后台时、页面自己重新加载时正在探的，回来了也不认", async () => {
    vi.useFakeTimers();
    const fresh = await fake();
    fresh.watch.shown();
    await vi.advanceTimersByTimeAsync(constants.PROBE_DELAY_MS! + constants.PROBE_TIMEOUT_MS!);
    expect(fresh.calls).toEqual([]);

    const skip = await loaded();
    skip.probe = "skip";
    skip.watch.shown();
    await vi.advanceTimersByTimeAsync(constants.PROBE_DELAY_MS! + constants.PROBE_TIMEOUT_MS!);
    expect(skip.calls).toEqual([]);

    const away = await loaded();
    away.probe = "hang";
    away.watch.shown();
    await vi.advanceTimersByTimeAsync(constants.PROBE_DELAY_MS!);
    away.watch.hidden();
    await vi.advanceTimersByTimeAsync(constants.PROBE_TIMEOUT_MS! * 2);
    expect(away.calls).toEqual(["probe"]);

    const reloading = await loaded();
    reloading.probe = "hang";
    reloading.watch.shown();
    await vi.advanceTimersByTimeAsync(constants.PROBE_DELAY_MS!);
    reloading.watch.pageBegin();
    await vi.advanceTimersByTimeAsync(constants.PROBE_TIMEOUT_MS! * 2);
    expect(reloading.calls).toEqual(["probe"]);
  });

  test("系统报没响应：宽限期里又响应了就不管；一直没响应才结束渲染进程再重载；在后台报的不管", async () => {
    vi.useFakeTimers();
    const f = await loaded();
    f.terminateOk = true;
    f.watch.notResponding("reason 0, pid 1");
    await vi.advanceTimersByTimeAsync(constants.NOT_RESPONDING_GRACE_MS! - 1);
    f.watch.responding();
    await vi.advanceTimersByTimeAsync(constants.NOT_RESPONDING_GRACE_MS! * 2);
    expect(f.calls).toEqual([]);

    f.watch.notResponding("reason 0, pid 1");
    f.watch.notResponding("reason 0, pid 1");
    await vi.advanceTimersByTimeAsync(constants.NOT_RESPONDING_GRACE_MS!);
    expect(f.calls).toEqual(["terminate"]);
    f.watch.exited(1);
    expect(f.calls).toEqual(["terminate", "refresh"]);

    const away = await loaded();
    away.watch.hidden();
    away.watch.notResponding("reason 1, pid 1");
    await vi.advanceTimersByTimeAsync(constants.NOT_RESPONDING_GRACE_MS! * 2);
    expect(away.calls).toEqual([]);
  });

  test("三个网页框都接上了：主网页接没了、没响应、又响应；三个都接前后台、加载开始结束、没了", () => {
    const index = readFileSync(path.join(HARMONY_DIR, "entry/src/main/ets/pages/Index.ets"), "utf8");
    expect(index).toContain(".onRenderProcessResponding(() => this.mainWatch.responding())");
    expect(index).toMatch(/\.onRenderProcessNotResponding\(\(data: RenderProcessNotRespondingData\) => \{\s*this\.mainWatch\.notResponding\(/);
    for (const watch of ["mainWatch", "browserWatch", "sideWatch"]) {
      expect(index).toContain(`this.${watch}.shown();`);
      expect(index).toContain(`this.${watch}.hidden();`);
      expect(index).toContain(`this.${watch}.pageBegin();`);
      expect(index).toContain(`this.${watch}.pageEnd();`);
      expect(index).toContain(`.onRenderExited((event: OnRenderExitedEvent) => this.${watch}.exited(event.renderExitReason))`);
    }
  });
});

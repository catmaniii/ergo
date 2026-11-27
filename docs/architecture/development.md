**中文** | [English](development.en.md)

# 开发

搭环境、跑命令、跑测试、提交改动。系统怎么搭起来的见[系统架构](README.md)，写插件见[插件开发手册](plugin-development.md)。

用 AI 编程助手开发的，让它读 `AGENTS.md`，再照 `.claude/skills/ergo-dev/SKILL.md` 做（写插件照 `.claude/skills/ergo-plugin/SKILL.md`）。

怎么提交改动见 [CONTRIBUTING](../../CONTRIBUTING.md)。下面每节讲一件事：

- [前提](#前提)
- [从源码跑](#从源码跑)
- [常用命令](#常用命令)
- [手机 App](#手机-app)
- [写代码的约定](#写代码的约定)
- [测试](#测试)
- [升级 pi](#升级-pi)
- [文档、CHANGELOG、设计记录](#文档changelog设计记录)

## 前提

- **Windows 10 / 11**。Job 对象、目录联接、Windows 沙箱、计划任务只有 Windows 有；靠它们的测试在别的系统上跳过，守护进程在别的系统上不启动。
- **Node 22**（≥ 22.19）。**Node 大版本跟着 pi 走**（[ADR-0031](adr/0031-node-version-follows-pi.md)）：pi 的自动测试和安装脚本用哪个大版本，二狗打包、运行、测试就用哪个；pi 升级我们跟着升，pi 不升我们照旧。源码是 TypeScript，靠 Node 自带的类型剥离直接运行，守护进程没有构建步骤。
- **Git for Windows（Git Bash）**：pi 的 `bash` 工具和一批集成测试要靠它。`where bash` 的第一条应该是 `C:\Program Files\Git\bin\bash.exe`；如果只有 `C:\Windows\System32\bash.exe`（WSL 的幌子，跑不起来），先把 Git 的 bin 前插到 PATH：PowerShell 里 `$env:PATH = "C:\Program Files\Git\bin;" + $env:PATH`。没有 Git Bash 时，靠 bash 的用例会明确跳过或在超时错误里说明，不是功能坏了。
- **依赖的安装脚本**：根 `package.json` 的 `allowScripts` 把现有的几个（esbuild、koffi、onnxruntime-node、protobufjs、@google/genai）都标成不跑——原生文件都是现成的。新加带安装脚本的依赖时，核过要不要跑再记进去。Node 22 带的 npm 10 不认这个字段，照旧跑。
- **不要在开发机上直接起常驻服务**：二狗的服务由服务管家登记、启动（见[从源码安装](../user-guide/install.md#从源码安装)）。测试里起的守护进程实例和子进程是测试的一部分，测试结束时销毁。

## 从源码跑

从源码安装和升级的步骤见[安装、升级和卸载](../user-guide/install.md#从源码安装)。

### 备份和恢复

装好的程序用 `ergo backup`、`ergo restore`，怎么用见[备份](../user-guide/settings.md#备份)。从源码跑时没有 `ergo` 命令：

```powershell
npm run backup                   # 马上备份一次；定时器调的话加 -- --scheduled
# 在 packages\supervisor 里：先停守护进程
node bin\lsm.mjs stop ergo-daemon
# 在二狗目录里：数据目录要和服务管家条目里的一致
$env:ERGO_DATA_DIR = "$env:USERPROFILE\.ergo"
D:\apps\node22\node.exe packages\daemon\src\restore.ts --list                   # 看有哪些快照
D:\apps\node22\node.exe packages\daemon\src\restore.ts 2026-10-15               # 恢复某一天的
D:\apps\node22\node.exe packages\daemon\src\restore.ts 2026-10-15 --from sync   # 本机那份坏了，从另存的文件夹恢复
# 回到 packages\supervisor：再启动
node bin\lsm.mjs start ergo-daemon
```

数据目录不是默认的（设过 `ERGO_DATA_DIR`）：用 `ergo` 命令之前也要在同一个窗口里设好这个环境变量。守护进程没停时，恢复命令会拒绝执行。

### Claude Code 接入

Agent SDK（`@anthropic-ai/claude-agent-sdk`）是 Anthropic 自己的许可，二狗只把它当可选依赖。从源码跑时在二狗目录里 `npm install --no-save @anthropic-ai/claude-agent-sdk@<版本>`，版本写在 `packages/daemon/package.json` 的 `optionalDependencies`，装好后到设置 · 插件点"启用"。

### Codex 接入

Codex 不是 npm 依赖。用本机的：`npm i -g @openai/codex`，或者在设置 · 组件里装「Codex 接入」（装在数据目录的 `components\codex`，二狗先找它、再找 PATH，ADR-0046 的补充）。组件的版本钉在生成 app-server schema 的那一版（`test/fixtures/codex-app-server.schema.json` 的 `codexVersion`，`test/components/manifest.test.ts` 锁住两者相等）。换版本：先重新生成 schema、跑 `ERGO_TEST_REAL_CODEX=1` 的 `real-codex.test.ts`，再改 `packages/daemon/src/components/manifest.json` 里 `codex` 那一条的版本、两个包的大小和 `sha512`——都从 npm registry 的元数据取（`https://registry.npmjs.org/@openai/codex/<版本>` 和 `<版本>-win32-x64` 的 `dist.integrity` 换成十六进制；大小对 tarball 发带 `Range: bytes=0-0` 的 HEAD，看 `Content-Range` 的总长），不用把包下下来。

## 常用命令

都在仓库根目录跑：

| 做什么 | 命令 |
|---|---|
| 装依赖 | `npm ci` |
| 改完代码先跑这条：快车道（除主切面、契约测试外的全部单测 + 网页状态层 / UI / 构建检查） | `npm run test:fast`（约 2 分钟） |
| 主切面（真的拉起守护进程和 agent 子进程）+ 真浏览器打开页面 | `npm run test:integration`（十几分钟） |
| 全量（快车道 + 主切面 + pi 契约测试） | `npm test`（约 35 分钟；Windows 上建议 `$env:ERGO_TEST_WORKERS=2`） |
| pi 契约测试（升级 pi、改 `agent-host/`、`runtime/`、提示词装配时才跑） | `npm run test:contract` |
| 服务管家的测试（`node --test`，不在 vitest 里） | `npm run test:supervisor` |
| 单个包、单个文件、按名字挑 | `npm test -w @ergo/daemon`；`npx vitest run packages/daemon/test/agent-process.test.ts`；`npx vitest run --project daemon -t "中止"` |
| 类型检查 | `npm run typecheck` |
| lint | `npm run lint`（oxlint，配置在 `.oxlintrc.json`） |
| 收尾全套 | `npm run check`（类型检查 + lint + 全量 + 服务管家） |
| 多语言检查 | `npm run i18n:check`（[多语言](README.md#多语言)） |
| 构建网页 | `npm run build:web`（安装版，不带假数据，产物是单个文件 `packages/web/dist/index.html`）。只改了界面时开着的守护进程几秒内换上；协议（`packages/protocol` 里的方法、参数、事件类型）有改动时，网页要等守护进程重启后才换新，在这之前照旧发它启动时那一版 |
| 构建在线演示页 | `npm run build:demo`（产物在 `packages/web/dist-demo/`；改界面时先构建它，再用 `file://` 打开看效果，[页面从哪里来](README.md#页面从哪里来原型和在线演示页)） |
| 部署后打开真的页面看一眼 | `npm run smoke:page`（无头 Chrome 打开 `http://127.0.0.1:8810/`，`-- <地址>` 换地址；那一份开着「本机来的也要配对」时带上它的本机程序令牌，数据目录按 `ERGO_DATA_DIR`） |
| 构建鸿蒙 App | `npm run build:harmony`（[手机 App](#手机-app)） |
| 构建安卓 App | `npm run build:android`（[安卓 App](#安卓-app)） |
| 打发布包 | `npm run release`（`--build-mobile` 按 App 版本决定手机安装包编不编，[发布手机安装包](#发布手机安装包)） |
| 下载向量模型 | `npm run download-model` |
| 马上备份一次 | `npm run backup`（装好的程序里没有 `npm run`，是 `ergo backup`） |
| 从快照恢复 | `node packages/daemon/src/restore.ts <日期>`（装好的程序里是 `ergo restore <日期>`，都要先停守护进程） |
| 部署 VPS 公网入口的 nginx 站点 | `npm run deploy:nginx`（`-- --print` 只打印） |
| 检查项目服务的页面守不守前缀约定 | `npm run check:app-prefix -- <服务地址> --name <应用名>`（[转发本机服务的页面](README.md#转发本机服务的页面)） |
| 不起二狗校验运营接口清单和运营方案 | `npm run check:ops -- <ops.json 或方案.json> [--url <服务地址>] [--workdir <项目工作目录>]`（给了 `--url` 才真调 http 的操作；0 过了，1 没过，2 用法不对） |

## 手机 App

先讲鸿蒙，安卓见[安卓 App](#安卓-app)。

`frontend/harmony/` 是 DevEco 工程（stage 模型，`entry` 模块）：一个原生壳，ArkWeb 加载用户配好的二狗地址，网页还是守护进程提供的那份（为什么不把网页打包进 App 见 [ADR-0022](adr/0022-harmony-app-native-shell-loads-daemon-page.md)）。原生桥 `window.ergoNative` 只对配好的来源的主框架开放；"浏览"里的外部网页拿不到它。

### 构建

```powershell
npm run build:harmony                       # 默认关着 WebView 调试
npm run build:harmony -- --webview-debug    # 打开 WebView 调试（只在调试时装这个包）
```

- 用 DevEco Studio 自带的工具（先看环境变量 `DEVECO_HOME`，没设就找默认安装位置），工程没有 ohpm 依赖，不用联网。构建前先把页面桥打包进 `rawfile/page-bridge.js`、把自带语言的 `harmony.json` 收进 `rawfile/harmony-texts.json`（都是现生成的，不进仓库）。
- 产物：签过名的是 `frontend/harmony/entry/build/default/outputs/default/entry-default-signed.hap`；本机没配签名时只有同一目录下的 unsigned 包，脚本会提示怎么签。
- 依赖本机装的 DevEco，所以不进 `npm run check`。

### 签名（只做一次）

签名材料（证书、描述文件、密钥库、加密的口令）只放在本机，不进仓库：先跑一次 `npm run build:harmony` 生成本机的 `frontend/harmony/build-profile.json5`（被忽略）→ 手机打开开发者模式和 USB 调试并连上 → DevEco 打开 `frontend/harmony`，File → Project Structure → Project → Signing Configs，登录华为账号，只勾 Automatically generate signature（不勾 Associate with registered application）→ 再构建。给普通开发者的完整步骤、手动签名和常见报错见[手机上用](../user-guide/mobile.md#鸿蒙-app)。仓库里只有不含签名的模板 `build-profile.template.json5`；`frontend/test/harmony.test.ts` 检查仓库里没有签名材料。

### 安装、启动、调试

```powershell
hdc list targets
hdc -t <设备号> install -r frontend/harmony/entry/build/default/outputs/default/entry-default-signed.hap
hdc -t <设备号> shell aa start -a EntryAbility -b com.catmaniii.ergo
hdc -t <设备号> hilog | findstr ErgoApp            # App 和网页的日志
```

调试 ArkWeb 里的页面：装 `--webview-debug` 的包，`hdc -t <设备号> fport tcp:9222 localabstract:webview_devtools_remote_<App 的 pid>`，再用 Chrome 的 `chrome://inspect`。要在设备上用 `http://127.0.0.1` 连电脑上的守护进程，先 `hdc rport tcp:<端口> tcp:<端口>`；注意转本机端口（8810）时守护进程会把 App 当成本机、直接信任，只在调试时这样用。

### 原生录音

App 里按住说话用鸿蒙的 AudioCapturer：进语音模式时建好录音器、停在 PREPARED（不采集、不占麦克风、不挡输入法的语音），按下才 `start`，松手 `stop`（下一条直接 `start`，不用重建）；切到后台、离开语音模式时 `release`。格式是 16 kHz、单声道、16 位 PCM，网页加上 WAV 头照常上传。音源用 `SOURCE_TYPE_MIC`：它是唯一在各个系统版本、两个方向上都能和输入法的语音识别（`VOICE_RECOGNITION`）并存的音源。实现在 `frontend/harmony/entry/src/main/ets/voice/NativeVoice.ets`，网页一侧在 `packages/web/src/app/native-voice.ts`、`voice-native-recorder.ts`。

### 安卓 App

`frontend/android/` 是 Gradle 工程：Kotlin 原生壳加系统 WebView，也不打包网页。和鸿蒙的方法表一样，只少手机数据源（`phone*`）；原生画的部分照鸿蒙取值，集中在 `ui/ErgoTheme.kt`。详细说明见 `frontend/android/README.md`。

```powershell
npm run build:android                       # 调试版，默认关着 WebView 调试
npm run build:android -- --webview-debug    # 打开 WebView 调试（只在调试时装这个包）
npm run build:android -- --release          # 正式版，要本机有 frontend/android/keystore.properties
```

要 Android SDK（`ANDROID_HOME`，没设就找默认位置）和 JDK 17 以上，第一次构建要从官方源取构建插件和 AndroidX 库，所以不进 `npm run check`；`frontend/test/android.test.ts` 的静态核对进。构建前把页面桥打包进 `assets/page-bridge.js`、把自带语言收进 `assets/harmony-texts.json`（都是现生成的，不进仓库）。

**真机步骤**：

```powershell
adb devices
adb -s <设备号> install -r frontend/android/app/build/outputs/apk/debug/app-debug.apk
adb -s <设备号> shell am start -n com.catmaniii.ergo/.MainActivity
adb -s <设备号> logcat -s ErgoApp                  # App 和网页的日志
```

调试 WebView 里的页面：装 `--webview-debug` 的包，用 Chrome 的 `chrome://inspect`。要在设备上用 `http://127.0.0.1` 连电脑上的守护进程，先 `adb -s <设备号> reverse tcp:<端口> tcp:<端口>`；和鸿蒙一样，转本机端口（8810）时守护进程会把 App 当成本机、直接信任，只在调试时这样用。

**原生桥的安全设计和鸿蒙不同**（[ADR-0040](adr/0040-android-app-native-bridge-without-javascript-interface.md)）：安卓的 `addJavascriptInterface` 对 WebView 里所有页面和框架都可见，不能用。`ergoNative` 走 `addWebMessageListener` 和 `addDocumentStartJavaScript`，都只注册给配好的二狗来源，每条消息再核对来源和主框架。网页同步调的方法由垫片 `assets/ergo-native-shim.js` 接上。内置浏览器是另一个 WebView，只有页面桥，每句带 App 发的口令。

**联调**：`frontend/android/e2e/` 在模拟器上连临时守护进程跑，不进 `npm run check`，adb 命令都带串口，串口不是 `emulator-` 开头的直接报错。`e2e/browser.ts` 里有外部页面碰不到 `ergoNative` 的证明，改原生桥或页面桥时要跑。

**扫码连接**（鸿蒙和安卓一样）：地址页最上面"扫码连接"，扫到的文字走 `checkServerAddress`，再 `GET <来源>/api/access` 约 10 秒确认回话的是二狗（不带 cookie、不跟跳转），连不上不进配对页。判断在 `common/ConnectCheck.*`（只有判断，不碰网络），两边和协议包拿 `frontend/test/connect-vectors.tsv` 同一份例子核对。安卓用 Camera2 + ZXing 的 core 包，点按钮才要相机权限；鸿蒙用系统的 ScanKit 界面，不要相机权限。模拟器没有能对准屏幕的相机，`--webview-debug` 的包认两个测试入口（`ergoTestScanText`、`ergoTestScanImage`），正式的包没有。联调：`frontend/android/e2e/scan.ts`、`frontend/harmony/e2e/scan.ts`；安卓的相机帧到 ZXing 这一段用 `frontend/android/e2e/scan-camera.ts`（虚拟场景相机对着墙上的二维码海报）。

**原生录音**用 `AudioRecord`：进语音模式时建好、不采集，按下才 `startRecording`，松手 `stop`；切到后台、离开语音模式时 `release`。格式和鸿蒙一样（16 kHz、单声道、16 位 PCM），网页一侧不变。音源用 `MIC`。

**系统通知**是本地通知，不接 FCM，没有前台服务：进程活着才发得出，被系统杀掉后收不到。其余规矩和鸿蒙一样：第一次问授权，前台不发，同一件事只出一条，点了回到对应的页面。

**网页视频全屏**（鸿蒙和安卓一样）：网页里的视频进全屏（Fullscreen API、`<video>` 控件上的按钮）时，App 藏掉状态栏和导航条、手势条（从边缘滑一下临时出来）、屏幕常亮，横视频（宽 > 高）转横屏（两个方向都行），竖视频不转；返回键 / 返回手势先退全屏，切到后台、换地址也先退出，退出时都恢复成进去之前的样子。安卓接 `WebChromeClient.onShowCustomView`（进全屏后在页面里读视频宽高），鸿蒙接 Web 组件的 `onFullScreenEnter`（事件里带宽高），实现在两边的 `video/VideoFullscreen.*`。原生桥上的 `videoFullscreen()` 回 `true`，网页认它在不在才给全屏按钮（旧 App 没有）；只开给主界面，浏览侧边栏没有。联调：`frontend/android/e2e/video-fullscreen.ts`、`frontend/harmony/e2e/video-fullscreen.ts`。

**网页进程没了自己救回来**（鸿蒙，票 389）：后台放久了系统会把 ArkWeb 画网页的渲染进程（`com.catmaniii.ergo:render`）收掉，App 进程还在，网页框停在最后一帧、点不动。`common/RenderWatch.ets` 看着三个网页框：`onRenderExited` 在前台马上重载、在后台等回到前台再重载；主网页回到前台（`onPageShow`）还跑一句 JS 自检，4 秒没回也重载（系统没报回调的情况，日志里是 `render process has not init`）；`onRenderProcessNotResponding` 宽限 5 秒再结束渲染进程。重载不行就重新打开二狗的地址，每回前台最多救 3 回。日志都在 hilog 的 `ErgoApp` 里，以 `main web:` / `browser web:` / `side web:` 开头。网页死循环卡住的渲染进程，`terminateRenderProcess` 回成功但进程还在（模拟器上试过），这种救不回来。联调：`frontend/harmony/e2e/render-recovery.ts`（经调试口 `Page.crash` 弄崩渲染进程）。

**用手机地图导航**（票 434，只有鸿蒙）：原生桥上的 `openNavigation(lat, lon, name, mode)` 拉起系统的「选导航应用」面板（`UIAbilityContext.startAbilityByType('navigation')`，`navigation/NavigationPanel.ets`）：坐标网页转好（大陆里 GCJ-02），开车用「导航」（`sceneType` 2），步行、公交用「路线规划」（`sceneType` 1 带 `vehicleType`）；回 `"ok"`、`"bad"`、`"failed:<错误码>"`，网页不是 `ok` 就退回导航网址。面板是系统的 UIExtension，挂在 App 的窗口里画。只开给主界面；网页认它在不在来分新旧 App（`packages/web/src/app/native-navigation.ts`）。安卓不加原生方法：网页把 `geo:` 链接交给原有的"别的链接交给系统"（`MainActivity.kt` 的 `openOutside`），所以两边的方法表比对时它算"只有鸿蒙有"（`frontend/test/android.test.ts` 的 `HARMONY_ONLY`）。联调：`frontend/harmony/e2e/map-navigation.ts`（模拟器上没装地图 App，面板写「暂无可用导航方式」）。

**二狗按钮跟着握手机的手换边**（票 486，只有鸿蒙）：开关开着、App 在前台时 `motion.on('holdingHandChanged')`（`@kit.MultimodalAwarenessKit`，API 20 起，权限 `ohos.permission.DETECT_GESTURE` 系统授予），到后台、关掉开关就退订（`motion/HandFollow.ets` 管订退和状态，不 import 东西、整个拿去测；`motion/HoldingHand.ets` 接系统）。系统报的换成 `left` / `right` / `none`（只有左手握是 left；双手握、没握着、不知道、没订着都是 none）；订阅抛 801 记成这台手机不支持。原生桥上的 `holdingHand()` 回 `{supported, enabled, hand}`，`holdingHandFollow(on)` 拨开关（存在 App 的偏好 `holding_hand_follow`，默认开）、回拨完的样子，变了 `Index.ets` 经 `window.__ergoHand(json)` 推给网页。只开给主界面；网页认两个都在才算新版 App（`packages/web/src/app/native-hand.ts`），安卓没有，比对方法表时算只有鸿蒙有（`HARMONY_ONLY`）。网页那边：地图的二狗按钮照它摆左下角 / 右下角（`plugins/map/MapFab.tsx`），「浏览」里网页上常驻的按钮随页面桥的 `fab.side` 交过去（`page-bridge/rules.ts` 的 `placeCornerButton` 多一个 side），正按着时不挪（`sideAfter`）。演示页用 `?demo-hand=left|right|both|none|unsupported`（再加 `?demo-hand-off` 是开关关着）。

### 发布手机安装包

`npm run release` 顺带把两个手机安装包放进发布目录、写进 `SHA256SUMS`，和 Windows 包一起被签：`ergo-android-debug.apk`、`ergo-harmony-unsigned.hap`。文件名不带版本号，这样 `releases/latest/download/<文件名>` 一直有效。`latest.json` 不提它们，`ergo update` 和安装脚本只认 Windows 包。

**App 自己一个版本号，和电脑版分开**（[ADR-0047](adr/0047-app-version-separate-server-decides.md)）。电脑版改版本号时不动 App 的版本，App 代码没变就不升。

| 命令 | 做什么 |
|---|---|
| `npm run release` | 收现成的产物 |
| `npm run release -- --build-mobile` | 按 App 版本来，见下面。**正式发版用这个** |
| `npm run release -- --no-mobile` | 不带手机包 |

`--build-mobile` 比较 `frontend/app-version.json` 和 `downloads/README.md` 写的版本：

| 情况 | 结果 |
|---|---|
| 两边不一样 | 算升了版本：编译，并提示更新 `downloads/` |
| 一样，从上次改 `frontend/app-version.json` 到现在 `frontend/` 或 `packages/web/src/page-bridge` 变了 | 报错退出，写明要升 App 版本。测试、`frontend/android/e2e`、说明文字、`frontend/` 顶层的配置不算 |
| 一样，也没变 | 不编译，也不要工具链，发布附件直接用 `downloads/` 里现成的两个包，SHA256 照样算进去 |

打包结束打印一行给发布说明用：`手机 App：不用升级`，或 `手机 App：需要升级到 x.y`（`MIN_APP_VERSION` 比上一个发布高了才这么说）。

**升 App 版本**（App 代码改完再升，升完又改了代码就要再升）：

1. 改 `frontend/app-version.json` 的 `version`，`code` 加一。安卓从它读。
2. 改 `frontend/harmony/AppScope/app.json5` 的 `versionName` 和 `versionCode`（主版本 × 10⁹ + 次版本 × 10⁶ + 修订号 × 10³，0.4.2 是 4002000），改 `frontend/android/e2e/run.ts` 里核对的版本号。
3. `npm run release -- --build-mobile`，把编出来的两个包复制到仓库的 `downloads/`，改 `downloads/README.md` 的版本号。README 和教程的下载链接指向那里。
4. 这些一起提交。`frontend/test/app-version.test.ts` 核对几处一致，少改一处就红。

**升最低版本**：页面开始依赖新的原生能力时才升协议包的 `MIN_APP_VERSION`（`packages/protocol/src/app-version.ts`），不能比现有的 App 版本还高。低于它的 App 会收到一条待办和系统通知，页面顶上一条提示。

**二狗自己也带着安卓包**（手机上的 App 从二狗更新，[ADR-0047](adr/0047-app-version-separate-server-decides.md) 的补充）：版本目录里多一个 `app\downloads\`，放 `ergo-android-debug.apk` 和 `ergo-android.json`（`{ version, code }`），守护进程经 `GET /api/app-update`、`/api/app-update/android.apk` 发给已配对的手机（`packages/daemon/src/pairing/app-package.ts`）。发布包带哪一个由 `build/mobile.ts` 的 `androidAppForDaemon` 定：这次升了 App 版本就是刚编的那个，否则是 `downloads/` 里的（`downloads/README.md` 的版本要和 `frontend/app-version.json` 一样），证书都要对得上 `RELEASE_CERT_SHA256`，不合格就不带、写明原因（手机上照旧去发布页下）。源码装、`npm run build` 用仓库 `downloads/` 里的，不核证书。直接从仓库跑守护进程时看仓库的 `downloads/`，README 的版本和 App 版本对不上就当没有。npm 的 `ergo-ai` 包不带它。

没工具链、没产物、产物不合格时，只跳过那一个，写明原因，Windows 包照打；工具链齐了却构建失败算出错。不合格指：APK 的证书不是发布用的那把（`frontend/scripts/android.ts` 的 `RELEASE_CERT_SHA256`），HAP 带了 `--webview-debug`。这次跳过了的包，教程里的下载地址在这个版本上会 404，发版前看一眼最后几行。

**发布用的调试钥匙：** 安卓包都用同一把钥匙签，用户才能一直覆盖安装。默认放在 `~/.ergo-release/ergo-android-debug.keystore`，也可以用环境变量 `ERGO_ANDROID_DEBUG_KEYSTORE` 指定，不进仓库。`npm run build:android` 找到它就用它签，找不到就用这台机器默认的调试签名，所以外人自己构建不受影响。带 `--webview-debug` 的包绝不用它签，这样凡是这把钥匙签的包都关着 WebView 调试。

**这把钥匙要备份。** 丢了或者换了，所有用户都要卸载重装、重新配对。别人拿到它能做出覆盖安装的假包，所以不要外传。口令按调试钥匙的惯例是 `android`，保护它靠文件本身。

## 写代码的约定

- **类型剥离的限制**（守护进程和协议包直接跑 `.ts`；网页由 Vite 打包，但同样遵守）：相对导入写 `.ts` 后缀；只用可擦除的语法（不用 `enum`、`namespace`、构造函数参数属性）；纯类型导入写 `import type`。`tsconfig.base.json` 的 `erasableSyntaxOnly`、`verbatimModuleSyntax` 会查。
- **pi 的边界**：`@earendil-works/*` 只能在 `packages/daemon/src/runtime/agent-child/` 里引用，任何地方都不许转导出 pi 的东西，`agent-child/` 之外不许 import 它里面的模块（`test/pi-boundary.test.ts`）。
- **项目系统的边界**：项目系统那几个目录之外只能 import 入口 `projects/api.ts`（运营层是 `project-ops/api.ts`）；要项目系统的新东西就在入口加一个"调用方要什么给什么"的小接口（`test/projects/boundary.test.ts`）。插件同理：内核只 import 插件的 `api.ts`。
- **个人数据和密钥永不进仓库**：数据目录从配置读，测试一律用临时目录。不要读、不要打印用户主目录下 `.ergo`、`.ssh` 等真实数据。
- **写文件先写临时文件再改名，一律走 `util/atomic-file.ts`**（`writeFileAtomic`、`renameRetrying` 和异步版）：Windows 上改名覆盖一个正被别的进程开着的文件会失败（哪怕对方只是在读），它会重试；不要直接 `fs.renameSync` 一个刚写的临时文件。
- **给用户看的文字走 `t()`**（[多语言](README.md#多语言)）；给模型看的、日志标 `@i18n-ignore`。
- **代码里负责人叫 maintainer**：界面、提示词、文档都叫负责人（英文 owner），代码标识符、事件类型、接口字段、频道名、语言文件的键叫 maintainer。
- **标识符用英文，注释用中文**；领域概念用 `CONTEXT.md` 里的词。例外：系统提示文件里的占位符名用中文（`{{拉回次数}}`、`{{#立项书已确认}}`，连同代码里填值时的键）——这些文件是给用户看、给用户改的，用户在设置页的编辑框里直接写这些名字。
- **每个阈值的默认值只在它自己的模块里定一次**，配置里只写要改的。
- **样式只用 `var(--token)`**，不写死颜色、圆角、阴影（[视觉风格](README.md#视觉风格)）。
- 依赖写死精确版本，`package-lock.json` 一起提交。

## 测试

### 车道

| 车道 | 跑什么 | 什么时候跑 |
|---|---|---|
| `npm run test:fast` | 守护进程里除主切面（`test/main`）、契约测试（`test/contract`）以外的全部 + 协议包 + 网页状态层 / UI / 构建检查 + 记忆 + 鸿蒙的检查 | 改完代码每次都跑（约 2 分钟） |
| `npm run test:integration` | 主切面（真的拉起守护进程和 agent 子进程）+ `page-opens`（构建一遍，用真 Chrome 打开每一页） | 改到守护进程主线、组合根、装配时，或者合并前 |
| `npm test` | 全量 = 快车道 + 主切面 + pi 契约测试 | 发版前（GitHub Actions 打 tag 时跑） |

`npm run test:contract`（pi 契约测试）每条用例单独拉起 agent 子进程，只在升级 pi、改 `agent-host/`、`runtime/`、提示词装配时跑。服务管家的测试是 `node --test`，`npm run test:supervisor` 单独跑。两条车道的 vitest 配置在根目录 `vitest.fast.config.ts`、`vitest.integration.config.ts`，全量走根 `vitest.config.ts`；改某个包的 `setupFiles` / `include` 时几处一起改。

### 测试底座

- **立项后负责人先开口**：正式跑时点"立项"会叫醒负责人（`projects.ts` 的 `kickoffFromCard`）；`startTestDaemon` 默认关着（`kickoffOpening`），假模型的剧本不多一轮，要测的写 `true`。
- **主切面**（`packages/daemon/test/main/`）：`startTestDaemon(options)` 起一个真的守护进程（临时数据目录、系统挑的空闲端口，**从不占用 8810、8811**），秘书、负责人、评审、子 agent 接 pi 的 faux provider 按剧本回话，子进程真的拉起；`TestFrontend` 扮演前端，经 WebSocket 和 HTTP 收发、按频道等事件。WebSocket 上的长帧压了再发（守护进程压完才写、这边解压完才交出来），订阅的响应、HTTP 请求的响应、守护进程里的状态都可能比刚推的事件先到：要看"订阅补发了什么""刚才那个 HTTP 请求推了什么"的，先 `await frontend.settled()`（和网页的回执一个做法：空订阅的响应到了，之前推的就都到了），不要猜着等。时钟用 `ManualClock` 拨，不真等。
- **守卫切面**（`packages/daemon/test/guard/`）：只调判定函数，不起进程；场景文件 `scenarios/*.guard.json` 逐个跑。
- **pi 契约测试**（`packages/daemon/test/contract/`）：只验二狗依赖的 pi 行为。
- **网页**：状态层用录下的事件流回放（`recordings/`，主切面现场录：`ERGO_RECORD_EVENTS=1 npx vitest run packages/daemon/test/main/recordings.test.ts`），页面用 `page-opens.test.ts` 在真 Chrome 里打开原型，也就是演示页那份构建（本机没有 Chrome 时跳过）；`build.test.ts` 查安装版里没有假数据。
- **插件**：假内核 `test/helpers/plugin-kernel.ts` 的 `startPluginKernel`（见插件开发手册）。
- **测试里的密钥样本**在运行时拼（`test/helpers/fake-secrets.ts`），仓库里没有像真密钥的字符串。

### 不碰真数据、不联网

- 测试一律用临时目录，不碰 `~/.ergo`、不碰在跑的守护进程。
- 所有 vitest project 都挂了根目录的 `vitest.setup-no-network.mjs`：**经全局 `fetch` 发往本机回环以外的请求直接抛错**。它只拦 `fetch`，`net`、`tls` 直连拦不住，这种要自己守住。要测网络就用本机假服务（假 TTS、假 MCP、假的模型目录……）。测试一条都不花 token。
- **计划任务 `LocalServiceManager` 名字是固定的，开发机上有一个真的**：测试用 `ERGO_AUTOSTART_TASK_FILE` 换成一个 JSON 文件（`cli/autostart.ts`，安装脚本也认）。`ergo` 起 lsm 只有 `runLsm` 一个入口，在 vitest 里没设这个变量时，`install-autostart`、`uninstall-autostart` 到那儿就被拒绝，lsm 不起；停任务、起任务（`runTaskOp`，切版本时重起任务起的服务管家用）过同一道关。假任务的 `state` 是任务状态（`Running` 是有实例在跑），写 `"run": true` 时起任务真的照任务的命令用 conhost 起一个服务管家，端到端测试拿它模拟开机。`cli.test.ts`、`install-script.test.ts` 跑完比一次真任务的完整定义（只读）。安装脚本的测试用假的 `ergo.cmd`。

### Windows 上要注意

- 并行度：`ERGO_TEST_WORKERS` 设具体个数（不设是一半的核）；几套测试同时跑时用 2。
- 拨时钟跨过 03:00 会在后台唤醒记忆管理员：`startTestDaemon` 给了 `clock` 时默认停掉记忆插件，测记忆的用例写 `memoryPlugin: true`。
- 别在产品改名替换一个文件的途中轮询读它（Windows 上会 EPERM / ENOENT）：先等产品给的"做完了"的信号再读。
- 超时只为"慢"放宽，断言不放松。

## 升级 pi

1. `npm view @earendil-works/pi-coding-agent dist-tags` 查最新稳定版，读几个包 CHANGELOG 里的 Breaking Changes。
2. 所有 `@earendil-works/*` 一起改，都写精确版本：`packages/daemon/package.json` 的 `dependencies`、根 `package.json` 的 `overrides`（新版本 pi 的依赖里有新的 `@earendil-works/*` 包就也加进去）。
3. `npm install`，确认 `npm ls --all` 里 earendil 的包全是同一个版本。
4. `npm run typecheck` → `npm run test:contract` → `npm test`。子进程里挂给 pi 的只有通用桥接扩展（`runtime/agent-child/bridge.ts`），先对照 CHANGELOG 看它用到的事件、`agent-child/tool-order.ts` 用到的接口改了没有。
5. **核对 pi 的 Node 大版本**（[ADR-0031](adr/0031-node-version-follows-pi.md)）：看 pi 的 `.github/workflows/ci.yml` 的 `node-version` 和安装脚本的 `latest-v<大版本>.x` 变没变；变了就跟着换（`engines`、CI、安装包），跑全量。

## 文档、CHANGELOG、设计记录

- **改了行为，同一个提交里改文档**：用户看得到的改[用户指南](../user-guide/README.md)（有英文版的章节中英一起改），模块、协议、约定改[这一层](README.md)（中英两份），插件改插件开发手册（有测试核对代码片段和名字），新词加进 [CONTEXT.md](../../CONTEXT.md)。
- **CHANGELOG**：每个版本一节，写用户能感到的变化。
- **设计记录**（`docs/architecture/adr/`）：难以反悔、出人意料、或者在几个方案里取舍过的决定写一份 ADR，编号接着排，写背景、决定、后果。
- **记忆系统**的文档（`docs/architecture/memory-system.md`）有测试核对接口表、工具表、路径（`packages/memory/test/architecture-doc.test.ts`）。
- **第三方许可证**：依赖以 MIT / Apache-2.0 / BSD / ISC 为主，sharp 带的 libvips 是 LGPL-3.0，字体是 SIL OFL 1.1（网页构建时许可证跟着字体拷进 `dist/fonts/`）；预览 PDF 用的 pdf.js 是 Apache-2.0，它带的标准字体（Foxit、Liberation）和两个图片解码器（JBIG2、OpenJPEG）的许可证跟着拷进 `dist/pdfjs/<版本>/`；lightningcss 是 MPL-2.0，但只在构建网页时用、不进安装包。完整清单由构建脚本生成（`packages/daemon/build/`，根目录的 `npm run release` 打到 `dist/release`），放在安装包根目录：`THIRD_PARTY_NOTICES.txt`（全文）和 `third-party-licenses.json`（名字、版本、许可证、从哪来）。Claude Code 的 Agent SDK（`@anthropic-ai/claude-agent-sdk`）是 Anthropic 自己的许可，是可选依赖，不随安装包分发。

// 网页插件的类型化插槽（ADR-0027）：网页核心在哪些地方留了口子、插件往里放什么。照 dsh 的 SlotMap（调研 19 §3.7.2）：
// 插槽是编译期的一张表，插件经宿主的 ctx.register(插槽, 条目) 往里放，核心按插槽取（plugins/react.tsx 的钩子），插件之间不互相 import。
// 每个插槽的条目有一个键（页面、设置分节、日历是 id，对话条目、详情是种类，卡片是卡片类型，看板条目是条目种类），同一个键只能一个插件登记；
// 有 order 的按它排。条目里给人看的字写成取值函数（get title() { return t("…"); }），跟着语言变。
// 只有类型，不在运行时引用 React（宿主 host.ts 在 Node 里也能跑）。
// （语音插件）加了三种：输入框的语音模式（composerVoice）、整个页面挂一份的后台部件（background）、核心的设置页里由插件画的那几页（settingsPages）。
// 471：设置里「角色与声音」「语音」两页并成一页「角色与语音」（核心的页面），语音插件不再画自己的设置页（settingsPages 只剩 Claude Code、Codex），
// 改成往这一页里放语音那几块（roleVoice）。返工后一个角色 = 名字 + 一段录音：插件给"声音"那一格、新建角色的录音文件、下面几块。
// 加了数据源（dataSources）：设置 · 数据源里一个数据源下面由插件画的那一块（填 API Key、地址，测试连接）。
// 加了地图服务的底图（mapBasemaps，445）：地图页能画的一种底图。455 起地图插件自己不带哪一家，OpenStreetMap、高德、谷歌地图
// 各是一个插件，各登记一种。
import type { ComponentType, ReactNode } from "react";
import type { MorePage, Navigate, Route } from "../app/route.ts";
import type { RecordedVoice } from "../app/voice-session.ts";
import type { MapEngineFactory, MapNavTarget, SceneEngine, TileEngineOptions } from "../model/map.ts";
import type { BoardEntry } from "../model/types.ts";
import type { AgentRolesView, AgentRoleView, CalendarCell, CalendarDayDetail, ChatItem, ChatItemKind, DataSourceItemView, DataSourcesView, DataSourceView, DetailContent, DetailKind, MapRegion } from "../state/index.ts";
import type { CardProps } from "../ui/cards/CardShell.tsx";
import type { ChatItemActions } from "../ui/conversation/ChatItemView.tsx";
import type { IconName } from "../ui/icons.tsx";

/** 插件页面直接显示在导航里时整页的那一份：宽窄、这一页里点进去的那一项（item）和再下一级（sub） */
export interface PageSectionProps {
  wide: boolean;
  item: string | undefined;
  sub: string | undefined;
  navigate: Navigate;
}

/** 插件页面收进"更多"时右边（竖屏是整页）那一栏：onBack 回"更多"（宽屏没有） */
export interface PageColumnProps {
  item: string | undefined;
  sub: string | undefined;
  navigate: Navigate;
  onBack: (() => void) | undefined;
}

/**
 * 页面和路由：地址 #/more/<id>[/<item>[/<sub>]]，主导航里有一项（按 order 插进核心的几项里，state/nav.ts 的 CORE_NAV_ORDER），
 * 放不下时收进"更多"（"更多"里的入口）。直接显示在导航里时画 Section，收进"更多"时在"更多"右边那一栏画 Column。
 * 有自己地址的页面（route，日历的 #/calendar）导航、"更多"里点了去那个地址，那一页整页画 Section，没有 Column
 */
export interface PageSlot {
  readonly id: string;
  readonly order: number;
  /** 没画导航图标的风格的退路（11 套风格按 data-nav="<id>" 各画了自己的） */
  readonly icon: IconName;
  /** 导航上的名字（两个字） */
  readonly navLabel: string;
  /** 页面标题 */
  readonly title: string;
  /** "更多"菜单里的一句说明 */
  readonly sub: string;
  /** 这一页里已经有的核心设置页：这一页在时设置列表里不再列它们（记忆页里有"成批删除"，记忆插件停用时设置里列出"删除素材"） */
  readonly covers?: readonly MorePage[];
  /**
   * 盖住的核心页在这一页里的地址（记忆页的"档案"盖住"更多"里的个人档案，#/more/files[/<编号>] 换到 #/more/memory/files[/<编号>]，
   * "更多"里也不再列它）；给 undefined 的照旧去核心的那一页（只是设置里不列，比如成批删除）。item 是核心那一页地址里的下一级
   */
  readonly coverRoute?: (page: MorePage, item: string | undefined) => Route | undefined;
  /**
   * 这一页自己的地址（日历是 #/calendar[/YYYY-MM | /YYYY-MM-DD]，就在主导航上、不在 #/more 下面，搬进插件地址不变）：
   * 导航、"更多"里点了去这里，收进"更多"时也是整页。地址的拆拼还在核心的路由（app/route-hash.ts），核心按它画这一页的 Section
   * （item 是地址里的那一段）；插件停用时这个地址写"X插件没启用"。不给的是 #/more/<id>
   */
  readonly route?: Route;
  readonly Section: ComponentType<PageSectionProps>;
  /** 收进"更多"时右边那一栏；有自己地址的页面（route）不给，收进"更多"时也去它自己的地址 */
  readonly Column?: ComponentType<PageColumnProps>;
}

/** 设置分节：设置列表里核心的各页之后、"工具调用的完整内容"之前，按 order 排；画一项入口或者一块就地改的设置 */
export interface SettingsSectionSlot {
  readonly id: string;
  readonly order: number;
  readonly Section: ComponentType<{ navigate: Navigate }>;
}

/** 对话里一条怎么画（对话层），按会话条目的种类（state/chat-items.ts 的 ChatItemKind） */
export interface ChatItemSlot {
  readonly kind: ChatItemKind;
  readonly Item: ComponentType<{ item: ChatItem; actions: ChatItemActions }>;
}

/** 详情面板的正文，按条目详情的种类（state/chat-items.ts 的 DetailKind）；挂着的内部工具调用由核心接在后面 */
export interface DetailSlot {
  readonly kind: DetailKind;
  readonly Body: ComponentType<{ content: DetailContent; onOpen?: ((id: string) => void) | undefined }>;
}

/** 一种卡片怎么画（聊天、待办、任务详情里同一张），按卡片类型 */
export interface CardSlot {
  readonly type: string;
  readonly Card: ComponentType<CardProps<never>>;
}

/** 看板上一张条目卡要的：条目、多选（多选时点卡片是勾选）、从它的菜单里点"多选" */
export interface BoardEntryProps {
  entry: BoardEntry;
  selecting: boolean;
  checked: boolean;
  onToggle(): void;
  /** 从这一张开始多选（菜单里的"多选"） */
  onSelect(): void;
}

/**
 * 看板条目：按条目种类画卡片（连同长按 / 右键菜单和菜单项）。Scope 包在整个看板外面一次（菜单点了以后的对话框之类放在这里，
 * 画在看板那一栏的最后）；Entry 是每一张
 */
export interface BoardEntrySlot {
  readonly kind: BoardEntry["kind"];
  readonly Scope?: ComponentType<{ children: ReactNode }>;
  readonly Entry: ComponentType<BoardEntryProps>;
}

/** 日历：图例里的一项、每天格子里的小标、点开一天的一节（都排在核心的定时作业前面），按 order 排 */
export interface CalendarSlot {
  readonly id: string;
  readonly order: number;
  readonly Legend?: ComponentType;
  readonly CellMarks?: ComponentType<{ cell: CalendarCell }>;
  readonly Day?: ComponentType<{ day: CalendarDayDetail; navigate: Navigate }>;
}

/** 页签在主框架里挂的那一个要的 */
export interface TabMountProps {
  /** 在这一页签上时秘书会话算不算在看（"浏览"右边的侧边栏开着：秘书新消息的提醒不再弹）；插件停用、卸下时核心当作不算 */
  watching(on: boolean): void;
}

/**
 * 主导航里由插件给的页签（"浏览"）：地址（#/browse）、在导航里排在哪（state/nav.ts 的 CORE_NAV_ORDER）、什么时候有（只在鸿蒙 App 里，
 * 有原生的内置浏览器时）照旧由核心定，插件给整页（Page）、侧边栏模式（?ergo=side，App 另开的 Web 组件）的整页（Side）、主框架里挂一次的
 * （Mount：接 store 的钩子，不画东西）。键是核心导航项的名字。插件停用了导航里没有这一项，地址还在的写"X插件没启用，这一页暂时看不到"，
 * 侧边栏模式整页写同一句
 */
export interface TabSlot {
  readonly id: string;
  readonly Page: ComponentType<{ wide: boolean }>;
  readonly Side?: ComponentType;
  readonly Mount?: ComponentType<TabMountProps>;
}

/**
 * 输入框的语音模式：有在用的就在输入框右边放"文字 / 语音"切换（话筒 / 键盘），语音模式下整个输入框换成 Input（"按住 说话"），
 * 录好的整段交给 onRecorded（输入框上传后连同引用的卡片、等着的附件发出去）。没有（语音插件停用了）时没有切换、一律打字，
 * 浏览器里记着的"语音模式"留着，启用回来照旧
 */
export interface ComposerVoiceSlot {
  readonly id: string;
  readonly Input: ComponentType<{ onRecorded(voice: RecordedVoice): void }>;
}

/** 整个页面挂一份、不画东西的后台部件（agent 语音的自动播放）：挂在组合根（App.tsx），可以用状态层的钩子 */
export interface BackgroundSlot {
  readonly id: string;
  readonly Run: ComponentType;
}

/**
 * 核心的设置页里由插件画的那一页（设置 · Claude Code、设置 · Codex）：地址（#/more/<页>）、名字、在设置列表里的位置留在核心（MorePage 的一种），
 * 页面内容由插件画；插件停用时设置列表里没有这一项，地址写"X插件没启用"（插件在 owns 里写明拥有它）
 */
export interface SettingsPageSlot {
  readonly id: MorePage;
  readonly Page: ComponentType<{ navigate: Navigate }>;
}

/** 角色表"声音"那一格要的（471）：核心取回的角色表、这一行的角色 */
export interface RoleVoiceCellProps {
  view: AgentRolesView;
  role: AgentRoleView;
}

/** 新建角色框里录音那一格要的（471）：选好的录音文件（核心建角色时一起交上去）；可选，不选就跟默认角色的声音 */
export interface RoleVoicePickProps {
  file: File | undefined;
  onFile(file: File | undefined): void;
  disabled: boolean;
}

/** 角色那几块下面插件画的几块要的：核心取回的角色表（还没取到是 undefined） */
export interface RoleVoiceSectionsProps {
  view: AgentRolesView | undefined;
}

/**
 * 设置 · 角色与语音（471，核心的页面 pages/more/RolesPage.tsx）里语音的那几块。一个角色 = 名字 + 一段录音：
 * 名字（角色表、新建角色、每个 agent 用哪个角色）是内核的，录音归语音插件，它在用时登记这一条——
 * - Cell：角色表"声音"那一格（有自己的录音写多长、试听、换一段；跟默认角色的写一句、上传录音；上传框在格子里弹）；
 * - Pick：新建角色框里的录音文件（只选文件，交给核心，核心建角色时一起交上去，守护进程一步做完）；
 * - Sections：角色那几块下面的：以前导入、现在没有角色在用的录音（有才出现）、识别和合成、播放。
 * 录音的增删经核心的状态层（store 的 setAgentRoleVoice、createAgentRole，回的整份角色表并进状态层），页面跟着变。
 * 有它，角色表才有"声音"那一列、新建角色才能传录音。插件停用时这一条撤掉：页面只剩名字相关的部分
 * （守护进程在角色表里给的那句 voiceUnavailable 照旧写在页面上）
 */
export interface RoleVoiceSlot {
  readonly id: string;
  readonly Cell: ComponentType<RoleVoiceCellProps>;
  readonly Pick: ComponentType<RoleVoicePickProps>;
  readonly Sections: ComponentType<RoleVoiceSectionsProps>;
}

/**
 * 数据源的设置：设置 · 数据源的详情（核心的页面，pages/more/DataSourceDetail.tsx）里一个数据源下面插件画的那一块——
 * 填 API Key、私密地址、选区域，测试连接。键是数据源的 id（守护进程那一半在数据契约里登记的）。填的值经
 * POST /api/data-sources/<id>（action configure）交给数据源，存进守护进程的密钥区；交回的整页交给 onView 换上。
 * 插件停用时这一块不画（那一行写"X插件没启用"）。
 * onDisconnectItem：断开它下面的一样（Gmail 的一个账号）——确认框是核心页面的那一个（留着已导入的 / 连已导入的一起删），插件只说断开哪一样
 */
export interface DataSourceSlot {
  readonly id: string;
  readonly Panel: ComponentType<{ source: DataSourceView; onView(view: DataSourcesView): void; onDisconnectItem?: ((item: DataSourceItemView) => void) | undefined }>;
}

/**
 * 地图服务的底图（445，地图插件开的"地图服务"插槽的网页一半）：地图页能画的一种底图。键是地图服务的编号，和守护进程那一半
 * 登记的一样（455 起各是一个插件：openstreetmap 插件登记 osm、amap 插件登记 amap、google-maps 插件登记 google）。地图页按守护进程报的
 * （GET /api/map/config 的 providers：管哪儿、优先级、浏览器用的 Key、现在能不能用）和这里登记了的挑一家画、列地图切换；插件停用时
 * 这一条撤掉，地图页退回下一家（手动选了它的退回"自动"并说一句），一家都没有时地图页说"没有能用的地图"。
 * 坐标一律 WGS-84 进出，要转的（大陆里的 GCJ-02）由它的引擎自己转；地图插件不认得任何一家的名字，只看这里写的。
 * 两种写法：
 * - 瓦片底图（tiles）：只给瓦片的地址和署名，地图插件自己画（点、线、字也自己画），同步就能用、不用 Key；聊天卡片的缩略图也照它画
 *   （455：OpenStreetMap）；
 * - 别的（prepare）：要从外站加载脚本的（高德、谷歌）在 prepare 里加载，交回建引擎的函数。
 */
export interface MapBasemapSlot {
  readonly id: string;
  /** 名字（角标、地图切换里写的；取值函数） */
  readonly title: string;
  /** 卡片上"数据来自 X"里写的名字（取值函数；谷歌要写"Google 地图"）；不写用 title */
  readonly credit?: string;
  /** 瓦片底图（455）：写了它就不用 prepare，地图插件自己的瓦片引擎画 */
  readonly tiles?: MapTileSource;
  /**
   * 没填 Key、Key 坏了时地图页提醒的一句（455：高德国内没填 Key 时"填了高德 Key 国内地图更清楚"）：在 regions 这几个区域里、
   * 照"自动"画着排在它后面的那一家时说，按钮去 设置 · 数据源 · <dataSource>。不写就不提醒（谷歌：国外没填不催）
   */
  readonly setup?: MapBasemapSetup;
  /**
   * 准备这一家的底图：要从外站加载脚本的（高德、谷歌）在这里加载，同一个 Key 只加载一次；交回建引擎的函数。加载不上抛错
   * （message 给人看：地图页写"X 没加载上（原因）"、地图切换里这一家标"连不上"）。key 是守护进程给的浏览器用的 Key（不用 Key 的不给）；
   * kit 是地图插件借给它的东西（演示页的假高德拿瓦片引擎扮）。瓦片底图不写
   */
  prepare?(key: string | undefined, kit: MapBasemapKit): MapEngineFactory | Promise<MapEngineFactory>;
  /**
   * 这一家的导航网址（434，卡片上"用手机地图导航"在浏览器里、旧版鸿蒙 App 里用）：手机浏览器里装了这一家 App 的会被拉起，
   * 电脑上打开它的网页版导航。不用 Key。target 是 WGS-84，这一家要什么坐标自己转；导航不了这个点（高德：大陆以外）回 undefined。
   * 地图插件按点所在的区域、各家的优先级挑第一家给得出网址的（plugins/map/navigate.ts）；不写就是这一家不给导航
   */
  navigation?(target: MapNavTarget): string | undefined;
}

/** 瓦片底图（455）：瓦片的地址（z/x/y）、最大到第几级、右下角的署名 */
export interface MapTileSource {
  tileUrl(z: number, x: number, y: number): string;
  readonly maxZoom: number;
  /** 署名：链到哪（label 是链接的字，after 跟在后面的字；取值函数） */
  readonly attribution: { readonly label: string; readonly href: string; readonly after?: string };
}

/** 没填 Key 时提醒的一句（455） */
export interface MapBasemapSetup {
  readonly regions: readonly MapRegion[];
  /** 设置 · 数据源里哪一个（按钮去那里填） */
  readonly dataSource: string;
  /** 没填时说的一句（取值函数） */
  readonly noKey: string;
}

/** 地图插件借给底图的（455）：自己画的瓦片引擎（演示页的假高德拿它扮高德的地图） */
export interface MapBasemapKit {
  tileEngine(host: HTMLElement, options: TileEngineOptions): SceneEngine;
}

/** 全部插槽 */
export interface SlotMap {
  pages: PageSlot;
  tabs: TabSlot;
  settingsSections: SettingsSectionSlot;
  settingsPages: SettingsPageSlot;
  roleVoice: RoleVoiceSlot;
  composerVoice: ComposerVoiceSlot;
  background: BackgroundSlot;
  chatItems: ChatItemSlot;
  details: DetailSlot;
  cards: CardSlot;
  boardEntries: BoardEntrySlot;
  calendar: CalendarSlot;
  dataSources: DataSourceSlot;
  mapBasemaps: MapBasemapSlot;
}

export type SlotName = keyof SlotMap;

/** 每个插槽的条目按什么当键 */
export const SLOT_KEYS: { readonly [K in SlotName]: (entry: SlotMap[K]) => string } = {
  pages: (e) => e.id,
  tabs: (e) => e.id,
  settingsSections: (e) => e.id,
  settingsPages: (e) => e.id,
  roleVoice: (e) => e.id,
  composerVoice: (e) => e.id,
  background: (e) => e.id,
  chatItems: (e) => e.kind,
  details: (e) => e.kind,
  cards: (e) => e.type,
  boardEntries: (e) => e.kind,
  calendar: (e) => e.id,
  dataSources: (e) => e.id,
  mapBasemaps: (e) => e.id,
};

export const SLOT_NAMES = Object.keys(SLOT_KEYS) as SlotName[];

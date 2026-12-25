# CLAUDE.md

此文件为 Claude Code（claude.ai/code）在本仓库中工作时提供指导。

> `AGENTS.md` 是本文件的完整副本（供 Codex 使用），改动请两边同步。

## 构建与开发命令

```bash
pnpm dev          # 启动 Vite 开发服务器（扩展开发热更新）
pnpm build        # 生产构建 → dist/
pnpm preview      # 预览构建产物
pnpm test         # 本地回归测试（tsx + node:test）
pnpm lint         # ESLint 检查（Antfu 配置，TypeScript + Vue）
pnpm lint:fix     # ESLint 自动修复
pnpm protoc       # 根据 src/protobuf/barrage.proto 重新生成 protobuf 绑定
```

`tests/stability.test.ts` 覆盖判重、LRU、密度排布、面板和菜单定位、请求复用、取消、并发、超时、时间偏移、快捷键、追剧记录、排序、备份、站点设置键、弹幕合并、颜色及低密度过滤。测试使用本地数据。

## 项目概览

一个 Chrome 扩展（Manifest V3），在视频页面上注入弹幕。支持 Bilibili、腾讯视频和爱奇艺。基于 Vue 3 + Vite + TypeScript，使用 `@crxjs/vite-plugin` 打包，Element Plus 按需自动导入。

依赖里有几个是「非它不可」的，换掉就等于重写：`danmaku`（弹幕引擎）、`protobufjs`（B 站分段解码）、`pako`（爱奇艺 zlib 解压）、`idb`（IndexedDB 封装）、`axios`。

## 目录结构

```
src/
├── background.ts            Service Worker：消息路由 + declarativeNetRequest 动态规则
├── content.ts               轻量入口，启动站点检测
├── mount-content.ts         注册 <crx-content>、创建 #crx-root、挂载和销毁 content.vue
├── popup.ts                 Popup 引导：挂载 popup.vue
├── message-type.ts          MessageType 枚举
├── symbol.ts                contentInjectionKey + ContentInjection 接口
├── components/
│   ├── content.vue          轻 DOM 包装层：floatBubbleOpened 开关，只渲染 <crx-content>
│   ├── content.ce.vue       核心组件：弹幕、播放、悬浮条、全屏、增删改查 UI
│   ├── video-list.ce.vue    视频网格 + 右键菜单 + 行内重命名
│   ├── episode-list.vue     剧集列表、定位、上下集和追剧标记
│   ├── playback-controls.vue 自定义播放控制栏
│   ├── display-settings.vue  密度、外观、过滤与颜色设置
│   ├── backup-panel.vue      备份导入导出与确认
│   ├── context-menu.ce.vue  单例视频右键菜单
│   ├── scroll-label.ce.vue  长文本跑马灯
│   ├── popup.vue            工具栏弹窗外壳：「搜索」/「设置」两个 tab
│   └── search-panel.vue     搜索面板 + 当前页面卡片
├── hooks/
│   ├── startPage.ts           站点偏好、动态视频检测和按需挂载
│   ├── useCustomPlayback.ts   自定义媒体、播放时钟和进度操作
│   ├── usePlaybackHistory.ts  选集、已播放和分集进度保存
│   ├── useEpisodeLoader.ts    选集请求、缓存、取消和切换
│   ├── useBarrageTiming.ts    当前播放剧集的偏移预览、合并保存与同步
│   ├── useDraggableRail.ts     悬浮条拖拽 + 吸附
│   ├── useIframeMouseBridge.ts 全屏 iframe 鼠标事件桥
│   └── useCatchMouseMove.ts    mousemove 空闲检测（注意：导出名是 useCatchMoveMouse）
├── shared/                  无后台副作用，供三个入口共享
│   ├── barrage-timing.ts    分集和全剧时间偏移的共享规则
│   ├── models.ts            Platform、BarrageMode 和通信数据结构
│   ├── library.ts           播放记录、置顶和拖动顺序
│   ├── backup.ts            JSON 备份校验、导出与导入去重
│   ├── site.ts              站点设置键
│   └── search.ts            搜索结果校验和 extractTvidFromUrl
├── service/                 仅 Service Worker 侧使用
│   ├── base.ts              axios 实例、getDB()
│   ├── video.ts             videos store 的唯一 CRUD 面
│   ├── barrage.ts           3 个平台弹幕抓取器
│   ├── barrage-request.ts   全局并发限制、重试和取消
│   ├── barrage-tasks.ts     跨标签页请求复用与订阅释放
│   ├── episode.ts           3 个平台剧集获取
│   ├── search.ts            3 个平台搜索
│   ├── emoji.ts             腾讯弹幕表情
│   └── index.ts             桶导出
├── utils/
│   ├── manual-add.ts        URL→平台匹配 + 按 URL / 按页面 DOM 解析
│   ├── barrage-renderer.ts  弹幕节点和实例专用的评论列表
│   ├── barrage-clock.ts     只读偏移时钟与快捷键
│   ├── barrage-cache.ts     按剧集数量和弹幕条数双重限制的 LRU
│   ├── panel-layout.ts      当前文档视口和上下可用空间计算
│   └── barrage-settings.ts  播放设置 + 过滤/密度管线
├── style/                   theme / common / animation / content.ce.scss / popup.scss
├── types/                   auto-imports.d.ts、components.d.ts、danmaku.d.ts
└── protobuf/                barrage.proto + 生成的绑定
```

## 架构

### 三个入口

| 入口 | 文件 | 用途 |
|------|------|------|
| Service Worker | `src/background.ts` | 消息中枢、declarativeNetRequest 跨域规则、连接 content ↔ popup |
| Content Script | `src/content.ts` | 每页只启动轻量检测。需要界面时通过 `defineCustomElement` 创建 Web Component（`<crx-content>`）并挂载一个 Vue 包装组件 |
| Popup | `src/popup.ts` | 工具栏按钮弹窗（搜索/手动添加视频 + 设置面板） |

轻量入口按全局开关及当前主机名的偏好运行。默认 always 直接加载悬浮条。auto 检测顶层页面和同源 iframe 中的 video，之后只观察新增节点。off 卸载并停止检测。首次加载必须先等待 @webcomponents/custom-elements，再动态导入 mount-content.ts，确保 Vue 使用正确的 HTMLElement。关闭 Vite 的 modulePreload，避免向宿主站点请求扩展分块。界面加载后断开检测，关闭时卸载应用并移除根节点。

### 消息流转

```
Content Script ←→ Service Worker ←→ 平台 API（Bilibili/腾讯/爱奇艺）
     ↕                    ↑
   Popup（搜索添加 / 设置项）  └── 手动添加：popup 直接 chrome.tabs.sendMessage 到内容脚本
```

**这里有两套互不相干的命名空间**，改消息时最容易搞混：

- **`MessageType` 数字枚举**（`src/message-type.ts`）——内容脚本与 popup 从 `@/message-type` 取枚举，避免在页面重复注册后台路由。保留 `background.ts` 的 `export { MessageType }` 兼容转出。增删改成功后由后台向普通页面和本地文件页广播 `SYNC_CONTENT_DATA`，发送方不再单独请求广播。
- **裸字符串 `{ type: 'popup', ... }`** ——popup ↔ content 之间的设置同步，**不经 background**，也不属于 `MessageType`。popup 用 `sendMsgToAllContent` 遍历所有标签页发 `chrome.tabs.sendMessage`；`content.vue` 认 `floatBubbleOpened`，`content.ce.vue` 认 `isCustomPlay`。

background 的路由是单个 `chrome.runtime.onMessage.addListener` 里的 `switch (message.type)`，**`return true` 写在 switch 外面、是无条件的**（不是只在异步分支里），所以包括 `GET_VIDEO_NAME`、`OPEN_ADD_PANEL` 这些没有 case 的类型也会返回 `true`。监听器回调不能写成 `async`。

手动添加时，popup 通过 `chrome.tabs.sendMessage` 直接向页面发送 `PREPARE_PANEL`，等界面加载完成后再发送 `OPEN_ADD_PANEL`。这两条消息均不经后台。前者在 startPage.ts 异步处理，后者在 content.ce.vue 同步解析页面并打开确认框。爱奇艺可能需要读取页面 DOM。

`MessageType.GET_VIDEO_NAME` 是死枚举——全仓库只有它自己的声明，没有任何发送方或 handler。

### 数据与存储

**IndexedDB**（`barrage_database`，version 1，store `videos`，`keyPath: 'id'` + `autoIncrement`）：持久化用户添加的视频条目。`getDB()`（`service/base.ts`）把连接 promise 惰性缓存起来。记录形状即 `Video`：

```ts
interface Video {
  id?: number
  name: string
  platform: Platform
  params: Record<string, any>
  timing?: BarrageTiming
  history?: PlaybackHistory
  favorite?: boolean
  pinned?: boolean
  order?: number
  revision?: number
}
```

`id` 可选，因为是 autoIncrement 分配的。**只有 Service Worker 侧碰 IndexedDB**，CRUD 全部收口在 `service/video.ts`（content 与 popup 一律通过消息间接读写）。

**追剧与排序**

选集成功写入 history.lastVid，开始播放后将 vid 加入 played。自定义模式按 vid 在 positions 保存整秒进度，正常播放约每 10 秒写一次，暂停、定位、切集、页面隐藏和卸载时提交。播放结束或控制栏重置会清除该集进度。自动模式只读真实视频时间。上集、下集始终按平台原始集序切换。置顶优先，同平台、同置顶状态内可拖动。更新历史时广播本集增量和 revision，发现版本跳跃时重新加载列表。时间偏移使用独立版本。

**备份**

JSON 格式 barrage-extension v1，按显示顺序导出，不携带数据库自增 ID。导入时弹窗和后台分别校验。后台在同一事务内判重并追加新剧，保留本地同剧和进度，随后恢复显示设置和集数排序。站点偏好、播放模式与悬浮条位置不随备份迁移。

**chrome.storage.local**

| 键 | 形状 | 读 | 写 | 同步 |
|----|------|----|----|------|
| `site:<hostname>` 或 `site:file` | auto / always / off | startPage.ts、popup.vue | popup.vue | storage.onChanged |
| `floatBubbleOpened` | `boolean` | `startPage.ts`、`popup.vue` | `popup.vue` | storage.onChanged 和 popup 广播 |
| `isCustomPlay` | `boolean` | `content.ce.vue`、`popup.vue` | `popup.vue`、`content.ce.vue` | **仅 popup → content**，反向不同步 |
| `barrageSettings` | `BarragePlaybackSettings` | `content.ce.vue` | `content.ce.vue`、备份导入 | storage.onChanged |
| `episodeOrderDesc` | `boolean` | `content.ce.vue` | `episode-list.vue`、备份导入 | storage.onChanged |
| `floatBubblePosition` | `{ side: 'left' \| 'right', top: number }` | `content.ce.vue` | `content.ce.vue` | 否 |

`floatBubblePosition.top` 是**视口 px**；`restoreBubblePosition` 会校验两个字段并拒绝非有限的 `top`。`content.ce.vue` 在初始化时用一次 `chrome.storage.local.get([...])` 批量读 4 个键（不含 `floatBubbleOpened`），读完才把 `initialized` 置为 `true` —— **`initialized` 才是悬浮条的挂载开关**，所以这个顺序不能调。

`popup.vue` 的 `floatBubbleOpened` 与 `isCustomPlay` 两个 watcher 都**不带 `immediate`**：只有用户真正拨动开关时才写 storage 并广播。`isCustomPlay` 曾带 `{ immediate: true }`，后果是每次打开 popup 都无条件广播一次存储的模式 —— 内容脚本收到后会走 `setCustomPlay()` 重跑媒体识别，把已经自动降级（见「渲染」）的页面反复拽回注定失败的自动模式并重复弹提示。

**判重**：以平台、ID 类型和 ID 值共同确定身份。B 站 `ep_id`、爱奇艺 `tvid` 在保存时尝试补齐 `season_id`、`aid`，不可用时保留单集身份；同平台旧记录按需补齐。网络操作必须在事务之外。最终判重和添加在同一 `readwrite` 事务里完成，避免跨页同时写入。

**弹幕数据**：每页 `BarrageCache` 按本地视频 ID 和剧集 `vid` 索引，最多 5 集且总计不超过 15 万条，不持久化。单集超限仍能播放，不入缓存。`content.ce.vue` 统一处理选集；切集、加载中返回、删除和卸载使旧请求失效。浏览中的 `selectedVideoId` 和播放中的 `playbackVideoId` 分离，自动模式返回列表不会中断已加载的剧集。

### 平台支持

`Platform` 枚举（`shared/models.ts`）：**1 = 腾讯，2 = Bilibili，3 = 爱奇艺**（B 站是中间值，别按直觉假设顺序）。分发通过以 `Platform` 为键的 `platformToRequest` 查找对象实现。

| 平台 | 弹幕抓取器 | 分段 | 并发 | 格式 |
|------|----------|------|------|------|
| Bilibili | `BiliBiliBarrageFetcher` | 6 分钟，1-based | 6（默认） | protobuf，`protobufjs` 解码，`elem.mode` 原样透传 |
| 腾讯视频 | `TencentBarrageFetcher` | 30 秒，按 `segment_start` 过滤 | 8 | JSON |
| 爱奇艺 | `IqiyiBarrageFetcher` | 5 分钟，1-based | 4 | zlib 压缩 XML，`pako` 解压后正则解析 |

剧集来源：Bilibili 走 `pgc/view/web/season`；腾讯走 `PageServer/GetPageData` RPC（两阶段，先 `page_context: ''` 抓 tab 再逐页取）；爱奇艺走 `album/avlistinfo`，只有 `tvid` 时回退 `playervideoinfo`。

`service/barrage-tasks.ts` 按平台、vid 和时长共享在途请求，通过 `CANCEL_BARRAGES` 释放本标签页当前文档的订阅。最后一个订阅离开时中断；切集时保留 250ms 供快速切回复用。整集上限 90 秒。单次 HTTP 超时 12 秒，跨标签页弹幕请求同时最多 12 个。`service/barrage-request.ts` 的 `requestWithRetry` 最多 3 次，退避 `250 * 2 ** attempt` ms，永久 4xx 不重试（408、429 除外）。`service/barrage.ts` 中 `fetchInBatches` 默认并发 6。分段重试耗尽返回 `null`，成功但无弹幕才是 `[]`。有失败且无可用数据返回 `status: 0`；有可用数据则标记 `partial`。只有完整成功才写入缓存。

`GET_BARRAGES` 由 `content.ce.vue` 发起，过滤发生在客户端。`episode-list.vue` 只发出选集事件。滚动与固定弹幕都使用 `utils/barrage-renderer.ts` 创建文本和表情节点，不将平台内容作为 HTML 解析。

### 跨域请求

`background.ts` 里 3 条 **declarativeNetRequest 动态规则**（不是静态 `rule_resources`），在 `onInstalled` 时用 `updateDynamicRules` 注册，全部 `resourceTypes: ['xmlhttprequest']`，作用是补上各平台 API 要求的 `referer` / `origin`：

| id | urlFilter | 设置的头 |
|----|-----------|---------|
| 1 | `video.qq.com` | `referer` + `origin` → `https://v.qq.com` |
| 2 | `bilibili.com` | `referer` → `https://www.bilibili.com`（无 origin） |
| 3 | `iqiyi.com` | `referer` + `origin` → `https://www.iqiyi.com` |

## 弹幕管线

### 播放设置（`src/utils/barrage-settings.ts`）

`barrageSettings` 在 `content.ce.vue` 里是 `reactive({ ...DEFAULT_BARRAGE_SETTINGS })`，**默认值定义在 `utils/barrage-settings.ts`**，不在组件里。

| 字段 | 默认 | `normalizeBarrageSettings` 归一化 | 作用 |
|------|------|-----------------------------------|------|
| `speed` | 1 | `clamp(0.5, 2)` | 滚动速度 = `BASE_BARRAGE_SPEED`(144) × speed；同时参与轨道碰撞的 duration 计算 |
| `displayArea` | 25 | 吸附到 `[12.5, 25, 50, 75, 100]` | 容器高 `calc(Nvh + 1px)`；**兼作密度的 `areaScale = N / 25`** |
| `density` | 60 | `round(clamp(20, 100))` | 见下 |
| `fontSize` | 16 | `round(clamp(12, 32))` | 行高 `max(24, ceil(fontSize * 1.5))` |
| `opacity` | 85 | `round(clamp(MIN_BARRAGE_OPACITY=10, 100))` | 容器 `opacity` |

`displayArea` 兼容一个旧字段 `rows`（`rows / 24 * 100` 迁移），当前没有代码写它。

最小档 1/8（12.5%）是给上下带黑边的宽银幕电影准备的：16:9 屏幕上顶部黑边占屏高 `50 × (1 − 屏幕宽高比 / 片源宽高比)`，2.35:1 是 12.2%、2.39:1 是 12.8%，12.5% 正好卡在两者之间，弹幕带落进黑边里不压画面。这只是个折中值——16:10 屏上同一部片子的黑边是 16.0%，1.85:1 片源则只有 1.9%（任何档位都会压到画面）。要精确贴合得按 `videoWidth / videoHeight` 与视口比例实时算，且识别不了黑边烤进画面的 1920×1080 片源。

另有五个布尔项。showScroll、showTop、showBottom、mergeDuplicates 默认开启，originalColor 默认关闭。渲染只取平台样式中的合法十六进制颜色，其余用白色。

### 过滤与密度

当前集用 `shallowRef` 整体替换。`barrageLayout` 只含速度、字号、密度、显示区域。透明度直接作用于两个舞台，不参与过滤或实例重建。弹幕库会给评论挂载 DOM 节点，`createDanmakuComments` 须为每个实例新建评论列表，不放进响应式缓存。

1. 获取完成后 `prepareBarrages` 丢弃空内容或非法时间，分组后分别按 offset 升序、weight 降序排序，原数组不变。完整成功的预处理结果进入 LRU。
2. `sampleBarrages` 先应用显示类型和重复合并。相同类型与去首尾空白后的同文弹幕按第一条起算 10 秒合并，保留首条时间和最高权重。滚动、固定两组独立判断，合并后数量不超过 max(10, 剧集秒数 / 10) 时跳过权重、长度和比例抽样。满密度保留类型和合并选项，跳过固定限流。
3. `filterBarragesForDisplay` 使用当前舞台尺寸计算滚动弹幕轨道；同一字号的文字宽度存于 WeakMap，字号改变后重建。直接传原始数组时仍可一次性完成以上全部步骤。

**没有模式白名单**。`BarrageMode`（`shared/models.ts`）有 `SCROLL=0 / BOTTOM=4 / TOP=5 / REVERSE=6 / ADVANTAGE=7 / CODE=8 / SCRIPT=9`，但代码只特判 TOP/BOTTOM，`REVERSE`/`ADVANTAGE`/`CODE`/`SCRIPT` 会被当成滚动弹幕渲染。渲染侧 `createDanmakuComments` 又进一步收敛成 `mode === TOP ? 'top' : 'bottom'` —— **任何非 TOP 的 special 都按底部渲染**。实际抓取器只产出 SCROLL/TOP/BOTTOM。

一个 `density` 驱动 5 套机制：

- `getMinimumWeight` —— `density >= 100` 时直接 `-Infinity`（等于关闭权重过滤）；`<= 60` 用 `profile.minWeight`；60→100 之间在 `minWeight` 与 `denseMinWeight` 线性过渡。
- `sampleEvenly` —— 比例抽稀（`density / 100` 累加器）。
- `selectNonOverlappingScrollBarrages` —— 轨道分配 + 每秒上限 + 最小间隔 + 同时间戳上限；**找不到空轨道就丢弃该条**，接受时写入 `lane`。
- `limitSpecialBarrages` —— 固定弹幕的每秒上限与按模式最小间隔，top/bottom 分别计数。
- `areaScale` —— 由 `displayArea` 参与缩放上述限流阈值（`displayArea` 越大允许越密）。

**`density === 100` 是逃生舱**：权重过滤关闭、`minContentLength` 降到 1、每秒上限 `Infinity`、最小间隔 0、同时间戳上限放宽到轨道数，但**轨道防重叠仍然生效**。UI 提示文案（`content.ce.vue` 设置面板）说的就是这件事。

各平台的 `DENSITY_PROFILES`（`minWeight / denseMinWeight / minContentLength / scrollPerSecond / specialPerSecond / scrollInterval / specialInterval / maxSameTimestamp`）：

| 平台 | 值 |
|------|-----|
| BILIBILI | 2 / 1 / 2 / 7 / 2 / 150 / 500 / 1 |
| TENCENT | 50 / 20 / 2 / 4 / 2 / 220 / 500 / 3 |
| IQIYI | 1 / 0 / 2 / 3 / 2 / 260 / 600 / 3 |

腾讯的 `minWeight` 门槛（50/20）显著高于另外两家，这是按平台弹幕质量定的，不要「顺手对齐」。

### 渲染

`content.ce.vue` 中两个模块级（**普通 `let`，不是 ref**）的 `Danmaku` 库实例：

- **`danmaku`** —— 滚动弹幕，`speed: BASE_BARRAGE_SPEED * barrageSettings.speed`
- **`specialDanmaku`** —— 顶部/底部固定弹幕，**`speed` 硬编码 500**，不乘 `barrageSettings.speed`

两者各有一个舞台：`scrollBarrageEl`（`.crx-barrage-scroll`，`width: calc(100vw + 150px)`）与 `specialBarrageEl`（`.crx-barrage-custom`，`width: 100%`）。**两个宽度有意不同，别顺手对齐**：库给 top/bottom 弹幕算的水平位置是 `(width - cmtWidth) >> 1`，而 `width` 取 `container.offsetWidth`，所以固定弹幕的舞台必须是视口宽（fixed 元素的 `100%` 不含经典滚动条），否则中线会右移 `(150 + 滚动条宽) / 2`；滚动舞台那多出的 150px 则是为了让弹幕从右侧屏外飞入。注意 `_.duration = _.width / _.speed` 同时当固定弹幕的停留时长用，改舞台宽度会连带改掉它。

两者共享一个媒体元素（自动模式用真实的 `<video>`，自定义模式用 `fakeMedia`）。生命周期三个函数分工明确：

- `initDanmaku()` —— 一起创建。内部先解析媒体元素：非自定义模式找页面 `<video>`，找不到再扫同源 iframe；仍然没有就弹 `ElNotification` 并**直接赋值 `isCustomPlay.value = true` 回退到自定义模式**（这里刻意不走 `setCustomPlay`；降级也**只写本地 ref、不写 storage**，所以 storage 里仍是「自动」—— 本页的真实模式看悬浮球气泡上的 `A`/`C`，popup 的开关只是设置本身）。Danmaku 库构造函数内部会调用 `resize()`，因此仅在视口/布局变化后才需要显式 `resize()`。
- `destroyInstances()` —— 只销毁实例，**不动时间也不动播放态**。
- `destroyDanmaku()` —— 在 `destroyInstances()` 之上停表 + `isPlaying = false` + 复位时间。

`rebuildDanmakuForSettings()`（布局设置变更 / 视口变化 / 全屏切换后）走的是 `destroyInstances()` + `initDanmaku()`。 `ResizeObserver` 监听滚动舞台，初始化前把真实宽高写入 ref，确保尺寸变化使轨道分配缓存失效。

## 弹幕时间偏移

- `Video.timing` 为可选字段，结构为 `{ revision, seriesMs, byEpisode }`，旧记录默认 0，不变更 IndexedDB 版本。`SET_BARRAGE_OFFSET` 在 Service Worker 的读写事务中按集修改或全剧覆盖，成功后通过 `SYNC_CONTENT_DATA` 广播偏移和版本号。删除视频时一起删除。
- 使用 `playbackVideoId` 与正在播放的 `vid`，不是正在浏览的 `selectedVideoId`。单位为整数毫秒，最小步长 100ms，上限 ±600000ms。分集显式 0 仍可覆盖非零的全剧默认值。应用到全剧会清空分集设置。连续操作合并 200ms，切集、页面隐藏（pagehide）和卸载时立即提交。
- `createBarrageClock` 给两个引擎提供同一个只读时钟：`源时间 - 偏移秒数`，正数延后，负数提前。允许负时间，切勿改变视频或 `fakeMedia` 的时间。调节时只通知引擎自己的 seeking 监听，不向网页派发事件，不重新排轨或创建实例。
- `Alt + ,` / `Alt + .` 微调 0.1 秒，加按 Shift 改为 1 秒。仅选集后生效，避开输入框、输入法和滑块；同源 iframe 需在对应文档绑定并清理监听器。显示设置恢复默认不改变时间偏移。

## 播放模式

悬浮条「重置弹幕」走 `clearEpisode()`，清空选中剧集、播放状态并取消请求；自定义控制栏的「重置」走 `handleReset()`，保留剧集，回到 0:00 暂停。

- **自动模式**：同步到页面上的真实 `<video>` 元素。找不到视频时回退到自定义模式。
- **自定义模式**：使用响应式 `fakeMedia` 对象驱动。控件为播放/暂停、±10 秒步进（`STEP_SECONDS = 10`）、进度条、分/秒输入框，另有循环播放开关；到达结尾自动暂停。切到自定义模式或重新选中剧集后恢复该集的有效进度并暂停，缺少进度或进度越界时从零开始。重建实例保留当前时间与播放态。

### `fakeMedia` 的约束

它是个手写的 `reactive({...})`，只有 5 个成员：`currentTime`、`paused`、`playbackRate`、`addEventListener`、`removeEventListener`。几个不显然的地方：

- **不能用 `class extends EventTarget`**：`reactive()` 的 Proxy 会破坏 EventTarget 的内部槽，`dispatchEvent` 会抛 `Illegal invocation`。所以事件表是手写的 `Map`，且这些方法都不依赖 `this`。（`playbackRate` 声明了但全仓库没有任何读写，属历史遗留。）
- Danmaku 库是事件驱动的（构造时绑定 `play`/`playing`/`pause`/`waiting`/`seeking`），所以 `addEventListener`/`removeEventListener` **不能写成空函数**——那等于废掉库的全部能力。补上之后暂停 = 库自己停掉 RAF（弹幕冻在原地）、seek = 库自己重算二分游标（不必销毁重建）。
- `emitMediaEvent` 迭代的是 `[...set]` 快照：handler 可能触发 `destroy` → `unbindEvents` 而改动同一个 Set。`clearMediaListeners()` 在 `initDanmaku` 开头调用，清掉上一次构造失败残留的孤儿 handler。
- 只派发 `play` / `pause` / `seeking`；库绑的 `playing` / `waiting` 是缓冲语义，伪媒体没有缓冲。注意 Map 的键只是 TS 类型，库若真注册了 `playing` handler，它会静静躺在 Map 里永不触发。
- `fakeMedia.paused` **只有一个写点**：`initDanmaku()` 构造实例之前设为 `!isPlaying.value`。库构造函数据此决定是否自动 `seek()+play()`，所以重建实例时能自动续播，不需要额外的状态记录。其余地方改播放态一律走 `setLibraryPaused()` 发事件。
- `applySeek()` 是所有定位操作的唯一入口（钳制到 `[0, totalDuration]` + 写 `currentTime` + 派发 `seeking`）。
- `setLibraryPaused()` 只同步库实例的播放状态（拖动期间临时用），不动 `isPlaying`、不动时钟。

### 播放时钟

时间推进用 `requestAnimationFrame`，**用的是 rAF 回调的 `wall` 时间戳参数**（不是显式调用 `performance.now()`，虽然同源）。唯一实现是 `timeDriverTick`：

- 每帧先把自己重新排进 rAF，再算 `delta = (wall - lastFrameWall) / 1000`。
- `lastFrameWall === 0` 表示未播种：只记基线、不推进。暂停后重新起播、以及 `visibilitychange` 回到可见时（`document.hidden` 为假就 `lastFrameWall = 0`），都靠这个机制重新播种，因此**不累积漂移、也不跳变**。
- `delta > MAX_FRAME_DELTA`（0.25s）时被钳到上限，兜住后台/长卡顿。
- 只在 `isPlaying && !isSeeking` 时推进，终点交给 `advanceTime`：开了循环就 `applySeek(0)` 保持播放态，否则 `applySeek(total)` + `applyPlayState(false)`。

## 悬浮条

悬浮条（`.crx-content`）**整条**都是拖拽把手（含图标按钮和彩色气泡），松手后横向**必须**吸附到左/右边缘（取较近的一侧），纵向保留拖放高度。拖动逻辑在 `src/hooks/useDraggableRail.ts`。

气泡和三个图标按钮是 `.crx-content` 的**直接 flex 子项**，中间没有容器，间距靠 `space-between` 均分：富余空间切成 3 份落在项与项之间，两端只剩轨道自己的 `padding`，所以左右内缩必然对称。**别再给图标套一层容器** —— 那样 `space-between` 只在容器内部生效，容器末尾会多出一格间隙，看起来就是右边比左边空。图标样式用直接子选择器 `> .el-icon` 匹配，写成后代选择器会连带改掉面板里图标的颜色（比如弹窗的关闭按钮）。

### 拖拽手势

- **拖拽监听挂 window，不给悬浮条 `setPointerCapture`**。指针捕获会把后续指针事件的目标重定向到捕获元素，`click` 的事件目标因此变成悬浮条本身，而图标按钮是它的**后代**（不是兄弟节点），就再也收不到点击了。代价是要自己收尾：`pointerup` / `pointercancel` / window `blur` 三条路径都收敛到 `endDrag()`，并在 `onBeforeUnmount` 里调 `stop()`。挂的是 `rail.ownerDocument.defaultView`（不是裸 `window`），全屏搬进 iframe 后仍然挂在正确的窗口上。
- 拖拽结束那一次 `click` 由捕获阶段的 `@click.capture` 吞掉（`onClickCapture`）。必须在捕获阶段：只有在悬浮条上先拦下来，才能挡住下面图标按钮和气泡各自的点击处理。该标志每次 `pointerdown` 重置，只吞一次。
- 面板（`-popup` / `-settings`）是悬浮条的**子元素**，所以在悬浮条上按下时要跳过命中面板的情况，否则在剧集列表里滚动、拖滑块都会被当成拖拽。这就是 `useDraggableRail` 的 `ignore` 选项（传入 `.crx-content-popup, .crx-content-settings`）。
- **抓取偏移必须在越过 5px 阈值时才量**（`DRAG_THRESHOLD`）：悬浮条平时处于收起态，按下瞬间多半还在 `:hover` 的 left 过渡中途，提前量到的是旧坐标，会导致起步横向跳变。
- 拖拽中**横向不做钳制**：悬浮条收起时有一截在视口外，硬把它拽回屏幕内会让起步跳一整段收起距离；而横向位置不持久化（只存左/右停靠方向），松手必定吸附到边缘，所以中途甩出视口无所谓。纵向要钳制，因为高度会被持久化。
- `pointerdown` 要 `preventDefault()`（否则拖拽会选中宿主页面文字）。`click` 不是 compatibility mouse event，不会被 `preventDefault` 一并取消，所以气泡和图标按钮的 `@click` 都照常有效。
- `touch-action: none` **不能**挂在 `.crx-content` 上：`touch-action` 由祖先链取交集，祖先禁掉了后代无法重新打开，会让面板里的列表没法触摸滚动。只能加在气泡和图标区这种不滚动的区域上。光标不做特殊处理，整条保持默认。

### 停靠与吸附

定位只用 `left` 一个属性表达，两个方向共用：

| 变量 | 值 | 说明 |
|------|-----|------|
| `--crx-rail-w` | `142px` | 与原 content-box 的 `width:130 + padding:0 5px + border:1px` 等宽 |
| `--crx-rail-h` | `38px` | 同上，原 `height:36 + border:1px` |
| `--crx-rail-dock` | `calc(100% - var(--crx-rail-w))` | 完全展开时的 left；`.is-left` 覆盖为 `0px` |
| `--crx-rail-dir` | `1` | 右停靠；`.is-left` 覆盖为 `-1` |
| `--crx-rail-peek` | `92px` | 收起时移出视口的距离，留下 50px 可见 |
| `--crx-rail-peek-idle` | `72px` | 全屏闲置时收得更深 |
| `--crx-rail-offset` | `var(--crx-rail-peek)` | 基类消费；见下 |

```scss
top: clamp(0px, var(--crx-rail-top, 18%), calc(100% - var(--crx-rail-h)));
left: calc(var(--crx-rail-dock) + var(--crx-rail-dir) * var(--crx-rail-offset));
```

- 这样拖拽的内联 `left: <px>` 与吸附后的 `calc()` 同为 `<length>`，吸附过程能走 `left` 的 transition（`right` 与 `auto` 之间无法插值）。改回 `left`/`right` 双份会丢掉吸附动画。
- `--crx-rail-offset` **只在** `:hover` / `.active` / `.idle-fullscreen` 里赋值，在基类里消费；不要把它写进 `.is-left`/`.is-right`，那几条规则同为 (0,2,0) 特指度，只能靠源码顺序决胜。同样的「特指度相同、靠源码顺序决胜」还出现在 `.crx-content-popup__transport` 的禁用态上，那里用注释标了「必须排在最后」。
- 纵向不越界由 CSS 的 `top: clamp(...)` 兜底，不需要在 load/resize/全屏三处写 JS 钳制。
- **视口尺寸取 `rail.ownerDocument.documentElement.clientWidth/clientHeight`**，不能用 `window.innerWidth/innerHeight`：`innerWidth` 含滚动条，且全屏时 `#crx-root` 会被搬进 iframe。

### 尺寸与滚动条

**尺寸必须显式声明 `box-sizing: border-box`，并让停靠公式从 `--crx-rail-w` / `--crx-rail-h` 派生**。shadow tree 里没有全局 `box-sizing` 重置（`common.scss` 只在 popup 加载），默认 content-box 会让 `width: 130px` 的实际占位变成 130 + padding 10 + border 2 = 142px；而停靠公式 `calc(100% - var(--crx-rail-w))` 拿的是内容宽，悬浮条右边缘就会跑到视口右边 12px 之外。有竖直滚动条的页面上，右侧的「播放列表」图标正好被滚动条盖住一截。

（顺带记一条容易误判的：`position: fixed` 元素的 `left: 100%` 与 `right: 0` 解析到的是同一个宽度，都**不含**经典滚动条，所以这个锅不在 `left`/`right` 上。）

### 面板

面板是悬浮条的绝对定位子元素：

- 左停靠时整体镜像（`is-left` 下 `border-radius` 反向、`flex-direction: row-reverse`，面板 `right: auto; left: 11px`）。镜像后气泡才紧贴停靠边，收起时探出来的是彩色气泡而不是一截图标，两侧收起后的观感一致。
- `getPanelLayout` 按所在文档的视口宽高和悬浮条上下空间计算面板预算。下方能放下 500px 时优先向下，否则选较宽松的一侧，保留 12px 间隔、8px 边距；两侧不足 290px 时切换成视口内浮层。两种面板都不超过 500px，内容内部滚动，极矮视口允许整面板滚动。
- `idle-fullscreen` 的条件必须排除 `isDraggingBubble`：`preventDefault()` 抑制了按住期间的 compatibility mouse events，全屏下 `isMoving` 收不到信号会在 3s 后衰减，悬浮条会当场消失。

### 播放列表右键菜单

`video-list.ce.vue` 只渲染一个 `ContextMenu`，用 `Teleport` 挂在 `dialogEl`（当前 Shadow DOM 内的 `.dialog-wrapper`）而不是 `body`。不要放回列表项、滚动容器或玻璃面板内：`backdrop-filter` 会改变 fixed 的定位参照系，弹层获得焦点时还可能滚动整块面板。定位使用 `clientX/Y`、实际菜单尺寸和 `ownerDocument.documentElement` 的可视宽高，按轴翻转并留边。聚焦需使用 `preventScroll: true`；关闭时解绑所属文档和窗口的监听器。

### 悬浮气泡

`.crx-float-bubble` 是悬浮条上的播放模式开关：平常显示 `A`（自动）或 `C`（自定义），自定义模式下若已选集且播放列表面板开着则显示当前时间（`formatTime(fakeMedia.currentTime)`），hover 300ms 后变成切换图标。点击即 `setCustomPlay(!isCustomPlay)`。

`isMoving` 来自 `useCatchMoveMouse()`（无参调用 → 3s 衰减；内部用 300ms 节流监听 `mousemove`）。它只做两件事：给 `idle-fullscreen` 供信号、以及在全屏下触发两个实例的 `resize()`（全屏时 canvas 会被视频盖住）。进入拖拽时会 `handleBubbleMouseleave()` 清掉待触发的 300ms hover 定时器。

## 全屏（iframe）适配

`fullscreenchange` 处理器（`content.ce.vue`）把 `#crx-root` 搬进全屏元素：全屏元素是同源 iframe 时搬进它的 `body`，样式随 Shadow DOM 迁移，不向 iframe 注入全局变量；能承载子节点时（`canHostChildren`）直接 append 到全屏元素下；**不能承载时（媒体元素）不搬**，见下。**DOM 换了文档，JS 仍在顶层 realm**，所以第三方代码里挂在裸 `window` / `document` 上的监听会全部失灵：

- element-plus 的滑块拖拽就栽在这里：`use-slider-button` 把 `mousemove`/`mouseup`/`contextmenu` 挂在模块作用域的 `window`（顶层）上，而按下走的 `mousedown` 是元素上的（发生在 iframe 里），于是全屏下拖不动；`onDragEnd` 不执行还会让 `initData.dragging` 卡在 true，之后连点轨道都失效。`src/hooks/useIframeMouseBridge.ts` 因此在 iframe 文档上旁听鼠标/触摸事件、原样重投到顶层 `window` 来兜住它。
- 已有先例：`useDraggableRail` 用 `el.ownerDocument.defaultView` 取窗口，视口尺寸一律取 `ownerDocument.documentElement.clientWidth/clientHeight`。桥是同一个问题的反向解法 —— 那边能自己挑窗口，这边挑不了（element-plus 写死在 `window` 上），只能把事件送过去。

### 媒体元素全屏时不搬 `#crx-root`

本地视频拖进浏览器后打开的是 `file:///…` 的内置媒体页，它的 `document.fullscreenElement` **就是那个 `<video>` 本身** —— 原生控件的全屏按钮请求的是 media element 的全屏，不是某个包裹它的 div。替换元素的子节点属于 fallback content，只有浏览器无法播放媒体时才会显示，所以往它里面 `appendChild(root)` 等于让整份 UI 从布局树里消失。组件模板只有一个根节点 `.dialog-wrapper`（`popover="manual"`），悬浮条、面板、两个弹幕容器全在它里面，这就是「弹幕和悬浮条一起消失」的原因。B 站/腾讯/爱奇艺的全屏目标是包裹层 `<div>`，所以那些站点上看不到这个问题。

不搬进去照样能看见：popover 本来就在顶层，处理器末尾的 `hidePopover()` + `showPopover()` 会在全屏元素入栈之后再把它压回栈顶（`hide` 前用 `:popover-open` 判一下，两个方向都会抛 `InvalidStateError`）。鼠标监听改挂 `documentElement`：悬浮条在顶层、不是 `<video>` 的后代，扫过它的 `mousemove` 冒泡不到视频，挂在全屏元素上会让 `isMoving` 3s 后误衰减，连带停掉弹幕 canvas 的 `resize()` 刷新。

### 事件桥的约束

- **只在「按在插件 UI 里」的期间转发**。按下时用 `composedPath().includes(uiRoot)` 武装，每次按下都重新赋值而不是置位：视频在 `#crx-root` 之外（弹幕容器 `pointer-events: none`，按下去命中的是 `<video>`），要能立刻解除武装。命中判定只能用 `composedPath`：UI 在 `crx-content` 的开放 shadow root 里，`document` 上的监听拿到的 `event.target` 已被重定向成宿主元素 `crx-content`，只有 `composedPath` 里还留着 shadow root 之外的 `#crx-root`。
- **重投目标是顶层 `window` 而不是顶层 `document`**：派发到 `window` 的传播路径只有 `window` 一层（AT_TARGET），宿主页挂在 `document` 上的监听不会被顺带打起来；反过来派发到 `document` 会连它一起打。代价是宿主页挂在 `window` 上的 `mousemove` 也会收到，所以上面那条「只在按住的期间转发」是必需的，不是优化。
- **坐标必须原样搬运**：element-plus 拿 `event.clientX` 减去 iframe 里那个滑块的 `getBoundingClientRect()`，两边同属 iframe 视口坐标系。换算成顶层坐标反而是错的，而且真全屏下 iframe 铺满屏幕、两种坐标恰好接近，写错了也不容易发现。
- **`buttons === 0` 是补投信号**：把指针拖出浏览器窗口再松手时，iframe 收不到那一次 `mouseup`。此后如果还按过期的 `startX` 转发 `mousemove`，element-plus 会把滑块直接甩到指针位置。看到 `buttons === 0` 就补投一次 `mouseup` 收尾，顺带解开卡住的 `initData.dragging`（否则轨道会一直点不动）。
- **触摸走同一条路，但重投成鼠标事件**：element-plus 的 `onDragging` / `onDragEnd` 本来就同时注册在 `mousemove` / `mouseup` 上，而 `getClientXY` 只在 type 以 `touch` 开头时才去掏 `event.touches[0]`（空列表会直接抛异常），投成 `mousemove` 省事又不用构造 `Touch` 对象。注意 **`touchstart` 只武装、不转发**，从不合成 `mousedown`。
- `touchstart` 必须自己收：滑块把手上 element-plus 注册的 `touchstart` 是 `passive: false` 且会 `preventDefault`，兼容鼠标事件被一并取消，光靠 `mousedown` 武装不起来；而触摸结束也不会有 `mouseup`，滑块会永久卡死。`touchmove` 取 `event.touches[0]`，`touchend`/`touchcancel` 时 `touches` 已空，只能取 `changedTouches[0]`。
- **一律用捕获阶段**：只是旁听，不能被 iframe 里页面自己的 `stopPropagation` 挡掉。触摸还要 `passive`，同样只是旁听，绝不能挡住 iframe 里页面的滚动。
- 桥必须在 `fullscreenchange` 处理器**开头无条件 `stop()`**，再在 iframe 分支里 `start()`：处理器有多个早退分支，且退出全屏时若桥还在，会把 iframe 坐标系的事件投给已搬回顶层、按顶层坐标布局的滑块。

### 尚未处理

同一原因的遗留问题（暂未影响功能）：

- 全屏元素是媒体元素时（本地视频页、裸 `<video controls>` 的页面），悬浮条画得出来但点不动：浏览器把全屏元素子树之外的内容置为 inert，`pointer-events` 也改不回来，只有 modal dialog 豁免。彻底修得接管全屏 —— 把 `<video>` 包进插件自己的容器、改为全屏这个容器，代价是第二次 `requestFullscreen` 要用户手势、原生全屏按钮还会变成切换语义。
- 全屏 iframe 下「添加视频」对话框的 ESC 关闭失效（element-plus 把 keydown 挂在顶层 `document` 上），焦点恢复也作用在顶层文档；对话框已禁用滚动锁，避免修改宿主页 `body`。
- `to="body"` 的传送目标解析的是全局 document，往 body 上 teleport 的组件在全屏下会不可见。现有 `el-message` / `el-notification` 都显式传了 `appendTo`，滑块也全部关掉了 tooltip。

## UI 组件与样式

### Web Components

Content Script 的 UI 使用 Vue Custom Elements 以避免与宿主页面的 CSS 冲突。`content.vue` 是唯一的例外（轻 DOM，直接挂在 `#crx-root` 下），它只负责 `floatBubbleOpened` 开关，`v-if` 控制 `<crx-content>` 的存在与否。

组件间通过 Vue `provide/inject` 使用 `contentInjectionKey`（定义在 `src/symbol.ts`）共享列表和当前选择。provide 在 `content.ce.vue`，inject 在 `video-list.ce.vue` / `episode-list.vue`。弹幕缓存和请求状态由父组件独占。

### 样式

`theme.scss` 定义共享玻璃材质 `glass`、分段选择器 `capsule` 与字体。背景模糊仅用于有限面积的面板，避免给每个列表项和弹幕加滤镜。低透明度偏好或不支持滤镜时使用实色背景。

- Element Plus 按需自动导入（unplugin-vue-components + unplugin-auto-import），`IconsResolver` 的 `enabledCollections: ['ep']` 且**排在 `ElementPlusResolver` 前面**。
- Vue 的 API 全部自动导入，组件里看不到 `import { ref }`。
- 两个 `ElementPlusResolver` 均设置 `importStyle: false`，避免共享 JS 把全局 CSS 带到宿主页。增加组件时，在实际使用它的入口显式引入对应组件及其依赖样式。
- `src/style/content.ce.scss` 及 `.ce.vue` 子组件的样式仅在 Shadow DOM 内生效。`@extend :root` 让 Element Plus 变量在 `:host` 上生效，主题色在默认变量之后加载。
- `src/style/popup.scss` 是 popup 专用入口。只有它引入带有 `html, body { margin: 0 }` 的 `common.scss`。`content.ts` 不得导入全局样式，也不要从 `@/service` 取值；跨入口的纯数据与函数放在 `src/shared/`。
- `theme.scss` 用 `:host, :root` 双选择器写 element-plus 的 `--el-color-primary*`，`:host` 命中 shadow、`:root` 命中普通页面（popup），各自在对方语境下不匹配。
- 自定义属性的值不会被 Sass 求值，**必须用 `#{}` 插值**，否则会原样输出 `$brand`。

## 扩展打包

`@crxjs/vite-plugin` 在构建时处理 `manifest.json`。它解析 content script 路径（`src/content.ts`）、拆出按需加载的 Web Components polyfill 和界面模块，并生成可直接加载的 `dist/` 目录。在 Chrome 中以「已解压的扩展程序」方式加载 `dist/` 目录即可使用。

`manifest.json` 的权限是 6 个（`activeTab`、`tabs`、`storage`、`declarativeNetRequest`、`declarativeNetRequestWithHostAccess`、`declarativeNetRequestFeedback`）配 6 条 host_permissions，content script 匹配 `<all_urls>`。源清单不手写 `web_accessible_resources`，由插件在构建时生成。检查 `dist/manifest.json` 时，内容脚本不应有 `css` 字段，页面资源也不应包含后台脚本。

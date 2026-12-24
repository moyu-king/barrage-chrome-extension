<script setup lang="ts">
import type { MediaEventType } from 'danmaku'
import type { Barrage, BarrageResponse, EmojiInfo, Episode, Video } from '@/shared/models'

import {
  Clock,
  CloseBold,
  Film,
  Operation,
  Refresh,
  RefreshLeft,
  RefreshRight,
  Setting,
  Switch,
  VideoPause,
  VideoPlay,
} from '@element-plus/icons-vue'
import Danmaku from 'danmaku'
import { ElMessage, ElNotification } from 'element-plus'
import { useBarrageTiming } from '@/hooks/useBarrageTiming'
import { useCatchMoveMouse } from '@/hooks/useCatchMouseMove'
import { useDraggableRail } from '@/hooks/useDraggableRail'
import { useIframeMouseBridge } from '@/hooks/useIframeMouseBridge'
import { MessageType } from '@/message-type'
import { MAX_OFFSET_MS } from '@/shared/barrage-timing'
import { Platform } from '@/shared/models'
import { contentInjectionKey } from '@/symbol'
import { BarrageCache } from '@/utils/barrage-cache'
import { createBarrageClock, formatOffset, getOffsetShortcut } from '@/utils/barrage-clock'
import { createDanmakuComments } from '@/utils/barrage-renderer'
import {
  BASE_BARRAGE_SPEED,
  DEFAULT_BARRAGE_SETTINGS,
  filterBarragesForDisplay,
  MIN_BARRAGE_OPACITY,
  normalizeBarrageSettings,
  prepareBarrages,
  sampleBarrages,
} from '@/utils/barrage-settings'
import { resolveManualAddFromDocument } from '@/utils/manual-add'
import { getPanelLayout } from '@/utils/panel-layout'
import { buildVideoIdentityIndex, getVideoIdentity, hasIdentityOverlap } from '@/utils/video-identity'
import EpisodeList from './episode-list.vue'
import VideoList from './video-list.ce.vue'

const videos = ref<Video[]>([])
const activeMenu = ref(Platform.TENCENT)
const emojiMap = ref(new Map<Video['id'], EmojiInfo[]>())
const episodesMap = ref(new Map<number, Episode[]>())
const selectedVideoId = ref<Video['id']>() // 此为插件内保存的视频id
// 自动模式下返回列表仍可继续播放，浏览中的视频与播放中的视频不是同一个状态。
const playbackVideoId = ref<number>()
const selectedEpisode = ref<Episode | null>(null)
const loadingVId = ref<string>()
// 原始弹幕只整集替换。缓存、每条记录和引擎持有的 DOM 不参与深层响应式跟踪。
const barrageCache = new BarrageCache()
const currentBarrages = shallowRef(prepareBarrages([]))
let pendingRequest: string | undefined
let episodeRequest = 0
let disposed = false

const videoMap = computed(() => {
  return new Map(videos.value.map(v => [v.id, v]))
})

const videoGroup = computed(() => {
  return videos.value.reduce((acc, v) => {
    const key = v.platform

    if (!acc[key]) {
      acc[key] = []
    }

    acc[key].push(v)
    return acc
  }, {} as Record<Platform, Video[]>)
})

const currentEmojiMap = computed(() => {
  const emojis = emojiMap.value.get(playbackVideoId.value) ?? []

  return new Map(emojis.map(e => [e.code, e.url]))
})

let libraryRevision = 0

function getVideos() {
  const revision = libraryRevision
  chrome.runtime.sendMessage({ type: MessageType.GET_VIDEOS }, (response) => {
    if (chrome.runtime.lastError || disposed || response?.status !== 1 || !Array.isArray(response.data))
      return
    // 读取期间收到写入广播，旧快照不能覆盖已提交的修改。
    if (revision !== libraryRevision) {
      getVideos()
      return
    }

    videos.value = response.data
    ensureActiveMenu()
  })
}

function ensureActiveMenu() {
  if (!videoGroup.value[activeMenu.value]?.length && videos.value.length)
    activeMenu.value = videos.value[0].platform
}

function upsertVideo(video: Video, renamed = false) {
  libraryRevision++
  const idx = videos.value.findIndex(v => v.id === video.id)
  if (idx >= 0) {
    const saved = videos.value[idx].timing
    if (saved && saved.revision > (video.timing?.revision ?? 0))
      video.timing = saved
    videos.value.splice(idx, 1, video)
  }
  else if (!renamed) {
    videos.value.push(video)
  }

  if (!renamed)
    activeMenu.value = video.platform
}

function removeVideo(id: number) {
  libraryRevision++
  videos.value = videos.value.filter(video => video.id !== id)
  if (selectedVideoId.value === id)
    selectedVideoId.value = undefined
  if (playbackVideoId.value === id)
    clearEpisode()
  episodesMap.value.delete(id)
  emojiMap.value.delete(id)
  barrageCache.deleteVideo(id)
  ensureActiveMenu()
}

/* ==================== 弹幕容器 ==================== */
let danmaku: Danmaku | null = null
let specialDanmaku: Danmaku | null = null
let barrageClock: ReturnType<typeof createBarrageClock> | null = null

const dialog = ref<HTMLElement>()
const scrollBarrageEl = ref<HTMLElement>()
const specialBarrageEl = ref<HTMLElement>()
const showAddPanel = ref(false)
const initialized = ref(false)
const isCustomPlay = ref(false) // 播放模式，自动/自定义
const isEpisodeOrderDesc = ref(false) // 剧集列表排序，正序/倒序
const barrageSettings = reactive({ ...DEFAULT_BARRAGE_SETTINGS })

const currentPlatform = computed(() => {
  const id = playbackVideoId.value ?? selectedVideoId.value
  if (id != null)
    return videoMap.value.get(id)?.platform ?? activeMenu.value

  return activeMenu.value
})

const currentPlatformName = computed(() => {
  const names: Record<Platform, string> = {
    [Platform.BILIBILI]: '哔哩哔哩',
    [Platform.TENCENT]: '腾讯视频',
    [Platform.IQIYI]: '爱奇艺',
  }

  return names[currentPlatform.value]
})

// 只跟踪影响排布的设置；拖动不透明度只更新两个舞台，不重新过滤、排轨或重建实例。
const barrageLayout = computed(() => {
  const { speed, displayArea, density, fontSize } = barrageSettings
  return { speed, displayArea, density, fontSize }
})
const barrageOpacity = computed(() => barrageSettings.opacity / 100)
const barrageContainerStyle = computed(() => ({
  // 多出的 1px 用于规避 danmaku 轨道取模时损失最末一行。
  height: `calc(${barrageSettings.displayArea}vh + 1px)`,
  opacity: barrageOpacity.value,
}))

const displayAreaOptions = [
  { label: '1/8', value: 12.5 },
  { label: '1/4', value: 25 },
  { label: '1/2', value: 50 },
  { label: '3/4', value: 75 },
  { label: '全屏', value: 100 },
]

const densityLevel = computed(() => {
  if (barrageSettings.density <= 30)
    return '稀疏'
  if (barrageSettings.density <= 50)
    return '较少'
  if (barrageSettings.density <= 70)
    return '标准'
  if (barrageSettings.density <= 90)
    return '较多'
  return '密集'
})

/* ==================== 伪造媒体的事件表 ==================== */
/**
 * Danmaku 库是事件驱动的（构造时绑定 play/playing/pause/waiting/seeking），
 * 把 addEventListener 实现成空函数等于废掉库的全部能力。
 * 这里手写事件表补上：暂停 = 库自己停掉 RAF、弹幕冻在原地；seek = 库自己重算游标。
 *
 * 不能用 class extends EventTarget —— reactive() 的 Proxy 会破坏 EventTarget 的内部槽，
 * dispatchEvent 会抛 Illegal invocation。下面这些方法不依赖 this，可以安全放进 reactive 对象。
 */
type MediaEventHandler = () => void

const mediaListeners = new Map<MediaEventType, Set<MediaEventHandler>>()

function addMediaListener(type: MediaEventType, handler: MediaEventHandler) {
  let set = mediaListeners.get(type)

  if (!set) {
    set = new Set()
    mediaListeners.set(type, set)
  }

  set.add(handler)
}

function removeMediaListener(type: MediaEventType, handler: MediaEventHandler) {
  mediaListeners.get(type)?.delete(handler)
}

/** 只派发 play / pause / seeking —— 库绑的 playing / waiting 是缓冲语义，伪造媒体没有缓冲 */
function emitMediaEvent(type: MediaEventType) {
  const set = mediaListeners.get(type)

  if (!set?.size)
    return

  // 快照后再遍历：handler 内部可能触发 destroy → unbindEvents 修改同一个 Set
  for (const handler of [...set])
    handler()
}

/** 防御：构造中途抛异常会留下孤儿 handler */
function clearMediaListeners() {
  mediaListeners.clear()
}

// 自定义播放模式变量
const fakeMedia = reactive({
  currentTime: 0, // s，单位是秒，与播放时钟一致
  paused: true, // 关键：构造库实例时据此决定是否自动开播，true 表示停在原地
  playbackRate: 1,
  addEventListener: addMediaListener,
  removeEventListener: removeMediaListener,
})

/* ==================== 播放时钟 ==================== */
let rafId: number | null = null
let lastFrameWall = 0 // performance 时间基准(ms)，0 = 未播种
let resumeAfterSeek = false
const MAX_FRAME_DELTA = 0.25 // s，单帧最大推进量（兜底）
const STEP_SECONDS = 10

const isPlaying = ref(false) // 用户意图，唯一的播放态来源
const isSeeking = ref(false) // 是否正在拖动进度条
const loopEnabled = ref(false) // 循环播放，仅会话内有效
const playLoading = computed(() => loadingVId.value != null)

// 全模块唯一的时长来源，单位统一为秒（Episode.duration 是毫秒）
const totalDuration = computed(() => {
  const ms = selectedEpisode.value?.duration ?? 0

  return ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 0
})

const canControl = computed(() => isCustomPlay.value && !playLoading.value && totalDuration.value > 0)

/* ==================== 时间偏移 ==================== */
const timingOpen = ref(false)
const { offsetMs, seriesMs, hasOverrides, episodeLabel, setOffset, syncTiming } = useBarrageTiming(
  videoMap,
  playbackVideoId,
  selectedEpisode,
  (message, error) => ElMessage({ message, type: error ? 'error' : 'success', appendTo: dialog.value }),
)
const canAdjust = computed(() => !!episodeLabel.value && !playLoading.value)
const offsetToast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | undefined
let shortcutFrame: Document | null = null

watch(offsetMs, value => barrageClock?.setOffset(value), { flush: 'sync' })

function adjustOffset(delta: number) {
  if (canAdjust.value)
    setOffset(offsetMs.value + delta)
}

function bindShortcutFrame(doc?: Document) {
  shortcutFrame?.removeEventListener('keydown', handleOffsetShortcut, true)
  shortcutFrame = doc && doc !== document ? doc : null
  shortcutFrame?.addEventListener('keydown', handleOffsetShortcut, true)
}

function handleOffsetShortcut(event: KeyboardEvent) {
  if (!canAdjust.value || showAddPanel.value)
    return
  const delta = getOffsetShortcut(event)
  if (!delta)
    return
  event.preventDefault()
  event.stopPropagation()
  adjustOffset(delta)
  clearTimeout(toastTimer)
  offsetToast.value = `弹幕偏移 ${formatOffset(offsetMs.value)} 秒`
  toastTimer = setTimeout(() => {
    offsetToast.value = ''
  }, 1200)
}

const displayMinute = computed(() => Math.floor(fakeMedia.currentTime / 60))
const displaySecond = computed(() => Math.floor(fakeMedia.currentTime % 60))

/** 秒 → mm:ss */
function formatTime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds || 0))

  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

// 播放模式选项变化监听
chrome.storage.local.get([
  'isCustomPlay',
  'barrageSettings',
  'episodeOrderDesc',
  'floatBubblePosition',
]).then((result) => {
  if (disposed)
    return
  if (result.isCustomPlay !== undefined)
    isCustomPlay.value = result.isCustomPlay

  isEpisodeOrderDesc.value = result.episodeOrderDesc === true

  // 悬浮条停靠位置。必须在这里读：下面的 initialized 才是悬浮条的挂载开关，
  // 晚读会让它先画在默认位置再动画飞过去。
  restoreBubblePosition(result.floatBubblePosition)

  Object.assign(barrageSettings, normalizeBarrageSettings(result.barrageSettings))
  initialized.value = true
})

// 全屏处理
const isFullscreen = ref(false)
const { start, close, isMoving } = useCatchMoveMouse()
const { start: startMouseBridge, stop: stopMouseBridge } = useIframeMouseBridge()

let uiRoot: HTMLElement | null = null
let fullscreenFrame: number | undefined

function stopFullscreenEffects() {
  stopMouseBridge()
  bindShortcutFrame()
  close()
  if (fullscreenFrame !== undefined) {
    cancelAnimationFrame(fullscreenFrame)
    fullscreenFrame = undefined
  }
}

function canHostChildren(el: Element) {
  return !(el instanceof HTMLMediaElement)
}

function handleFullscreenChange() {
  // 每次切换先拆掉旧文档上的桥和监听，所有早退路径也要执行。
  stopFullscreenEffects()
  const root = uiRoot
  if (!dialog.value || !root)
    return

  const fullscreenElement = document.fullscreenElement

  if (fullscreenElement) {
    if (fullscreenElement.tagName === 'IFRAME') {
      const iframeDoc = (fullscreenElement as HTMLIFrameElement).contentDocument

      if (!iframeDoc?.body) {
        dialog.value.showPopover()
        return
      }

      // 插入插件元素
      iframeDoc.body.append(root)
      const video = iframeDoc.querySelector('video')
      video && start(video)
      // 替 element-plus 把 iframe 里的鼠标事件转投到顶层 window，见 useIframeMouseBridge
      startMouseBridge(iframeDoc, root)
      bindShortcutFrame(iframeDoc)
    }
    else if (canHostChildren(fullscreenElement)) {
      fullscreenElement.appendChild(root)
      start(fullscreenElement)
    }
    else {
      start(document.documentElement)
    }

    isFullscreen.value = true
  }
  else {
    isFullscreen.value = false
    document.body.appendChild(root)
  }

  if (dialog.value.matches(':popover-open'))
    dialog.value.hidePopover()

  dialog.value.showPopover()
  fullscreenFrame = requestAnimationFrame(() => {
    fullscreenFrame = undefined
    rebuildDanmakuForSettings()
    // 悬浮条刚被搬进/搬出 iframe，视口尺寸要等一次重排后才准
    refreshPanelAbove()
  })
}

// 修复全屏下弹幕 canvas 被视频覆盖：鼠标恢复移动时强制 resize 刷新合成层
watch(isMoving, (moving) => {
  if (moving && isFullscreen.value) {
    danmaku?.resize()
    specialDanmaku?.resize()
  }
})

// DOM 尺寸不是响应式依赖。每次创建实例前读取实际舞台，避免复用上一次布局的轨道。
const stageWidth = ref(0)
const stageHeight = ref(0)
const sampledBarrages = computed(() => sampleBarrages(
  currentBarrages.value,
  currentPlatform.value,
  barrageSettings.density,
))
let measuredWidths = new WeakMap<Barrage, number>()
watch(() => barrageSettings.fontSize, () => {
  measuredWidths = new WeakMap()
}, { flush: 'sync' })
const barrageFilterGroup = computed(() => filterBarragesForDisplay(
  sampledBarrages.value,
  currentPlatform.value,
  barrageLayout.value,
  stageWidth.value,
  stageHeight.value,
  measuredWidths,
))

function initDanmaku() {
  if (!scrollBarrageEl.value || !specialBarrageEl.value || danmaku)
    return

  stageWidth.value = scrollBarrageEl.value.clientWidth
  stageHeight.value = scrollBarrageEl.value.clientHeight
  let video: HTMLMediaElement | undefined | null

  if (!isCustomPlay.value) {
    video = document.querySelector('video')

    // 如果页面中未存在video元素，再从iframe中找
    if (!video) {
      const iframes = document.querySelectorAll('iframe')

      for (const iframe of iframes) {
        video = iframe.contentDocument?.body?.querySelector('video')

        if (video) {
          break
        }
      }
    }

    if (!video) {
      ElNotification({
        title: '自动播放模式失效',
        message: '未能识别页面中的视频播放器，已暂时切换至自定义播放模式。',
        duration: 5000,
        appendTo: dialog.value,
      })
    }
  }

  if (!video) {
    // 仅本页降级，不能经 setCustomPlay 持久化或递归初始化。
    isCustomPlay.value = true
  }

  // 清掉上次构造失败可能残留的 handler
  clearMediaListeners()
  // 唯一写点，必须在构造之前：库据 media.paused 决定是否自动 seek + 开播
  fakeMedia.paused = !isPlaying.value
  // 普通同源 iframe 的键盘事件同样不会冒泡到顶层文档。
  const uiDoc = dialog.value?.ownerDocument
  bindShortcutFrame(uiDoc && uiDoc !== document ? uiDoc : video?.ownerDocument)
  barrageClock = createBarrageClock(video ?? fakeMedia, offsetMs.value)
  const { media } = barrageClock

  // 库会在 comment 上保存节点和位置，每个实例独占一份，不在 computed 中缓存它们。
  const { scroll, special } = createDanmakuComments(
    barrageFilterGroup.value,
    barrageLayout.value.fontSize,
    () => currentEmojiMap.value,
  )
  danmaku = new Danmaku({
    media,
    container: scrollBarrageEl.value,
    speed: BASE_BARRAGE_SPEED * barrageSettings.speed,
    comments: scroll,
  })

  specialDanmaku = new Danmaku({
    container: specialBarrageEl.value,
    media,
    speed: 500,
    comments: special,
  })

  dialog.value?.showPopover()
  danmaku.resize()
}

/** 只销毁实例，不动时间、不动播放态 —— 供 rebuild 使用 */
function destroyInstances() {
  danmaku?.destroy()
  danmaku = null
  specialDanmaku?.destroy()
  specialDanmaku = null
  barrageClock = null
  bindShortcutFrame()
}

/** 完全停止：停表 + 暂停态 + 销毁实例 + 可选复位时间 */
function destroyDanmaku(resetTime = true) {
  stopTimeDriver()
  isPlaying.value = false
  isSeeking.value = false
  resumeAfterSeek = false
  destroyInstances()

  if (resetTime)
    fakeMedia.currentTime = 0
}

/* ==================== 播放时钟 ==================== */

function timeDriverTick(wall: number) {
  rafId = requestAnimationFrame(timeDriverTick)

  // 播种帧（首帧 / 后台切回后的第一帧）：只记基准，不推进时间
  if (lastFrameWall === 0) {
    lastFrameWall = wall
    return
  }

  let delta = (wall - lastFrameWall) / 1000
  lastFrameWall = wall

  if (delta <= 0 || !isPlaying.value || isSeeking.value)
    return

  // 兜底：长 GC / 宿主页面卡顿 / 断点调试后回来，绝不允许时间跳变
  if (delta > MAX_FRAME_DELTA)
    delta = MAX_FRAME_DELTA

  advanceTime(fakeMedia.currentTime + delta)
}

function startTimeDriver() {
  if (rafId !== null)
    return

  lastFrameWall = 0 // 重新播种：暂停期间的墙钟时间完全不计入
  rafId = requestAnimationFrame(timeDriverTick)
}

function stopTimeDriver() {
  if (rafId === null)
    return

  cancelAnimationFrame(rafId)
  rafId = null
  lastFrameWall = 0
}

/** 推进到指定秒，负责结尾判定 */
function advanceTime(next: number) {
  const total = totalDuration.value

  if (total <= 0)
    return

  if (next >= total) {
    if (loopEnabled.value) {
      applySeek(0) // 回 0 重播，播放态不变
      return
    }

    applySeek(total) // 停在结尾
    applyPlayState(false) // 到结尾自动暂停
    return
  }

  fakeMedia.currentTime = next
}

/** 一切定位的唯一入口：钳制 + 写 currentTime + 通知库重排 */
function applySeek(seconds: number) {
  const total = totalDuration.value

  fakeMedia.currentTime = total > 0
    ? Math.min(total, Math.max(0, seconds))
    : Math.max(0, seconds)
  emitMediaEvent('seeking')
}

/** 只同步库实例的播放状态（拖动期间临时用），不动 isPlaying、不动时钟 */
function setLibraryPaused(paused: boolean) {
  emitMediaEvent(paused ? 'pause' : 'play')
}

/** 完整播放态：用户意图 + 时钟 + 库 */
function applyPlayState(playing: boolean) {
  if (playing && !canControl.value)
    return

  isPlaying.value = playing
  setLibraryPaused(!playing)

  if (playing)
    startTimeDriver()
  else
    stopTimeDriver()
}

/** 后台期间时间不该推进，切回可见时丢弃隐藏期间的墙钟差 */
function handleVisibilityChange() {
  if (document.hidden)
    return

  lastFrameWall = 0
}

/**
 * 重建实例但保留时间与播放态。
 * 库构造函数会依据 fakeMedia.paused 自行 seek 到当前 currentTime 并续播，无需手工记账。
 */
function rebuildDanmakuForSettings() {
  if (!danmaku)
    return

  destroyInstances()
  initDanmaku()
}

/* ==================== 自定义播放控制 ==================== */

function handlePlayToggle() {
  if (isPlaying.value) {
    applyPlayState(false)
    return
  }

  if (!canControl.value)
    return

  // 停在结尾时按播放：从头开始
  if (fakeMedia.currentTime >= totalDuration.value)
    applySeek(0)

  applyPlayState(true)
}

function stepTime(delta: number) {
  if (totalDuration.value <= 0)
    return

  const next = fakeMedia.currentTime + delta

  if (next >= totalDuration.value)
    advanceTime(next) // 复用结尾逻辑
  else
    applySeek(next)
}

function handleReset() {
  destroyDanmaku() // 停表 + 暂停 + 归零
  initDanmaku() // 保留当前剧集，停在 0:00 暂停
}

function handleSliderInput(value: number | number[]) {
  if (!isSeeking.value) {
    isSeeking.value = true
    resumeAfterSeek = isPlaying.value

    // 拖动期间临时停库，否则每帧 seek 清屏后库的 RAF 又冒出新弹幕 → 闪烁
    if (resumeAfterSeek)
      setLibraryPaused(true)
  }

  applySeek(Number(value))
}

function handleSliderChange(value: number | number[]) {
  applySeek(Number(value))
  isSeeking.value = false

  if (resumeAfterSeek)
    setLibraryPaused(false)

  resumeAfterSeek = false
}

function handleMinuteChange(val?: number) {
  applySeek((val ?? 0) * 60 + displaySecond.value)
}

function handleSecondChange(val?: number) {
  applySeek(displayMinute.value * 60 + (val ?? 0))
}

/* ==================== 弹幕加载 ==================== */

async function cancelRequest(requestId: string, switching: boolean) {
  try {
    await chrome.runtime.sendMessage({ type: MessageType.CANCEL_BARRAGES, requestId, switching })
  }
  catch {
    // 扩展升级或页面离开时通道可能已关闭；请求序号仍会挡住过期结果。
  }
}

// 悬浮条的“重置弹幕”清空选择和在途请求，控制栏的 handleReset 仅回到本集起点。
function clearEpisode(switching = false) {
  episodeRequest++
  clearTimeout(toastTimer)
  offsetToast.value = ''
  if (pendingRequest) {
    const requestId = pendingRequest
    pendingRequest = undefined
    void cancelRequest(requestId, switching)
  }
  destroyDanmaku()
  loadingVId.value = undefined
  selectedEpisode.value = null
  playbackVideoId.value = undefined
  currentBarrages.value = prepareBarrages([])
}

async function selectEpisode(episode: Episode) {
  const id = selectedVideoId.value
  if (id == null)
    return
  const video = videoMap.value.get(id)
  if (!video || disposed)
    return

  if (playLoading.value && playbackVideoId.value === id && loadingVId.value === episode.vid)
    return

  clearEpisode(true)
  const request = episodeRequest
  const { vid, duration } = episode
  playbackVideoId.value = id
  selectedEpisode.value = episode
  let data = barrageCache.get(id, vid)
  if (!data) {
    loadingVId.value = vid
    pendingRequest = `${Date.now()}:${request}`
    let response: BarrageResponse | undefined
    try {
      response = await chrome.runtime.sendMessage({
        type: MessageType.GET_BARRAGES,
        requestId: pendingRequest,
        params: { vid, duration, platform: video.platform },
      })
    }
    catch {
      // 消息通道断开与抓取失败一样可重试，过期请求不提示。
    }
    if (request !== episodeRequest)
      return

    pendingRequest = undefined
    loadingVId.value = undefined
    if (response?.status !== 1 || !Array.isArray(response.data)) {
      clearEpisode()
      ElMessage.error({ message: response?.message || '弹幕获取失败，请重新选择本集重试', appendTo: dialog.value })
      return
    }
    data = prepareBarrages(response.data)
    if (response.partial) {
      ElMessage.warning({ message: '部分弹幕未能加载，重新选择本集可重试', appendTo: dialog.value })
    }
    else {
      barrageCache.set(id, vid, data)
    }
  }

  currentBarrages.value = data
  initDanmaku()
}

/* ==================== 播放模式 ==================== */

/** popup 与悬浮球的统一入口（含持久化） */
function setCustomPlay(custom: boolean) {
  if (isCustomPlay.value === custom)
    return

  isCustomPlay.value = custom
  chrome.storage.local.set({ isCustomPlay: custom })

  destroyDanmaku()
  // 加载中只更新模式。唯一的选集请求完成时会按最新模式初始化，不再并发加载同一集。
  if (!playLoading.value && selectedEpisode.value)
    initDanmaku()
}

/* ==================== 选项面板 ==================== */
const prefix = 'crx-content'
const isHoverBubble = ref(false)
const showPopup = ref(false)
const showSettings = ref(false)
let bubbleTimeout: ReturnType<typeof setTimeout> | null = null

function closePopup() {
  showPopup.value = false
}

function togglePlaylistPanel() {
  showPopup.value = !showPopup.value
  if (showPopup.value) {
    showSettings.value = false
    refreshPanelAbove()
  }
}

function toggleSettingsPanel() {
  showSettings.value = !showSettings.value
  if (showSettings.value) {
    showPopup.value = false
    refreshPanelAbove()
  }
}

/* ==================== 悬浮条拖拽 ==================== */
const railEl = ref<HTMLElement | null>(null)
const bubbleSide = ref<'left' | 'right'>('right')
const bubbleTop = ref<number | null>(null) // px；null 表示沿用 CSS 里的默认 18%
const panelLayout = shallowRef(getPanelLayout(0, 38, 424, 600))

const {
  isDragging: isDraggingBubble,
  dragPos,
  onPointerDown: handleRailPointerDown,
  onClickCapture: handleRailClickCapture,
  stop: stopRailDrag,
} = useDraggableRail({
  rail: railEl,
  // 面板挂在悬浮条底下，在面板里按下是滚列表/拖滑块，不能当成拖拽
  ignore: `.${prefix}-popup, .${prefix}-settings`,
  // 松手吸附：横向取左/右较近的一侧，纵向保留拖放高度
  onDrop: ({ x, y }) => {
    const railWidth = railEl.value?.offsetWidth ?? 130
    const viewWidth = railEl.value?.ownerDocument.documentElement.clientWidth
      ?? window.innerWidth

    bubbleSide.value = x + railWidth / 2 < viewWidth / 2 ? 'left' : 'right'
    bubbleTop.value = y
    chrome.storage.local.set({ floatBubblePosition: { side: bubbleSide.value, top: y } })
    nextTick(refreshPanelAbove)
  },
})

const railStyle = computed(() => {
  if (isDraggingBubble.value)
    return { left: `${dragPos.x}px`, top: `${dragPos.y}px` }

  return bubbleTop.value === null ? {} : { '--crx-rail-top': `${bubbleTop.value}px` }
})

/** 停靠方向决定面板朝哪边展开，也决定它从哪一侧飞入 */
const panelTransition = computed(() =>
  bubbleSide.value === 'left' ? 'move-in-left' : 'move-in-right',
)

/** 恢复上次的停靠位置，数据来自 chrome.storage.local，校验一次形状 */
function restoreBubblePosition(value?: { side?: unknown, top?: unknown } | null) {
  if (value?.side !== 'left' && value?.side !== 'right')
    return

  if (typeof value.top !== 'number' || !Number.isFinite(value.top))
    return

  bubbleSide.value = value.side
  bubbleTop.value = value.top
}

function refreshPanelAbove() {
  const rail = railEl.value
  if (!rail)
    return
  const { clientWidth, clientHeight } = rail.ownerDocument.documentElement
  const { top, bottom } = rail.getBoundingClientRect()
  panelLayout.value = getPanelLayout(top, bottom, clientWidth, clientHeight)
}

function saveBarrageSettings() {
  const normalized = normalizeBarrageSettings(barrageSettings)
  Object.assign(barrageSettings, normalized)
  chrome.storage.local.set({ barrageSettings: normalized })
}

function handleBarrageSettingChange() {
  saveBarrageSettings()
  nextTick(rebuildDanmakuForSettings)
}

function resetBarrageSettings() {
  const previousLayout = barrageLayout.value
  Object.assign(barrageSettings, DEFAULT_BARRAGE_SETTINGS)
  saveBarrageSettings()
  if (previousLayout !== barrageLayout.value)
    nextTick(rebuildDanmakuForSettings)
}

function togglePlayMode() {
  setCustomPlay(!isCustomPlay.value)
}

function handleBubbleMouseenter() {
  if (isDraggingBubble.value || bubbleTimeout !== null)
    return

  bubbleTimeout = setTimeout(() => {
    isHoverBubble.value = true
    bubbleTimeout = null
  }, 300)
}

function handleBubbleMouseleave() {
  if (bubbleTimeout !== null) {
    clearTimeout(bubbleTimeout)
    bubbleTimeout = null
  }

  isHoverBubble.value = false
}

// 按下时可能还挂着进入气泡时排的 300ms 计时器，拖拽一开始就把它清掉
watch(isDraggingBubble, (dragging) => {
  if (dragging)
    handleBubbleMouseleave()
})

let viewportResizeTimer: number | null = null

function handleViewportResize() {
  if (disposed)
    return
  if (viewportResizeTimer !== null)
    clearTimeout(viewportResizeTimer)

  viewportResizeTimer = window.setTimeout(() => {
    viewportResizeTimer = null
    const stage = scrollBarrageEl.value
    if (stage && (stage.clientWidth !== stageWidth.value || stage.clientHeight !== stageHeight.value))
      rebuildDanmakuForSettings()
    refreshPanelAbove()
  }, 150)
}

/* ==================== 添加视频 ==================== */
const savingVideo = ref(false)
const formData = reactive({
  name: '',
  params: {} as Record<string, any>,
  platform: Platform.BILIBILI,
})

// popup 那份身份只能按 URL 近似解析（爱奇艺要读 DOM），页面侧这份才是权威的
const addedIdentity = computed(() => buildVideoIdentityIndex(videos.value))
const addPanelDuplicated = computed(() => (
  hasIdentityOverlap(addedIdentity.value, getVideoIdentity(formData.platform, formData.params))
))

function saveVideo() {
  if (savingVideo.value || addPanelDuplicated.value || !formData.name.trim())
    return
  savingVideo.value = true
  chrome.runtime.sendMessage({
    type: MessageType.CREATE_VIDEO,
    data: {
      name: formData.name,
      platform: formData.platform,
      params: formData.params,
    },
  }, (response) => {
    savingVideo.value = false
    const appendTo = dialog.value
    const failed = chrome.runtime.lastError || response?.status !== 1 || !response.data
    if (disposed)
      return
    if (failed) {
      getVideos()
      ElMessage.error({ message: response?.message || '添加失败，请重试', appendTo })
      return
    }

    upsertVideo(response.data)
    ElMessage.success({ message: '添加成功', appendTo })
    showAddPanel.value = false
  })
}

/**
 * popup 点「添加当前页面」时走到这里：参数解析必须发生在页面里（爱奇艺要读 DOM），
 * 解析成功才弹确认框，失败则把原因回给 popup 显示。解析是同步的，不需要 return true。
 */
const handleMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (message, _sender, sendResponse) => {
  if (message.type === 'popup' && 'isCustomPlay' in message) {
    setCustomPlay(message.isCustomPlay)
    return
  }

  if (message.type === MessageType.SYNC_CONTENT_DATA) {
    if (typeof message.timingId === 'number' && message.timing) {
      libraryRevision++
      syncTiming(message.timingId, message.timing)
    }
    else if (typeof message.deletedId === 'number') {
      removeVideo(message.deletedId)
    }
    else if (message.video?.id != null) {
      upsertVideo(message.video, message.renamed)
    }
    else {
      getVideos()
    }
    return
  }

  if (message.type !== MessageType.OPEN_ADD_PANEL)
    return

  const result = resolveManualAddFromDocument()

  if (!result.ok) {
    sendResponse({ status: 0, message: result.message })
    return
  }

  formData.name = result.data.name
  formData.platform = result.data.platform
  formData.params = result.data.params
  showAddPanel.value = true

  sendResponse({ status: 1 })
}

watch(selectedVideoId, (id) => {
  // 自动模式允许浏览别的剧，但已离开的列表不能再提交未完成的选集请求。
  if ((playLoading.value && id !== playbackVideoId.value) || (id == null && isCustomPlay.value))
    clearEpisode()
}, { flush: 'sync' })

function cancelPendingEpisode() {
  if (pendingRequest)
    clearEpisode()
}

const stageObserver = new ResizeObserver(handleViewportResize)

onMounted(() => {
  // 只记录本实例的宿主，避免命中页面中恰好同名的元素。
  const shadow = dialog.value?.getRootNode() as ShadowRoot | undefined
  uiRoot = shadow?.host.parentElement ?? null
  chrome.runtime.onMessage.addListener(handleMessage)
  document.addEventListener('fullscreenchange', handleFullscreenChange)
  document.addEventListener('keydown', handleOffsetShortcut, true)
  window.addEventListener('resize', handleViewportResize)
  window.addEventListener('pagehide', cancelPendingEpisode)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  getVideos()
  if (scrollBarrageEl.value)
    stageObserver.observe(scrollBarrageEl.value)
  if (document.fullscreenElement)
    handleFullscreenChange()
  else
    dialog.value?.showPopover()
})

onBeforeUnmount(() => {
  disposed = true
  chrome.runtime.onMessage.removeListener(handleMessage)
  document.removeEventListener('fullscreenchange', handleFullscreenChange)
  document.removeEventListener('keydown', handleOffsetShortcut, true)
  window.removeEventListener('resize', handleViewportResize)
  window.removeEventListener('pagehide', cancelPendingEpisode)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  stageObserver.disconnect()
  stopRailDrag()
  stopFullscreenEffects()
  handleBubbleMouseleave()
  clearEpisode()
  if (isFullscreen.value && uiRoot && uiRoot.parentElement !== document.body)
    document.body.appendChild(uiRoot)
  if (viewportResizeTimer !== null)
    clearTimeout(viewportResizeTimer)
})

provide(contentInjectionKey, {
  videos,
  selectedVideoId,
  episodesMap,
  videoGroup,
  videoMap,
  selectedEpisode: computed(() => playbackVideoId.value === selectedVideoId.value ? selectedEpisode.value : null),
  isCustomPlay,
  isEpisodeOrderDesc,
  emojiMap,
  dialogEl: dialog,
})
</script>

<template>
  <div
    ref="dialog"
    class="dialog-wrapper"
    part="wrapper"
    popover="manual"
  >
    <Transition :name="panelTransition" mode="out-in" @after-enter="refreshPanelAbove">
      <div
        v-if="initialized"
        ref="railEl"
        :class="[
          prefix,
          {
            'active': showPopup || showSettings,
            'is-left': bubbleSide === 'left',
            'is-right': bubbleSide === 'right',
            'is-dragging': isDraggingBubble,
            'is-panel-above': panelLayout.flip,
            'is-panel-sheet': panelLayout.sheet,
            // 拖拽中必须排除：preventDefault 抑制了 compatibility mouse events，
            // 全屏下 isMoving 会因为收不到 mousemove 而在 3s 后衰减，悬浮条会当场消失
            'idle-fullscreen': !isMoving && isFullscreen && !showPopup && !showSettings
              && !isDraggingBubble,
          },
        ]"
        :style="[railStyle, panelLayout.style]"
        @pointerdown="handleRailPointerDown"
        @click.capture="handleRailClickCapture"
        @transitionend.self="refreshPanelAbove"
      >
        <div
          class="crx-float-bubble"
          :title="`切换弹幕播放模式，当前为${isCustomPlay ? 'Custom' : 'Auto'}`"
          :class="{ custom: isCustomPlay }"
          @click="togglePlayMode"
          @mouseenter="handleBubbleMouseenter"
          @mouseleave="handleBubbleMouseleave"
        >
          <Transition name="zoom-in" mode="out-in">
            <el-icon v-if="isHoverBubble" size="14">
              <Switch />
            </el-icon>
            <template v-else>
              <Transition name="zoom-in" mode="out-in">
                <span v-if="!isCustomPlay">A</span>
                <template v-else>
                  <Transition name="zoom-in" mode="out-in">
                    <span v-if="!showPopup || !selectedEpisode">C</span>
                    <span v-else style="transform: scale(0.9)">{{ formatTime(fakeMedia.currentTime) }}</span>
                  </Transition>
                </template>
              </Transition>
            </template>
          </Transition>
        </div>
        <el-icon title="重置弹幕" @click="clearEpisode()">
          <Refresh />
        </el-icon>
        <el-icon
          :class="{ active: showSettings }"
          title="弹幕设置"
          @click="toggleSettingsPanel"
        >
          <Setting />
        </el-icon>
        <el-icon
          :class="{ active: showPopup }"
          title="播放列表"
          @click="togglePlaylistPanel"
        >
          <Operation />
        </el-icon>
        <Transition :name="panelTransition">
          <div v-if="showPopup" :class="`${prefix}-popup`">
            <div :class="`${prefix}-popup__header`">
              <div :class="`${prefix}-popup__title`">
                <el-icon size="16">
                  <Film />
                </el-icon>
                <span>播放列表</span>
                <span v-if="videos.length" class="crx-count">{{ videos.length }} 部</span>
              </div>
              <el-icon class="close-icon" title="关闭播放列表" @click="closePopup">
                <CloseBold />
              </el-icon>
            </div>
            <div :class="`${prefix}-popup__body`">
              <Transition
                :name="
                  selectedVideoId === undefined ? 'fade-in-left' : 'fade-in-right'
                "
                mode="out-in"
              >
                <VideoList
                  v-if="!selectedVideoId"
                  v-model:active="activeMenu"
                  @deleted="removeVideo"
                  @renamed="upsertVideo($event, true)"
                />
                <EpisodeList
                  v-else
                  :loading-v-id="loadingVId"
                  @select="selectEpisode"
                />
              </Transition>
            </div>
            <div v-if="isCustomPlay && selectedVideoId" :class="`${prefix}-popup__control`">
              <div :class="`${prefix}-popup__transport`">
                <el-button
                  :class="{ active: loopEnabled }"
                  :disabled="!canControl"
                  :title="`循环播放：${loopEnabled ? '已开启' : '已关闭'}`"
                  size="small"
                  @click="loopEnabled = !loopEnabled"
                >
                  循环
                </el-button>
                <div :class="`${prefix}-popup__transport-main`">
                  <el-button
                    :disabled="!canControl"
                    :title="`快退 ${STEP_SECONDS} 秒`"
                    size="small"
                    @click="stepTime(-STEP_SECONDS)"
                  >
                    <el-icon><RefreshLeft /></el-icon>
                  </el-button>
                  <el-button
                    :class="{ playing: isPlaying }"
                    :disabled="!canControl"
                    :loading="playLoading"
                    :title="isPlaying ? '暂停' : '播放'"
                    type="primary"
                    size="small"
                    @click="handlePlayToggle"
                  >
                    <el-icon v-if="!playLoading">
                      <VideoPause v-if="isPlaying" />
                      <VideoPlay v-else />
                    </el-icon>
                  </el-button>
                  <el-button
                    :disabled="!canControl"
                    :title="`快进 ${STEP_SECONDS} 秒`"
                    size="small"
                    @click="stepTime(STEP_SECONDS)"
                  >
                    <el-icon><RefreshRight /></el-icon>
                  </el-button>
                </div>
                <el-button :disabled="!canControl" size="small" @click="handleReset">
                  重置
                </el-button>
              </div>
              <!-- 拖动过程只发 update:modelValue（el-slider 不发 input），松手才发 change -->
              <el-slider
                :model-value="fakeMedia.currentTime"
                :disabled="!canControl"
                :max="totalDuration || 1"
                :min="0"
                :show-tooltip="false"
                :step="1"
                @change="handleSliderChange"
                @update:model-value="handleSliderInput"
              />
              <div :class="`${prefix}-popup__timer`">
                <el-input-number
                  :controls="false"
                  :disabled="!canControl"
                  :max="Math.floor(totalDuration / 60)"
                  :min="0"
                  :model-value="displayMinute"
                  size="small"
                  @change="handleMinuteChange"
                />
                <span style="margin: 0 5px">:</span>
                <el-input-number
                  :controls="false"
                  :disabled="!canControl"
                  :max="59"
                  :min="0"
                  :model-value="displaySecond"
                  size="small"
                  @change="handleSecondChange"
                />
                <span :class="`${prefix}-popup__duration`">/ {{ formatTime(totalDuration) }}</span>
              </div>
            </div>
          </div>
        </Transition>
        <Transition :name="panelTransition">
          <div v-if="showSettings" :class="`${prefix}-settings`">
            <div :class="`${prefix}-settings__header`">
              <div :class="`${prefix}-settings__title`">
                <el-icon size="16">
                  <Clock v-if="timingOpen" />
                  <Setting v-else />
                </el-icon>
                <span>{{ timingOpen ? '时间偏移' : '弹幕设置' }}</span>
              </div>
              <button class="crx-timing-switch" type="button" :aria-pressed="timingOpen" @click="timingOpen = !timingOpen">
                <el-icon><Setting v-if="timingOpen" /><Clock v-else /></el-icon>
                {{ timingOpen ? '显示设置' : '时间偏移' }}
                <span v-if="!timingOpen && offsetMs">{{ formatOffset(offsetMs) }}s</span>
              </button>
              <el-icon class="close-icon" title="关闭弹幕设置" @click="showSettings = false">
                <CloseBold />
              </el-icon>
            </div>
            <section v-if="timingOpen" class="crx-content-settings__body crx-timing">
              <template v-if="canAdjust">
                <div class="crx-timing__episode" :title="episodeLabel">
                  {{ episodeLabel }}
                </div>
                <div class="crx-timing__readout" aria-live="polite">
                  <strong>{{ formatOffset(offsetMs) }}</strong> 秒
                  <span>{{ offsetMs < 0 ? '弹幕提前' : offsetMs > 0 ? '弹幕延后' : '无偏移' }}</span>
                </div>
                <div v-for="direction in [-1, 1]" :key="direction" class="crx-timing__steps">
                  <span>{{ direction === -1 ? '提前' : '延后' }}</span>
                  <button
                    v-for="step in [100, 1000, 10000]" :key="step"
                    type="button"
                    :disabled="offsetMs * direction >= MAX_OFFSET_MS"
                    :aria-label="`弹幕${direction === -1 ? '提前' : '延后'} ${step / 1000} 秒`"
                    @click="adjustOffset(direction * step)"
                  >
                    {{ direction === -1 ? '−' : '+' }}{{ step / 1000 }}s
                  </button>
                </div>
                <div class="crx-timing__scope">
                  <span>全剧默认 {{ formatOffset(seriesMs) }} 秒</span>
                  <button v-if="offsetMs !== seriesMs" type="button" @click="setOffset(seriesMs)">
                    跟随全剧
                  </button>
                  <span v-else>已跟随</span>
                </div>
                <p>微调只影响本集。应用到全剧将覆盖其他集的偏移设置。</p>
                <p><kbd>Alt</kbd> + <kbd>,</kbd> 提前，<kbd>Alt</kbd> + <kbd>.</kbd> 延后，每次 0.1 秒。加按 <kbd>Shift</kbd> 每次调整 1 秒。</p>
              </template>
              <div v-else class="crx-timing__empty">
                <el-icon><Clock /></el-icon>
                {{ playLoading ? '弹幕加载中…' : '请先在播放列表中选择一集' }}
              </div>
            </section>
            <div v-else :class="`${prefix}-settings__body`">
              <div :class="`${prefix}-settings__item`">
                <div :class="`${prefix}-settings__label`">
                  <span>播放速度</span>
                  <strong>{{ barrageSettings.speed.toFixed(1) }}x</strong>
                </div>
                <el-slider
                  v-model="barrageSettings.speed"
                  :min="0.5"
                  :max="2"
                  :step="0.1"
                  :show-tooltip="false"
                  @change="handleBarrageSettingChange"
                />
                <div :class="`${prefix}-settings__scale`">
                  <span>慢</span>
                  <span>快</span>
                </div>
              </div>
              <div :class="`${prefix}-settings__item`">
                <div :class="`${prefix}-settings__label`">
                  <span>字体大小</span>
                  <strong>{{ barrageSettings.fontSize }}px</strong>
                </div>
                <el-slider
                  v-model="barrageSettings.fontSize"
                  :min="12"
                  :max="32"
                  :step="2"
                  :show-tooltip="false"
                  show-stops
                  @change="handleBarrageSettingChange"
                />
                <div :class="`${prefix}-settings__scale`">
                  <span>小</span>
                  <span>大</span>
                </div>
              </div>
              <div :class="`${prefix}-settings__item`">
                <div :class="`${prefix}-settings__label`">
                  <span>不透明度</span>
                  <strong>{{ barrageSettings.opacity }}%</strong>
                </div>
                <el-slider
                  v-model="barrageSettings.opacity"
                  :min="MIN_BARRAGE_OPACITY"
                  :max="100"
                  :step="5"
                  :show-tooltip="false"
                  @change="saveBarrageSettings"
                />
                <div :class="`${prefix}-settings__scale`">
                  <span>透明</span>
                  <span>不透明</span>
                </div>
              </div>
              <div :class="`${prefix}-settings__item`">
                <div :class="`${prefix}-settings__label`">
                  <span>显示区域</span>
                  <strong>{{ barrageSettings.displayArea }}%</strong>
                </div>
                <el-segmented
                  v-model="barrageSettings.displayArea"
                  :options="displayAreaOptions"
                  @change="handleBarrageSettingChange"
                />
              </div>
              <div :class="`${prefix}-settings__item`">
                <div :class="`${prefix}-settings__label`">
                  <span>弹幕密度</span>
                  <strong>{{ densityLevel }} · {{ barrageSettings.density }}%</strong>
                </div>
                <el-slider
                  v-model="barrageSettings.density"
                  :min="20"
                  :max="100"
                  :step="10"
                  :show-tooltip="false"
                  show-stops
                  @change="handleBarrageSettingChange"
                />
                <div :class="`${prefix}-settings__scale`">
                  <span>稀疏</span>
                  <span>密集</span>
                </div>
              </div>
              <div :class="`${prefix}-settings__hint`">
                <template v-if="barrageSettings.density >= 100">
                  100% 密度已关闭{{ currentPlatformName }}的平台数量限流，仅保留轨道防重叠。
                </template>
                <template v-else>
                  当前按{{ currentPlatformName }}的数据量、密度和显示区域逐步增加每秒弹幕数量。
                </template>
              </div>
            </div>
            <div v-if="timingOpen && canAdjust" class="crx-content-settings__footer crx-timing-actions">
              <el-button size="small" :disabled="offsetMs === 0" @click="setOffset(0)">
                本集归零
              </el-button>
              <el-button type="primary" size="small" :disabled="!hasOverrides" @click="setOffset(offsetMs, 'series')">
                应用到全剧
              </el-button>
            </div>
            <div v-else-if="!timingOpen" :class="`${prefix}-settings__footer`">
              <el-button size="small" @click="resetBarrageSettings">
                恢复默认
              </el-button>
            </div>
          </div>
        </Transition>
      </div>
    </Transition>
    <div v-if="offsetToast" class="crx-offset-toast" role="status">
      {{ offsetToast }}
    </div>
    <div ref="scrollBarrageEl" class="crx-barrage-scroll" :style="barrageContainerStyle" />
    <div ref="specialBarrageEl" class="crx-barrage-custom" :style="{ opacity: barrageOpacity }" />
    <el-dialog
      v-model="showAddPanel"
      class="crx-add-dialog"
      :lock-scroll="false"
      title="添加视频"
      width="min(410px, calc(100% - 24px))"
      align-center
    >
      <div class="add-panel-item">
        <div class="add-panel-item__label">
          视频名称
        </div>
        <el-input v-model="formData.name" />
      </div>
      <div v-if="addPanelDuplicated" class="add-panel-item__hint">
        列表中已有相同视频，无需重复添加
      </div>
      <template #footer>
        <div>
          <el-button @click="showAddPanel = false">
            取消
          </el-button>
          <el-button type="primary" :loading="savingVideo" :disabled="addPanelDuplicated || !formData.name.trim()" @click="saveVideo">
            保存
          </el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<style lang="scss">
@use "../style/content.ce.scss";
</style>

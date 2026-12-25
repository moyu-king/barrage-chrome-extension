<script setup lang="ts">
import type { Barrage, EmojiInfo, Episode, Video } from '@/shared/models'

import {
  Clock,
  CloseBold,
  Film,
  Operation,
  Refresh,
  Setting,
  Switch,
} from '@element-plus/icons-vue'
import Danmaku from 'danmaku'
import { ElMessage, ElNotification } from 'element-plus'
import { useBarrageTiming } from '@/hooks/useBarrageTiming'
import { useCatchMoveMouse } from '@/hooks/useCatchMouseMove'
import { useCustomPlayback } from '@/hooks/useCustomPlayback'
import { useDraggableRail } from '@/hooks/useDraggableRail'
import { useEpisodeLoader } from '@/hooks/useEpisodeLoader'
import { useIframeMouseBridge } from '@/hooks/useIframeMouseBridge'
import { MessageType } from '@/message-type'
import { MAX_OFFSET_MS } from '@/shared/barrage-timing'
import { applyHistoryEdit } from '@/shared/library'
import { Platform } from '@/shared/models'
import { contentInjectionKey } from '@/symbol'
import { createBarrageClock, formatOffset, getOffsetShortcut } from '@/utils/barrage-clock'
import { createDanmakuComments } from '@/utils/barrage-renderer'
import {
  BASE_BARRAGE_SPEED,
  DEFAULT_BARRAGE_SETTINGS,
  filterBarragesForDisplay,
  normalizeBarrageSettings,
  sampleBarrages,
} from '@/utils/barrage-settings'
import { resolveManualAddFromDocument } from '@/utils/manual-add'
import { getPanelLayout } from '@/utils/panel-layout'
import { buildVideoIdentityIndex, getVideoIdentity, hasIdentityOverlap } from '@/utils/video-identity'
import DisplaySettings from './display-settings.vue'
import EpisodeList from './episode-list.vue'
import PlaybackControls from './playback-controls.vue'
import VideoList from './video-list.ce.vue'

const videos = ref<Video[]>([])
const activeMenu = ref(Platform.TENCENT)
const favoritesOnly = ref(false)
const emojiMap = ref(new Map<Video['id'], EmojiInfo[]>())
const episodesMap = ref(new Map<number, Episode[]>())
const selectedVideoId = ref<Video['id']>() // 此为插件内保存的视频id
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

const offsetToast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | undefined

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

const { playbackVideoId, selectedEpisode, loadingVId, playLoading, currentBarrages, selectEpisode, clearEpisode, barrageCache } = useEpisodeLoader(
  videoMap,
  selectedVideoId,
  isCustomPlay,
  dialog,
  () => {
    clearTimeout(toastTimer)
    offsetToast.value = ''
    destroyDanmaku()
  },
  () => initDanmaku(true),
)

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

function upsertVideo(video: Video, updated = false) {
  libraryRevision++
  const idx = videos.value.findIndex(v => v.id === video.id)
  if (idx >= 0) {
    if ((videos.value[idx].revision ?? 0) > (video.revision ?? 0))
      return
    const saved = videos.value[idx].timing
    if (saved && saved.revision > (video.timing?.revision ?? 0))
      video.timing = saved
    Object.assign(videos.value[idx], video)
  }
  else if (!updated) {
    videos.value.push(video)
  }

  if (!updated)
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

const currentPlatform = computed(() => {
  const id = playbackVideoId.value ?? selectedVideoId.value
  if (id != null)
    return videoMap.value.get(id)?.platform ?? activeMenu.value

  return activeMenu.value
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

const { fakeMedia, isPlaying, controls, history, stopPlayback, clearMediaListeners, formatTime } = useCustomPlayback(
  selectedEpisode,
  videoMap,
  isCustomPlay,
  playLoading,
  () => ElMessage.warning({ message: '本次播放记录未保存', appendTo: dialog.value }),
)

/* ==================== 时间偏移 ==================== */
const timingOpen = ref(false)
const { offsetMs, seriesMs, hasOverrides, episodeLabel, setOffset, syncTiming } = useBarrageTiming(
  videoMap,
  playbackVideoId,
  selectedEpisode,
  (message, error) => ElMessage({ message, type: error ? 'error' : 'success', appendTo: dialog.value }),
)
const canAdjust = computed(() => !!episodeLabel.value && !playLoading.value)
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
  barrageSettings,
  (selectedEpisode.value?.duration ?? 0) / 1000,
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

function initDanmaku(resume = false) {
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
    if (!isCustomPlay.value && playbackVideoId.value != null)
      selectedVideoId.value = playbackVideoId.value
    // 仅本页降级，不能经 setCustomPlay 持久化或递归初始化。
    isCustomPlay.value = true
  }

  // 清掉上次构造失败可能残留的 handler
  clearMediaListeners()
  if (playbackVideoId.value != null && selectedEpisode.value) {
    const seconds = history.start(playbackVideoId.value, selectedEpisode.value, video)
    if (resume && !video)
      fakeMedia.currentTime = seconds
  }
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
    barrageSettings.originalColor,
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
  history.unbind()
  bindShortcutFrame()
}

function destroyDanmaku() {
  stopPlayback()
  destroyInstances()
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

/* ==================== 播放模式 ==================== */

/** popup 与悬浮球的统一入口（含持久化） */
function setCustomPlay(custom: boolean) {
  if (isCustomPlay.value === custom)
    return

  isCustomPlay.value = custom
  chrome.storage.local.set({ isCustomPlay: custom })

  destroyDanmaku()
  // 加载中只更新模式。唯一的选集请求完成时会按最新模式初始化，不再并发加载同一集。
  if (custom && playbackVideoId.value != null)
    selectedVideoId.value = playbackVideoId.value
  if (!playLoading.value && selectedEpisode.value)
    initDanmaku(true)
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
  Object.assign(barrageSettings, DEFAULT_BARRAGE_SETTINGS)
  saveBarrageSettings()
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
    else if (message.historyEdit) {
      const { historyEdit, revision } = message
      const video = videoMap.value.get(historyEdit.id)
      const previous = video?.revision ?? 0
      if (revision <= previous)
        return
      libraryRevision++
      if (video && revision === previous + 1) {
        video.history = applyHistoryEdit(video.history, historyEdit)
        video.revision = revision
      }
      else {
        // 广播可能乱序，缺少中间更新时重新读取已提交的完整记录。
        getVideos()
      }
    }
    else if (typeof message.deletedId === 'number') {
      removeVideo(message.deletedId)
    }
    else if (message.video?.id != null) {
      upsertVideo(message.video, message.updated)
    }
    else {
      libraryRevision++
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

function handleStorageChange(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area !== 'local')
    return
  if (changes.episodeOrderDesc)
    isEpisodeOrderDesc.value = changes.episodeOrderDesc.newValue === true
  if (changes.barrageSettings) {
    const next = normalizeBarrageSettings(changes.barrageSettings.newValue)
    const changed = (Object.keys(next) as (keyof typeof next)[]).some(key => key !== 'opacity' && next[key] !== barrageSettings[key])
    Object.assign(barrageSettings, next)
    if (changed)
      nextTick(rebuildDanmakuForSettings)
  }
}

const stageObserver = new ResizeObserver(handleViewportResize)

onMounted(() => {
  // 只记录本实例的宿主，避免命中页面中恰好同名的元素。
  const shadow = dialog.value?.getRootNode() as ShadowRoot | undefined
  uiRoot = shadow?.host.parentElement ?? null
  chrome.storage.onChanged.addListener(handleStorageChange)
  chrome.runtime.onMessage.addListener(handleMessage)
  document.addEventListener('fullscreenchange', handleFullscreenChange)
  document.addEventListener('keydown', handleOffsetShortcut, true)
  window.addEventListener('resize', handleViewportResize)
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
  chrome.storage.onChanged.removeListener(handleStorageChange)
  chrome.runtime.onMessage.removeListener(handleMessage)
  document.removeEventListener('fullscreenchange', handleFullscreenChange)
  document.removeEventListener('keydown', handleOffsetShortcut, true)
  window.removeEventListener('resize', handleViewportResize)
  stageObserver.disconnect()
  stopRailDrag()
  stopFullscreenEffects()
  handleBubbleMouseleave()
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
                  v-model:favorites-only="favoritesOnly"
                  @deleted="removeVideo"
                  @updated="upsertVideo($event, true)"
                />
                <EpisodeList
                  v-else
                  :loading-v-id="loadingVId"
                  @select="selectEpisode"
                />
              </Transition>
            </div>
            <PlaybackControls v-if="isCustomPlay && selectedVideoId" :controls="controls" />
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
            <DisplaySettings
              v-else
              :model-value="barrageSettings"
              @reset="resetBarrageSettings"
              @save="saveBarrageSettings"
              @rebuild="handleBarrageSettingChange"
            />
            <div v-if="timingOpen && canAdjust" class="crx-content-settings__footer crx-timing-actions">
              <el-button size="small" :disabled="offsetMs === 0" @click="setOffset(0)">
                本集归零
              </el-button>
              <el-button type="primary" size="small" :disabled="!hasOverrides" @click="setOffset(offsetMs, 'series')">
                应用到全剧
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

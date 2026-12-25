import type { MediaEventType } from 'danmaku'
import type { Episode, Video } from '@/shared/models'
import { usePlaybackHistory } from './usePlaybackHistory'

export function useCustomPlayback(
  selectedEpisode: Ref<Episode | null>,
  videoMap: ComputedRef<Map<Video['id'], Video>>,
  isCustomPlay: Ref<boolean>,
  playLoading: ComputedRef<boolean>,
  notifyError: () => void,
) {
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
  const history = usePlaybackHistory(videoMap, () => fakeMedia.currentTime, notifyError)
  let rafId: number | null = null
  let lastFrameWall = 0 // performance 时间基准(ms)，0 = 未播种
  let resumeAfterSeek = false
  const MAX_FRAME_DELTA = 0.25 // s，单帧最大推进量（兜底）
  const STEP_SECONDS = 10

  const isPlaying = ref(false) // 用户意图，唯一的播放态来源
  const isSeeking = ref(false) // 是否正在拖动进度条
  const loopEnabled = ref(false) // 循环播放，仅会话内有效

  // 全模块唯一的时长来源，单位统一为秒（Episode.duration 是毫秒）
  const totalDuration = computed(() => {
    const ms = selectedEpisode.value?.duration ?? 0

    return ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 0
  })

  const canControl = computed(() => isCustomPlay.value && !playLoading.value && totalDuration.value > 0)

  const displayMinute = computed(() => Math.floor(fakeMedia.currentTime / 60))
  const displaySecond = computed(() => Math.floor(fakeMedia.currentTime % 60))

  /** 秒 → mm:ss */
  function formatTime(seconds: number) {
    const total = Math.max(0, Math.floor(seconds || 0))

    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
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
    history.save(false)
  }

  /** 一切定位的唯一入口：钳制 + 写 currentTime + 通知库重排 */
  function applySeek(seconds: number) {
    const total = totalDuration.value

    fakeMedia.currentTime = total > 0
      ? Math.min(total, Math.max(0, seconds))
      : Math.max(0, seconds)
    emitMediaEvent('seeking')
    if (!isSeeking.value)
      history.save()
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
    if (playing)
      history.markPlayed()
    else
      history.save()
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
    applyPlayState(false)
    applySeek(0)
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
    history.save()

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

  function stopPlayback() {
    history.stop()
    stopTimeDriver()
    isPlaying.value = false
    isSeeking.value = false
    resumeAfterSeek = false
    fakeMedia.currentTime = 0
  }

  onMounted(() => document.addEventListener('visibilitychange', handleVisibilityChange))
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    stopPlayback()
  })
  return {
    fakeMedia,
    isPlaying,
    loopEnabled,
    history,
    stopPlayback,
    clearMediaListeners,
    formatTime,
    controls: reactive({
      formatTime,
      STEP_SECONDS,
      totalDuration,
      canControl,
      displayMinute,
      displaySecond,
      isPlaying,
      loopEnabled,
      fakeMedia,
      playLoading,
      handlePlayToggle,
      stepTime,
      handleReset,
      handleSliderChange,
      handleSliderInput,
      handleMinuteChange,
      handleSecondChange,
    }),
  }
}

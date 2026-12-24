import type { DanmakuMedia } from 'danmaku'

/** 只改变弹幕引擎看到的时钟，不修改真实视频、伪媒体或已分配轨道的时间戳。 */
export function createBarrageClock(source: DanmakuMedia, initialOffsetMs: number) {
  let offsetMs = initialOffsetMs
  const seekHandlers = new Set<() => void>()
  const media: DanmakuMedia = {
    // 延后时允许负时间，不能把片头前的等待期钳到 0。
    get currentTime() { return source.currentTime - offsetMs / 1000 },
    get paused() { return source.paused },
    get playbackRate() { return source.playbackRate },
    addEventListener(type, handler) {
      source.addEventListener(type, handler)
      if (type === 'seeking')
        seekHandlers.add(handler)
    },
    removeEventListener(type, handler) {
      source.removeEventListener(type, handler)
      if (type === 'seeking')
        seekHandlers.delete(handler)
    },
  }

  function setOffset(nextMs: number) {
    if (offsetMs === nextMs)
      return
    offsetMs = nextMs
    // 仅通知这两个实例重算二分游标，不在视频元素上派发伪造的 seeking。
    for (const seek of [...seekHandlers])
      seek()
  }

  return { media, setOffset }
}

export function formatOffset(ms: number) {
  return `${ms > 0 ? '+' : ''}${(ms / 1000).toFixed(1)}`
}

/** 不抢占系统导航、输入法、网页输入框或播放器的普通按键。 */
export function getOffsetShortcut(event: KeyboardEvent) {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.defaultPrevented)
    return 0
  const direction = event.code === 'Comma' ? -1 : event.code === 'Period' ? 1 : 0
  if (!direction)
    return 0
  for (const target of event.composedPath()) {
    const el = target as HTMLElement
    if (el.isContentEditable || el.matches?.('input, textarea, select, [role="textbox"], [role="slider"]'))
      return 0
  }
  return direction * (event.shiftKey ? 1000 : 100)
}

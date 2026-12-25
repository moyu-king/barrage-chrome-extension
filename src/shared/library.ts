import type { HistoryEdit, PlaybackHistory, Video } from './models'

export function applyHistoryEdit(history: PlaybackHistory | undefined, edit: HistoryEdit): PlaybackHistory {
  const { vid, action, seconds } = edit
  const played = history?.played ?? []
  const positions = { ...history?.positions }
  if (action === 'progress') {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0)
      throw new Error('进度无效')
    if (seconds >= 1)
      positions[vid] = Math.floor(seconds)
    else
      delete positions[vid]
  }
  return {
    lastVid: action === 'select' ? vid : history?.lastVid ?? vid,
    played: action === 'played' && !played.includes(vid) ? [...played, vid] : played,
    positions,
  }
}

export function resumeSeconds(history: PlaybackHistory | undefined, vid: string, duration: number) {
  const seconds = history?.positions[vid] ?? 0
  return seconds > 0 && seconds < duration ? seconds : 0
}

export function compareVideos(a: Video, b: Video) {
  return Number(!!b.pinned) - Number(!!a.pinned)
    || (a.order ?? a.id ?? 0) - (b.order ?? b.id ?? 0)
    || (a.id ?? 0) - (b.id ?? 0)
}

/** 移动到目标原先的序号。只调整同平台、同置顶状态下的顺序。 */
export function moveVideos(videos: Video[], from: number, to: number) {
  const source = videos.find(v => v.id === from)
  if (!source || from === to)
    return []
  const group = videos.filter(v => v.platform === source.platform && !!v.pinned === !!source.pinned).sort(compareVideos)
  const target = group.findIndex(v => v.id === to)
  if (target < 0)
    return []
  group.splice(group.indexOf(source), 1)
  group.splice(target, 0, source)
  return group.flatMap((video, order) => video.order === order ? [] : [{ ...video, order, revision: (video.revision ?? 0) + 1 }])
}

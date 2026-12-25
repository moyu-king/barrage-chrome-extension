import type { Video } from './models'
import { normalizeBarrageSettings } from '@/utils/barrage-settings'
import { buildVideoIdentityIndex, getVideoIdentity, hasIdentityOverlap, normalizeVideoId } from '@/utils/video-identity'
import { normalizeOffset } from './barrage-timing'
import { compareVideos } from './library'
import { Platform } from './models'

function check(condition: unknown): asserts condition {
  if (!condition)
    throw new Error('备份格式无效，请选择由本插件导出的 JSON 文件')
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validId(raw: unknown) {
  const id = normalizeVideoId(raw)
  check(id && /^[\w-]{1,128}$/.test(id) && !(id in Object.prototype))
  return id
}

function parseNumbers(value: unknown, offset: boolean) {
  check(record(value))
  return Object.fromEntries(Object.entries(value).map(([key, number]) => {
    check(typeof number === 'number' && Number.isFinite(number) && (offset || number >= 0))
    return [validId(key), offset ? normalizeOffset(number) : Math.floor(number)]
  }))
}

function parseVideo(item: unknown): Video {
  check(record(item) && record(item.params) && typeof item.name === 'string' && item.name.trim())
  const platform = item.platform
  check(platform === Platform.BILIBILI || platform === Platform.TENCENT || platform === Platform.IQIYI)
  const keys = platform === Platform.BILIBILI ? ['season_id', 'ep_id'] : platform === Platform.TENCENT ? ['cid', 'vid'] : ['aid', 'tvid', 'vid']
  const params: Record<string, string> = {}
  for (const key of keys) {
    if (normalizeVideoId(item.params[key]))
      params[key] = validId(item.params[key])
  }
  check(platform === Platform.TENCENT ? params.cid && params.vid : getVideoIdentity(platform, params).size)
  const video: Video = { name: item.name.trim(), platform, params, pinned: item.pinned === true, favorite: item.favorite === true }
  const { history, timing } = item
  if (history !== undefined) {
    check(record(history) && Array.isArray(history.played))
    video.history = { lastVid: validId(history.lastVid), played: [...new Set(history.played.map(validId))], positions: parseNumbers(history.positions, false) }
  }
  if (timing !== undefined) {
    check(record(timing) && typeof timing.seriesMs === 'number' && Number.isFinite(timing.seriesMs))
    video.timing = { revision: 1, seriesMs: normalizeOffset(timing.seriesMs), byEpisode: parseNumbers(timing.byEpisode, true) }
  }
  return video
}

export function makeBackup(videos: Video[], settings: Parameters<typeof normalizeBarrageSettings>[0], descending: boolean) {
  return {
    format: 'barrage-extension',
    version: 1,
    videos: [...videos].sort(compareVideos).map(parseVideo),
    settings: normalizeBarrageSettings(settings),
    descending,
  }
}

export function readBackup(value: unknown) {
  check(record(value) && value.format === 'barrage-extension' && value.version === 1 && Array.isArray(value.videos))
  check(record(value.settings) && typeof value.descending === 'boolean')
  const settings = value.settings
  for (const key of ['speed', 'opacity', 'density', 'displayArea', 'fontSize'])
    check(Number.isFinite(settings[key]))
  for (const key of ['showScroll', 'showTop', 'showBottom', 'mergeDuplicates', 'originalColor'])
    check(typeof settings[key] === 'boolean')
  return { videos: value.videos.map(parseVideo), settings: normalizeBarrageSettings(settings), descending: value.descending }
}

/** 只追加新剧，保留本地已有的剧名、顺序和分集进度。 */
export function newVideos(existing: Video[], incoming: Video[]) {
  const index = buildVideoIdentityIndex(existing)
  return incoming.filter((video) => {
    const identity = getVideoIdentity(video.platform, video.params)
    if (hasIdentityOverlap(index, identity))
      return false
    for (const token of identity)
      index.add(token)
    return true
  })
}

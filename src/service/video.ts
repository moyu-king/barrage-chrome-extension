import type { BaseResponse, HistoryEdit, TimingEdit, Video, VideoCreateOpt } from '@/shared/models'

import { newVideos, readBackup } from '@/shared/backup'
import { applyTimingEdit } from '@/shared/barrage-timing'
import { applyHistoryEdit, moveVideos } from '@/shared/library'
import { Platform } from '@/shared/models'
import { buildVideoIdentityIndex, getVideoIdentity, hasIdentityOverlap, normalizeVideoId } from '@/utils/video-identity'
import { getDB } from './base'
import { getBiliSeason, getIqiyiVideoInfo } from './episode'

/**
 * 获取全部的视频参数
 */
export async function getAllVideos() {
  const resp = {
    status: 1,
    message: 'success',
    data: [],
  } as BaseResponse<Video[]>

  try {
    const db = await getDB()
    const videos = await db.getAll('videos')

    resp.data = videos
  }
  catch (e) {
    resp.status = 0
    resp.message = (e as Error).message
  }

  return resp
}

/** 补全播放页只提供的单集 ID。平台不可用时仍保留原有的单集判重能力。 */
async function resolveSeries(video: Video, signal: AbortSignal): Promise<Record<string, string> | undefined> {
  const { params, platform } = video
  try {
    if (platform === Platform.BILIBILI && !normalizeVideoId(params.season_id) && normalizeVideoId(params.ep_id)) {
      const season = await getBiliSeason({ ep_id: params.ep_id }, signal)
      const seasonId = normalizeVideoId(season?.season_id)
      if (seasonId)
        return { season_id: seasonId }
    }
    if (platform === Platform.IQIYI && !normalizeVideoId(params.aid) && normalizeVideoId(params.tvid)) {
      const info = await getIqiyiVideoInfo(params.tvid, signal)
      const aid = normalizeVideoId(info?.albumId ?? info?.aid)
      if (aid)
        return { aid }
    }
  }
  catch {
    // 不把猜测的 ID 写入数据库，下一次添加时仍可补全。
  }
}

/** 只在添加同平台视频时按需补齐老记录，不在打开网页时批量访问平台。 */
async function resolveLegacySeries(videos: Video[], platform: Platform, signal: AbortSignal) {
  const updates = new Map<number, Record<string, string>>()
  const candidates = videos.filter((v): v is Video & { id: number } => {
    if (v.platform !== platform || v.id == null)
      return false
    return (platform === Platform.BILIBILI && !normalizeVideoId(v.params.season_id))
      || (platform === Platform.IQIYI && !normalizeVideoId(v.params.aid))
  })
  for (let i = 0; i < candidates.length && !signal.aborted; i += 4) {
    await Promise.all(candidates.slice(i, i + 4).map(async (v) => {
      const fields = await resolveSeries(v, signal)
      if (fields)
        updates.set(v.id, fields)
    }))
  }
  return updates
}

export async function createVideo(data: VideoCreateOpt): Promise<BaseResponse<Video | null>> {
  try {
    const db = await getDB()
    if (!data?.name?.trim() || !getVideoIdentity(data.platform, data.params).size)
      throw new Error('视频名称或平台参数不完整')

    // 所有网络调用都在事务之前。重新读取最新记录，避免并发添加、重命名或删除时使用旧快照。
    const signal = AbortSignal.timeout(6000)
    const [series, updates] = await Promise.all([
      resolveSeries(data, signal),
      db.getAll('videos').then(rows => resolveLegacySeries(rows, data.platform, signal)),
    ])
    const video = { name: data.name.trim(), platform: data.platform, params: { ...data.params, ...series } }
    const tx = db.transaction('videos', 'readwrite')
    const rows = await tx.store.getAll()
    const writes = []
    for (const row of rows) {
      const fields = row.id != null && updates.get(row.id)
      if (fields) {
        row.params = { ...row.params, ...fields }
        writes.push(tx.store.put(row))
      }
    }
    const duplicate = hasIdentityOverlap(buildVideoIdentityIndex(rows), getVideoIdentity(video.platform, video.params))
    const [id] = await Promise.all([duplicate ? null : tx.store.add(video), tx.done, ...writes])
    if (id == null)
      return { status: 0, message: '播放列表中已有这部剧，无需重复添加', data: null }
    return { status: 1, message: 'success', data: { ...video, id } }
  }
  catch (e) {
    return { status: 0, message: (e as Error).message, data: null }
  }
}

export async function deleteVideo(id: number) {
  const resp = {
    status: 1,
    message: 'success',
    data: true,
  }

  try {
    const db = await getDB()
    await db.delete('videos', id)
  }
  catch (e) {
    resp.status = 0
    resp.message = (e as Error).message
    resp.data = false
  }

  return resp
}

export function updateVideo(id: number, data: Partial<Pick<Video, 'name' | 'pinned' | 'favorite'>>) {
  return modifyVideo(id, (video) => {
    if (data.name !== undefined) {
      if (!data.name.trim())
        throw new Error('视频名称不能为空')
      video.name = data.name.trim()
    }
    if (typeof data.pinned === 'boolean')
      video.pinned = data.pinned
    if (typeof data.favorite === 'boolean')
      video.favorite = data.favorite
    return video
  })
}

export function updateHistory(edit: HistoryEdit) {
  return modifyVideo(edit?.id, (video) => {
    if (!edit.vid || typeof edit.vid !== 'string' || !['select', 'played', 'progress'].includes(edit.action))
      throw new Error('剧集记录无效')
    return { ...video, history: applyHistoryEdit(video.history, edit) }
  })
}

export async function moveVideo(from: number, to: number) {
  try {
    const db = await getDB()
    const tx = db.transaction('videos', 'readwrite')
    const rows = moveVideos(await tx.store.getAll(), from, to)
    await Promise.all([tx.done, ...rows.map(row => tx.store.put(row))])
    return { status: 1, data: rows }
  }
  catch {
    return { status: 0, message: '排序失败，请重试' }
  }
}

export async function importLibrary(value: unknown) {
  try {
    const { videos, settings, descending } = readBackup(value)
    const db = await getDB()
    const tx = db.transaction('videos', 'readwrite')
    const additions = newVideos(await tx.store.getAll(), videos)
    await Promise.all([tx.done, ...additions.map(video => tx.store.add(video))])
    try {
      await chrome.storage.local.set({ barrageSettings: settings, episodeOrderDesc: descending })
    }
    catch {
      return { status: 1, warning: '列表已导入，显示设置保存失败，请重试', added: additions.length }
    }
    return { status: 1, added: additions.length }
  }
  catch (error) {
    return { status: 0, message: (error as Error).message }
  }
}

export async function setBarrageOffset(edit: TimingEdit) {
  if (!edit || !Number.isInteger(edit.id) || typeof edit.vid !== 'string' || !edit.vid
    || !Number.isFinite(edit.offsetMs) || !['episode', 'series'].includes(edit.scope)) {
    return { status: 0, message: '时间偏移参数无效', data: null }
  }

  // 在同一读写事务内合并不同分集的设置，避免其他标签页的修改或重命名丢失。
  const result = await modifyVideo(edit.id, video => ({
    ...video,
    timing: applyTimingEdit(video.timing, edit),
  }), 'timing')
  return { ...result, data: result.data?.timing ?? null }
}

async function modifyVideo(id: number, modify: (video: Video) => Video, scope: 'video' | 'timing' = 'video') {
  const resp = {
    status: 1,
    message: 'success',
    data: null,
  } as BaseResponse<Video | null>

  try {
    const db = await getDB()
    // 读和写在同一事务中，避免另一个标签页删除后又被旧的重命名写回。
    const tx = db.transaction('videos', 'readwrite')
    const video = await tx.store.get(id)
    if (!video)
      throw new Error('未找到视频！')

    const updated = modify(video)
    // 偏移有独立的 revision，避免让进度增量误判为缺失更新。
    if (scope === 'video')
      updated.revision = (video.revision ?? 0) + 1
    await Promise.all([tx.store.put(updated), tx.done])
    resp.data = updated
  }
  catch (e) {
    resp.status = 0
    resp.message = (e as Error).message
  }

  return resp
}

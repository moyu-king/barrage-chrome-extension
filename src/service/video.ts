import type { BaseResponse, Video, VideoCreateOpt } from '@/shared/models'

import { getDB } from './base'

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

/**
 * 添加视频参数
 */
export async function createVideo(data: VideoCreateOpt) {
  const resp = {
    status: 1,
    message: 'success',
    data: null,
  } as BaseResponse<Video | null>

  try {
    const db = await getDB()
    const id = await db.add('videos', { ...data })

    resp.data = { ...data, id }
  }
  catch (e) {
    resp.status = 0
    resp.message = (e as Error).message
  }

  return resp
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

export async function updateVideo(id: number, data: Partial<VideoCreateOpt>) {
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

    const updated = { ...video, ...data, id }
    await Promise.all([tx.store.put(updated), tx.done])
    resp.data = updated
  }
  catch (e) {
    resp.status = 0
    resp.message = (e as Error).message
  }

  return resp
}

import type { PreparedBarrages } from './barrage-settings'

/** 页内缓存。当前播放另有一份引用，单集超过预算仍可播放，但不进入缓存。 */
export class BarrageCache {
  private entries = new Map<string, { videoId: number, data: PreparedBarrages, count: number }>()
  private count = 0

  constructor(private maxEpisodes = 5, private maxComments = 150_000) {}

  get(videoId: number, vid: string) {
    const key = `${videoId}:${vid}`
    const entry = this.entries.get(key)
    if (!entry)
      return
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.data
  }

  set(videoId: number, vid: string, data: PreparedBarrages) {
    const key = `${videoId}:${vid}`
    this.remove(key)
    const count = data.scroll.length + data.special.length
    if (count > this.maxComments)
      return
    this.entries.set(key, { videoId, data, count })
    this.count += count
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxEpisodes && this.count <= this.maxComments)
        break
      this.remove(oldest)
    }
  }

  deleteVideo(videoId: number) {
    for (const [key, entry] of this.entries) {
      if (entry.videoId === videoId)
        this.remove(key)
    }
  }

  private remove(key: string) {
    const entry = this.entries.get(key)
    if (entry) {
      this.count -= entry.count
      this.entries.delete(key)
    }
  }
}

// 仅共享数据结构和枚举。页面和 popup 不能为取这些值而加载后台的请求、解码或数据库模块。

export enum Platform {
  TENCENT = 1,
  BILIBILI,
  IQIYI,
}

export interface Video {
  id?: number
  name: string
  platform: Platform
  params: Record<string, any>
  timing?: BarrageTiming
  history?: PlaybackHistory
  pinned?: boolean
  favorite?: boolean
  order?: number
  revision?: number
}

export type VideoCreateOpt = Pick<Video, 'platform' | 'params' | 'name'>

export interface PlaybackHistory {
  lastVid: string
  played: string[]
  positions: Record<string, number>
}

export interface HistoryEdit {
  id: number
  vid: string
  action: 'select' | 'played' | 'progress'
  seconds?: number
}

export interface BarrageTiming {
  revision: number
  seriesMs: number
  byEpisode: Record<string, number>
}

export interface TimingEdit {
  id: number
  vid: string
  offsetMs: number
  scope: 'episode' | 'series'
}

export interface Episode {
  vid: string
  union_title: string
  title: string
  duration: number
  season: string
}

export interface EmojiInfo {
  code: string
  url: string
}

export interface SearchResult {
  title: string
  cover: string
  platform: Platform
  params: Record<string, any>
  /** 类型标签，如 电视剧 / 电影 / 番剧 */
  typeName?: string
  /** 年份 */
  year?: string
}

export enum BarrageMode {
  SCROLL, // 普通弹幕1-3
  BOTTOM = 4,
  TOP = 5,
  REVERSE = 6,
  ADVANTAGE = 7,
  CODE = 8,
  SCRIPT = 9,
}

export interface Barrage {
  offset: number // ms
  content: string
  weight: number
  style: string
  mode: BarrageMode
}

export interface BaseResponse<T extends Record<string, any> | Array<Record<string, any>> | null> {
  status: 0 | 1
  message: string
  data: T
}

export interface BarrageResponse extends BaseResponse<Barrage[]> {
  partial?: boolean
}

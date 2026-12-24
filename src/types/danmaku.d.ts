declare module 'danmaku' {
  interface DanmakuItem {
    text?: string
    time: number
    style?: Record<string, string>
    mode?: string
    render?: () => HTMLElement | HTMLCanvasElement
  }

  export type MediaEventType = 'play' | 'playing' | 'pause' | 'waiting' | 'seeking'

  export interface DanmakuMedia {
    readonly currentTime: number
    readonly paused: boolean
    readonly playbackRate: number
    addEventListener: (type: MediaEventType, handler: () => void) => void
    removeEventListener: (type: MediaEventType, handler: () => void) => void
  }

  interface DanmakuOptions {
    container: HTMLElement
    comments: DanmakuItem[]
    media?: DanmakuMedia
    engine?: 'canvas' | 'dom'
    speed?: number
  }

  export default class Danmaku {
    speed: number
    comments: DanmakuItem[]
    engine: 'canvas' | 'dom'

    constructor(options: DanmakuOptions)

    clear(): void
    emit(comment: DanmakuItem): void
    show(): void
    hide(): void
    resize(): void
    destroy(): void
  }
}

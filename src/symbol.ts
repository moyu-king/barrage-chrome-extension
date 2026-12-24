import type { InjectionKey } from 'vue'
import type { EmojiInfo, Episode, Platform, Video } from '@/shared/models'

export interface ContentInjection {
  dialogEl: Ref<HTMLElement | undefined>
  videos: Ref<Video[]>
  selectedVideoId: Ref<number | undefined>
  episodesMap: Ref<Map<number, Episode[]>>
  videoMap: ComputedRef<Map<Video['id'], Video>>
  selectedEpisode: Ref<Episode | null>
  isCustomPlay: Ref<boolean>
  isEpisodeOrderDesc: Ref<boolean>
  videoGroup: ComputedRef<Record<Platform, Video[]>>
  emojiMap: Ref<Map<Video['id'], EmojiInfo[]>>
}
export const contentInjectionKey: InjectionKey<ContentInjection> = Symbol('contentInjectionKey')

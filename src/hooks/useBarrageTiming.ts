import type { BarrageTiming, BaseResponse, Episode, TimingEdit, Video } from '@/shared/models'
import { MessageType } from '@/message-type'
import { applyTimingEdit, getEpisodeOffset, normalizeOffset } from '@/shared/barrage-timing'

export function useBarrageTiming(
  videoMap: ComputedRef<Map<Video['id'], Video>>,
  playbackId: Ref<Video['id']>,
  episode: Ref<Episode | null>,
  notify: (message: string, error?: boolean) => void,
) {
  // 操作立即预览。保留未确认的编辑，不能让较早的保存回执将连续微调拉回去。
  const pending = shallowRef<TimingEdit[]>([])
  let staged: TimingEdit | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const video = computed(() => videoMap.value.get(playbackId.value))
  const vid = computed(() => String(episode.value?.vid ?? ''))
  const timing = computed(() => {
    let value = video.value?.timing
    for (const edit of pending.value) {
      if (edit.id === playbackId.value)
        value = applyTimingEdit(value, edit)
    }
    return value
  })
  const offsetMs = computed(() => getEpisodeOffset(timing.value, vid.value))
  const seriesMs = computed(() => timing.value?.seriesMs ?? 0)
  const hasOverrides = computed(() => Object.keys(timing.value?.byEpisode ?? {}).length > 0)
  const episodeLabel = computed(() => {
    if (!video.value || !episode.value)
      return ''
    const { title, union_title, season } = episode.value
    const name = /^\d+$/.test(title) ? `第 ${title} 集` : title || union_title
    return [video.value.name, season, name].filter(Boolean).join(' · ')
  })

  function syncTiming(id: number, value: BarrageTiming) {
    const target = videoMap.value.get(id)
    if (target && value.revision > (target.timing?.revision ?? 0))
      target.timing = value
  }

  async function flush() {
    const edit = staged
    if (!edit)
      return
    staged = undefined
    clearTimeout(timer)
    try {
      const result: BaseResponse<BarrageTiming | null> = await chrome.runtime.sendMessage({
        type: MessageType.SET_BARRAGE_OFFSET,
        edit,
      })
      if (result?.status !== 1 || !result.data)
        throw new Error('保存失败')
      syncTiming(edit.id, result.data)
      if (!disposed && edit.scope === 'series' && playbackId.value === edit.id)
        notify('时间偏移已应用到全剧')
    }
    catch {
      if (!disposed && playbackId.value === edit.id)
        notify('时间偏移未保存，请重试', true)
    }
    finally {
      pending.value = pending.value.filter(item => item !== edit)
    }
  }

  function setOffset(value: number, scope: TimingEdit['scope'] = 'episode') {
    const id = playbackId.value
    if (id == null || !vid.value || !video.value)
      return
    const next = normalizeOffset(value)
    if (scope === 'episode' && next === offsetMs.value)
      return

    // 未发出的同集微调合并为最终值。全剧操作立即提交，避免切集时丢失。
    clearTimeout(timer)
    const edit = { id, vid: vid.value, offsetMs: next, scope }
    pending.value = [...pending.value.filter(item => item !== staged), edit]
    staged = edit
    if (scope === 'series')
      void flush()
    else
      timer = setTimeout(flush, 200)
  }

  watch([playbackId, vid], flush, { flush: 'sync' })
  onMounted(() => window.addEventListener('pagehide', flush))
  onBeforeUnmount(() => {
    disposed = true
    window.removeEventListener('pagehide', flush)
    void flush()
  })

  return { offsetMs, seriesMs, hasOverrides, episodeLabel, setOffset, syncTiming }
}

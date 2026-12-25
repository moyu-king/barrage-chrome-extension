import type { BarrageResponse, Episode, Video } from '@/shared/models'
import { ElMessage } from 'element-plus'
import { MessageType } from '@/message-type'
import { BarrageCache } from '@/utils/barrage-cache'
import { prepareBarrages } from '@/utils/barrage-settings'

export function useEpisodeLoader(
  videoMap: ComputedRef<Map<Video['id'], Video>>,
  selectedVideoId: Ref<number | undefined>,
  isCustomPlay: Ref<boolean>,
  dialog: Ref<HTMLElement | undefined>,
  onClear: () => void,
  onLoaded: () => void,
) {
  const playbackVideoId = ref<number>()
  const selectedEpisode = ref<Episode | null>(null)
  const loadingVId = ref<string>()
  const playLoading = computed(() => loadingVId.value != null)
  let disposed = false
  // 原始弹幕只整集替换。缓存、每条记录和引擎持有的 DOM 不参与深层响应式跟踪。
  const barrageCache = new BarrageCache()
  const currentBarrages = shallowRef(prepareBarrages([]))
  let pendingRequest: string | undefined
  let episodeRequest = 0

  async function cancelRequest(requestId: string, switching: boolean) {
    try {
      await chrome.runtime.sendMessage({ type: MessageType.CANCEL_BARRAGES, requestId, switching })
    }
    catch {
      // 扩展升级或页面离开时通道可能已关闭；请求序号仍会挡住过期结果。
    }
  }

  // 悬浮条的“重置弹幕”清空选择和在途请求，控制栏的 handleReset 仅回到本集起点。
  function clearEpisode(switching = false) {
    episodeRequest++
    if (pendingRequest) {
      const requestId = pendingRequest
      pendingRequest = undefined
      void cancelRequest(requestId, switching)
    }
    onClear()
    loadingVId.value = undefined
    selectedEpisode.value = null
    playbackVideoId.value = undefined
    currentBarrages.value = prepareBarrages([])
  }

  async function selectEpisode(episode: Episode) {
    const id = selectedVideoId.value
    if (id == null)
      return
    const video = videoMap.value.get(id)
    if (!video || disposed)
      return

    if (playLoading.value && playbackVideoId.value === id && loadingVId.value === episode.vid)
      return

    clearEpisode(true)
    const request = episodeRequest
    const { vid, duration } = episode
    playbackVideoId.value = id
    selectedEpisode.value = episode
    let data = barrageCache.get(id, vid)
    if (!data) {
      loadingVId.value = vid
      pendingRequest = `${Date.now()}:${request}`
      let response: BarrageResponse | undefined
      try {
        response = await chrome.runtime.sendMessage({
          type: MessageType.GET_BARRAGES,
          requestId: pendingRequest,
          params: { vid, duration, platform: video.platform },
        })
      }
      catch {
        // 消息通道断开与抓取失败一样可重试，过期请求不提示。
      }
      if (request !== episodeRequest)
        return

      pendingRequest = undefined
      loadingVId.value = undefined
      if (response?.status !== 1 || !Array.isArray(response.data)) {
        clearEpisode()
        ElMessage.error({ message: response?.message || '弹幕获取失败，请重新选择本集重试', appendTo: dialog.value })
        return
      }
      data = prepareBarrages(response.data)
      if (response.partial) {
        ElMessage.warning({ message: '部分弹幕未能加载，重新选择本集可重试', appendTo: dialog.value })
      }
      else {
        barrageCache.set(id, vid, data)
      }
    }

    currentBarrages.value = data
    onLoaded()
  }

  watch(selectedVideoId, (id) => {
    // 自动模式允许浏览别的剧，但已离开的列表不能再提交未完成的选集请求。
    if ((playLoading.value && id !== playbackVideoId.value) || (id == null && isCustomPlay.value))
      clearEpisode()
  }, { flush: 'sync' })

  function cancelPendingEpisode() {
    if (pendingRequest)
      clearEpisode()
  }

  onMounted(() => window.addEventListener('pagehide', cancelPendingEpisode))
  onBeforeUnmount(() => {
    disposed = true
    window.removeEventListener('pagehide', cancelPendingEpisode)
    clearEpisode()
  })
  return { playbackVideoId, selectedEpisode, loadingVId, playLoading, currentBarrages, selectEpisode, clearEpisode, barrageCache }
}

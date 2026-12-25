import type { Episode, HistoryEdit, Video } from '@/shared/models'
import { MessageType } from '@/message-type'
import { applyHistoryEdit, resumeSeconds } from '@/shared/library'

/** 选集、真正开始播放、手动进度分开记录。换集时用旧会话自己的 ID 收尾。 */
export function usePlaybackHistory(
  videoMap: ComputedRef<Map<Video['id'], Video>>,
  currentTime: () => number,
  notifyError: () => void,
) {
  let session: { id: number, vid: string, custom: boolean, last: number, duration: number } | undefined
  let media: HTMLMediaElement | undefined
  let warned = false

  async function record(edit: HistoryEdit) {
    const video = videoMap.value.get(edit.id)
    if (!video)
      return
    const previous = video.history
    video.history = applyHistoryEdit(previous, edit)
    const optimistic = video.history
    try {
      const result = await chrome.runtime.sendMessage({ type: MessageType.UPDATE_HISTORY, edit })
      if (result?.status !== 1)
        throw new Error('操作失败')
      warned = false
    }
    catch {
      if (video.history === optimistic)
        video.history = previous
      if (edit.action === 'progress' && session?.id === edit.id && session.vid === edit.vid && session.last === edit.seconds)
        session.last = previous?.positions[edit.vid] ?? 0
      if (!warned)
        notifyError()
      warned = true
    }
  }

  function markPlayed() {
    if (session && !videoMap.value.get(session.id)?.history?.played.includes(session.vid))
      void record({ id: session.id, vid: session.vid, action: 'played' })
  }

  function save(force = true) {
    if (!session?.custom)
      return
    const seconds = currentTime() >= session.duration ? 0 : Math.floor(currentTime())
    if (session.last === seconds || (!force && Math.abs(seconds - session.last) < 10))
      return
    session.last = seconds
    void record({ id: session.id, vid: session.vid, action: 'progress', seconds })
  }

  function unbind() {
    media?.removeEventListener('playing', markPlayed)
    media = undefined
  }

  function stop() {
    save()
    unbind()
    session = undefined
  }

  function start(id: number, episode: Episode, player: HTMLMediaElement | null | undefined) {
    const vid = episode.vid
    const custom = !player
    const duration = Math.round(episode.duration / 1000)
    const history = videoMap.value.get(id)?.history
    const resume = resumeSeconds(history, vid, duration)
    if (!session || session.id !== id || session.vid !== vid || session.custom !== custom) {
      session = { id, vid, custom, last: resume, duration }
      if (history?.lastVid !== vid)
        void record({ id, vid, action: 'select' })
    }
    unbind()
    if (player) {
      media = player
      if (!player.paused && !player.ended)
        markPlayed()
      else
        player.addEventListener('playing', markPlayed, { once: true })
    }
    return resume
  }

  function flush() {
    save()
  }
  onMounted(() => {
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', flush)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('pagehide', flush)
    document.removeEventListener('visibilitychange', flush)
    stop()
  })

  return { start, stop, markPlayed, save, unbind }
}

<script setup lang="ts">
import type { Video } from '@/shared/models'

import { Film, Star, Top } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { MessageType } from '@/message-type'
import { compareVideos } from '@/shared/library'
import { Platform } from '@/shared/models'
import { contentInjectionKey } from '@/symbol'
import ContextMenu from './context-menu.ce.vue'
import ScrollLabel from './scroll-label.ce.vue'

const emit = defineEmits<{ deleted: [id: number], updated: [video: Video] }>()
const activeMenu = defineModel<Platform>('active', { default: Platform.TENCENT })

const platformToName = {
  [Platform.TENCENT]: '腾讯',
  [Platform.BILIBILI]: 'bilibili',
  [Platform.IQIYI]: '爱奇艺',
}

const {
  videoMap,
  videoGroup,
  episodesMap,
  selectedVideoId,
  emojiMap,
  dialogEl,
} = inject(contentInjectionKey)!

const prefix = 'crx-video-list'
const loadingId = ref<number>()
const menu = shallowRef<{ id: number, x: number, y: number, anchor: HTMLElement }>()
let selectionSeq = 0
const renameId = ref<Video['id'] | null>()
const videoName = ref('')

const platformMenus = computed(() => {
  return (Object.keys(videoGroup.value)).map(key => ({
    value: Number.parseInt(key),
    label: (platformToName as Record<string, any>)[key],
  }))
})
const favoritesOnly = defineModel<boolean>('favoritesOnly', { default: false })
const dragging = ref<number>()
const dropTarget = ref<number>()
const currMenuVideos = computed(() => {
  const group = videoGroup.value[activeMenu.value] ?? []
  return group.filter(video => !favoritesOnly.value || video.favorite).sort(compareVideos)
})

function endDrag() {
  dragging.value = undefined
  dropTarget.value = undefined
}

function dragOver(event: DragEvent, video: Video) {
  const from = videoMap.value.get(dragging.value)
  if (from && video.id !== from.id && !!from.pinned === !!video.pinned) {
    event.preventDefault()
    dropTarget.value = video.id
  }
  else {
    dropTarget.value = undefined
  }
}

async function dropVideo(id: number) {
  if (dragging.value == null || dropTarget.value !== id)
    return
  const from = dragging.value
  endDrag()
  try {
    const result = await chrome.runtime.sendMessage({ type: MessageType.MOVE_VIDEO, from, to: id })
    if (result?.status !== 1)
      throw new Error('操作失败')
    for (const video of result.data)
      emit('updated', video)
  }
  catch {
    ElMessage.error({ message: '排序失败，请重试', appendTo: dialogEl.value })
  }
}

watch(renameId, (val) => {
  if (!val) {
    videoName.value = ''
  }
  else {
    videoName.value = videoMap.value.get(val)?.name ?? ''
  }
})

function cancelSelection() {
  selectionSeq++
  loadingId.value = undefined
}

function openMenu(event: MouseEvent, id: number) {
  // 避免之前左键触发的异步选集完成后，在操作菜单时切走列表。
  cancelSelection()
  menu.value = { id, x: event.clientX, y: event.clientY, anchor: event.currentTarget as HTMLElement }
}

watch(currMenuVideos, (videos) => {
  if (menu.value && !videos.some(video => video.id === menu.value?.id))
    menu.value = undefined
})
watch([activeMenu, favoritesOnly], cancelSelection, { flush: 'sync' })
onBeforeUnmount(cancelSelection)

function selectVideo(id: number) {
  const video = videoMap.value.get(id)
  if (!video)
    return

  const seq = ++selectionSeq
  loadingId.value = id
  chrome.runtime.sendMessage({ type: MessageType.GET_EPISODES, id }, (response) => {
    const failed = chrome.runtime.lastError || response?.status !== 1 || !Array.isArray(response.data)
    if (seq !== selectionSeq)
      return

    loadingId.value = undefined
    if (!videoMap.value.has(id))
      return
    if (failed || !response.data.length) {
      ElMessage.error({ message: '未能获取剧集，请重试', appendTo: dialogEl.value })
      return
    }

    episodesMap.value.set(id, response.data)
    selectedVideoId.value = id
  })

  if (video.platform === Platform.TENCENT) {
    chrome.runtime.sendMessage({ type: MessageType.GET_VIDEO_EMOJI, id }, (response) => {
      // 进入剧集列表会卸载本组件；表情只按视频 ID 写缓存，不切换当前选择。
      if (!chrome.runtime.lastError && response?.status === 1 && videoMap.value.has(id))
        emojiMap.value.set(id, response.data ?? [])
    })
  }
}

function handleDelete(id: number) {
  chrome.runtime.sendMessage({ type: MessageType.DELETE_VIDEO, id }, (response) => {
    if (chrome.runtime.lastError || response?.status !== 1 || response.data !== true) {
      if (dialogEl.value)
        ElMessage.error({ message: '删除失败，请重试', appendTo: dialogEl.value })
      return
    }

    emit('deleted', id)
  })
}

function updateItem(id: number, data: Partial<Pick<Video, 'name' | 'pinned' | 'favorite'>>) {
  chrome.runtime.sendMessage({ type: MessageType.UPDATE_VIDEO, id, data }, (response) => {
    if (chrome.runtime.lastError || response?.status !== 1 || !response.data) {
      ElMessage.error({ message: '更新失败，请重试', appendTo: dialogEl.value })
      return
    }
    emit('updated', response.data)
  })
}

function handleRename() {
  const id = renameId.value
  if (!id)
    return
  const name = videoName.value.trim()
  renameId.value = null
  if (!name) {
    ElMessage.error({ message: '视频名称不能为空', appendTo: dialogEl.value })
    return
  }
  if (name !== videoMap.value.get(id)?.name)
    updateItem(id, { name })
}
</script>

<template>
  <div :class="prefix">
    <div v-if="!platformMenus.length" class="crx-empty">
      <el-icon><Film /></el-icon>
      <strong>播放列表还是空的</strong>
      <span>点开浏览器工具栏里的扩展图标，搜索并添加剧集。</span>
    </div>
    <div v-else class="crx-video-list__filters">
      <el-segmented v-model="activeMenu" :options="platformMenus" />
      <button type="button" :aria-pressed="favoritesOnly" title="只看本平台收藏" @click="favoritesOnly = !favoritesOnly">
        <el-icon><Star /></el-icon>收藏
      </button>
    </div>
    <el-scrollbar v-if="platformMenus.length">
      <div :class="`${prefix}__wrapper`">
        <div v-if="!currMenuVideos.length" class="crx-video-list__hint">
          本平台暂无收藏，右键剧名即可收藏
        </div>
        <template v-for="video in currMenuVideos" :key="video.id">
          <div v-if="renameId === video.id" class="video-rename">
            <el-input
              v-model="videoName"
              autofocus
              @blur="handleRename"
              @keydown.enter.stop="!($event as KeyboardEvent).isComposing && handleRename()"
              @keydown.esc.stop.prevent="renameId = null"
            />
          </div>
          <div
            v-else
            class="crx-video-card"
            draggable="true"
            :class="{ 'is-target': dropTarget === video.id }"
            @dragstart="dragging = video.id"
            @dragover="dragOver($event, video)"
            @drop.prevent.stop="dropVideo(video.id!)"
            @dragend="endDrag"
            @contextmenu.prevent.stop="openMenu($event, video.id!)"
          >
            <el-button
              :type="selectedVideoId === video.id ? 'primary' : undefined"
              :loading="loadingId === video.id"
              :title="`${video.name} · 右键管理，拖动排序`"
              :class="{ marked: video.pinned || video.favorite }"
              tag="div"
              class="video-item"
              @click="selectVideo(video.id!)"
            >
              <ScrollLabel
                v-if="loadingId !== video.id"
                :content="video.name"
                style="text-align: center;"
              />
            </el-button>
            <span v-if="video.pinned || video.favorite" class="crx-video-card__marks">
              <el-icon v-if="video.pinned" title="已置顶"><Top /></el-icon>
              <el-icon v-if="video.favorite" title="已收藏"><Star /></el-icon>
            </span>
          </div>
        </template>
      </div>
    </el-scrollbar>
    <!-- 玻璃面板会改变 fixed 定位的参照系；把唯一的菜单移出面板和滚动区，仍留在当前 Shadow DOM。 -->
    <Teleport v-if="menu && dialogEl" :to="dialogEl">
      <ContextMenu
        :target="menu"
        :pinned="videoMap.get(menu.id)?.pinned"
        :favorite="videoMap.get(menu.id)?.favorite"
        @pin="updateItem($event, { pinned: !videoMap.get($event)?.pinned })"
        @favorite="updateItem($event, { favorite: !videoMap.get($event)?.favorite })"
        @close="menu = undefined"
        @delete="handleDelete"
        @update="renameId = $event"
      />
    </Teleport>
  </div>
</template>

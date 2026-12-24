<script setup lang="ts">
import type { Video } from '@/shared/models'

import { Film } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { MessageType } from '@/message-type'
import { Platform } from '@/shared/models'
import { contentInjectionKey } from '@/symbol'
import ContextMenu from './context-menu.ce.vue'
import ScrollLabel from './scroll-label.ce.vue'

const emit = defineEmits<{ deleted: [id: number], renamed: [video: Video] }>()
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
const currMenuVideos = computed(() => {
  return videoGroup.value[activeMenu.value] ?? []
})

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
watch(activeMenu, cancelSelection, { flush: 'sync' })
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

function handleRename() {
  if (!renameId.value) {
    return
  }

  if (!videoName.value) {
    ElMessage({
      type: 'error',
      message: '视频名称不能为空！',
      appendTo: dialogEl.value,
    })

    return
  }

  const video = videoMap.value.get(renameId.value)

  if (!video)
    return

  chrome.runtime.sendMessage({
    type: MessageType.UPDATE_VIDEO,
    id: renameId.value,
    data: { name: videoName.value },
  }, (response) => {
    if (chrome.runtime.lastError || response?.status !== 1 || !response.data) {
      return ElMessage({
        type: 'error',
        message: '重命名失败！',
        appendTo: dialogEl.value,
      })
    }

    emit('renamed', response.data)
    if (renameId.value === video.id)
      renameId.value = null
  })
}
</script>

<template>
  <div :class="prefix">
    <div v-if="!platformMenus.length" class="crx-empty">
      <el-icon><Film /></el-icon>
      <strong>播放列表还是空的</strong>
      <span>点开浏览器工具栏里的扩展图标，搜索并添加剧集。</span>
    </div>
    <el-segmented v-else v-model="activeMenu" :options="platformMenus" />
    <el-scrollbar v-if="platformMenus.length">
      <div :class="`${prefix}__wrapper`">
        <template v-for="video in currMenuVideos" :key="video.id">
          <div v-if="renameId === video.id">
            <el-input
              v-model="videoName"
              autofocus
              @change="handleRename"
            />
          </div>
          <div v-else @contextmenu.prevent.stop="openMenu($event, video.id!)">
            <el-button
              :type="selectedVideoId === video.id ? 'primary' : undefined"
              :loading="loadingId === video.id"
              :title="video.name"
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
          </div>
        </template>
      </div>
    </el-scrollbar>
    <!-- 玻璃面板会改变 fixed 定位的参照系；把唯一的菜单移出面板和滚动区，仍留在当前 Shadow DOM。 -->
    <Teleport v-if="menu && dialogEl" :to="dialogEl">
      <ContextMenu
        :target="menu"
        @close="menu = undefined"
        @delete="handleDelete"
        @update="renameId = $event"
      />
    </Teleport>
  </div>
</template>

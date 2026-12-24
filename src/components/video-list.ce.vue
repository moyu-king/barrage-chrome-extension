<script setup lang="ts">
import type { Video } from '@/shared/models'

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
    <el-segmented v-model="activeMenu" :options="platformMenus" />
    <el-scrollbar style="flex: 1;">
      <div :class="`${prefix}__wrapper`">
        <template v-for="video in currMenuVideos" :key="video.id">
          <div v-if="renameId === video.id">
            <el-input
              v-model="videoName"
              autofocus
              @change="handleRename"
            />
          </div>
          <ContextMenu
            v-else
            @delete="handleDelete(video.id!)"
            @update="renameId = video.id"
          >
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
          </ContextMenu>
        </template>
      </div>
    </el-scrollbar>
  </div>
</template>

<style lang="scss">
.crx-video-list {
  display: flex;
  flex-direction: column;
  row-gap: 10px;
  width: 100%;
  height: 100%;

  .el-segmented {
    --el-segmented-item-selected-color: var(--el-text-color-primary);
    --el-segmented-item-selected-bg-color: #ffd100;
    --el-border-radius-base: 16px;

    width: 100%;
    padding-right: 10px;
  }

  &__wrapper {
    display: grid;
    gap: 10px;
    grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));

    .el-button {
      display: block;
      padding: 5px;
      margin: 0;
      text-overflow: ellipsis;
      white-space: nowrap;
      overflow: hidden;

      & > span {
        display: inline;
      }
    }
  }

  .video-item {
    position: relative;
    user-select: none;
  }
}
</style>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { MessageType } from '@/message-type'
import { makeBackup, readBackup } from '@/shared/backup'

const input = ref<HTMLInputElement>()
const busy = ref(false)
const pending = shallowRef<ReturnType<typeof makeBackup>>()

async function exportBackup() {
  busy.value = true
  try {
    const [result, prefs] = await Promise.all([
      chrome.runtime.sendMessage({ type: MessageType.GET_VIDEOS }),
      chrome.storage.local.get(['barrageSettings', 'episodeOrderDesc']),
    ])
    if (result?.status !== 1)
      throw new Error('操作失败')
    const data = makeBackup(result.data, prefs.barrageSettings, prefs.episodeOrderDesc === true)
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.download = `barrage-${new Date().toISOString().slice(0, 10)}.json`
    link.href = url
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
  catch {
    ElMessage.error('导出失败，请检查播放列表后重试')
  }
  finally {
    busy.value = false
  }
}

async function pickFile() {
  const file = input.value?.files?.[0]
  if (!file || !input.value)
    return
  input.value.value = ''
  busy.value = true
  try {
    if (file.size > 16 * 1024 * 1024)
      throw new Error('备份文件过大')
    const data = JSON.parse(await file.text())
    readBackup(data)
    pending.value = data
  }
  catch {
    ElMessage.error('无法识别备份，请选择本插件导出的 JSON 文件（最多 16 MB）')
  }
  finally {
    busy.value = false
  }
}

async function restore() {
  busy.value = true
  try {
    const result = await chrome.runtime.sendMessage({ type: MessageType.IMPORT_LIBRARY, backup: pending.value })
    if (result?.status !== 1)
      throw new Error('操作失败')
    if (result.warning)
      ElMessage.warning(result.warning)
    else
      ElMessage.success(`已导入 ${result.added} 部，跳过重复 ${pending.value!.videos.length - result.added} 部`)
    pending.value = undefined
  }
  catch {
    ElMessage.error('导入失败，请检查备份后重试')
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="setting-block">
    <strong>本地备份</strong>
    <input ref="input" type="file" accept=".json,application/json" hidden @change="pickFile">
    <template v-if="pending">
      <p>共 {{ pending.videos.length }} 部剧。保留本地同剧和进度，恢复备份中的弹幕显示设置和集数排序。</p>
      <el-button size="small" :disabled="busy" @click="pending = undefined">
        取消
      </el-button>
      <el-button type="primary" size="small" :loading="busy" @click="restore">
        确认导入
      </el-button>
    </template>
    <template v-else>
      <p>包含播放列表、追剧进度、时间偏移与显示设置。</p>
      <el-button size="small" :disabled="busy" @click="exportBackup">
        导出备份
      </el-button>
      <el-button size="small" :disabled="busy" @click="input?.click()">
        导入备份
      </el-button>
    </template>
  </div>
</template>

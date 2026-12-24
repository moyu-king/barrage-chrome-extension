<script setup lang="ts">
import { ChatDotRound, Search, Setting, VideoPlay } from '@element-plus/icons-vue'
import { defineAsyncComponent } from 'vue'

const SearchPanel = defineAsyncComponent(() => import('./search-panel.vue'))

const prefix = 'crx-popup'
const activeTab = ref<'search' | 'settings'>('search')
const floatBubbleOpened = ref(true)
const isCustomPlay = ref(false)

chrome.storage.local.get(['floatBubbleOpened', 'isCustomPlay']).then((result) => {
  // 悬浮球显示
  if (result.floatBubbleOpened !== undefined) {
    floatBubbleOpened.value = result.floatBubbleOpened
  }
  else {
    floatBubbleOpened.value = true
  }

  // 播放模式
  if (result.isCustomPlay !== undefined) {
    isCustomPlay.value = result.isCustomPlay
  }

  watch(floatBubbleOpened, (val) => {
    chrome.storage.local.set({ floatBubbleOpened: val })
    sendMsgToAllContent({ floatBubbleOpened: val })
  })

  watch(isCustomPlay, (val) => {
    chrome.storage.local.set({ isCustomPlay: val })
    sendMsgToAllContent({ isCustomPlay: val })
  })
})

function sendMsgToAllContent(msg: Record<string, any>) {
  chrome.tabs.query({}, (tabs) => {
    tabs.forEach((tab) => {
      if (tab.id) {
        void chrome.tabs.sendMessage(tab.id, { type: 'popup', ...msg }).catch(() => {})
      }
    })
  })
}
</script>

<template>
  <div :class="prefix">
    <header :class="`${prefix}__header`">
      <div class="brand">
        <svg width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true">
          <path d="M8 12a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-8l-6 4v-4a3 3 0 0 1-3-3Z" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round" />
          <path d="M13 14h10m-10 5h6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
        </svg>
        Barrage
      </div>
      <nav aria-label="插件功能">
        <button type="button" :aria-pressed="activeTab === 'search'" @click="activeTab = 'search'">
          <el-icon><Search /></el-icon>搜索
        </button>
        <button type="button" :aria-pressed="activeTab === 'settings'" @click="activeTab = 'settings'">
          <el-icon><Setting /></el-icon>设置
        </button>
      </nav>
    </header>
    <div :class="`${prefix}__content`">
      <SearchPanel v-if="activeTab === 'search'" />
      <section v-else class="preferences">
        <h2>全局设置</h2>
        <div class="setting-item">
          <el-icon><ChatDotRound /></el-icon>
          <div>
            <strong>显示悬浮条</strong>
            <p>在网页边缘显示弹幕控制入口</p>
          </div>
          <el-switch v-model="floatBubbleOpened" aria-label="显示悬浮条" />
        </div>
        <div class="setting-item">
          <el-icon><VideoPlay /></el-icon>
          <div>
            <strong>自定义播放</strong>
            <p>{{ isCustomPlay ? '手动控制弹幕的播放进度' : '弹幕自动跟随网页视频进度' }}</p>
          </div>
          <el-switch v-model="isCustomPlay" aria-label="自定义播放" />
        </div>
        <p class="preferences__note">
          以上设置对所有标签页生效。只想切换当前页面的播放模式？点击悬浮条上的 A / C 即可。
        </p>
      </section>
    </div>
    <div :class="`${prefix}__footer`">
      <el-link
        href="https://github.com/moyu-king/barrage-chrome-extension/blob/master/README.md"
        target="_blank"
        underline="never"
      >
        使用指南
      </el-link>
      <div class="external-links">
        <el-link
          href="https://gitee.com/hzz-0809/barrage-chrome-extension"
          target="_blank"
          underline="never"
        >
          <img class="external-links__icon" alt="Gitee" src="@/assets/gitee.svg">
        </el-link>
        <el-link
          href="https://github.com/moyu-king/barrage-chrome-extension"
          target="_blank"
          underline="never"
        >
          <img class="external-links__icon" alt="GitHub" src="@/assets/github.svg">
        </el-link>
      </div>
    </div>
  </div>
</template>

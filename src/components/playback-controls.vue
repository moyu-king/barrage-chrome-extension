<script setup lang="ts">
import type { useCustomPlayback } from '@/hooks/useCustomPlayback'
import { RefreshLeft, RefreshRight, VideoPause, VideoPlay } from '@element-plus/icons-vue'

const props = defineProps<{ controls: ReturnType<typeof useCustomPlayback>['controls'] }>()
const prefix = 'crx-content'
const {
  formatTime,
  STEP_SECONDS,
  totalDuration,
  canControl,
  displayMinute,
  displaySecond,
  isPlaying,
  loopEnabled,
  fakeMedia,
  playLoading,
  handlePlayToggle,
  stepTime,
  handleReset,
  handleSliderChange,
  handleSliderInput,
  handleMinuteChange,
  handleSecondChange,
} = toRefs(props.controls)
</script>

<template>
  <div :class="`${prefix}-popup__control`">
    <div :class="`${prefix}-popup__transport`">
      <el-button
        :class="{ active: loopEnabled }"
        :disabled="!canControl"
        :title="`循环播放：${loopEnabled ? '已开启' : '已关闭'}`"
        size="small"
        @click="loopEnabled = !loopEnabled"
      >
        循环
      </el-button>
      <div :class="`${prefix}-popup__transport-main`">
        <el-button
          :disabled="!canControl"
          :title="`快退 ${STEP_SECONDS} 秒`"
          size="small"
          @click="stepTime(-STEP_SECONDS)"
        >
          <el-icon><RefreshLeft /></el-icon>
        </el-button>
        <el-button
          :class="{ playing: isPlaying }"
          :disabled="!canControl"
          :loading="playLoading"
          :title="isPlaying ? '暂停' : '播放'"
          type="primary"
          size="small"
          @click="handlePlayToggle"
        >
          <el-icon v-if="!playLoading">
            <VideoPause v-if="isPlaying" />
            <VideoPlay v-else />
          </el-icon>
        </el-button>
        <el-button
          :disabled="!canControl"
          :title="`快进 ${STEP_SECONDS} 秒`"
          size="small"
          @click="stepTime(STEP_SECONDS)"
        >
          <el-icon><RefreshRight /></el-icon>
        </el-button>
      </div>
      <el-button :disabled="!canControl" size="small" @click="handleReset">
        重置
      </el-button>
    </div>
    <!-- 拖动过程只发 update:modelValue（el-slider 不发 input），松手才发 change -->
    <el-slider
      :model-value="fakeMedia.currentTime"
      :disabled="!canControl"
      :max="totalDuration || 1"
      :min="0"
      :show-tooltip="false"
      :step="1"
      @change="handleSliderChange"
      @update:model-value="handleSliderInput"
    />
    <!-- 数字输入框在挂载时写入无障碍状态，加载完成或换集后同步可用性和时长上限。 -->
    <div :key="canControl ? totalDuration : 0" :class="`${prefix}-popup__timer`">
      <el-input-number
        :controls="false"
        :disabled="!canControl"
        :max="Math.floor(totalDuration / 60)"
        :min="0"
        aria-label="播放进度（分）"
        :model-value="displayMinute"
        size="small"
        @change="handleMinuteChange"
      />
      <span style="margin: 0 5px">:</span>
      <el-input-number
        :controls="false"
        :disabled="!canControl"
        :max="59"
        :min="0"
        aria-label="播放进度（秒）"
        :model-value="displaySecond"
        size="small"
        @change="handleSecondChange"
      />
      <span :class="`${prefix}-popup__duration`">/ {{ formatTime(totalDuration) }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { BarragePlaybackSettings } from '@/utils/barrage-settings'
import { MIN_BARRAGE_OPACITY } from '@/utils/barrage-settings'

const emit = defineEmits<{ save: [], rebuild: [], reset: [] }>()
const barrageSettings = defineModel<BarragePlaybackSettings>({ required: true })
const prefix = 'crx-content'
const modes = [
  { key: 'showScroll', label: '滚动' },
  { key: 'showTop', label: '顶部' },
  { key: 'showBottom', label: '底部' },
] as const

function toggle(key: typeof modes[number]['key']) {
  barrageSettings.value[key] = !barrageSettings.value[key]
  emit('rebuild')
}

const displayAreaOptions = [
  { label: '1/8', value: 12.5 },
  { label: '1/4', value: 25 },
  { label: '1/2', value: 50 },
  { label: '3/4', value: 75 },
  { label: '全屏', value: 100 },
]

const densityLevel = computed(() => {
  if (barrageSettings.value.density <= 30)
    return '稀疏'
  if (barrageSettings.value.density <= 50)
    return '较少'
  if (barrageSettings.value.density <= 70)
    return '标准'
  if (barrageSettings.value.density <= 90)
    return '较多'
  return '密集'
})
</script>

<template>
  <div :class="`${prefix}-settings__body`">
    <div :class="`${prefix}-settings__item`">
      <div :class="`${prefix}-settings__label`">
        <span>播放速度</span>
        <strong>{{ barrageSettings.speed.toFixed(1) }}x</strong>
      </div>
      <el-slider
        v-model="barrageSettings.speed"
        aria-label="播放速度"
        :min="0.5"
        :max="2"
        :step="0.1"
        :show-tooltip="false"
        @change="emit('rebuild')"
      />
    </div>
    <div :class="`${prefix}-settings__item`">
      <div :class="`${prefix}-settings__label`">
        <span>字体大小</span>
        <strong>{{ barrageSettings.fontSize }}px</strong>
      </div>
      <el-slider
        v-model="barrageSettings.fontSize"
        aria-label="字体大小"
        :min="12"
        :max="32"
        :step="2"
        :show-tooltip="false"
        show-stops
        @change="emit('rebuild')"
      />
    </div>
    <div :class="`${prefix}-settings__item`">
      <div :class="`${prefix}-settings__label`">
        <span>不透明度</span>
        <strong>{{ barrageSettings.opacity }}%</strong>
      </div>
      <el-slider
        v-model="barrageSettings.opacity"
        aria-label="不透明度"
        :min="MIN_BARRAGE_OPACITY"
        :max="100"
        :step="5"
        :show-tooltip="false"
        @change="emit('save')"
      />
    </div>
    <div :class="`${prefix}-settings__item`">
      <div :class="`${prefix}-settings__label`">
        <span>显示区域</span>
        <strong>{{ barrageSettings.displayArea }}%</strong>
      </div>
      <el-segmented
        v-model="barrageSettings.displayArea"
        :options="displayAreaOptions"
        @change="emit('rebuild')"
      />
    </div>
    <div :class="`${prefix}-settings__item`">
      <div :class="`${prefix}-settings__label`">
        <span>弹幕密度</span>
        <strong>{{ densityLevel }} · {{ barrageSettings.density }}%</strong>
      </div>
      <el-slider
        v-model="barrageSettings.density"
        aria-label="弹幕密度"
        :min="20"
        :max="100"
        :step="10"
        :show-tooltip="false"
        show-stops
        @change="emit('rebuild')"
      />
    </div>
    <div class="crx-display-options">
      <div class="crx-content-settings__label">
        显示类型
      </div>
      <div class="crx-mode-buttons">
        <button
          v-for="mode in modes" :key="mode.key" type="button"
          :aria-pressed="barrageSettings[mode.key]" @click="toggle(mode.key)"
        >
          {{ mode.label }}
        </button>
      </div>
      <div class="crx-display-row">
        <span>合并重复弹幕</span>
        <el-switch v-model="barrageSettings.mergeDuplicates" aria-label="合并重复弹幕" @change="emit('rebuild')" />
      </div>
      <div class="crx-display-row">
        <span>弹幕颜色</span>
        <el-segmented
          v-model="barrageSettings.originalColor"
          :options="[{ label: '纯白', value: false }, { label: '原色', value: true }]"
          @change="emit('rebuild')"
        />
      </div>
    </div>
  </div>
  <div class="crx-content-settings__footer">
    <span class="crx-content-settings__hint">
      {{ barrageSettings.density >= 100 ? '满密度仍防重叠，类型和合并设置有效。' : '弹幕较少时会自动放宽过滤。' }}
    </span>
    <el-button size="small" @click="emit('reset')">
      恢复默认
    </el-button>
  </div>
</template>

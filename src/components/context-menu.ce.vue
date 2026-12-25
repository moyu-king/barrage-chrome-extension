<script setup lang="ts">
import { Delete, EditPen, Star, Top } from '@element-plus/icons-vue'
import { getContextMenuPosition } from '@/utils/panel-layout'

const props = defineProps<{ pinned?: boolean, favorite?: boolean, target: { id: number, x: number, y: number, anchor: HTMLElement } }>()
const emit = defineEmits<{ close: [], pin: [id: number], favorite: [id: number], delete: [id: number], update: [id: number] }>()
const menu = ref<HTMLElement>()
const keyboardFocus = ref(false)
const listeners = new AbortController()
let anchorRect: DOMRect

function close() {
  emit('close')
}

function closeOutside(event: Event) {
  if (menu.value && !event.composedPath().includes(menu.value))
    close()
}

function onPanelScroll() {
  // 刚滚动完就右键时，先前的 scroll 事件可能延迟一帧到达。只在锚点确实移动后关闭。
  const rect = props.target.anchor.getBoundingClientRect()
  if (rect.left !== anchorRect.left || rect.top !== anchorRect.top)
    close()
}

function positionMenu() {
  const el = menu.value
  if (!el)
    return
  keyboardFocus.value = false
  anchorRect = props.target.anchor.getBoundingClientRect()
  const viewport = el.ownerDocument.documentElement
  const { left, top } = getContextMenuPosition(props.target, el.getBoundingClientRect(), viewport)
  el.style.left = `${left}px`
  el.style.top = `${top}px`
  el.style.visibility = 'visible'
  el.querySelector('button')?.focus({ preventScroll: true })
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
  }
  else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    keyboardFocus.value = true
    // document 看到的 target 是 shadow 宿主，必须从原始路径取当前菜单项。
    const buttons = Array.from(menu.value?.querySelectorAll('button') ?? [])
    const path = event.composedPath()
    const index = buttons.findIndex(button => path.includes(button))
    const delta = event.key === 'ArrowDown' ? 1 : -1
    if (index >= 0)
      buttons[(index + delta + buttons.length) % buttons.length].focus({ preventScroll: true })
  }
}

watch(() => props.target, positionMenu, { flush: 'post' })
onMounted(() => {
  const el = menu.value!
  const doc = el.ownerDocument
  const options = { capture: true, signal: listeners.signal }
  doc.addEventListener('pointerdown', closeOutside, options)
  doc.addEventListener('focusin', closeOutside, options)
  doc.addEventListener('keydown', handleKeydown, options)
  // scroll 不会穿透 Shadow DOM，分别处理面板内部和宿主页的滚动。
  el.getRootNode().addEventListener('scroll', onPanelScroll, options)
  doc.addEventListener('scroll', close, { signal: listeners.signal })
  doc.defaultView?.addEventListener('resize', close, options)
  doc.defaultView?.addEventListener('blur', close, { signal: listeners.signal })
  // iframe 内的事件由所在文档负责，全屏切换仍由顶层文档通知。
  document.addEventListener('fullscreenchange', close, options)
  positionMenu()
})
onBeforeUnmount(() => listeners.abort())
</script>

<template>
  <div
    ref="menu"
    class="crx-video-menu"
    :class="{ 'keyboard-focus': keyboardFocus }"
    role="menu"
    aria-label="视频操作"
    @pointermove="keyboardFocus = false"
    @contextmenu.prevent.stop
    @click.stop="close"
  >
    <button type="button" role="menuitem" data-action="rename" @click="emit('update', target.id)">
      <el-icon><EditPen /></el-icon>重命名
    </button>
    <button type="button" role="menuitem" data-action="pin" @click="emit('pin', target.id)">
      <el-icon><Top /></el-icon>{{ pinned ? '取消置顶' : '置顶' }}
    </button>
    <button type="button" role="menuitem" data-action="favorite" @click="emit('favorite', target.id)">
      <el-icon><Star /></el-icon>{{ favorite ? '取消收藏' : '收藏' }}
    </button>
    <button type="button" role="menuitem" data-action="delete" @click="emit('delete', target.id)">
      <el-icon><Delete /></el-icon>删除
    </button>
  </div>
</template>

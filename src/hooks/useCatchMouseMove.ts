import type { MaybeRefOrGetter } from 'vue'

import { toValue } from 'vue'

export function useCatchMoveMouse(delay = 3000) {
  let timeout: ReturnType<typeof setTimeout> | undefined

  const listenEl = ref<HTMLElement | Element | null>()
  const isMoving = ref(false)
  let throttleTimer: ReturnType<typeof setTimeout> | undefined

  function throttleHandler() {
    if (throttleTimer !== undefined)
      return

    throttleTimer = setTimeout(() => {
      throttleTimer = undefined
      catchMouse()
    }, 300)
  }

  function start(wrapper: MaybeRefOrGetter<HTMLElement | Element | undefined>) {
    if (listenEl.value) {
      close()
    }

    listenEl.value = toValue(wrapper)
    listenEl.value?.addEventListener('mousemove', throttleHandler)
  }

  function close() {
    listenEl.value?.removeEventListener('mousemove', throttleHandler)
    listenEl.value = null
    clearTimeout(timeout)
    clearTimeout(throttleTimer)
    throttleTimer = undefined
    isMoving.value = false
  }

  function catchMouse() {
    isMoving.value = true
    timeout && clearTimeout(timeout)

    timeout = setTimeout(() => {
      isMoving.value = false
    }, delay)
  }

  return {
    isMoving,
    start,
    close,
  }
}

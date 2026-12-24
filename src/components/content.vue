<script setup lang="ts">
const floatBubbleOpened = ref(false)

chrome.storage.local.get(['floatBubbleOpened']).then((result) => {
  const opened = result.floatBubbleOpened

  if (opened !== undefined) {
    floatBubbleOpened.value = opened
  }
  else {
    floatBubbleOpened.value = true
  }
})

function handleMessage(request: { type: string, floatBubbleOpened?: boolean }) {
  if (request.type === 'popup' && typeof request.floatBubbleOpened === 'boolean') {
    floatBubbleOpened.value = request.floatBubbleOpened
  }
}

chrome.runtime.onMessage.addListener(handleMessage)
onBeforeUnmount(() => chrome.runtime.onMessage.removeListener(handleMessage))
</script>

<template>
  <crx-content v-if="floatBubbleOpened" />
</template>

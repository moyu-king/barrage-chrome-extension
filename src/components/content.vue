<script setup lang="ts">
const floatBubbleOpened = ref(true)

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

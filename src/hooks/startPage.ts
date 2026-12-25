import type { SiteMode } from '@/shared/site'
import { MessageType } from '@/message-type'
import { siteKey } from '@/shared/site'

/** 无视频时只观察新增节点，不启动 Vue、读剧库或遍历整个网页的每一次变动。 */
export function startPage() {
  const key = siteKey(location.href)
  if (!key)
    return
  let mode: SiteMode = 'auto'
  let enabled = false
  let requested = false
  let unmount: (() => void) | undefined
  let loading: Promise<void> | undefined
  let generation = 0
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (loading || unmount)
          return
        if (node.nodeType === Node.ELEMENT_NODE)
          inspect(node as Element)
      }
    }
  })
  let frames = new WeakSet<Document>()
  const ready = chrome.storage.local.get(['floatBubbleOpened', key]).then((data) => {
    mode = data[key] ?? 'auto'
    enabled = data.floatBubbleOpened !== false
    reconcile()
  })

  function disconnect() {
    observer.disconnect()
    frames = new WeakSet()
    document.removeEventListener('load', onFrameLoad, true)
  }

  function inspectFrame(frame: HTMLIFrameElement) {
    const doc = frame.contentDocument
    if (!loading && !unmount && doc?.documentElement && !frames.has(doc))
      observe(doc)
  }

  function onFrameLoad(event: Event) {
    if (event.target instanceof HTMLIFrameElement)
      inspectFrame(event.target)
  }

  function inspect(node: Element | Document) {
    if (node.nodeName === 'VIDEO' || node.querySelector('video')) {
      void mount()
      return
    }
    if (node instanceof HTMLIFrameElement)
      inspectFrame(node)
    else if (node === document || node.ownerDocument === document)
      node.querySelectorAll('iframe').forEach(inspectFrame)
  }

  function observe(doc: Document) {
    frames.add(doc)
    observer.observe(doc.documentElement, { childList: true, subtree: true })
    inspect(doc)
  }

  function mount() {
    if (unmount || loading)
      return loading
    disconnect()
    const current = generation
    // Chrome 内容脚本的隔离环境需在 Vue 读取 HTMLElement 前完成自定义元素初始化。
    loading = import('@webcomponents/custom-elements').then(() => import('../mount-content')).then(({ mountContent }) => {
      if (current === generation && enabled && mode !== 'off' && !unmount)
        unmount = mountContent()
    }).finally(() => {
      if (current === generation)
        loading = undefined
    })
    return loading
  }

  function reset() {
    generation++
    loading = undefined
    requested = false
    unmount?.()
    unmount = undefined
  }

  function reconcile() {
    disconnect()
    if (!enabled || mode === 'off') {
      reset()
    }
    else if (mode === 'always' || requested) {
      void mount()
    }
    else if (!unmount && !loading) {
      document.addEventListener('load', onFrameLoad, true)
      observe(document)
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || (!changes[key] && !changes.floatBubbleOpened))
      return
    if (changes[key]) {
      mode = changes[key].newValue ?? 'auto'
      if (mode === 'auto' && !document.querySelector('video') && !Array.from(document.querySelectorAll('iframe')).some(frame => frame.contentDocument?.querySelector('video'))) {
        reset()
      }
    }
    if (changes.floatBubbleOpened)
      enabled = changes.floatBubbleOpened.newValue !== false
    reconcile()
  })

  // 先等待主体挂载，再由 popup 单独发同步 OPEN_ADD_PANEL，避免丢失首次消息。
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message.type !== MessageType.PREPARE_PANEL)
      return
    ready.then(async () => {
      if (!enabled || mode === 'off')
        return respond({ status: 0, message: '请先在设置中启用悬浮条和当前站点' })
      requested = true
      await mount()
      respond(unmount ? { status: 1 } : { status: 0, message: '当前站点未启用' })
    }).catch(() => respond({ status: 0, message: '请刷新页面后重试' }))
    return true
  })
}

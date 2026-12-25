import { createApp, defineCustomElement } from 'vue'
import ContentCe from './components/content.ce.vue'
import Content from './components/content.vue'

export function mountContent() {
  if (!customElements.get('crx-content'))
    customElements.define('crx-content', defineCustomElement(ContentCe))

  const root = document.createElement('div')
  root.id = 'crx-root'
  document.body.append(root)
  const app = createApp(Content)
  app.mount(root)
  return () => {
    app.unmount()
    root.remove()
  }
}

import type { DisplayBarrage } from './barrage-settings'
import type { Barrage } from '@/shared/models'
import { BarrageMode } from '@/shared/models'
import { getBarrageLineHeight } from './barrage-settings'

/** 只提取颜色值。腾讯样式可为 JSON，另外两个平台传 color:#rrggbb。 */
export function barrageColor(style: string): string {
  if (!style || typeof style !== 'string')
    return '#fff'
  let value = style.trim()
  if (value.startsWith('{')) {
    try {
      const data = JSON.parse(value)
      value = String(data.color ?? data.fontColor ?? data.font_color ?? '')
    }
    catch {
      return '#fff'
    }
  }
  const color = /^(?:color:\s*)?(?:#|0x)?([a-f0-9]{6}|[a-f0-9]{3});?$/i.exec(value)
  return color ? `#${color[1]}` : '#fff'
}

/** 平台弹幕一律作为文本，仅为已知的表情创建图片节点。 */
export function renderBarrageContent(container: HTMLElement, content: string, emojis: ReadonlyMap<string, string>) {
  if (!emojis.size) {
    container.textContent = content
    return
  }

  let cursor = 0
  for (const match of content.matchAll(/\[[^[\]\r\n]*\]/g)) {
    const src = emojis.get(match[0])
    if (!src)
      continue

    let url: URL
    try {
      url = new URL(src.startsWith('//') ? `https:${src}` : src)
    }
    catch {
      continue
    }
    if (url.protocol !== 'https:')
      continue

    const img = container.ownerDocument.createElement('img')
    img.src = url.href
    img.alt = match[0]
    img.referrerPolicy = 'no-referrer'
    img.style.cssText = 'width: 1.2em; height: 1.2em; vertical-align: middle; margin-left: 5px'
    container.append(content.slice(cursor, match.index), img)
    cursor = match.index + match[0].length
  }
  container.append(content.slice(cursor))
}

/** 只捕获本次布局的字号和行高。表情可能晚于弹幕到达，遇到标记时再读取。 */
export function createDanmakuComments(
  [scroll, special]: [readonly DisplayBarrage[], readonly Barrage[]],
  fontSize: number,
  getEmojis: () => ReadonlyMap<string, string>,
  originalColor = false,
) {
  const lineHeight = getBarrageLineHeight(fontSize)

  function createText(content: string, style: string) {
    const el = document.createElement('div')
    el.className = 'crx-barrage-text'
    el.style.color = originalColor ? barrageColor(style) : '#fff'
    el.style.fontSize = `${fontSize}px`
    el.style.lineHeight = `${lineHeight}px`
    if (content.includes('['))
      renderBarrageContent(el, content, getEmojis())
    else
      el.textContent = content
    return el
  }

  return {
    scroll: scroll.map(({ content, offset, lane, width, style }) => ({
      time: offset / 1000,
      render: () => {
        // 外层给引擎提供碰撞计算使用的宽度，纵向轨道由内部元素控制。
        const wrapper = document.createElement('div')
        wrapper.className = 'crx-barrage-lane'
        wrapper.style.width = `${width}px`
        const text = createText(content, style)
        text.style.top = `${lane * lineHeight}px`
        text.style.height = `${lineHeight}px`
        wrapper.appendChild(text)
        return wrapper
      },
    })),
    special: special.map(({ content, offset, mode, style }) => ({
      time: offset / 1000,
      mode: mode === BarrageMode.TOP ? 'top' : 'bottom',
      render: () => createText(content, style),
    })),
  }
}

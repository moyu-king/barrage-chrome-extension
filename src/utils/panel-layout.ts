/** 所有尺寸使用悬浮条所在文档的 CSS 像素；全屏 iframe 和顶层窗口可能不同。 */
export function getPanelLayout(top: number, bottom: number, width: number, height: number) {
  const margin = 8
  const gap = 12
  const maxHeight = 500
  const above = Math.floor(top - gap - margin)
  const below = Math.floor(height - bottom - gap - margin)
  const flip = below < maxHeight && above > below
  const room = flip ? above : below
  // 两侧都放不下列表和控制栏时，改为视口内浮层，关闭按钮始终可见。
  const sheet = room < 290
  return {
    flip: !sheet && flip,
    sheet,
    style: {
      '--crx-panel-w': `${Math.max(0, width - 24)}px`,
      '--crx-panel-h': `${Math.max(0, Math.min(maxHeight, sheet ? height - 2 * margin : room))}px`,
      '--crx-sheet-top': `${margin - top - 1}px`,
      '--crx-panel-gap': `${gap + 1}px`,
    },
  }
}

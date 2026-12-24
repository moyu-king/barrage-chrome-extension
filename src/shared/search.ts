import type { SearchResult } from './models'
import { Platform } from './models'

/** 校验搜索结果是否具备可添加的必要参数 */
export function isSearchResultValid(result: SearchResult): boolean {
  const { platform, params } = result
  if (platform === Platform.BILIBILI)
    return Boolean(params?.season_id)
  if (platform === Platform.TENCENT)
    return Boolean(params?.cid && params?.vid)
  if (platform === Platform.IQIYI)
    return Boolean(params?.tvid || params?.aid)
  return false
}

/**
 * 从 iQiyi 页面 URL 中提取 tvid（base36 解码 + XOR）
 */
export function extractTvidFromUrl(pageUrl: string): string {
  try {
    const match = pageUrl.match(/\/[vwp]_([a-z0-9]+)\.html/i)
    const pathId = match?.[1]
    if (!pathId)
      return ''

    const chars = '0123456789abcdefghijklmnopqrstuvwxyz'
    let result = 0n
    for (const char of pathId.toLowerCase()) {
      const idx = chars.indexOf(char)
      if (idx < 0)
        return ''
      result = result * 36n + BigInt(idx)
    }

    const key = 0x75706971676Cn
    let tvidBig = result ^ key
    if (tvidBig < 900000n) {
      tvidBig = (tvidBig + 900000n) * 100n
    }
    return tvidBig.toString()
  }
  catch {
    return ''
  }
}

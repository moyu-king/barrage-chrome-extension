export type SiteMode = 'auto' | 'always' | 'off'

export function resolveSiteMode(value?: unknown): SiteMode {
  return value === 'auto' || value === 'off' ? value : 'always'
}

export function siteKey(url: string) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'file:')
      return 'site:file'
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:')
      return `site:${parsed.hostname}`
  }
  catch {
    return ''
  }
  return ''
}

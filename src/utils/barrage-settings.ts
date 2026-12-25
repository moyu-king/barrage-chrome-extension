import type { Barrage } from '@/shared/models'

import { BarrageMode, Platform } from '@/shared/models'

export interface DisplayBarrage extends Barrage {
  lane: number
  width: number
}

export interface BarragePlaybackSettings {
  speed: number
  displayArea: number
  density: number
  fontSize: number
  /** 弹幕不透明度，百分比（10 ~ 100） */
  opacity: number
  showScroll: boolean
  showTop: boolean
  showBottom: boolean
  mergeDuplicates: boolean
  originalColor: boolean
}

export type BarrageLayoutSettings = Pick<BarragePlaybackSettings, 'speed' | 'displayArea' | 'density' | 'fontSize'>

export const DEFAULT_BARRAGE_SETTINGS: BarragePlaybackSettings = {
  speed: 1,
  displayArea: 25,
  density: 60,
  fontSize: 16,
  // 沿用引入该设置项之前的硬编码值，老用户观感不变
  opacity: 85,
  showScroll: true,
  showTop: true,
  showBottom: true,
  mergeDuplicates: true,
  originalColor: false,
}

/** 参考 Bilibili：不透明度最低 10%，不允许拖到全透明 */
export const MIN_BARRAGE_OPACITY = 10

export const BASE_BARRAGE_SPEED = 144

export function getBarrageLineHeight(fontSize: number) {
  return Math.max(24, Math.ceil(fontSize * 1.5))
}

interface DensityProfile {
  minWeight: number
  denseMinWeight: number
  minContentLength: number
  scrollPerSecond: number
  specialPerSecond: number
  scrollInterval: number
  specialInterval: number
  maxSameTimestamp: number
}

// 各平台的弹幕量级、权重口径并不相同。这里以原先 1/4 屏高度下的
// 过滤效果为“标准”密度，再分别控制每秒进入碰撞检测的候选数量。
const DENSITY_PROFILES: Record<Platform, DensityProfile> = {
  [Platform.BILIBILI]: {
    minWeight: 2,
    denseMinWeight: 1,
    minContentLength: 2,
    scrollPerSecond: 7,
    specialPerSecond: 2,
    scrollInterval: 150,
    specialInterval: 500,
    maxSameTimestamp: 1,
  },
  [Platform.TENCENT]: {
    minWeight: 50,
    denseMinWeight: 20,
    minContentLength: 2,
    scrollPerSecond: 4,
    specialPerSecond: 2,
    scrollInterval: 220,
    specialInterval: 500,
    maxSameTimestamp: 3,
  },
  [Platform.IQIYI]: {
    minWeight: 1,
    denseMinWeight: 0,
    minContentLength: 2,
    scrollPerSecond: 3,
    specialPerSecond: 2,
    scrollInterval: 260,
    specialInterval: 600,
    maxSameTimestamp: 3,
  },
}

interface LaneComment {
  time: number
  width: number
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

export function normalizeBarrageSettings(
  value?: (Partial<BarragePlaybackSettings> & { rows?: number }) | null,
): BarragePlaybackSettings {
  const legacyArea = value?.rows ? value.rows / 24 * 100 : DEFAULT_BARRAGE_SETTINGS.displayArea
  const requestedArea = Number(value?.displayArea) || legacyArea
  const displayArea = [12.5, 25, 50, 75, 100].reduce((closest, candidate) => {
    return Math.abs(candidate - requestedArea) < Math.abs(closest - requestedArea) ? candidate : closest
  }, DEFAULT_BARRAGE_SETTINGS.displayArea)

  return {
    speed: clamp(Number(value?.speed) || DEFAULT_BARRAGE_SETTINGS.speed, 0.5, 2),
    displayArea,
    density: Math.round(clamp(Number(value?.density) || DEFAULT_BARRAGE_SETTINGS.density, 20, 100)),
    fontSize: Math.round(clamp(Number(value?.fontSize) || DEFAULT_BARRAGE_SETTINGS.fontSize, 12, 32)),
    showScroll: value?.showScroll !== false,
    showTop: value?.showTop !== false,
    showBottom: value?.showBottom !== false,
    mergeDuplicates: value?.mergeDuplicates !== false,
    originalColor: value?.originalColor === true,
    opacity: Math.round(clamp(Number(value?.opacity) || DEFAULT_BARRAGE_SETTINGS.opacity, MIN_BARRAGE_OPACITY, 100)),
  }
}

function getMinimumWeight(profile: DensityProfile, density: number) {
  if (density >= 100)
    return Number.NEGATIVE_INFINITY

  if (density <= DEFAULT_BARRAGE_SETTINGS.density)
    return profile.minWeight

  const progress = (density - DEFAULT_BARRAGE_SETTINGS.density)
    / (100 - DEFAULT_BARRAGE_SETTINGS.density)
  return profile.minWeight - (profile.minWeight - profile.denseMinWeight) * progress
}

export function estimateBarrageWidth(content: string, fontSize: number) {
  const scale = fontSize / DEFAULT_BARRAGE_SETTINGS.fontSize
  let width = 20 * scale

  for (const char of content) {
    const code = char.codePointAt(0) ?? 0
    const isWide = code > 0x2E7F || char === '[' || char === ']'
    width += (isWide ? 17 : 9) * scale
  }

  // 留出余量，避免字体、表情图片和宿主页面缩放带来的估算误差。
  return Math.max(48, Math.ceil(width * 1.15))
}

function willCollide(previous: LaneComment, current: LaneComment, stageWidth: number, duration: number) {
  const elapsed = current.time - previous.time
  if (elapsed <= 0)
    return true

  const previousElapsed = (stageWidth + previous.width) * elapsed / duration
  if (previous.width > previousElapsed)
    return true

  const previousLeftTime = duration - elapsed
  const currentArrivalTime = duration * stageWidth / (stageWidth + current.width)
  return previousLeftTime > currentArrivalTime
}

function getDensityScale(density: number) {
  return (density / 100) ** 1.5
}

function getDensityLimit(base: number, density: number, areaScale = 1) {
  const defaultScale = getDensityScale(DEFAULT_BARRAGE_SETTINGS.density)
  return Math.max(1, Math.round(base * getDensityScale(density) / defaultScale * areaScale))
}

function getDensityInterval(base: number, density: number, areaScale = 1) {
  const defaultScale = getDensityScale(DEFAULT_BARRAGE_SETTINGS.density)
  return base * defaultScale / getDensityScale(density) / areaScale
}

function sampleEvenly(items: Barrage[], density: number) {
  if (density >= 100)
    return items

  const ratio = density / 100
  let accumulator = 0

  return items.filter(() => {
    accumulator += ratio
    if (accumulator < 1)
      return false

    accumulator -= 1
    return true
  })
}

function limitSpecialBarrages(items: readonly Barrage[], profile: DensityProfile, density: number) {
  if (density >= 100)
    return items

  const perSecondLimit = getDensityLimit(profile.specialPerSecond, density)
  const minInterval = getDensityInterval(profile.specialInterval, density)
  const secondCounts = new Map<string, number>()
  const lastOffset = new Map<'top' | 'bottom', number>()

  return items.filter((item) => {
    const mode = item.mode === BarrageMode.TOP ? 'top' : 'bottom'
    const key = `${mode}:${Math.floor(item.offset / 1000)}`
    const count = secondCounts.get(key) ?? 0
    const previousOffset = lastOffset.get(mode)

    if (count >= perSecondLimit || (previousOffset !== undefined && item.offset - previousOffset < minInterval))
      return false

    secondCounts.set(key, count + 1)
    lastOffset.set(mode, item.offset)
    return true
  })
}

function selectNonOverlappingScrollBarrages(
  items: readonly Barrage[],
  profile: DensityProfile,
  settings: BarrageLayoutSettings,
  stageWidth: number,
  stageHeight: number,
  widths: WeakMap<Barrage, number>,
) {
  const areaScale = settings.displayArea / DEFAULT_BARRAGE_SETTINGS.displayArea
  const lineHeight = getBarrageLineHeight(settings.fontSize)
  const laneCount = Math.max(1, Math.ceil((stageHeight - lineHeight) / lineHeight))
  const isUnlimited = settings.density >= 100
  const perSecondLimit = isUnlimited
    ? Number.POSITIVE_INFINITY
    : getDensityLimit(profile.scrollPerSecond, settings.density, areaScale)
  const minInterval = isUnlimited
    ? 0
    : getDensityInterval(profile.scrollInterval, settings.density, areaScale)
  const sameTimestampLimit = isUnlimited
    ? laneCount
    : Math.max(
        1,
        Math.round(
          profile.maxSameTimestamp
          * getDensityScale(settings.density)
          / getDensityScale(DEFAULT_BARRAGE_SETTINGS.density),
        ),
      )
  const secondCounts = new Map<number, number>()
  const timestampCounts = new Map<number, number>()
  const lanes: Array<LaneComment | null> = Array.from({ length: laneCount }, () => null)
  const duration = stageWidth / (BASE_BARRAGE_SPEED * settings.speed)
  const result: DisplayBarrage[] = []
  let nextLane = 0
  let lastAcceptedOffset = Number.NEGATIVE_INFINITY

  for (const item of items) {
    const second = Math.floor(item.offset / 1000)
    const secondCount = secondCounts.get(second) ?? 0
    const timestampCount = timestampCounts.get(item.offset) ?? 0

    if (secondCount >= perSecondLimit || timestampCount >= sameTimestampLimit)
      continue

    // 同一时间点允许按平台配置形成小批次，时间点之间则保持最小间隔。
    if (timestampCount === 0 && item.offset - lastAcceptedOffset < minInterval)
      continue

    let width = widths.get(item)
    if (width === undefined) {
      width = estimateBarrageWidth(item.content, settings.fontSize)
      widths.set(item, width)
    }
    const current = { time: item.offset / 1000, width }
    let laneIndex = -1
    for (let step = 0; step < laneCount; step++) {
      const candidateLane = (nextLane + step) % laneCount
      const previous = lanes[candidateLane]

      if (!previous || !willCollide(previous, current, stageWidth, duration)) {
        laneIndex = candidateLane
        break
      }
    }

    // 没有安全轨道时直接丢弃，避免同一轨道中的弹幕发生重叠。
    if (laneIndex < 0)
      continue

    lanes[laneIndex] = current
    nextLane = (laneIndex + 1) % laneCount
    secondCounts.set(second, secondCount + 1)
    timestampCounts.set(item.offset, timestampCount + 1)
    lastAcceptedOffset = item.offset
    result.push({ ...item, lane: laneIndex, width: current.width })
  }

  return result
}

export interface PreparedBarrages {
  scroll: readonly Barrage[]
  special: readonly Barrage[]
}

/** 每集只排序一次。分组后分别排序，与全量排序再分组的结果一致。 */
export function prepareBarrages(items: readonly Barrage[]): PreparedBarrages {
  const scroll: Barrage[] = []
  const special: Barrage[] = []
  for (const item of items) {
    if (typeof item?.content !== 'string' || !item.content || !Number.isFinite(item.offset))
      continue
    if (item.mode === BarrageMode.TOP || item.mode === BarrageMode.BOTTOM)
      special.push(item)
    else
      scroll.push(item)
  }
  const compare = (a: Barrage, b: Barrage) => a.offset - b.offset || b.weight - a.weight
  return { scroll: scroll.sort(compare), special: special.sort(compare) }
}

/** 输入已按时间排序。按第一条起算 10 秒，固定弹幕按位置分别合并，保留最高权重。 */
export function mergeBarrages(items: readonly Barrage[]) {
  const result: Barrage[] = []
  const groups = new Map<string, { index: number, count: number }>()
  for (const item of items) {
    const mode = item.mode === BarrageMode.TOP || item.mode === BarrageMode.BOTTOM ? item.mode : 0
    const key = `${mode}:${item.content.trim()}`
    const group = groups.get(key)
    if (!group || item.offset - result[group.index].offset > 10000) {
      groups.set(key, { index: result.length, count: 1 })
      result.push(item)
      continue
    }
    const first = result[group.index]
    group.count++
    result[group.index] = {
      ...first,
      content: `${item.content.trim()} × ${group.count}`,
      weight: Math.max(first.weight, item.weight),
    }
  }
  return result
}

/** 少量弹幕跳过权重和比例抽样，仍受用户选择的模式、固定限流和滚动轨道约束。 */
export function sampleBarrages(
  prepared: PreparedBarrages,
  platform: Platform,
  density: number,
  options: Partial<BarragePlaybackSettings> = {},
  durationSeconds = 0,
): PreparedBarrages {
  const profile = DENSITY_PROFILES[platform] ?? DENSITY_PROFILES[Platform.BILIBILI]
  const minimumWeight = getMinimumWeight(profile, density)
  const keep = (item: Barrage) => item.content.length >= profile.minContentLength && !(item.weight < minimumWeight)
  function sample(items: readonly Barrage[]) {
    const merged = options.mergeDuplicates === false ? items : mergeBarrages(items)
    if (density >= 100 || merged.length <= Math.max(10, durationSeconds / 10))
      return merged
    const eligible = merged.filter(keep)
    return eligible.length < 5 ? eligible : sampleEvenly(eligible, density)
  }
  const special = prepared.special.filter(item => item.mode === BarrageMode.TOP ? options.showTop !== false : options.showBottom !== false)
  return {
    scroll: options.showScroll === false ? [] : sample(prepared.scroll),
    special: limitSpecialBarrages(sample(special), profile, density),
  }
}

/** 同一字号的宽度只估算一次；WeakMap 不延长被 LRU 淘汰的记录的寿命。 */
export function filterBarragesForDisplay(
  source: PreparedBarrages | readonly Barrage[] | undefined,
  platform: Platform,
  layout: BarrageLayoutSettings & Partial<BarragePlaybackSettings>,
  stageWidth: number,
  stageHeight: number,
  widths = new WeakMap<Barrage, number>(),
): [DisplayBarrage[], readonly Barrage[]] {
  const settings = normalizeBarrageSettings(layout)
  // 保留一次性处理原始数据的入口。播放组件传预处理结果，调整布局时不重复排序和抽样。
  const sampled = source && 'scroll' in source
    ? source
    : sampleBarrages(prepareBarrages(source ?? []), platform, settings.density, settings)
  const profile = DENSITY_PROFILES[platform] ?? DENSITY_PROFILES[Platform.BILIBILI]
  return [
    selectNonOverlappingScrollBarrages(
      sampled.scroll,
      profile,
      settings,
      Math.max(320, stageWidth),
      Math.max(getBarrageLineHeight(settings.fontSize) + 1, stageHeight),
      widths,
    ),
    sampled.special,
  ]
}

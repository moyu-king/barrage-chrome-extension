import type { BarrageTiming, TimingEdit } from './models'

// 正数延后、负数提前。用整数毫秒存储，避免连续按 0.1 秒产生累计误差。
export const MAX_OFFSET_MS = 600_000

export function normalizeOffset(value: number) {
  if (!Number.isFinite(value))
    return 0
  return Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(value / 100) * 100)) || 0
}

export function getEpisodeOffset(timing: BarrageTiming | undefined, vid: string) {
  // 本集显式归零和没有单独配置是两回事。
  const local = timing?.byEpisode[vid]
  return normalizeOffset(typeof local === 'number' ? local : timing?.seriesMs ?? 0)
}

export function applyTimingEdit(current: BarrageTiming | undefined, edit: TimingEdit): BarrageTiming {
  const revision = (current?.revision ?? 0) + 1
  const offsetMs = normalizeOffset(edit.offsetMs)
  if (edit.scope === 'series')
    return { revision, seriesMs: offsetMs, byEpisode: {} }

  const seriesMs = current?.seriesMs ?? 0
  const byEpisode = { ...current?.byEpisode, [edit.vid]: offsetMs }
  if (offsetMs === seriesMs)
    delete byEpisode[edit.vid]
  return { revision, seriesMs, byEpisode }
}

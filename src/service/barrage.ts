import type { Barrage, BarrageResponse } from '@/shared/models'

import pako from 'pako'
import { barrage } from '@/protobuf/compiler/barrage'
import { BarrageMode, Platform } from '@/shared/models'
import { requestWithRetry } from './barrage-request'
import { instance } from './base'

export interface BarrageParams {
  vid: string
  duration: number // ms
  platform: Platform
}

const DEFAULT_FETCH_CONCURRENCY = 6

async function fetchInBatches<T, R>(
  items: T[],
  worker: (item: T) => Promise<R[] | null>,
  concurrency = DEFAULT_FETCH_CONCURRENCY,
) {
  const data: R[] = []
  let partial = false

  for (let index = 0; index < items.length; index += concurrency) {
    const batch = items.slice(index, index + concurrency)
    for (const segment of await Promise.all(batch.map(worker))) {
      if (segment === null)
        partial = true
      else
        data.push(...segment)
    }
  }

  if (partial && !data.length)
    throw new Error('弹幕获取失败，请重试')

  return { data, partial }
}

const platformToRequest = {
  [Platform.BILIBILI]: getBiliBiliBarrages,
  [Platform.TENCENT]: getTencentBarrage,
  [Platform.IQIYI]: getIqiyiBarrage,
}

export async function getAllBarrages(params: BarrageParams, signal = new AbortController().signal): Promise<BarrageResponse> {
  try {
    if (!params.vid || !Number.isFinite(params.duration) || params.duration <= 0)
      throw new Error('剧集参数不完整')

    const result = await platformToRequest[params.platform](params, signal)
    return { status: 1, message: 'success', ...result }
  }
  catch (e) {
    return { status: 0, message: signal.aborted ? '弹幕请求已取消' : (e as Error).message, data: [] }
  }
}

export function getBiliBiliBarrages(params: BarrageParams, signal: AbortSignal) {
  return new BiliBiliBarrageFetcher(signal).fetchAll(params.duration, params.vid)
}

export function getTencentBarrage(params: BarrageParams, signal: AbortSignal) {
  return new TencentBarrageFetcher(signal).fetchAll(params.duration, params.vid)
}

export function getIqiyiBarrage(params: BarrageParams, signal: AbortSignal) {
  return new IqiyiBarrageFetcher(signal).fetchAll(params.duration, params.vid)
}

export class TencentBarrageFetcher {
  constructor(private signal: AbortSignal) {}

  private timeOffset = 30000
  private baseUrl = 'https://dm.video.qq.com/barrage'

  async fetchAll(duration: number, vid: string) {
    const segmentNames = await this.getSegmentNames(duration, vid)
    return fetchInBatches(segmentNames, segmentName => this.fetchOne(segmentName, vid), 8)
  }

  private async getSegmentNames(duration: number, vid: string) {
    const fallback = Array.from(
      { length: Math.ceil(duration / this.timeOffset) },
      (_, index) => `t/v1/${index * this.timeOffset}/${(index + 1) * this.timeOffset}`,
    )
    const response = await requestWithRetry(this.signal, async () => {
      return await instance.get(`${this.baseUrl}/base/${vid}`, { signal: this.signal }) as {
        segment_index?: Record<string, { segment_name?: string, segment_start?: string }>
      }
    })

    if (!response?.segment_index)
      return fallback

    const segmentNames = Object.values(response.segment_index)
      .filter(item => Number(item.segment_start) < duration)
      .sort((previous, next) => Number(previous.segment_start) - Number(next.segment_start))
      .map(item => item.segment_name)
      .filter((name): name is string => Boolean(name))

    return segmentNames.length ? segmentNames : fallback
  }

  async fetchOne(segmentName: string, vid: string) {
    return requestWithRetry(this.signal, async () => {
      const url = `${this.baseUrl}/segment/${vid}/${segmentName}`
      const res = await instance.get(url, { signal: this.signal }) as { barrage_list?: any[] }
      if (!Array.isArray(res?.barrage_list))
        throw new Error('弹幕分段数据异常')

      return res.barrage_list.map(item => ({
        style: typeof item.content_style === 'string' ? item.content_style : JSON.stringify(item.content_style ?? {}),
        weight: Number(item.content_score),
        offset: Number(item.time_offset),
        content: item.content,
        mode: BarrageMode.SCROLL,
      }))
    })
  }
}

export class BiliBiliBarrageFetcher {
  constructor(private signal: AbortSignal) {}

  private baseUrl = 'https://api.bilibili.com/x/v2/dm/web/seg.so'

  async fetchAll(duration: number, vid: string) {
    const segments = Math.ceil(duration / (1000 * 60 * 6))

    const segmentIndexes = Array.from({ length: segments }, (_, index) => index + 1)
    return fetchInBatches(segmentIndexes, segmentIndex => this.fetchOne(vid, segmentIndex))
  }

  async fetchOne(vid: string, segmentIndex: number) {
    return requestWithRetry(this.signal, async () => {
      const params = { oid: vid, segment_index: segmentIndex, type: 1 }
      const buffer: ArrayBuffer = await instance.get(this.baseUrl, {
        params,
        signal: this.signal,
        responseType: 'arraybuffer',
      })

      const reply = barrage.BarrageReply.decode(new Uint8Array(buffer))

      return reply.elems.map(elem => ({
        content: elem.content ?? '',
        style: elem.color != null ? `color:#${elem.color.toString(16).padStart(6, '0')}` : '',
        offset: elem.progress ?? 0,
        weight: elem.weight ?? 1,
        mode: elem.mode ?? BarrageMode.SCROLL,
      }))
    })
  }
}

function parseIqiyiStyle(color = '') {
  return color ? `color:#${color}` : ''
}

function parseIqiyiMode(position?: string) {
  if (position === '6')
    return BarrageMode.TOP

  if (position === '4')
    return BarrageMode.BOTTOM

  return BarrageMode.SCROLL
}

function inflateDeflateBuffer(buffer: ArrayBuffer) {
  const inflated = pako.inflate(new Uint8Array(buffer))
  return new TextDecoder().decode(inflated)
}

function getXmlTagText(xml: string, tag: string) {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))
  return match?.[1] ?? ''
}

function parseIqiyiBulletInfos(xml: string): Barrage[] {
  const barrages: Barrage[] = []
  const matches = xml.matchAll(/<bulletInfo>([\s\S]*?)<\/bulletInfo>/g)

  for (const match of matches) {
    const itemXml = match[1] || ''
    const showTime = getXmlTagText(itemXml, 'showTime')
    const content = getXmlTagText(itemXml, 'content')
    const likeCount = getXmlTagText(itemXml, 'likeCount')
    const color = getXmlTagText(itemXml, 'color')
    const position = getXmlTagText(itemXml, 'position')

    barrages.push({
      offset: Number(showTime || 0) * 1000,
      content,
      weight: Number(likeCount || 1),
      style: parseIqiyiStyle(color),
      mode: parseIqiyiMode(position),
    })
  }

  return barrages
}

export class IqiyiBarrageFetcher {
  constructor(private signal: AbortSignal) {}

  private timeOffset = 5 * 60 * 1000

  async fetchAll(duration: number, tvid: string) {
    const segments = Math.max(1, Math.ceil(duration / this.timeOffset))
    const segmentIndexes = Array.from({ length: segments }, (_, index) => index + 1)
    return fetchInBatches(segmentIndexes, segment => this.fetchOne(tvid, segment), 4)
  }

  async fetchOne(tvid: string, segment: number) {
    const suffix = tvid.slice(-4)
    if (suffix.length < 4)
      return null

    return requestWithRetry(this.signal, async () => {
      const path = `${suffix.slice(0, 2)}/${suffix.slice(2)}/${tvid}`
      const baseUrl = `https://cmts.iqiyi.com/bullet/${path}_300_${segment}.z`
      const buffer: ArrayBuffer = await instance.get(baseUrl, { responseType: 'arraybuffer', signal: this.signal })
      const xml = inflateDeflateBuffer(buffer)
      return parseIqiyiBulletInfos(xml)
    })
  }
}

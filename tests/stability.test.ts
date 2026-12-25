import type { Barrage, BarrageResponse, Video } from '../src/shared/models'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { requestWithRetry } from '../src/service/barrage-request'
import { createBarrageTasks } from '../src/service/barrage-tasks'
import { makeBackup, newVideos, readBackup } from '../src/shared/backup'
import { applyTimingEdit, getEpisodeOffset, MAX_OFFSET_MS, normalizeOffset } from '../src/shared/barrage-timing'
import { applyHistoryEdit, compareVideos, moveVideos, resumeSeconds } from '../src/shared/library'
import { BarrageMode, Platform } from '../src/shared/models'
import { resolveSiteMode, siteKey } from '../src/shared/site'
import { BarrageCache } from '../src/utils/barrage-cache'
import { createBarrageClock, formatOffset, getOffsetShortcut } from '../src/utils/barrage-clock'
import { barrageColor } from '../src/utils/barrage-renderer'
import { DEFAULT_BARRAGE_SETTINGS, filterBarragesForDisplay, mergeBarrages, normalizeBarrageSettings, prepareBarrages, sampleBarrages } from '../src/utils/barrage-settings'
import { getContextMenuPosition, getPanelLayout } from '../src/utils/panel-layout'
import { getVideoIdentity, hasIdentityOverlap } from '../src/utils/video-identity'

function comment(offset: number, weight = 5, mode = BarrageMode.SCROLL): Barrage {
  return { offset, weight, mode, style: '', content: '测试弹幕' }
}

test('同号的集和剧不是同一个身份，数字和字符串形式的同一 ID 可以匹配', () => {
  const keys = (params: object) => getVideoIdentity(Platform.BILIBILI, params)
  assert(!hasIdentityOverlap(keys({ season_id: 123 }), keys({ ep_id: 123 })))
  assert(hasIdentityOverlap(keys({ season_id: 123 }), keys({ ep_id: 456, season_id: ' 123 ' })))
  assert(!hasIdentityOverlap(keys({ ep_id: 0 }), keys({ ep_id: '0' })))
  assert(!hasIdentityOverlap(getVideoIdentity(1, { vid: 'abc' }), getVideoIdentity(1, { cid: 'abc' })))
})

test('LRU 命中提升优先级；超大集不挤掉其他剧集；固定弹幕也计入预算', () => {
  const cache = new BarrageCache(2, 3)
  const one = prepareBarrages([comment(1)])
  const two = prepareBarrages([comment(1), comment(2, 5, BarrageMode.TOP)])
  cache.set(1, 'a', one)
  cache.set(2, 'a', one)
  assert.equal(cache.get(1, 'a'), one)
  cache.set(1, 'b', two)
  assert.equal(cache.get(2, 'a'), undefined)
  cache.set(3, 'x', prepareBarrages(Array.from({ length: 4 }, (_, i) => comment(i))))
  assert.equal(cache.get(3, 'x'), undefined)
  assert.equal(cache.get(1, 'b'), two)
  cache.set(2, 'a', two)
  assert.equal(cache.get(1, 'b'), undefined)
  assert.equal(cache.get(2, 'a'), two)
  cache.deleteVideo(2)
  assert.equal(cache.get(2, 'a'), undefined)
})

test('预处理不改变原数组；相同时间优先高权重；满密度仍防重叠，改变尺寸时复用宽度', () => {
  const items = [comment(900), comment(0, 3), comment(0, 9), comment(1, 5, BarrageMode.TOP)]
  const prepared = prepareBarrages(items)
  assert.equal(items[0].offset, 900)
  assert.equal(prepared.scroll[0].weight, 9)
  const sampled = sampleBarrages(prepared, 2, 100, { mergeDuplicates: false })
  const widths = new WeakMap<Barrage, number>()
  const layout = (width: number) => filterBarragesForDisplay(sampled, 2, { ...DEFAULT_BARRAGE_SETTINGS, density: 100 }, width, 25, widths)
  const [scroll, special] = layout(950)
  assert.equal(scroll.filter(item => item.offset === 0).length, 1)
  assert.equal(scroll[0].weight, 9)
  assert.equal(special[0], items[3])
  assert(widths.has(items[2]))
  assert.equal(widths.get(items[2]), layout(1920)[0][0].width)
})

test('右键菜单使用视口坐标，不重复叠加右停靠面板或列表的滚动偏移', () => {
  const viewport = { clientWidth: 1230, clientHeight: 655 }
  const menu = { width: 126, height: 82 }
  const pos = getContextMenuPosition({ x: 893, y: 183 }, menu, viewport)
  assert.deepEqual(pos, { left: 896, top: 186 })
  assert.deepEqual(getContextMenuPosition({ x: 1224, y: 648 }, menu, viewport), { left: 1095, top: 563 })
})

test('右键菜单在狭窄视口和四角均完整可见，宽高分别决定翻转方向', () => {
  const menu = { width: 126, height: 82 }
  for (const [clientWidth, clientHeight] of [[140, 98], [230, 250], [404, 615]]) {
    const viewport = { clientWidth, clientHeight }
    for (let x = 0; x <= clientWidth; x += 5) {
      for (let y = 0; y <= clientHeight; y += 5) {
        const { left, top } = getContextMenuPosition({ x, y }, menu, viewport)
        assert(left >= 6 && left + menu.width <= clientWidth - 6)
        assert(top >= 6 && top + menu.height <= clientHeight - 6)
      }
    }
  }
})

test('面板优先放下方，放不下时翻转或改为视口内浮层', () => {
  assert.equal(getPanelLayout(20, 58, 960, 720).flip, false)
  assert.equal(getPanelLayout(551, 589, 960, 620).flip, true)
  for (const height of [235, 300, 450, 600, 900]) {
    for (let top = 0; top <= height - 38; top += 7) {
      const { style, sheet, flip } = getPanelLayout(top, top + 38, 280, height)
      const h = Number.parseInt(style['--crx-panel-h'])
      const y = sheet ? top + 1 + Number.parseInt(style['--crx-sheet-top']) : flip ? top - 12 - h : top + 50
      assert(y >= 8 && y + h <= height - 8)
      assert.equal(style['--crx-panel-w'], '256px')
    }
  }
})

const params = { platform: Platform.TENCENT, vid: 'example', duration: 30_000 }
function testLoader(timeout?: number) {
  const stats = { calls: 0, aborted: 0, active: 0, peak: 0 }
  const tasks = createBarrageTasks(async (_, signal) => {
    const data = await requestWithRetry(signal, async () => {
      stats.calls++
      stats.peak = Math.max(stats.peak, ++stats.active)
      signal.addEventListener('abort', () => stats.aborted++, { once: true })
      try {
        await delay(20, undefined, { signal })
        return [comment(1)]
      }
      finally {
        stats.active--
      }
    })
    return { status: 1, message: 'ok', data: data ?? [] }
  }, timeout)
  function load(tabId: number, id: string, vid = params.vid) {
    return new Promise<BarrageResponse>(respond => tasks.subscribeBarrages({ ...params, vid }, id, { tabId, respond }))
  }
  return { ...tasks, load, stats }
}

test('跨页共享请求、切回复用、最后一页取消时中断传输', async () => {
  const { load, stats, cancelTabBarrages, cancelBarrages } = testLoader()
  const first = load(1, 'a')
  const second = load(2, 'b')
  cancelTabBarrages(1)
  assert.equal((await first).status, 0)
  assert.equal((await second).status, 1)
  assert.equal(stats.calls, 1)
  assert.equal(stats.aborted, 0)
  const pending = load(1, 'c')
  cancelBarrages('c', true)
  const resumed = load(1, 'd')
  assert.equal((await pending).status, 0)
  assert.equal((await resumed).status, 1)
  assert.equal(stats.calls, 2)
  const last = load(3, 'e')
  cancelBarrages('e')
  assert.equal((await last).status, 0)
  assert.equal(stats.aborted, 1)
})

test('多个标签页合计最多 12 个弹幕网络请求，排队中也可取消', async () => {
  const { load, stats, cancelTabBarrages } = testLoader()
  const loads = Array.from({ length: 18 }, (_, i) => load(i, `r${i}`, `v${i}`))
  cancelTabBarrages(17)
  const results = await Promise.all(loads)
  assert.equal(results.filter(r => r.status === 1).length, 17)
  assert.equal(stats.calls, 17)
  assert.equal(stats.peak, 12)
})

test('超时后所有订阅者都得到失败响应，重新请求不会复用旧任务', async () => {
  const { load, stats } = testLoader(3)
  const results = await Promise.all([load(1, 'a'), load(2, 'b')])
  assert(results.every(r => !r.status && r.message.includes('超时')))
  await load(1, 'c')
  assert.equal(stats.calls, 2)
  assert.equal(stats.aborted, 2)
})

test('永久错误不重试，取消能打断退避等待', async () => {
  let calls = 0
  const controller = new AbortController()
  assert.equal(await requestWithRetry(controller.signal, async () => {
    calls++
    throw Object.assign(new Error('not found'), { response: { status: 404 } })
  }), null)
  assert.equal(calls, 1)
  const pending = requestWithRetry(controller.signal, async () => {
    calls++
    throw new Error('offline')
  })
  await delay(10)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(calls, 2)
})

test('时间偏移只影响引擎时钟，不写入视频、不改变播放速率，两个舞台各自重排', () => {
  const source = Object.assign(new EventTarget(), { currentTime: 2, paused: true, playbackRate: 1.5 })
  const clock = createBarrageClock(source, 3500)
  assert.equal(clock.media.currentTime, -1.5)
  let nativeSeeks = 0
  let scroll = 0
  let fixed = 0
  source.addEventListener('seeking', () => {
    nativeSeeks++
  })
  const onScroll = () => {
    scroll++
  }
  const onFixed = () => {
    fixed++
  }
  clock.media.addEventListener('seeking', onScroll)
  clock.media.addEventListener('seeking', onFixed)
  clock.setOffset(-1200)
  clock.setOffset(-1200)
  assert.deepEqual([scroll, fixed, nativeSeeks], [1, 1, 0])
  assert.equal(clock.media.currentTime, 3.2)
  assert.equal(clock.media.playbackRate, 1.5)
  assert.equal(source.currentTime, 2)
  assert.equal(source.paused, true)
  source.currentTime = 60
  source.paused = false
  source.dispatchEvent(new Event('seeking'))
  assert.equal(clock.media.currentTime, 61.2)
  assert.equal(clock.media.paused, false)
  assert.deepEqual([scroll, fixed, nativeSeeks], [2, 2, 1])
  clock.media.removeEventListener('seeking', onScroll)
  clock.media.removeEventListener('seeking', onFixed)
  clock.setOffset(0)
  source.dispatchEvent(new Event('seeking'))
  assert.deepEqual([scroll, fixed, nativeSeeks], [2, 2, 2])
})

test('本集设置、全剧继承、显式归零和再次应用全剧不会相互混淆', () => {
  const edit = { id: 1, vid: 'a', offsetMs: 3500, scope: 'episode' } as const
  const local = applyTimingEdit(undefined, edit)
  assert.equal(getEpisodeOffset(local, 'a'), 3500)
  assert.equal(getEpisodeOffset(local, 'b'), 0)
  const series = applyTimingEdit(local, { ...edit, scope: 'series' })
  assert.equal(getEpisodeOffset(series, 'b'), 3500)
  assert.equal(getEpisodeOffset(series, 'new-episode'), 3500)
  const zero = applyTimingEdit(series, { ...edit, offsetMs: 0 })
  assert.equal(getEpisodeOffset(zero, 'a'), 0)
  assert.equal(getEpisodeOffset(zero, 'b'), 3500)
  assert.equal(getEpisodeOffset(series, 'a'), 3500)
  const restored = applyTimingEdit(zero, edit)
  assert.deepEqual(restored.byEpisode, {})
  const all = applyTimingEdit(zero, { ...edit, scope: 'series', offsetMs: -1100 })
  assert.deepEqual(all.byEpisode, {})
  assert.equal(getEpisodeOffset(all, 'a'), -1100)
  assert.equal(all.revision, 4)
})

test('连续微调保持 0.1 秒精度，限制范围，忽略非有限值', () => {
  let current = 0
  for (let i = 0; i < 33; i++)
    current = normalizeOffset(current + 100)
  assert.equal(formatOffset(current), '+3.3')
  assert.equal(formatOffset(-100), '-0.1')
  assert.equal(formatOffset(0), '0.0')
  assert.equal(normalizeOffset(2 * MAX_OFFSET_MS), MAX_OFFSET_MS)
  assert.equal(normalizeOffset(-2 * MAX_OFFSET_MS), -MAX_OFFSET_MS)
  assert.equal(normalizeOffset(Number.NaN), 0)
})

test('偏移快捷键不拦截网页输入、输入法或浏览器导航', () => {
  const key = (code: string, props = {}) => getOffsetShortcut({
    code,
    altKey: true,
    composedPath: () => [],
    ...props,
  } as unknown as KeyboardEvent)
  assert.equal(key('Comma'), -100)
  assert.equal(key('Period'), 100)
  assert.equal(key('Comma', { shiftKey: true }), -1000)
  assert.equal(key('ArrowLeft'), 0)
  assert.equal(key('Period', { altKey: false }), 0)
  assert.equal(key('Period', { ctrlKey: true }), 0)
  assert.equal(key('Period', { isComposing: true }), 0)
  assert.equal(key('Period', { composedPath: () => [{ isContentEditable: true }] }), 0)
  assert.equal(key('Period', { composedPath: () => [{ matches: () => true }] }), 0)
})

test('重复弹幕以第一条起算十秒，分开顶部和底部，保留首条时间与最高权重', () => {
  const rows = [comment(100, 1), comment(101, 2, BarrageMode.TOP), comment(102, 3, BarrageMode.BOTTOM), comment(9010, 4), comment(10100, 9), comment(10101, 6)]
  const copy = structuredClone(rows)
  const merged = mergeBarrages(rows)
  assert.deepEqual(merged, [{ ...comment(100, 9), content: '测试弹幕 × 3' }, rows[1], rows[2], rows[5]])
  assert.deepEqual(rows, copy)
  assert.deepEqual(sampleBarrages(prepareBarrages(rows), 2, 100, { mergeDuplicates: false }).scroll, [rows[0], ...rows.slice(3)])
})

test('满密度仍可独立隐藏三种弹幕，原始列表与预处理入口一致', () => {
  const rows = [comment(0), comment(0, 1, BarrageMode.TOP), comment(0, 1, BarrageMode.BOTTOM)]
  const settings = { ...DEFAULT_BARRAGE_SETTINGS, density: 100, showScroll: false, showTop: false }
  const sampled = sampleBarrages(prepareBarrages(rows), 3, 100, settings)
  assert.deepEqual(sampled, { scroll: [], special: [rows[2]] })
  assert.deepEqual(filterBarragesForDisplay(rows, 3, settings, 900, 100), [[], [rows[2]]])
  assert.deepEqual(sampleBarrages(prepareBarrages(rows), 1, 100, { showBottom: false }).special, [rows[1]])
  assert.deepEqual(normalizeBarrageSettings({ rows: 6 }), DEFAULT_BARRAGE_SETTINGS)
})

test('稀疏剧集保留低权重和短弹幕，密集剧集沿用各平台阈值', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ ...comment(i * 10000, 2), content: String(i) }))
  const prepared = prepareBarrages(rows)
  assert.deepEqual(sampleBarrages(prepared, Platform.TENCENT, 20, {}, 300).scroll, rows)
  assert.equal(sampleBarrages(prepared, Platform.TENCENT, 60, {}, 60).scroll.length, 0)
  assert(sampleBarrages(prepared, Platform.BILIBILI, 60, {}, 60).scroll.length > 0)
  assert.equal(sampleBarrages(prepareBarrages([comment(0, 0)]), Platform.IQIYI, 20).scroll.length, 1)
})

test('原色只接受十六进制颜色，其余使用白色', () => {
  assert.equal(barrageColor('color:#00ff01'), '#00ff01')
  assert.equal(barrageColor('{"fontColor":"0xCC3322"}'), '#CC3322')
  assert.equal(barrageColor('color: #fff; background:blue'), '#fff')
  assert.equal(barrageColor('color:#123456; display:none'), '#fff')
  assert.equal(barrageColor('{bad'), '#fff')
})

test('选集、已播放和分集进度分开记录，上一集的迟到保存不覆盖当前集', () => {
  const first = applyHistoryEdit(undefined, { id: 1, vid: 'a', action: 'select' })
  assert.deepEqual(first, { lastVid: 'a', played: [], positions: {} })
  const played = applyHistoryEdit(first, { id: 1, vid: 'a', action: 'played' })
  const next = applyHistoryEdit(played, { id: 1, vid: 'b', action: 'select' })
  const saved = applyHistoryEdit(next, { id: 1, vid: 'a', action: 'progress', seconds: 42.8 })
  assert.deepEqual(saved, { lastVid: 'b', played: ['a'], positions: { a: 42 } })
  assert.deepEqual(applyHistoryEdit(saved, { id: 1, vid: 'a', action: 'played' }), saved)
  assert.deepEqual(next.positions, {})
  assert.equal(resumeSeconds(saved, 'a', 43), 42)
  assert.equal(resumeSeconds(saved, 'a', 42), 0)
  assert.equal(resumeSeconds(saved, 'b', 43), 0)
  assert.deepEqual(applyHistoryEdit(saved, { id: 1, vid: 'a', action: 'progress', seconds: 0 }).positions, {})
  assert.throws(() => applyHistoryEdit(saved, { id: 1, vid: 'a', action: 'progress', seconds: Number.NaN }))
})

function series(id: number): Video {
  return { id, name: `剧集${id}`, platform: Platform.BILIBILI, params: { season_id: id } }
}

test('置顶优先，拖动只修改同平台同分组的顺序', () => {
  const videos = [series(1), series(2), { ...series(3), pinned: true }, { ...series(4), platform: Platform.IQIYI }]
  assert.deepEqual(moveVideos(videos, 1, 3), [])
  assert.deepEqual(moveVideos(videos, 1, 4), [])
  const changes = moveVideos(videos, 1, 2)
  assert.deepEqual(changes.map(v => v.id), [2, 1])
  assert.deepEqual([...changes, ...videos.slice(2)].sort(compareVideos).map(v => v.id), [3, 2, 1, 4])
  assert.equal(videos[0].order, undefined)
})

test('备份往返保留顺序、标记、进度、偏移和设置，去除本地 ID 并跳过重复', () => {
  const favorite = { ...series(2), favorite: true, pinned: true, timing: { revision: 1, seriesMs: 200, byEpisode: { a: 0 } }, history: { lastVid: 'a', played: ['a'], positions: { a: 42 } } }
  const backup = makeBackup([series(1), favorite], { showTop: false, originalColor: true }, true)
  const data = readBackup(JSON.parse(JSON.stringify(backup)))
  assert.deepEqual(data.videos.map(v => v.name), [favorite.name, series(1).name])
  assert.equal(data.videos[0].id, undefined)
  assert.deepEqual(data.videos[0].history, favorite.history)
  assert.deepEqual(data.videos[0].timing, favorite.timing)
  assert(data.videos[0].favorite && data.videos[0].pinned && data.descending && data.settings.originalColor && !data.settings.showTop)
  assert.deepEqual(newVideos([series(1)], [...data.videos, ...data.videos]), [data.videos[0]])
  assert.deepEqual(makeBackup(data.videos, data.settings, data.descending), backup)
})

test('导入拒绝未知版本、缺失平台参数、异常进度和不完整配置', () => {
  const data = makeBackup([series(1)], undefined, false)
  assert.throws(() => readBackup({ ...data, version: 2 }))
  assert.throws(() => readBackup({ ...data, settings: {} }))
  assert.throws(() => readBackup({ ...data, videos: [{ ...series(1), params: {} }] }))
  assert.throws(() => readBackup({ ...data, videos: [{ ...series(1), history: { lastVid: 'a', played: [], positions: { a: -1 } } }] }))
  assert.throws(() => readBackup({ ...data, videos: [{ ...series(1), params: { season_id: '__proto__' } }] }))
})

test('未设置或清除站点偏好后始终显示悬浮条，保留已有选择', () => {
  assert.equal(resolveSiteMode(), 'always')
  for (const mode of ['auto', 'always', 'off'])
    assert.equal(resolveSiteMode(mode), mode)
})

test('站点开关按主机名区分，所有本地文件共用设置，忽略浏览器内部页', () => {
  assert.equal(siteKey('https://TV.example.com:443/abc?q=example'), 'site:tv.example.com')
  assert.equal(siteKey('file:///D:/example.mp4'), 'site:file')
  assert.equal(siteKey('chrome://extensions'), '')
  assert.equal(siteKey(''), '')
})

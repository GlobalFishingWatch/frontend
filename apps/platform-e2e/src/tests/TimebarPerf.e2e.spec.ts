// TEMPORARY perf harness for the deck layer perf changes. Not for commit.
// Run against a server already on :3003, e.g.
// PERF_OUT_DIR=/tmp/perf/head pnpm nx e2e platform-e2e -- --grep "@perf" --project chromium
import test, { type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'

import { waitForMapIdle } from '../helpers/map'
import { disableWelcomePopups } from '../helpers/modals'
import { appPath } from '../paths'

const RUNS = Number(process.env.PERF_RUNS || 3)
const STEPS = 20
const PLAYBACK_MS = 10_000
// 3 months at a global zoom: the longest DAY-interval range, so every step aggregates ~90 frames
// per cell (AIS + VMS sublayers, Compare mode). Far from today so playback never hits the end
const URL = appPath(
  '/map/fishing-activity/default-public?start=2025-03-01T00%3A00%3A00.000Z&end=2025-06-01T00%3A00%3A00.000Z&latitude=5&longitude=0&zoom=2.5'
)
// A 30-day window starting a year ago over SE Asia, played until it reaches today: chunks near
// today are clamped to tomorrow, which is what the date-range tile cache key fixes (d05c56ad0f)
const isoDay = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10)
const YEAR_URL = appPath(
  `/map/fishing-activity/default-public?start=${isoDay(365)}T00%3A00%3A00.000Z&end=${isoDay(335)}T00%3A00%3A00.000Z&latitude=5&longitude=112&zoom=3.5`
)
const YEAR_PLAYBACK_MAX_MS = 4 * 60_000
// basemap labels + bathymetry contours over Europe, activity hidden: the per-tile LabelLayer
// font atlas (a604f9f411)
const LABELS_URL = appPath(
  '/map/fishing-activity/default-public?dvIn%5B0%5D%5Bid%5D=basemap-labels&dvIn%5B0%5D%5Bcfg%5D%5Bvis%5D=true&dvIn%5B1%5D%5Bid%5D=bathymetry-contour&dvIn%5B1%5D%5Bcfg%5D%5Bvis%5D=true&dvIn%5B2%5D%5Bid%5D=ais&dvIn%5B2%5D%5Bcfg%5D%5Bvis%5D=false&dvIn%5B3%5D%5Bid%5D=vms&dvIn%5B3%5D%5Bcfg%5D%5Bvis%5D=false&latitude=48&longitude=5&zoom=4'
)

test.use({
  viewport: { width: 1920, height: 1080 },
  // hardware WebGL: headless defaults to SwiftShader, whose CPU rendering swamps the main thread
  launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] },
})
test.setTimeout(20 * 60_000)
// print progress so a hang shows where it is
const log = (message: string) => console.log(`[perf] ${new Date().toISOString()} ${message}`)
const save = (name: string, results: unknown) => {
  const dir = process.env.PERF_OUT_DIR
  if (dir) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(`${dir}/${name}.json`, JSON.stringify(results, null, 2))
  }
  console.log(name, JSON.stringify(results, null, 2))
}

type Sample = { taskMs: number; scriptMs: number; longTaskMs: number; maxLongTaskMs: number }
type Memory = { gpuMB: number; heapMB: number }

/** luma's own GPU memory stat (every texture and buffer deck allocates) and the JS heap */
async function setupMemory(page: Page) {
  // another checkout's Vite dev server grabbed :3003 mid-run once: refuse to measure it
  page.on('request', (request) => {
    if (/\/@(fs|vite)\//.test(request.url())) {
      throw new Error(`not the production build: ${request.url().slice(0, 120)}`)
    }
  })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  return {
    cdp,
    memory: async (): Promise<Memory> => {
      await cdp.send('HeapProfiler.collectGarbage')
      const { metrics } = await cdp.send('Performance.getMetrics')
      const heap = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0
      const gpu = await page.evaluate(
        () =>
          (globalThis as any).luma?.stats.get('GPU Time and Memory').get('GPU Memory').count ?? NaN
      )
      return { gpuMB: Math.round(gpu / 1e6), heapMB: Math.round(heap / 1e6) }
    },
  }
}

/** Counts 4wings heatmap tile requests, total and distinct URLs */
function trackTiles(page: Page) {
  let urls: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/4wings/tile/heatmap/')) urls.push(request.url())
  })
  return {
    reset: () => (urls = []),
    read: () => ({ tileRequests: urls.length, distinctTiles: new Set(urls).size }),
  }
}

async function settle(page: Page, ms = 3_000) {
  await waitForMapIdle(page, { timeout: 120_000 })
  await page.waitForTimeout(ms)
}

test('timebar step and playback cost @perf', async ({ page }) => {
  await disableWelcomePopups(page)
  await page.addInitScript(() => {
    const perf = { longTasks: [] as number[], frames: 0 }
    ;(window as any).__perf = perf
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) perf.longTasks.push(entry.duration)
    }).observe({ type: 'longtask', buffered: false })
    const tick = () => {
      perf.frames++
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const { cdp, memory } = await setupMemory(page)
  const tiles = trackTiles(page)
  const metrics = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics')
    const get = (name: string) => metrics.find((m) => m.name === name)?.value ?? 0
    return { task: get('TaskDuration') * 1000, script: get('ScriptDuration') * 1000 }
  }
  const resetPage = () =>
    page.evaluate(() => {
      const perf = (window as any).__perf
      perf.longTasks = []
      perf.frames = 0
    })
  const readPage = () =>
    page.evaluate(() => {
      const { longTasks, frames } = (window as any).__perf
      return {
        frames,
        longTaskMs: longTasks.reduce((a: number, b: number) => a + b, 0),
        maxLongTaskMs: Math.max(0, ...longTasks),
      }
    })
  const measure = async (action: () => Promise<void>) => {
    await resetPage()
    const before = await metrics()
    await action()
    const after = await metrics()
    const pageStats = await readPage()
    return {
      taskMs: after.task - before.task,
      scriptMs: after.script - before.script,
      ...pageStats,
    }
  }

  const results: {
    renderer?: string
    idle: Sample[]
    steps: (Sample & { tileRequests: number })[]
    playback: (Sample & { fps: number; tileRequests: number })[]
    hover: Sample[]
    memoryLoaded: Memory[]
    memoryEnd: Memory[]
  } = { idle: [], steps: [], playback: [], hover: [], memoryLoaded: [], memoryEnd: [] }

  for (let run = 0; run < RUNS; run++) {
    await page.goto(URL, { waitUntil: 'load', timeout: 120_000 })
    await settle(page, 5_000)
    // Warm the tile cache with hidden tiles: zoom in and back out over the map
    await page.mouse.move(960, 500)
    for (const delta of [-600, 600]) {
      await page.mouse.wheel(0, delta)
      await page.waitForTimeout(1_000)
      await settle(page)
    }

    log(`run ${run} loaded`)
    results.memoryLoaded.push(await memory())
    results.renderer ??= await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')
      const info = gl?.getExtension('WEBGL_debug_renderer_info')
      return info ? gl!.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown'
    })
    // nothing changes: what the map costs at rest
    results.idle.push(await measure(() => page.waitForTimeout(5_000)))
    const forward = page.getByTitle('Move forward')
    const profile = process.env.PERF_PROFILE && run === 0
    if (profile) {
      await cdp.send('Profiler.enable')
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
      await cdp.send('Profiler.start')
    }
    tiles.reset()
    const steps = await measure(async () => {
      for (let i = 0; i < STEPS; i++) {
        await forward.click()
        await page.waitForTimeout(500)
      }
    })
    results.steps.push({ ...steps, tileRequests: tiles.read().tileRequests })
    if (profile) {
      const { profile: cpu } = await cdp.send('Profiler.stop')
      writeFileSync(process.env.PERF_PROFILE!, JSON.stringify(cpu))
    }
    await settle(page)

    log(`run ${run} steps done`)
    tiles.reset()
    const playback = await measure(async () => {
      await page.getByTitle('Play animation').click()
      await page.waitForTimeout(PLAYBACK_MS)
      await page.getByTitle('Pause animation').click()
    })
    results.playback.push({
      ...playback,
      fps: playback.frames / (PLAYBACK_MS / 1000),
      tileRequests: tiles.read().tileRequests,
    })
    await settle(page)
    // sweep the pointer over the heatmap: each hovered cell becomes a highlighted feature
    results.hover.push(
      await measure(async () => {
        for (let i = 0; i < 40; i++) {
          await page.mouse.move(300 + i * 25, 420 + (i % 5) * 20)
          await page.waitForTimeout(100)
        }
      })
    )
    results.memoryEnd.push(await memory())
  }

  save('timebar', results)
})

test('year playback tile requests @perf', async ({ page }) => {
  await disableWelcomePopups(page)
  const { memory } = await setupMemory(page)
  const tiles = trackTiles(page)
  const results: ({ playbackMs: number } & ReturnType<typeof tiles.read> & Memory)[] = []
  for (let run = 0; run < RUNS; run++) {
    await page.goto(YEAR_URL, { waitUntil: 'load', timeout: 120_000 })
    await settle(page, 5_000)
    log(`run ${run} loaded`)
    tiles.reset()
    const started = Date.now()
    await page.getByTitle('Play animation').click()
    // playback stops by itself once the window reaches today; cap it so a slow speed still ends
    const play = page.getByTitle('Play animation')
    await play
      .waitFor({ timeout: YEAR_PLAYBACK_MAX_MS })
      .catch(() => page.getByTitle('Pause animation').click())
    const playbackMs = Date.now() - started
    await settle(page)
    results.push({ playbackMs, ...tiles.read(), ...(await memory()) })
  }
  save('year-playback', results)
})

test('label layers GPU memory @perf', async ({ page }) => {
  await disableWelcomePopups(page)
  const { memory } = await setupMemory(page)
  const results: { loaded: Memory; afterNavigation: Memory }[] = []
  for (let run = 0; run < RUNS; run++) {
    await page.goto(LABELS_URL, { waitUntil: 'load', timeout: 120_000 })
    await settle(page, 5_000)
    const loaded = await memory()
    log(`run ${run} loaded`)
    // zoom in twice, pan, zoom back out: every new tile builds its own LabelLayer
    await page.mouse.move(960, 540)
    for (const delta of [-500, -500]) {
      await page.mouse.wheel(0, delta)
      await settle(page, 1_000)
    }
    for (const [dx, dy] of [
      [400, 0],
      [0, 300],
      [-800, 0],
    ]) {
      await page.mouse.move(960, 540)
      await page.mouse.down()
      await page.mouse.move(960 + dx, 540 + dy, { steps: 10 })
      await page.mouse.up()
      await settle(page, 1_000)
    }
    for (const delta of [500, 500]) {
      await page.mouse.wheel(0, delta)
      await settle(page, 1_000)
    }
    results.push({ loaded, afterNavigation: await memory() })
  }
  save('labels', results)
})

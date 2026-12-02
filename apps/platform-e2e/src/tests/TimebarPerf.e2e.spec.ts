// TEMPORARY perf harness for the fourwings running-totals change. Not for commit.
import test from '@playwright/test'
import { writeFileSync } from 'node:fs'

import { waitForMapIdle } from '../helpers/map'
import { disableWelcomePopups } from '../helpers/modals'
import { appPath } from '../paths'

const RUNS = Number(process.env.PERF_RUNS || 3)
const STEPS = 20
const PLAYBACK_MS = 10_000
// 3 months at a global zoom: the longest DAY-interval range, so every step aggregates ~90 frames
// per cell (AIS + VMS sublayers, Compare mode). Far from today so playback never hits the end
const URL =
  appPath(
    '/map/fishing-activity/default-public?start=2025-03-01T00%3A00%3A00.000Z&end=2025-06-01T00%3A00%3A00.000Z&latitude=5&longitude=0&zoom=2.5'
  ) + (process.env.PERF_GPU ? '&gpuColors=true' : '')

test.use({
  viewport: { width: 1920, height: 1080 },
  // hardware WebGL: headless defaults to SwiftShader, whose CPU rendering swamps the main thread
  launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] },
})
test.setTimeout(15 * 60_000)
// print progress so a hang shows where it is
const log = (message: string) => console.log(`[perf] ${new Date().toISOString()} ${message}`)

type Sample = { taskMs: number; scriptMs: number; longTaskMs: number; maxLongTaskMs: number }

test('timebar step and playback cost', async ({ page }) => {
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
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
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
    steps: Sample[]
    playback: (Sample & { fps: number })[]
    hover: Sample[]
  } = { idle: [], steps: [], playback: [], hover: [] }

  for (let run = 0; run < RUNS; run++) {
    await page.goto(URL, { waitUntil: 'load', timeout: 120_000 })
    await waitForMapIdle(page, { timeout: 120_000 })
    await page.waitForTimeout(5_000)
    // Warm the tile cache with hidden tiles: zoom in and back out over the map
    await page.mouse.move(960, 500)
    for (const delta of [-600, 600]) {
      await page.mouse.wheel(0, delta)
      await page.waitForTimeout(1_000)
      await waitForMapIdle(page, { timeout: 60_000 })
      await page.waitForTimeout(3_000)
    }

    log(`run ${run} loaded`)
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
    results.steps.push(
      await measure(async () => {
        for (let i = 0; i < STEPS; i++) {
          await forward.click()
          await page.waitForTimeout(500)
        }
      })
    )
    if (profile) {
      const { profile: cpu } = await cdp.send('Profiler.stop')
      writeFileSync(process.env.PERF_PROFILE!, JSON.stringify(cpu))
    }
    await waitForMapIdle(page, { timeout: 60_000 })
    await page.waitForTimeout(3_000)

    log(`run ${run} steps done`)
    const playback = await measure(async () => {
      await page.getByTitle('Play animation').click()
      await page.waitForTimeout(PLAYBACK_MS)
      await page.getByTitle('Pause animation').click()
    })
    results.playback.push({ ...playback, fps: playback.frames / (PLAYBACK_MS / 1000) })
    await waitForMapIdle(page, { timeout: 60_000 })
    await page.waitForTimeout(3_000)
    // sweep the pointer over the heatmap: each hovered cell becomes a highlighted feature
    results.hover.push(
      await measure(async () => {
        for (let i = 0; i < 40; i++) {
          await page.mouse.move(300 + i * 25, 420 + (i % 5) * 20)
          await page.waitForTimeout(100)
        }
      })
    )
  }

  const out = process.env.PERF_OUT
  if (out) writeFileSync(out, JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
})

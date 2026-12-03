// TEMPORARY perf harness: long realistic user flow, branch vs develop. Not for commit.
import test, { expect } from '@playwright/test'
import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

import {
  ACTIVITY_SECTION_TESTID,
  ACTIVITY_VISUALIZATIONS_CHANGE_TESTID,
} from '@platform/config/selectors/map'

import { MAP_VIEWPORT } from '../helpers/map'
import { disableWelcomePopups } from '../helpers/modals'
import { appPath } from '../paths'

import URLS from './perf-flow-urls.json' with { type: 'json' }

test.use({
  viewport: { width: 1920, height: 1080 },
  // hardware WebGL: headless defaults to SwiftShader, whose CPU rendering swamps the main thread
  launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] },
  // a missing selector must fail its step, not block until the test timeout
  actionTimeout: 30_000,
})
test.setTimeout(40 * 60_000)

const LABEL = process.env.PERF_LABEL || 'unknown'
// the branch's GPU heatmap path is opt-in via the `gpuColors` workspace param; in-app navigations
// replace the whole query, so every URL must carry it
const withGpu = (href: string) => (process.env.PERF_GPU_COLORS ? `${href}&gpuColors=true` : href)
const log = (m: string) => console.log(`[perf ${LABEL}] ${new Date().toISOString()} ${m}`)

test('fourwings long user flow', async ({ page, browser }) => {
  await disableWelcomePopups(page)
  await page.addInitScript(() => {
    const perf = { longTasks: [] as number[], frameGaps: [] as number[], last: 0 }
    ;(window as any).__perf = perf
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) perf.longTasks.push(e.duration)
    }).observe({ type: 'longtask', buffered: false })
    const tick = (t: number) => {
      if (perf.last) perf.frameGaps.push(t - perf.last)
      perf.last = t
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  // emulate a slower CPU (e.g. PERF_CPU_THROTTLE=4 for a mid-range laptop)
  if (process.env.PERF_CPU_THROTTLE) {
    await cdp.send('Emulation.setCPUThrottlingRate', {
      rate: Number(process.env.PERF_CPU_THROTTLE),
    })
  }
  const browserCdp = await browser.newBrowserCDPSession()

  // in-flight request tracking: a step is settled when the map spinner is gone and the network
  // has been quiet for QUIET_MS
  // telemetry is not app work: under CPU throttling Sentry envelopes hang and block settle()
  await page.route(/sentry\.io/, (route) => route.abort())
  const pending = new Map<object, string>()
  let lastNet = Date.now()
  page.on('request', (r) => {
    pending.set(r, r.url())
    lastNet = Date.now()
  })
  const done = (r: object) => {
    pending.delete(r)
    lastNet = Date.now()
  }
  page.on('requestfinished', done)
  page.on('requestfailed', done)
  const inflightCount = () => pending.size
  const QUIET_MS = 1500
  const settle = async (timeout = 120_000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < timeout) {
      const spinner = await page
        .getByTestId('map-loading-spinner')
        .isVisible()
        .catch(() => false)
      if (!spinner && inflightCount() === 0 && Date.now() - lastNet > QUIET_MS) {
        log(`  settled in ${Date.now() - t0}ms`)
        return Date.now() - t0
      }
      await page.waitForTimeout(200)
    }
    const spinner = await page
      .getByTestId('map-loading-spinner')
      .isVisible()
      .catch(() => false)
    log(`  SETTLE TIMEOUT spinner=${spinner} pending=${inflightCount()}`)
    for (const url of [...pending.values()].slice(0, 10)) log(`    pending: ${url.slice(0, 200)}`)
    return Date.now() - t0
  }

  const cdpMetrics = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics')
    const get = (n: string) => metrics.find((m) => m.name === n)?.value ?? 0
    return {
      task: get('TaskDuration') * 1000,
      script: get('ScriptDuration') * 1000,
      layout: get('LayoutDuration') * 1000 + get('RecalcStyleDuration') * 1000,
      heap: get('JSHeapUsedSize'),
    }
  }
  const procs = async () => {
    const { processInfo } = (await browserCdp.send('SystemInfo.getProcessInfo')) as {
      processInfo: { type: string; id: number; cpuTime: number }[]
    }
    const cpu: Record<string, number> = {}
    const pids: Record<string, number[]> = {}
    for (const p of processInfo) {
      cpu[p.type] = (cpu[p.type] || 0) + p.cpuTime * 1000
      ;(pids[p.type] ||= []).push(p.id)
    }
    return { cpu, pids }
  }
  const rssMb = (pidList: number[] = []) => {
    if (!pidList.length) return 0
    const out = execSync(`ps -o rss= -p ${pidList.join(',')}`, { encoding: 'utf8' })
    return (
      out
        .split('\n')
        .map(Number)
        .filter(Boolean)
        .reduce((a, b) => a + b, 0) / 1024
    )
  }
  const gpuStats = () =>
    page.evaluate(() => {
      const stats = (globalThis as any).luma?.stats?.get('GPU Time and Memory')
      const c = (n: string) => stats?.get(n)?.count ?? 0
      return { gpuMem: c('GPU Memory'), bufMem: c('Buffer Memory'), texMem: c('Texture Memory') }
    })
  const resetPage = () =>
    page.evaluate(() => {
      const p = (window as any).__perf
      p.longTasks = []
      p.frameGaps = []
      p.last = 0
    })
  const readPage = () =>
    page.evaluate(() => {
      const { longTasks, frameGaps } = (window as any).__perf as {
        longTasks: number[]
        frameGaps: number[]
      }
      const sorted = [...frameGaps].sort((a, b) => a - b)
      return {
        frames: frameGaps.length,
        longTaskCount: longTasks.length,
        longTaskMs: longTasks.reduce((a, b) => a + b, 0),
        maxLongTaskMs: Math.max(0, ...longTasks),
        p95FrameMs: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        jankFrames: frameGaps.filter((g) => g > 50).length,
      }
    })

  const results: any[] = []
  let renderer = 'unknown'
  const step = async (name: string, action: () => Promise<void>) => {
    log(`step ${name}`)
    await resetPage().catch(() => {})
    const m0 = await cdpMetrics()
    const p0 = await procs()
    const t0 = Date.now()
    let error: string | undefined
    await action().catch((e: Error) => {
      error = e.message.split('\n')[0]
      log(`  STEP ERROR ${error}`)
    })
    const actionMs = Date.now() - t0
    // tile requests start a frame or more after the action: always wait QUIET_MS past it
    lastNet = Date.now()
    const settleMs = await settle()
    const wallMs = Date.now() - t0
    const m1 = await cdpMetrics()
    const p1 = await procs()
    const pageStats = await readPage()
    const gpu = await gpuStats()
    // retained memory: after a forced GC, outside the CPU window
    await cdp.send('HeapProfiler.collectGarbage')
    const heapAfterGc = (await cdpMetrics()).heap
    results.push({
      name,
      error,
      actionMs,
      wallMs,
      settleMs,
      taskMs: m1.task - m0.task,
      scriptMs: m1.script - m0.script,
      layoutMs: m1.layout - m0.layout,
      rendererCpuMs: (p1.cpu.renderer || 0) - (p0.cpu.renderer || 0),
      gpuCpuMs: (p1.cpu.GPU || 0) - (p0.cpu.GPU || 0),
      browserCpuMs: (p1.cpu.browser || 0) - (p0.cpu.browser || 0),
      ...pageStats,
      fps: pageStats.frames / (wallMs / 1000),
      heapMb: m1.heap / 2 ** 20,
      heapAfterGcMb: heapAfterGc / 2 ** 20,
      gpuMemMb: gpu.gpuMem / 2 ** 20,
      bufMemMb: gpu.bufMem / 2 ** 20,
      texMemMb: gpu.texMem / 2 ** 20,
      rendererRssMb: rssMb(p1.pids.renderer),
      gpuRssMb: rssMb(p1.pids.GPU),
    })
  }

  // --- interaction helpers -------------------------------------------------------------------
  // in-app navigation, no reload. The router adds its own `/platform` basepath to `href`.
  const navigate = (href: string) =>
    page.evaluate(async (h) => {
      await (window as any).__TSR_ROUTER__.navigate({ href: h })
    }, withGpu(href))
  const center = { x: 960, y: 560 }
  const drag = async (dx: number, dy: number) => {
    await page.mouse.move(center.x, center.y)
    await page.mouse.down()
    await page.mouse.move(center.x + dx, center.y + dy, { steps: 25 })
    await page.mouse.up()
    await page.waitForTimeout(400)
  }
  const wheel = async (delta: number, times = 1, at = center) => {
    await page.mouse.move(at.x, at.y)
    for (let i = 0; i < times; i++) {
      await page.mouse.wheel(0, delta)
      await page.waitForTimeout(350)
    }
  }
  // VisualisationChoice collapses inactive options to width 0 until its section is hovered
  const resolution = async (id: 'heatmap-low-res' | 'heatmap' | 'heatmap-high-res') => {
    const section = page.getByTestId(ACTIVITY_SECTION_TESTID)
    await section
      .locator(`[data-testid^="${ACTIVITY_VISUALIZATIONS_CHANGE_TESTID}-"][class*="optionActive"]`)
      .first()
      .hover()
    const target = section.getByTestId(`${ACTIVITY_VISUALIZATIONS_CHANGE_TESTID}-${id}`)
    await target.click()
    await expect(target).toHaveClass(/optionActive/, { timeout: 5_000 })
  }
  const ensureMapCanvas = () => page.locator(MAP_VIEWPORT).waitFor({ timeout: 60_000 })

  // --- the flow ------------------------------------------------------------------------------
  await step('01 load workspace (AIS+VMS, 3 months)', async () => {
    await page.goto(appPath(withGpu(URLS.start)), { waitUntil: 'load', timeout: 120_000 })
    await ensureMapCanvas()
  })
  renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    return info ? gl!.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown'
  })
  await step('02 idle 5s', () => page.waitForTimeout(5_000))
  await step('03 pan around Atlantic', async () => {
    for (const [dx, dy] of [
      [400, 0],
      [0, 250],
      [-600, -100],
      [300, -200],
    ])
      await drag(dx, dy)
  })
  await step('04 zoom into Iberia', () => wheel(-300, 4, { x: 1010, y: 430 }))
  await step('05 high-res heatmap', () => resolution('heatmap-high-res'))
  await step('06 pan in high-res', async () => {
    for (const [dx, dy] of [
      [300, 100],
      [-300, 150],
      [-200, -200],
    ])
      await drag(dx, dy)
  })
  await step('07 default-res heatmap', () => resolution('heatmap'))
  await step('08 add presence layer', () => navigate(URLS.addPresence))
  await step('09 filter AIS by flag ESP', () => navigate(URLS.filterFlag))
  await step('10 filter flags ESP/PRT/FRA + trawlers', () => navigate(URLS.filterFlagGear))
  await step('11 browser back (flag filter)', () => page.goBack())
  await step('12 browser forward (flag+gear)', () => page.goForward())
  await step('13 timebar 10 steps forward', async () => {
    const forward = page.getByTitle('Move forward')
    for (let i = 0; i < 10; i++) {
      await forward.click()
      await page.waitForTimeout(400)
    }
  })
  await step('14 timebar playback 8s', async () => {
    await page.getByTitle('Play animation').click()
    await page.waitForTimeout(8_000)
    await page.getByTitle('Pause animation').click()
  })
  await step('15 zoom out + pan', async () => {
    await wheel(400, 3)
    await drag(-500, 200)
    await drag(250, -300)
  })
  await step('16 add SAR + VIIRS, hide presence', () => navigate(URLS.addDetections))
  await step('17 low-res heatmap', () => resolution('heatmap-low-res'))
  await step('18 zoom in/out x3 (low-res)', async () => {
    for (let i = 0; i < 3; i++) {
      await wheel(-300, 3)
      await wheel(300, 3)
    }
  })
  await step('19 default-res heatmap', () => resolution('heatmap'))
  await step('20 report: Canary Islands EEZ', () => navigate(URLS.reportCanary))
  await step('21 report: Peru EEZ + gear filter', () => navigate(URLS.reportPeru))
  await step('22 browser back (Canary report)', () => page.goBack())
  await step('23 report: Canary+Peru EEZs, 1 year', () => navigate(URLS.reportMulti))
  await step('24 report: global', () => navigate(URLS.reportGlobal))
  await step('25 back to map, SE Asia, 1 year', () => navigate(URLS.backToMap1Y))
  await step('26 pan + zoom SE Asia', async () => {
    await wheel(-300, 3, { x: 900, y: 600 })
    await drag(400, 100)
    await drag(-300, -250)
    await wheel(300, 2)
  })
  await step('27 high-res heatmap (1 year)', () => resolution('heatmap-high-res'))
  await step('28 timebar playback 8s (1 year)', async () => {
    await page.getByTitle('Play animation').click()
    await page.waitForTimeout(8_000)
    await page.getByTitle('Pause animation').click()
  })
  await step('29 default-res heatmap', () => resolution('heatmap'))
  await step('30 back to starting workspace', () => navigate(URLS.finalDefault))
  await step('31 idle 10s', () => page.waitForTimeout(10_000))

  // Environment layers over the Canary current upwelling, stacked one at a time (appended so the
  // steps above keep their names and indexes and stay comparable with earlier runs)
  await step('32 env: add bathymetry', () => navigate(URLS.envBathymetry))
  await step('33 env: add bathymetry contours', () => navigate(URLS.envContours))
  await step('34 env: zoom in/out over contours', async () => {
    await wheel(-300, 3)
    await drag(300, 150)
    await wheel(300, 3)
  })
  await step('35 env: add chlorophyll-a', () => navigate(URLS.envChlorophyll))
  await step('36 env: timebar 10 steps forward (chlorophyll)', async () => {
    const forward = page.getByTitle('Move forward')
    for (let i = 0; i < 10; i++) {
      await forward.click()
      await page.waitForTimeout(400)
    }
  })
  await step('37 env: timebar playback 8s (chlorophyll)', async () => {
    await page.getByTitle('Play animation').click()
    await page.waitForTimeout(8_000)
    await page.getByTitle('Pause animation').click()
  })
  // currents last: the app disables playback while currents or winds are visible
  await step('38 env: add currents', () => navigate(URLS.envCurrents))
  await step('39 env: timebar 10 steps forward (all env)', async () => {
    const forward = page.getByTitle('Move forward')
    for (let i = 0; i < 10; i++) {
      await forward.click()
      await page.waitForTimeout(400)
    }
  })
  await step('40 env: pan + zoom (all env)', async () => {
    await drag(-400, 200)
    await wheel(-300, 2)
    await drag(300, -250)
    await wheel(300, 2)
  })
  await step('41 env: hide env layers', () => navigate(URLS.envOff))
  await step('42 idle 10s', () => page.waitForTimeout(10_000))

  const out = { label: LABEL, renderer, steps: results }
  if (process.env.PERF_OUT) writeFileSync(process.env.PERF_OUT, JSON.stringify(out, null, 2))
  console.table(
    results.map((r) => ({
      name: r.name,
      wall: Math.round(r.wallMs),
      task: Math.round(r.taskMs),
      gpuCpu: Math.round(r.gpuCpuMs),
      heapGc: Math.round(r.heapAfterGcMb),
      gpuMem: Math.round(r.gpuMemMb),
    }))
  )
})

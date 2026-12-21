// TEMPORARY perf audit (develop vs deck 10 WebGL vs deck 10 WebGPU). Not for CI.
// PERF_LABEL=<name> PERF_OUT=<file.jsonl> [PERF_NO_WEBGPU=true] [PERF_RUNS=3]
import fs from 'node:fs'
import type { Page } from 'playwright/test'

import { expect, test } from '../fixtures'
import { waitForMapIdle } from '../helpers/map'
import { appPath } from '../paths'

const LABEL = process.env.PERF_LABEL ?? 'unknown'
const OUT = process.env.PERF_OUT ?? 'perf.jsonl'
const NO_WEBGPU = process.env.PERF_NO_WEBGPU === 'true'
const RUNS = Number(process.env.PERF_RUNS ?? 3)

const DATES = 'start=2026-10-01T00%3A00%3A00.000Z&end=2026-11-01T00%3A00%3A00.000Z'
const LABELS = 'dvIn%5B0%5D%5Bcfg%5D%5Blocale%5D=en&dvIn%5B0%5D%5Bid%5D=basemap-labels'

type Scenario = { name: string; path: string; play?: boolean; hover?: boolean }
const SCENARIOS: Scenario[] = [
  {
    name: 'heatmap-ais',
    path: `/map?${LABELS}&latitude=36&longitude=128&zoom=4&${DATES}`,
    play: true,
    hover: true,
  },
  {
    name: 'positions-vms',
    path: `/map?aVM=positions&dvIn%5B0%5D%5Bcfg%5D%5Bvis%5D=false&dvIn%5B0%5D%5Bid%5D=vms&dvIn%5B1%5D%5Bcfg%5D%5Blocale%5D=en&dvIn%5B1%5D%5Bid%5D=basemap-labels&latitude=53.95&longitude=-17.69&zoom=6.81&${DATES}`,
    hover: true,
  },
  {
    name: 'clusters-encounters',
    path: `/map?aVM=heatmap&dvIn%5B0%5D%5Bcfg%5D%5Bvis%5D=true&dvIn%5B0%5D%5Bid%5D=encounters&dvIn%5B1%5D%5Bcfg%5D%5Bvis%5D=false&dvIn%5B1%5D%5Bid%5D=ais&dvIn%5B2%5D%5Bcfg%5D%5Bvis%5D=false&dvIn%5B2%5D%5Bid%5D=vms&dvIn%5B3%5D%5Bcfg%5D%5Blocale%5D=en&dvIn%5B3%5D%5Bid%5D=basemap-labels&latitude=30&longitude=0&zoom=2&tV=events&${DATES}`,
    hover: true,
  },
  {
    name: 'vessel-track-events',
    path: `/map/fishing-activity/default-public/vessel/f904c1e60-0b19-56f5-2535-ab806156e2bc?${LABELS}&latitude=19&longitude=26&vDi=public-global-vessel-identity%3Av5.0&vIs=registryInfo&vRi=d64536707a0e7325ef1a77929f0d82d1&zoom=1.49`,
    play: true,
    hover: true,
  },
  {
    name: 'bathymetry-contours',
    path: `/map?${LABELS}&dvIn%5B1%5D%5Bcfg%5D%5Bvis%5D=true&dvIn%5B1%5D%5Bid%5D=bathymetry-contour&dvIn%5B2%5D%5Bcfg%5D%5Bvis%5D=false&dvIn%5B2%5D%5Bid%5D=ais&dvIn%5B3%5D%5Bcfg%5D%5Bvis%5D=false&dvIn%5B3%5D%5Bid%5D=vms&latitude=43.2&longitude=-9.5&zoom=7`,
    hover: true,
  },
  {
    name: 'currents-vectors',
    path: `/map?dvIn%5B0%5D%5Bid%5D=currents&dvIn%5B0%5D%5BdvId%5D=currents&dvIn%5B0%5D%5Bcfg%5D%5Bvis%5D=true&dvIn%5B1%5D%5Bid%5D=ais&dvIn%5B1%5D%5Bcfg%5D%5Bvis%5D=false&dvIn%5B2%5D%5Bid%5D=vms&dvIn%5B2%5D%5Bcfg%5D%5Bvis%5D=false&latitude=36&longitude=-70&zoom=4&${DATES}`,
    hover: true, // playback is disabled with only environment layers on
  },
]

type PerfWindow = Window & { __frames: number[]; __longtasks: number[] }

async function measure(page: Page, action: () => Promise<void>) {
  await page.evaluate(() => {
    ;(window as unknown as PerfWindow).__frames = []
    ;(window as unknown as PerfWindow).__longtasks = []
  })
  const start = Date.now()
  await action()
  const ms = Date.now() - start
  const { frames, longtasks, heapMB } = await page.evaluate(() => {
    const w = window as unknown as PerfWindow
    const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
    return {
      frames: w.__frames,
      longtasks: w.__longtasks,
      heapMB: memory ? memory.usedJSHeapSize / 1e6 : null,
    }
  })
  const sorted = [...frames].sort((a, b) => a - b)
  const pct = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? null
  return {
    ms,
    frames: frames.length,
    fps: frames.length / (frames.reduce((a, b) => a + b, 0) / 1000 || 1),
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    jank50: frames.filter((f) => f > 50).length,
    longTaskMs: longtasks.reduce((a, b) => a + b, 0),
    longTasks: longtasks.length,
    heapMB,
  }
}

// URL viewport + time range: proves a scripted action really moved the map / timebar.
function viewKey(page: Page) {
  const params = new URL(page.url()).searchParams
  return ['latitude', 'longitude', 'zoom', 'start'].map((k) => params.get(k)).join(' ')
}

async function expectMoved(page: Page, before: string, what: string) {
  await expect
    .poll(() => viewKey(page), { message: `${what} did not move the map`, timeout: 5000 })
    .not.toBe(before)
}

async function settle(page: Page) {
  await waitForMapIdle(page, { timeout: 30_000 }).catch(() => undefined)
}

for (const scenario of SCENARIOS) {
  for (let run = 0; run < RUNS; run++) {
    test(`perf ${scenario.name} #${run}`, async ({ page }) => {
      test.setTimeout(180_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.addInitScript((noWebGPU: boolean) => {
        if (noWebGPU) {
          delete (Navigator.prototype as { gpu?: unknown }).gpu
        }
        const w = window as unknown as PerfWindow
        w.__frames = []
        w.__longtasks = []
        let last = 0
        const loop = (t: number) => {
          if (last) w.__frames.push(t - last)
          last = t
          requestAnimationFrame(loop)
        }
        requestAnimationFrame(loop)
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) w.__longtasks.push(entry.duration)
        }).observe({ type: 'longtask', buffered: true })
      }, NO_WEBGPU)

      const results: Record<string, unknown> = {}
      results.load = await measure(page, async () => {
        await page.goto(appPath(scenario.path))
        await settle(page)
      })
      results.device = await page.evaluate(() => {
        const canvas = [...document.querySelectorAll('canvas')].sort(
          (a, b) => b.width * b.height - a.width * a.height
        )[0]
        if (!canvas) return 'none'
        return canvas.getContext('webgl2') ? 'webgl2' : 'webgpu'
      })

      const box = (await page.locator('canvas#map').boundingBox())!
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2

      results.panzoom = await measure(page, async () => {
        await page.mouse.move(cx, cy)
        let before = viewKey(page)
        for (let i = 0; i < 15; i++) {
          await page.mouse.wheel(0, -120)
          await page.waitForTimeout(40)
        }
        await expectMoved(page, before, 'wheel zoom in')
        for (const [dx, dy] of [
          [300, 150],
          [-300, -150],
        ]) {
          before = viewKey(page)
          await page.mouse.move(cx, cy)
          await page.mouse.down()
          await page.mouse.move(cx + dx, cy + dy, { steps: 40 })
          await page.mouse.up()
          await expectMoved(page, before, 'drag')
        }
        before = viewKey(page)
        for (let i = 0; i < 15; i++) {
          await page.mouse.wheel(0, 120)
          await page.waitForTimeout(40)
        }
        await expectMoved(page, before, 'wheel zoom out')
      })
      await settle(page)

      if (scenario.hover) {
        results.hover = await measure(page, async () => {
          for (let row = 1; row <= 4; row++) {
            for (let col = 1; col <= 8; col++) {
              await page.mouse.move(box.x + (box.width * col) / 9, box.y + (box.height * row) / 5, {
                steps: 5,
              })
              await page.waitForTimeout(40)
            }
          }
        })
      }

      if (scenario.play) {
        const play = page.getByTitle(/^play/i).first()
        results.play = await measure(page, async () => {
          const before = viewKey(page)
          await play.click()
          await page.waitForTimeout(6000)
          await page
            .getByTitle(/^pause/i)
            .first()
            .click({ timeout: 2000 })
            .catch(() => undefined)
          // the URL time range only updates once playback pauses
          await expectMoved(page, before, 'timebar playback')
        })
      }

      fs.appendFileSync(
        OUT,
        JSON.stringify({ label: LABEL, scenario: scenario.name, run, ...results }) + '\n'
      )
    })
  }
}

// TEMPORARY A/B harness for the fourwings `gpuColors` heatmap. Not for commit.
import type { Page } from '@playwright/test'
import test, { expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'

import { MAP_VIEWPORT, waitForMapIdle } from '../helpers/map'
import { disableWelcomePopups } from '../helpers/modals'
import { appPath } from '../paths'

const OUT = process.env.GPU_OUT || '/tmp/gpu-colors'
const STEPS = 3
// AIS + VMS in Compare mode, DAY interval, so the window aggregation runs over many frames
const URL = appPath(
  '/map/fishing-activity/default-public?start=2025-03-01T00%3A00%3A00.000Z&end=2025-06-01T00%3A00%3A00.000Z&latitude=5&longitude=0&zoom=2.5' +
    (process.env.GPU_SAMPLED ? '' : '&skipColorDomainSampling=true')
)

test.use({
  viewport: { width: 1600, height: 1000 },
  launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] },
})
test.setTimeout(10 * 60_000)

// the color domain is debounced and tiles keep landing: wait until two shots match
async function stableScreenshot(page: Page) {
  let previous = await page.locator(MAP_VIEWPORT).screenshot()
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(2_000)
    const next = await page.locator(MAP_VIEWPORT).screenshot()
    if (next.equals(previous)) return next
    previous = next
  }
  return previous
}

async function capture(page: Page, gpuColors: boolean, name: string) {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${URL}${gpuColors ? '&gpuColors=true' : ''}`, { timeout: 120_000 })
  await waitForMapIdle(page, { timeout: 120_000 })
  const shots = [await stableScreenshot(page)]
  const forward = page.getByTitle('Move forward')
  for (let i = 0; i < STEPS; i++) {
    await forward.click()
    await page.waitForTimeout(500)
  }
  await waitForMapIdle(page, { timeout: 60_000 })
  shots.push(await stableScreenshot(page))
  shots.forEach((shot, i) => writeFileSync(`${OUT}-${name}-${i}.png`, shot))
  return { shots, errors }
}

async function diffRatio(a: Buffer, b: Buffer) {
  const [pa, pb] = await Promise.all(
    [a, b].map((buffer) => sharp(buffer).ensureAlpha().raw().toBuffer())
  )
  let different = 0
  for (let i = 0; i < pa.length; i += 4) {
    const delta = Math.max(
      Math.abs(pa[i] - pb[i]),
      Math.abs(pa[i + 1] - pb[i + 1]),
      Math.abs(pa[i + 2] - pb[i + 2])
    )
    if (delta > 8) different++
  }
  return different / (pa.length / 4)
}

test('gpuColors renders the same heatmap as the CPU accessor', async ({ browser }) => {
  const run = async (gpuColors: boolean, name: string) => {
    const page = await browser.newPage()
    await disableWelcomePopups(page)
    const result = await capture(page, gpuColors, name)
    await page.close()
    return result
  }
  // Two loads of the same build settle on one of a few color domains (tile timing), so the GPU
  // capture has to match at least one of two CPU captures pixel for pixel
  const cpuA = await run(false, 'cpuA')
  const gpu = await run(true, 'gpu')
  const cpuB = await run(false, 'cpuB')
  const ratios = await Promise.all(
    gpu.shots.map(async (shot, i) => ({
      cpuAvsB: await diffRatio(cpuA.shots[i], cpuB.shots[i]),
      gpuVsA: await diffRatio(shot, cpuA.shots[i]),
      gpuVsB: await diffRatio(shot, cpuB.shots[i]),
    }))
  )
  console.log(JSON.stringify({ ratios, gpuErrors: gpu.errors }, null, 2))
  expect(gpu.errors.filter((e) => /shader|WebGL|GLSL|texture/i.test(e))).toEqual([])
  for (const { gpuVsA, gpuVsB } of ratios) {
    expect(Math.min(gpuVsA, gpuVsB)).toBeLessThan(0.001)
  }
})

/**
 * Manual side-by-side comparison of two deployed platform environments.
 *
 *   node apps/platform-e2e/scripts/compare-envs.ts [leaderOrigin] [followerOrigin] [startPath]
 *
 * Opens Google Chrome with two windows side by side, one per environment. Drive the leader
 * (left) window: every URL change there is mirrored to the follower (right) window without a
 * reload. Press Enter in this terminal to screenshot both and log how much they differ.
 * Type `q` + Enter (or quit Chrome) to stop. Chrome split view has no API, so it is two windows.
 *
 * Basic auth comes from `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` in `apps/platform-e2e/.env`.
 * Chrome runs with its own profile in `.auth/compare-envs/`, so logins are remembered between
 * runs. Chrome refuses remote debugging on the default profile, which is why this is not your
 * everyday Chrome profile.
 */
import { chromium, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import sharp from 'sharp'

import { disableWelcomePopups } from '../src/helpers/modals.ts'
import { MAP_PATH } from '../src/paths.ts'

const [
  LEADER = 'https://fishing-map.dev.globalfishingwatch.org',
  FOLLOWER = 'https://fishing-map.staging.globalfishingwatch.org',
  START_PATH = MAP_PATH,
] = process.argv.slice(2)

const CHROME =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const DEBUGGING_PORT = 9333
// A pixel counts as different when any RGB channel differs by more than this (0-255).
const PIXEL_DELTA = 32
// Share of differing pixels above which a comparison is logged as NOTABLE.
const NOTABLE_RATIO = 0.005

const ROOT = join(import.meta.dirname, '..')
const OUT_DIR = join(ROOT, 'test-results/compare-envs')

try {
  process.loadEnvFile(join(ROOT, '.env'))
} catch {
  // No .env: fine for origins without basic auth, such as a local server.
}
// Playwright cancels every auth challenge on a CDP-attached browser (ERR_INVALID_AUTH_CREDENTIALS),
// so Chrome never shows its prompt. Sending the header up front avoids the challenge.
const AUTHORIZATION =
  process.env.BASIC_AUTH_USER &&
  `Basic ${Buffer.from(`${process.env.BASIC_AUTH_USER}:${process.env.BASIC_AUTH_PASS ?? ''}`).toString('base64')}`

async function connect() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${DEBUGGING_PORT}`)
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  throw new Error(`Chrome did not open port ${DEBUGGING_PORT}. Is another instance using it?`)
}

/** Side by side: each window is half the screen wide, with a 16:10 page area (capped). */
async function tileWindows(pages: Page[]) {
  const screen = await pages[0].evaluate(() => ({
    width: window.screen.availWidth,
    height: window.screen.availHeight,
    chromeHeight: window.outerHeight - window.innerHeight,
  }))
  const width = Math.floor(screen.width / 2)
  const height = Math.min(screen.height, Math.round((width * 10) / 16) + screen.chromeHeight)
  await Promise.all(
    pages.map(async (page, i) => {
      const cdp = await page.context().newCDPSession(page)
      const { windowId } = await cdp.send('Browser.getWindowForTarget')
      // A maximized or fullscreen window ignores bounds until it is back to normal.
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { left: i * width, top: 0, width, height },
      })
      await cdp.detach()
    })
  )
}

async function open(page: Page, origin: string) {
  const host = new URL(origin).host
  await disableWelcomePopups(page)
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log(`[${host}] console error: ${msg.text()}`)
  })
  page.on('pageerror', (error) => console.log(`[${host}] page error: ${error.message}`))
  if (AUTHORIZATION) {
    // Only the env origin: an Authorization header on API gateway requests breaks their CORS.
    await page.route(`${origin}/**`, (route) =>
      route.continue({ headers: { ...route.request().headers(), authorization: AUTHORIZATION } })
    )
  }
  // skipColorDomainSampling builds heatmap color scales from every cell, which cuts legend noise.
  // The app keeps it in the URL (as `sCDS`), so mirroring carries it to the follower.
  const separator = START_PATH.includes('?') ? '&' : '?'
  // No timeout: dev SSR can take a while, and the map never reaches `load` while tiles stream.
  await page.goto(`${origin}${START_PATH}${separator}skipColorDomainSampling=true`, {
    waitUntil: 'domcontentloaded',
    timeout: 0,
  })
}

/**
 * Soft navigation: TanStack Router listens to `popstate` and re-reads `location`, so the follower
 * changes route without reloading the app (a reload would refetch every tile).
 * `replaceState` keeps the same `__TSR_index`, which the router handles as a `GO` of 0.
 */
async function mirror(leader: Page, follower: Page) {
  const url = new URL(leader.url())
  // Ignore login redirects and other sites the leader passes through.
  if (url.origin !== new URL(LEADER).origin) return
  const href = url.pathname + url.search
  try {
    await follower.evaluate((href) => {
      if (location.pathname + location.search === href) return
      history.replaceState(history.state, '', href)
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
    }, href)
  } catch (error) {
    // The follower is mid full-page load; the next leader change will catch it up.
    console.log(`mirror skipped: ${(error as Error).message.split('\n')[0]}`)
  }
}

async function toRaw(png: Buffer) {
  return sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
}

let comparisons = 0
async function compare(leader: Page, follower: Page) {
  const id = ++comparisons
  // A tab hidden behind another one never paints, so its screenshot would hang.
  const [leaderPng, followerPng] = await Promise.all(
    [leader, follower].map((page) => page.screenshot({ timeout: 10_000 }))
  )
  const [a, b] = await Promise.all([toRaw(leaderPng), toRaw(followerPng)])
  const { width, height } = a.info
  if (width !== b.info.width || height !== b.info.height) {
    console.log(
      `#${id} tab sizes differ (${width}x${height} vs ${b.info.width}x${b.info.height}),` +
        ' resize the windows to match'
    )
    return
  }

  // Differing pixels in red over a faded copy of the leader screenshot.
  const diff = Buffer.alloc(width * height * 4)
  let changed = 0
  let [minX, minY, maxX, maxY] = [width, height, -1, -1]
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    const delta = Math.max(
      Math.abs(a.data[o] - b.data[o]),
      Math.abs(a.data[o + 1] - b.data[o + 1]),
      Math.abs(a.data[o + 2] - b.data[o + 2])
    )
    if (delta > PIXEL_DELTA) {
      changed++
      diff[o] = 255
      const [x, y] = [i % width, Math.floor(i / width)]
      ;[minX, minY, maxX, maxY] = [
        Math.min(minX, x),
        Math.min(minY, y),
        Math.max(maxX, x),
        Math.max(maxY, y),
      ]
    } else {
      const faded = 255 - (255 - (a.data[o] + a.data[o + 1] + a.data[o + 2]) / 3) / 4
      diff.fill(faded, o, o + 3)
    }
    diff[o + 3] = 255
  }

  mkdirSync(OUT_DIR, { recursive: true })
  const prefix = join(OUT_DIR, String(id))
  await Promise.all([
    sharp(leaderPng).toFile(`${prefix}-leader.png`),
    sharp(followerPng).toFile(`${prefix}-follower.png`),
    sharp(diff, { raw: { width, height, channels: 4 } })
      .png()
      .toFile(`${prefix}-diff.png`),
  ])

  const ratio = changed / (width * height)
  const path = new URL(leader.url()).pathname
  if (ratio > NOTABLE_RATIO) {
    // ponytail: one bounding box for all changes; open the diff PNG to see separate regions.
    console.log(
      `#${id} NOTABLE ${(ratio * 100).toFixed(2)}% differs ${path}` +
        ` (x ${minX}-${maxX}, y ${minY}-${maxY} in device pixels) diff: ${prefix}-diff.png`
    )
  } else {
    console.log(`#${id} same (${(ratio * 100).toFixed(3)}%) ${path}`)
  }
}

const chrome = spawn(
  CHROME,
  [
    `--remote-debugging-port=${DEBUGGING_PORT}`,
    `--user-data-dir=${join(ROOT, '.auth/compare-envs')}`,
    '--no-first-run',
    '--no-default-browser-check',
  ],
  { stdio: 'ignore' }
)
// Also on a crash: a Chrome left running holds the profile and the port for the next run.
process.on('exit', () => chrome.kill())
const browser = await connect()
browser.on('disconnected', () => process.exit(0))

const context = browser.contexts()[0]
const leader = context.pages()[0] ?? (await context.newPage())
const browserCdp = await browser.newBrowserCDPSession()
const [follower] = await Promise.all([
  context.waitForEvent('page'),
  browserCdp.send('Target.createTarget', { url: 'about:blank', newWindow: true }),
])
await tileWindows([leader, follower])
console.log('Waiting for both windows to load')
await Promise.all([open(leader, LEADER), open(follower, FOLLOWER)])
leader.on('framenavigated', (frame) => {
  if (frame === leader.mainFrame()) void mirror(leader, follower)
})

console.log(`Leader: ${LEADER}\nFollower: ${FOLLOWER}`)
console.log('Drive the leader window (left).')
console.log('Enter = compare screenshots, q + Enter = quit')

let busy = false
createInterface({ input: process.stdin }).on('line', async (line) => {
  if (line.trim() === 'q') process.exit(0)
  if (busy) return
  busy = true
  try {
    await compare(leader, follower)
  } catch (error) {
    console.log(`compare failed: ${(error as Error).message.split('\n')[0]}`)
  } finally {
    busy = false
  }
})

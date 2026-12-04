/**
 * Manual side-by-side comparison of two deployed platform environments.
 *
 *   node apps/platform-e2e/scripts/compare-envs.ts [leaderOrigin] [followerOrigin] [startPath]
 *
 * Opens Google Chrome with two windows side by side, one per environment. Drive the leader
 * (left) window: your clicks, hover and keys are replayed in the follower (right) window, and its
 * map follows the leader's camera. When they drift apart, the toolbar's Sync URL button copies the
 * leader URL over. After each action, once both windows are idle, both are screenshotted and a
 * toast in the leader reports any difference (details in this terminal). Chrome split view has no
 * API, so it is two windows.
 *
 * Only comparisons that differ are saved; `COMPARE_SAVE_ALL=true` saves every one. Quit asks
 * whether to keep or delete the run's screenshots.
 *
 * Both windows open on the largest display; the toolbar's display menu moves them to another.
 *
 * Basic auth comes from `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` in `apps/platform-e2e/.env`.
 * Chrome runs with its own profile in `.auth/compare-envs/`, so logins are remembered between
 * runs. Chrome refuses remote debugging on the default profile, which is why this is not your
 * everyday Chrome profile.
 */
import { chromium, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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
const NOTABLE_RATIO = 0.01
// Comparisons below NOTABLE_RATIO are not written to disk unless this is set.
const SAVE_ALL = process.env.COMPARE_SAVE_ALL === 'true'

// Automatic check after each leader action: both windows must have had no request in flight
// for QUIET_MS (capped at IDLE_TIMEOUT_MS for streams that never end), then RENDER_SETTLE_MS
// for the map to draw what arrived (and the debounced URL writes to land) before a screenshot.
const QUIET_MS = 500
const IDLE_TIMEOUT_MS = 30_000
const RENDER_SETTLE_MS = 2000

const TOOLBAR_ID = 'compare-envs-toolbar'

type Toast = { text: string; comparison?: number }

type MirroredInput =
  | { type: 'move'; x: number; y: number }
  | {
      type: 'down' | 'up'
      x: number
      y: number
      button: 'left' | 'middle' | 'right'
      modifiers: string[]
    }
  | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { type: 'keydown' | 'keyup'; key: string }
  | { type: 'leave' }

declare global {
  interface Window {
    compareEnvs(): Promise<void>
    compareEnvsShow(status: string, toast?: Toast): void
    mirrorInput(input: MirroredInput): Promise<void>
    openCompareEnvsScreenshots(comparison: number): void
    openCompareEnvsFolder(): void
    syncCompareEnvsUrl(): Promise<void>
    quitCompareEnvs(choice?: 'keep' | 'delete'): Promise<boolean>
    compareEnvsScreens(): Promise<{ labels: string[]; selected: number }>
    moveCompareEnvsToScreen(index: number): Promise<void>
  }
}

const ROOT = join(import.meta.dirname, '..')
// One folder per run (local time, sortable), so a new run never overwrites or mixes with an old one.
const OUT_DIR = join(
  ROOT,
  'test-results/compare-envs',
  new Date().toLocaleString('sv').replace(' ', '_').replaceAll(':', '-')
)
const PROFILE_DIR = join(ROOT, '.auth/compare-envs')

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

// DevTools height (px) written to the profile before launch, so the measured page height can be
// converted into the DevTools height that leaves exactly a 16:10 page.
const INITIAL_DEVTOOLS_HEIGHT = 300
// Last size set, as Chrome reports no DevTools height: tiling again starts from it.
let devToolsHeight = INITIAL_DEVTOOLS_HEIGHT
const DEVTOOLS_SPLIT_PREFERENCE = 'inspector-view.split-view-state'

type Screen = { label: string; left: number; top: number; width: number; height: number }

/** Every display, left to right, from the Window Management API (permission granted over CDP). */
async function listScreens(page: Page): Promise<Screen[]> {
  const browserCdp = await page.context().browser()!.newBrowserCDPSession()
  await browserCdp.send('Browser.grantPermissions', { permissions: ['windowManagement'] })
  await browserCdp.detach()
  return page.evaluate(async () => {
    const { screens } = await (window as any).getScreenDetails()
    return (screens as any[])
      .map((s) => ({
        label: s.label as string,
        left: s.availLeft as number,
        top: s.availTop as number,
        width: s.availWidth as number,
        height: s.availHeight as number,
      }))
      .sort((a, b) => a.left - b.left || a.top - b.top)
  })
}

/**
 * Side by side on `screen`, each window half its width and full height. The page area is 16:10
 * and docked DevTools fill the rest of the window below it.
 */
async function tileWindows(pages: Page[], screen: Screen) {
  const width = Math.floor(screen.width / 2)
  await Promise.all(
    pages.map(async (page, i) => {
      const cdp = await page.context().newCDPSession(page)
      const { windowId } = await cdp.send('Browser.getWindowForTarget')
      // A maximized or fullscreen window ignores bounds until it is back to normal.
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
      const left = screen.left + i * width
      // Move first: macOS clamps a window sized for another display to the one it is on.
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left, top: screen.top } })
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { left, top: screen.top, width, height: screen.height },
      })
      await cdp.detach()
    })
  )
  // Growing DevTools by N px shrinks the page by N px, as the window height is now fixed.
  const pageHeight = await pages[0].evaluate(
    (height) =>
      new Promise<number>((resolve) => {
        const check = () =>
          window.outerHeight === height ? resolve(window.innerHeight) : setTimeout(check, 50)
        check()
      }),
    screen.height
  )
  devToolsHeight = Math.max(0, devToolsHeight + pageHeight - Math.round((width * 10) / 16))
  await resizeDevTools(devToolsHeight)
}

/**
 * Playwright does not expose DevTools windows, so this talks to them directly over the debugging
 * port. DevTools reads its split size only at startup, hence the reload after saving it.
 */
async function resizeDevTools(height: number) {
  const targets: { url: string; webSocketDebuggerUrl: string }[] = await (
    await fetch(`http://127.0.0.1:${DEBUGGING_PORT}/json/list`)
  ).json()
  const value = JSON.stringify({ horizontal: { size: height } })
  const expression = `InspectorFrontendHost.setPreference(${JSON.stringify(DEVTOOLS_SPLIT_PREFERENCE)}, ${JSON.stringify(value)}); location.reload()`
  await Promise.all(
    targets
      .filter((target) => target.url.startsWith('devtools://'))
      .map(
        (target) =>
          new Promise<void>((resolve) => {
            const socket = new WebSocket(target.webSocketDebuggerUrl)
            socket.onopen = () =>
              socket.send(
                JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression } })
              )
            // The reload may drop the connection before the reply arrives.
            socket.onmessage =
              socket.onclose =
              socket.onerror =
                () => {
                  socket.close()
                  resolve()
                }
          })
      )
  )
}

const network = new Map<Page, { inflight: number; lastActivity: number }>()

function trackRequests(page: Page) {
  const state = { inflight: 0, lastActivity: Date.now() }
  network.set(page, state)
  const update = (delta: number) => {
    state.inflight = Math.max(0, state.inflight + delta)
    state.lastActivity = Date.now()
  }
  page.on('request', () => update(1))
  page.on('requestfinished', () => update(-1))
  page.on('requestfailed', () => update(-1))
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** False when a newer action replaced this one while waiting. */
async function waitForIdle(isOutdated: () => boolean) {
  const start = Date.now()
  while (Date.now() - start < IDLE_TIMEOUT_MS) {
    if (isOutdated()) return false
    const idle = [...network.values()].every(
      ({ inflight, lastActivity }) => inflight === 0 && Date.now() - lastActivity >= QUIET_MS
    )
    if (idle) return true
    await sleep(100)
  }
  console.log(`network still busy after ${IDLE_TIMEOUT_MS / 1000}s, comparing anyway`)
  return !isOutdated()
}

async function open(page: Page, origin: string) {
  const host = new URL(origin).host
  trackRequests(page)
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

const VIEWPORT_PARAMS = ['longitude', 'latitude', 'zoom']

const getCamera = (url: URL) =>
  Object.fromEntries(VIEWPORT_PARAMS.map((param) => [param, Number(url.searchParams.get(param))]))

/**
 * Leader dataset id → follower dataset id, for datasets created in both windows (a draw, an
 * upload). Each backend adds its own timestamp to the id, so the leader's URL names a dataset the
 * follower does not have. Paired by name, the one thing both creations share.
 */
const datasetIds = new Map<string, string>()
const createdIdsByName = { leader: new Map<string, string>(), follower: new Map<string, string>() }

function trackCreatedDatasets(page: Page, side: keyof typeof createdIdsByName) {
  page.on('response', async (response) => {
    const isCreate =
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/datasets') &&
      response.ok()
    if (!isCreate) return
    const { id, name } = await response.json().catch(() => ({}))
    if (!id || !name) return
    createdIdsByName[side].set(name, id)
    const leaderId = createdIdsByName.leader.get(name)
    const followerId = createdIdsByName.follower.get(name)
    if (leaderId && followerId && leaderId !== followerId) {
      datasetIds.set(leaderId, followerId)
      console.log(`dataset "${name}": leader ${leaderId} = follower ${followerId}`)
    }
  })
}

const toFollowerIds = (href: string) =>
  [...datasetIds].reduce((result, [from, to]) => result.replaceAll(from, to), href)

const isSameCamera = (a: URL, b: URL) =>
  VIEWPORT_PARAMS.every((param) => a.searchParams.get(param) === b.searchParams.get(param))

/**
 * Moves the follower's map to the leader's camera without a reload. The app reads the URL camera
 * only at mount, but `<DeckGL>` is controlled: calling its `onViewStateChange` prop is exactly
 * what a pan does. The prop is reached through React's fiber on `#map-container` (internal, but
 * present in production builds). False when not found, or while a report has the map locked
 * (`onViewStateChange` is unset then).
 */
async function setCamera(page: Page, url: URL) {
  const camera = getCamera(url)
  if (!Object.values(camera).every(Number.isFinite)) return false
  return page
    .evaluate((camera) => {
      const container = document.getElementById('map-container')
      const key = container && Object.keys(container).find((k) => k.startsWith('__reactFiber$'))
      const queue: any[] = key ? [(container as any)[key]] : []
      while (queue.length) {
        const fiber = queue.shift()
        const props = fiber.memoizedProps
        if (typeof props?.onViewStateChange === 'function' && props.viewState) {
          const viewState = { ...props.viewState, ...camera }
          props.onViewStateChange({
            viewState,
            oldViewState: props.viewState,
            interactionState: {},
          })
          return true
        }
        for (let child = fiber.child; child; child = child.sibling) queue.push(child)
      }
      return false
    }, camera)
    .catch(() => false)
}

/**
 * The Sync URL button: reloads the follower at the leader's URL, with dataset ids translated.
 * Input replay keeps the windows in step most of the time; this covers what it cannot carry
 * (back/forward, the address bar, a click that hit another element because the layouts differ).
 * A reload, not a soft navigation, because the app reads some URL state only at mount (the camera
 * in `useMapViewStateUrlSync`; a closed popup in `useClickedEventUrlSync`).
 */
async function syncUrl(leader: Page, follower: Page) {
  const url = new URL(leader.url())
  // Ignore login redirects and other sites the leader passes through.
  if (url.origin !== new URL(LEADER).origin) return
  // `commit`: the map never reaches `load` while tiles stream. A newer reload aborts this one.
  await follower
    .goto(new URL(toFollowerIds(url.pathname + url.search), FOLLOWER).toString(), {
      waitUntil: 'commit',
      timeout: 0,
    })
    .catch(() => {})
}

async function toRaw(png: Buffer) {
  return sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
}

let comparisons = 0
async function compare(leader: Page, follower: Page) {
  const id = ++comparisons
  // A tab hidden behind another one never paints, so its screenshot would hang.
  const [leaderPng, followerPng] = await Promise.all(
    [leader, follower].map((page) =>
      page.screenshot({ timeout: 10_000, style: `#${TOOLBAR_ID} { display: none !important; }` })
    )
  )
  const [a, b] = await Promise.all([toRaw(leaderPng), toRaw(followerPng)])
  const { width, height } = a.info
  if (width !== b.info.width || height !== b.info.height) {
    const text = `#${id} window sizes differ (${width}x${height} vs ${b.info.width}x${b.info.height}), resize them to match`
    console.log(text)
    return { text, notable: true }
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

  const ratio = changed / (width * height)
  const path = new URL(leader.url()).pathname
  const prefix = join(OUT_DIR, String(id))
  if (ratio > NOTABLE_RATIO || SAVE_ALL) {
    mkdirSync(OUT_DIR, { recursive: true })
    await Promise.all([
      sharp(leaderPng).toFile(`${prefix}-leader.png`),
      sharp(followerPng).toFile(`${prefix}-follower.png`),
      sharp(diff, { raw: { width, height, channels: 4 } })
        .png()
        .toFile(`${prefix}-diff.png`),
    ])
  }
  if (ratio > NOTABLE_RATIO) {
    // ponytail: one bounding box for all changes; open the diff PNG to see separate regions.
    console.log(
      `#${id} NOTABLE ${(ratio * 100).toFixed(2)}% differs ${path}` +
        ` (x ${minX}-${maxX}, y ${minY}-${maxY} in device pixels) diff: ${prefix}-diff.png`
    )
    return { text: `#${id} NOTABLE: ${(ratio * 100).toFixed(2)}% differs`, notable: true, id }
  }
  console.log(`#${id} same (${(ratio * 100).toFixed(3)}%) ${path}`)
  return { text: `#${id} same (${(ratio * 100).toFixed(3)}%)`, notable: false }
}

/**
 * Runs in the leader page: forwards your mouse, wheel and keys to the script, which replays them
 * in the follower at the same coordinates. Both pages are the same size. Input on the toolbar
 * stays in the leader.
 */
function captureInput(toolbarId: string) {
  const buttons = ['left', 'middle', 'right'] as const
  const modifiers = (event: MouseEvent) =>
    ['Alt', 'Control', 'Meta', 'Shift'].filter((key) => event.getModifierState(key))
  const fromToolbar = (event: Event) =>
    event.composedPath().some((node) => (node as Element).id === toolbarId)
  // One move per frame at most: each call is a round trip to the script.
  let pendingMove: MirroredInput | undefined
  const flushMove = () => {
    if (pendingMove) void window.mirrorInput(pendingMove)
    pendingMove = undefined
  }
  const send = (input: MirroredInput) => {
    flushMove()
    void window.mirrorInput(input)
  }
  // Pans and zooms depend on gesture timing (drag inertia, trackpad momentum), which a replay
  // cannot reproduce, so they are not replayed: the script copies the resulting camera instead.
  // A press on the map is replayed only as a click (it barely moved), so popups still open.
  const onMap = (event: Event) =>
    event.target instanceof HTMLCanvasElement && !!event.target.closest('#map-container')
  const CLICK_TOLERANCE_PX = 5
  let mapPress: { x: number; y: number } | undefined
  const options = { capture: true, passive: true }
  // Over the toolbar or outside the window, the follower would keep hovering where the pointer
  // was last (a map tooltip, a highlighted button), so it is told the pointer left.
  let inPage = false
  const leave = () => {
    if (!inPage) return
    inPage = false
    pendingMove = undefined
    void window.mirrorInput({ type: 'leave' })
  }
  addEventListener(
    'pointerout',
    (event) => {
      if (!event.relatedTarget) leave()
    },
    options
  )
  addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType !== 'mouse' || mapPress) return
      if (fromToolbar(event)) return leave()
      inPage = true
      if (!pendingMove) requestAnimationFrame(flushMove)
      pendingMove = { type: 'move', x: event.clientX, y: event.clientY }
    },
    options
  )
  addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType !== 'mouse' || fromToolbar(event)) return
      const [x, y, button] = [event.clientX, event.clientY, buttons[event.button] ?? 'left']
      if (onMap(event)) mapPress = { x, y }
      else send({ type: 'down', x, y, button, modifiers: modifiers(event) })
    },
    options
  )
  addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerType !== 'mouse' || fromToolbar(event)) return
      const [x, y, button] = [event.clientX, event.clientY, buttons[event.button] ?? 'left']
      const keys = modifiers(event)
      const press = mapPress
      mapPress = undefined
      if (!press) return send({ type: 'up', x, y, button, modifiers: keys })
      if (Math.hypot(x - press.x, y - press.y) <= CLICK_TOLERANCE_PX) {
        send({ type: 'down', x: press.x, y: press.y, button, modifiers: keys })
        send({ type: 'up', x, y, button, modifiers: keys })
      }
    },
    options
  )
  addEventListener(
    'wheel',
    (event) => {
      if (fromToolbar(event) || onMap(event)) return
      const { clientX: x, clientY: y, deltaX, deltaY } = event
      send({ type: 'wheel', x, y, deltaX, deltaY })
    },
    options
  )
  for (const type of ['keydown', 'keyup'] as const) {
    addEventListener(
      type,
      (event) => {
        if (!event.isComposing && !fromToolbar(event)) send({ type, key: event.key })
      },
      options
    )
  }
}

/**
 * Keys held down in the follower. A key released while the leader is not focused (a macOS
 * shortcut such as Ctrl+Space, a switch to another window) never sends its keyup. A stuck Control
 * turns every replayed click into a right click on macOS, and Chrome opens that context menu
 * under the real pointer, over the leader.
 */
const heldKeys = new Set<string>()

async function replay(page: Page, input: MirroredInput) {
  switch (input.type) {
    case 'move':
      return page.mouse.move(input.x, input.y)
    case 'down':
    case 'up':
      // A click carries the leader's modifier state: release what the leader no longer holds.
      for (const key of heldKeys) {
        if (['Alt', 'Control', 'Meta', 'Shift'].includes(key) && !input.modifiers.includes(key)) {
          heldKeys.delete(key)
          await page.keyboard.up(key)
        }
      }
      await page.mouse.move(input.x, input.y)
      return page.mouse[input.type]({ button: input.button })
    case 'wheel':
      await page.mouse.move(input.x, input.y)
      return page.mouse.wheel(input.deltaX, input.deltaY)
    case 'keydown':
      heldKeys.add(input.key)
      return page.keyboard.down(input.key)
    case 'keyup':
      heldKeys.delete(input.key)
      return page.keyboard.up(input.key)
    case 'leave':
      // Outside the viewport: Chrome sends the pointer-leave events a real exit would.
      return page.mouse.move(-1, -1)
  }
}

/**
 * Runs in the leader page. Lives in a shadow root so the app's CSS cannot reach it, and is
 * re-mounted every second because hydration or a route change may drop nodes React does not own.
 */
function toolbar(id: string) {
  const mount = () => {
    if (document.getElementById(id)) return
    const host = document.createElement('div')
    host.id = id
    host.style.cssText =
      'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647'
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = `<style>
        .bar, .toast { display: flex; gap: 4px; align-items: center; padding: 3px 4px;
          border-radius: 4px; color: #fff; font: 11px system-ui; white-space: nowrap;
          box-shadow: 0 1px 4px #0006; }
        .bar { background: #163f89; }
        .toast { margin-top: 4px; background: #b3261e; }
        .quit { background: #333; }
        .toast[hidden] { display: none; }
        button, select { font: inherit; padding: 2px 6px; border: 0; border-radius: 3px; cursor: pointer; }
        select { max-width: 110px; }
        /* Fixed width: a longer status would grow the bar under the pointer. */
        #status { width: 150px; overflow: hidden; text-overflow: ellipsis; }
        button:disabled { opacity: 0.5; cursor: wait; }
      </style>
      <div class="bar"><button id="compare">Compare</button><button id="sync" title="Copy the leader URL to the follower">Sync URL</button>
        <button id="folder">Open folder</button>
        <select id="screen" aria-label="Display" hidden></select>
        <button id="quit">Quit</button><span id="status" role="status"></span></div>
      <div class="toast" id="toast" role="alert" hidden><span id="toast-text"></span>
        <button id="toast-open">Open screenshots</button>
        <button id="toast-close" aria-label="Close">×</button></div>
      <div class="toast quit" id="quit-prompt" role="alertdialog" hidden><span>Keep this run's screenshots?</span>
        <button id="quit-keep">Keep</button><button id="quit-delete">Delete</button>
        <button id="quit-cancel">Cancel</button></div>`
    const compare = root.getElementById('compare') as HTMLButtonElement
    compare.onclick = async () => {
      compare.disabled = true
      await window.compareEnvs().finally(() => (compare.disabled = false))
    }
    root.getElementById('sync')!.onclick = () => window.syncCompareEnvsUrl()
    root.getElementById('folder')!.onclick = () => window.openCompareEnvsFolder()
    const screenSelect = root.getElementById('screen') as HTMLSelectElement
    void window.compareEnvsScreens().then(({ labels, selected }) => {
      screenSelect.replaceChildren(...labels.map((label, i) => new Option(label, String(i))))
      screenSelect.value = String(selected)
      screenSelect.hidden = labels.length < 2
    })
    screenSelect.onchange = () => window.moveCompareEnvsToScreen(Number(screenSelect.value))
    // A native confirm() would be auto-dismissed by Playwright, so the prompt is in the toolbar.
    const quitPrompt = root.getElementById('quit-prompt')!
    root.getElementById('quit')!.onclick = async () =>
      (quitPrompt.hidden = !(await window.quitCompareEnvs()))
    root.getElementById('quit-keep')!.onclick = () => window.quitCompareEnvs('keep')
    root.getElementById('quit-delete')!.onclick = () => window.quitCompareEnvs('delete')
    root.getElementById('quit-cancel')!.onclick = () => (quitPrompt.hidden = true)
    root.getElementById('toast-close')!.onclick = () =>
      (root.getElementById('toast')!.hidden = true)
    document.documentElement.append(host)
  }
  // Called by the script with each status, and a toast for differences and errors.
  window.compareEnvsShow = (status, toast) => {
    const root = document.getElementById(id)?.shadowRoot
    if (!root) return
    const statusText = root.getElementById('status')!
    statusText.textContent = statusText.title = status
    if (!toast) return
    root.getElementById('toast-text')!.textContent = toast.text
    const openButton = root.getElementById('toast-open') as HTMLButtonElement
    openButton.hidden = !toast.comparison
    openButton.onclick = () => window.openCompareEnvsScreenshots(toast.comparison!)
    root.getElementById('toast')!.hidden = false
  }
  setInterval(mount, 1000)
}

/**
 * DevTools docked at the bottom keeps the page full width, so both windows show the same map
 * area. Dock side and size are profile preferences; Chrome reads them at startup.
 */
function dockDevToolsAtBottom() {
  const file = join(PROFILE_DIR, 'Default/Preferences')
  const prefs = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  prefs.devtools ??= {}
  prefs.devtools.preferences ??= {}
  // DevTools stores each preference as a JSON-encoded string.
  prefs.devtools.preferences.currentDockState = '"bottom"'
  prefs.devtools.preferences[DEVTOOLS_SPLIT_PREFERENCE] = JSON.stringify({
    horizontal: { size: INITIAL_DEVTOOLS_HEIGHT },
  })
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(prefs))
}

dockDevToolsAtBottom()
const chrome = spawn(
  CHROME,
  [
    `--remote-debugging-port=${DEBUGGING_PORT}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--auto-open-devtools-for-tabs',
    '--no-first-run',
    '--no-default-browser-check',
  ],
  { stdio: 'ignore' }
)
// Also on a crash: a Chrome left running holds the profile and the port for the next run.
process.on('exit', () => chrome.kill())
// A signal skips 'exit' handlers. Under Nx, Ctrl+C stops this process with a signal and does not
// reach Chrome, which would keep the profile and the port: the next run would attach to it.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit())
const browser = await connect()
browser.on('disconnected', () => process.exit(0))

const context = browser.contexts()[0]
const leader = context.pages()[0] ?? (await context.newPage())
const browserCdp = await browser.newBrowserCDPSession()
const [follower] = await Promise.all([
  context.waitForEvent('page'),
  browserCdp.send('Target.createTarget', { url: 'about:blank', newWindow: true }),
])
const show = (status: string, toast?: Toast) =>
  // The leader may be mid navigation; the next status will reach it.
  leader
    .evaluate(([status, toast]) => window.compareEnvsShow?.(status, toast), [
      status,
      toast,
    ] as const)
    .catch(() => {})

// One comparison at a time, in order, whether from the button or after an action.
let comparing = Promise.resolve()
const runCompare = () =>
  (comparing = comparing.then(async () => {
    await show('Comparing…')
    try {
      const result = await compare(leader, follower)
      await show(
        result.text,
        result.notable ? { text: result.text, comparison: result.id } : undefined
      )
    } catch (error) {
      const text = `compare failed: ${(error as Error).message.split('\n')[0]}`
      console.log(text)
      await show(text, { text })
    }
  }))

let latestAction = 0
async function checkAfterAction() {
  const action = ++latestAction
  const isOutdated = () => action !== latestAction
  await show('Waiting for both windows to settle…')
  if (!(await waitForIdle(isOutdated))) return
  await sleep(RENDER_SETTLE_MS)
  if (isOutdated()) return
  await runCompare()
}

// In order: a pan is a down, moves and an up, and must reach the follower as one.
let replaying = Promise.resolve()
await leader.exposeFunction('mirrorInput', (input: MirroredInput) => {
  replaying = replaying
    .then(() => replay(follower, input))
    .catch((error: Error) =>
      console.log(`replay skipped (${input.type}): ${error.message.split('\n')[0]}`)
    )
  // A finished click, scroll or key is an action worth checking; moving the mouse is not.
  if (input.type === 'up' || input.type === 'wheel' || input.type === 'keyup') {
    void checkAfterAction()
  }
})
await leader.addInitScript(captureInput, TOOLBAR_ID)

await leader.exposeFunction('compareEnvs', runCompare)
await leader.exposeFunction('openCompareEnvsScreenshots', (comparison: number) => {
  // Called from the page: accept only a comparison this run made.
  if (!Number.isInteger(comparison) || comparison < 1 || comparison > comparisons) return
  const prefix = join(OUT_DIR, String(comparison))
  // macOS Preview opens the three as one set, so you can flip between them.
  spawn('open', [`${prefix}-leader.png`, `${prefix}-follower.png`, `${prefix}-diff.png`], {
    stdio: 'ignore',
  })
})
await leader.exposeFunction('syncCompareEnvsUrl', async () => {
  await show('Syncing the follower URL…')
  await syncUrl(leader, follower)
  await checkAfterAction()
})
trackCreatedDatasets(leader, 'leader')
trackCreatedDatasets(follower, 'follower')
await leader.exposeFunction('openCompareEnvsFolder', () => {
  // Only `compare` creates the run folder. Before the first screenshot, show the earlier runs.
  const folder = [OUT_DIR, dirname(OUT_DIR)].find((dir) => existsSync(dir))
  if (!folder) return console.log('Nothing to open yet: no screenshots taken')
  // ponytail: macOS `open`, like the default Chrome path; use xdg-open if Linux users need it.
  spawn('open', [folder], { stdio: 'ignore' })
})
// Returns true when there are screenshots to ask about; otherwise (or once chosen) it exits.
await leader.exposeFunction('quitCompareEnvs', (choice?: 'keep' | 'delete') => {
  if (!choice && existsSync(OUT_DIR)) return true
  if (choice === 'delete') rmSync(OUT_DIR, { recursive: true, force: true })
  else if (existsSync(OUT_DIR)) console.log(`Screenshots kept in ${OUT_DIR}`)
  process.exit(0)
})
// The toolbar asks for the displays as soon as it mounts, which may be before they are listed.
const screens = Promise.withResolvers<Screen[]>()
let screenIndex = 0
await leader.exposeFunction('compareEnvsScreens', async () => ({
  labels: (await screens.promise).map(
    (s, i) => `${s.label || `Display ${i + 1}`} (${s.width}×${s.height})`
  ),
  selected: screenIndex,
}))
await leader.exposeFunction('moveCompareEnvsToScreen', async (index: number) => {
  // Called from the page: accept only a listed display.
  const screen = (await screens.promise)[index]
  if (!screen) return
  screenIndex = index
  await tileWindows([leader, follower], screen)
})
await leader.addInitScript(toolbar, TOOLBAR_ID)
console.log('Waiting for both windows to load')
await Promise.all([open(leader, LEADER), open(follower, FOLLOWER)])
const allScreens = await listScreens(leader)
const area = (s: Screen) => s.width * s.height
screenIndex = allScreens.reduce((best, s, i) => (area(s) > area(allScreens[best]) ? i : best), 0)
// Before resolving: the toolbar must show the display chosen here.
screens.resolve(allScreens)
// After load: DevTools has docked by then, so its height is part of the measured window chrome.
await tileWindows([leader, follower], allScreens[screenIndex])
// Every leader URL change: pans and zooms reach the follower only this way (not replayed), and
// back/forward or the address bar are actions too. Anything else that drifts: Sync URL button.
leader.on('framenavigated', async (frame) => {
  if (frame !== leader.mainFrame()) return
  // The camera follows right away; anything else waits for the check, after the replayed input.
  const [leaderUrl, followerUrl] = [new URL(leader.url()), new URL(follower.url())]
  if (leaderUrl.origin === new URL(LEADER).origin && !isSameCamera(leaderUrl, followerUrl)) {
    await setCamera(follower, leaderUrl)
  }
  void checkAfterAction()
})
void checkAfterAction()

console.log(`Leader: ${LEADER}\nFollower: ${FOLLOWER}`)
console.log('Drive the leader window (left).')
console.log('Each URL change is checked automatically; differences show a toast in the leader.')

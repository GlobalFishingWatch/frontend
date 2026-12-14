import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Browser, Page } from 'playwright/test'
import { expect, test } from 'playwright/test'

import { MAP_LOADING_SPINNER_TESTID } from '@platform/config/selectors/map'

import { waitForMapIdle } from '../helpers/map'
import { disableWelcomePopups } from '../helpers/modals'
import { diffScreenshots } from '../helpers/screenshotDiff'
import { TIMEOUTS } from '../helpers/timeouts'
import { appPath } from '../paths'

const DEFAULT_LEADER = 'https://fishing-map.dev.globalfishingwatch.org'
const DEFAULT_FOLLOWER = 'https://fishing-map.staging.globalfishingwatch.org'
export const LEADER_ORIGIN = new URL(process.env.COMPARE_ENVS_LEADER || DEFAULT_LEADER).origin
export const FOLLOWER_ORIGIN = new URL(process.env.COMPARE_ENVS_FOLLOWER || DEFAULT_FOLLOWER).origin

const MAX_DIFF_PIXEL_RATIO = Number(process.env.COMPARE_ENVS_MAX_DIFF_RATIO ?? 0.01)

const VIEWPORT = { width: 1920, height: 1080 }
const IDLE_TIMEOUT_MS = 90_000
const RENDER_SETTLE_MS = 1_000
const WORKSPACE_ERRORS =
  /The workspace you requested was not found|This is a private workspace|There was an error loading the workspace/

/** One deployed environment (leader or follower): its origin and its page, in its own context. */
type Env = { origin: string; page: Page }

/** What `render()` got on one env: the map's screenshot, or the workspace error shown instead. */
type EnvRender = { status: 'map'; screenshot: Buffer } | { status: 'error'; error: string }

const describeRender = (origin: string, render: EnvRender) =>
  `${origin}: ${render.status === 'error' ? `"${render.error}"` : 'map'}`
const spinner = (env: Env) => env.page.getByTestId(MAP_LOADING_SPINNER_TESTID)
const workspaceError = (env: Env) => env.page.getByText(WORKSPACE_ERRORS).first()

export class CompareEnvPage {
  readonly leader: Env
  readonly follower: Env

  private constructor(leader: Env, follower: Env) {
    this.leader = leader
    this.follower = follower
  }

  static async open(
    browser: Browser,
    leaderOrigin = LEADER_ORIGIN,
    followerOrigin = FOLLOWER_ORIGIN
  ) {
    const [leader, follower] = await Promise.all([
      CompareEnvPage.openEnv(browser, leaderOrigin),
      CompareEnvPage.openEnv(browser, followerOrigin),
    ])
    return new CompareEnvPage(leader, follower)
  }

  /**
   * Renders `path` (an app route below the basename, with query) on both envs and expects the follower to match the leader.
   * Skips when neither env can show the workspace, fails when only one can. Passes and failures
   * alike show expected (leader) / actual (follower) / diff in the HTML report.
   */
  async expectSameMap(id: string, path: string) {
    const [leaderRender, followerRender] = await Promise.all([
      CompareEnvPage.render(this.leader, path),
      CompareEnvPage.render(this.follower, path),
    ])
    // Make sure there is no workspace permission error on one env and not the other
    if (leaderRender.status === 'error' && followerRender.status === 'error') {
      test.skip(true, `Neither env can show this workspace: "${leaderRender.error}"`)
    }
    if (leaderRender.status === 'error' || followerRender.status === 'error') {
      throw new Error(
        `Only one env shows a workspace error. ${describeRender(this.leader.origin, leaderRender)}, ` +
          describeRender(this.follower.origin, followerRender)
      )
    }

    const testInfo = test.info()
    const name = `${id}.png`
    const expected = testInfo.snapshotPath(name)
    mkdirSync(dirname(expected), { recursive: true })
    writeFileSync(expected, leaderRender.screenshot)
    const diff = await diffScreenshots(leaderRender.screenshot, followerRender.screenshot)
    if (diff.sameSize) {
      // Playwright's comparator is more lenient, so this can exceed MAX_DIFF_PIXEL_RATIO on a pass.
      testInfo.annotations.push({
        type: 'approx. pixel diff',
        description: `${(diff.ratio * 100).toFixed(3)}% of pixels differ by more than 32/255`,
      })
    }
    expect(followerRender.screenshot).toMatchSnapshot(name, {
      maxDiffPixelRatio: MAX_DIFF_PIXEL_RATIO,
    })
    // Reached only on a pass: a failure already attaches expected / actual / diff. Same names, so
    // the HTML report shows a pass in the same Diff / Side by side / Slider viewer as a failure.
    await Promise.all([
      testInfo.attach(`${id}-expected.png`, {
        body: leaderRender.screenshot,
        contentType: 'image/png',
      }),
      testInfo.attach(`${id}-actual.png`, {
        body: followerRender.screenshot,
        contentType: 'image/png',
      }),
      diff.sameSize &&
        testInfo.attach(`${id}-diff.png`, { body: diff.png, contentType: 'image/png' }),
    ])
  }

  async close() {
    await Promise.all([this.leader.page.context().close(), this.follower.page.context().close()])
  }

  /**
   * Basic auth goes to `origin` only: on the API gateway it would make the app's CORS requests
   * fail (see playwright.config.mts). It is a routed header, not `httpCredentials`: answering the
   * 401 challenge left `page.goto` with no response at all on dev and staging (Playwright 1.65,
   * 2026-12-04), while the same credentials as a header load at once.
   */
  private static async openEnv(browser: Browser, origin: string): Promise<Env> {
    const context = await browser.newContext({ viewport: VIEWPORT })
    if (process.env.BASIC_AUTH_USER) {
      const credentials = `${process.env.BASIC_AUTH_USER}:${process.env.BASIC_AUTH_PASS || ''}`
      const authorization = `Basic ${Buffer.from(credentials).toString('base64')}`
      await context.route(`${origin}/**`, (route) =>
        route.continue({ headers: { ...route.request().headers(), authorization } })
      )
    }
    const page = await context.newPage()
    await disableWelcomePopups(page)
    return { origin: new URL(origin).origin, page }
  }

  /**
   * Opens `path` on `env`'s origin with a full page load, waits for the map, and screenshots it.
   * The spinner mounts busy (`aria-busy` stays true until deck has layers), so waiting for it to
   * appear and then go idle covers the whole load: no observer has to be set up before the
   * navigation, as `waitForMapLoadCycle` needs, and none is lost with the reload.
   */
  private static async render(env: Env, path: string): Promise<EnvRender> {
    const target = new URL(appPath(path), env.origin)
    target.searchParams.set('skipColorDomainSampling', 'true')
    await env.page.goto(target.href, {
      waitUntil: 'domcontentloaded',
      timeout: TIMEOUTS.LONG,
    })
    // A workspace that is missing or private on this env renders an error and its map never goes
    // idle, so the map load races the error. The losing promise is left to settle alone.
    const mapLoaded = (async () => {
      await expect(spinner(env)).toBeAttached({ timeout: TIMEOUTS.LONG })
      await waitForMapIdle(env.page, { timeout: IDLE_TIMEOUT_MS })
      return 'map' as const
    })()
    mapLoaded.catch(() => {})
    const workspaceFailed = workspaceError(env)
      .waitFor({ state: 'visible', timeout: IDLE_TIMEOUT_MS })
      .then(
        () => 'error' as const,
        () => new Promise<never>(() => {})
      )
    if ((await Promise.race([mapLoaded, workspaceFailed])) === 'error') {
      const error = (await workspaceError(env).textContent()) ?? 'workspace error'
      return { status: 'error', error }
    }

    await env.page.waitForTimeout(RENDER_SETTLE_MS)
    const screenshot = await env.page.screenshot({ animations: 'disabled', caret: 'hide' })
    return { status: 'map', screenshot }
  }
}

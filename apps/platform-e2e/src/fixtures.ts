/* eslint-disable @eslint-react/rules-of-hooks -- Playwright fixture `use`, not a React hook */
import { test as base } from 'playwright/test'

import { setLowResActivityTiles } from './helpers/map'
import { disableWelcomePopups } from './helpers/modals'
import { TestUserLock } from './helpers/test-user-lock'
import { deleteUserResources, getCreatedUserResourceUrl } from './helpers/user-resources'
import { LoginPage } from './pages/LoginPage'
import { MapPage } from './pages/MapPage'
import { ReportPage } from './pages/ReportPage'
import { SearchPage } from './pages/SearchPage'
import { WorkspacePage } from './pages/WorkspacePage'

export const test = base.extend<{
  loginPage: LoginPage
  mapPage: MapPage
  reportPage: ReportPage
  searchPage: SearchPage
  workspacePage: WorkspacePage
  testUserLock: TestUserLock
  welcomePopupsDisabled: void
  lowResActivityTiles: void
  userResourcesCleanup: void
  webkitLoginBasicAuth: void
}>({
  // On basic-auth envs WebKit cannot finish the SSO login. The gateway's form POST
  // redirects (302) to /platform/login with `access-token` appended last; the app answers with its
  // canonical-search redirect (307, router.tsx sorts the params), and WebKit replays that 307 as a
  // POST that never answers the basic-auth challenge: the popup gets a 401, the user stays a guest.
  // Chromium and Firefox replay a GET. Requests inside a redirect chain cannot be routed, so this
  // routes the chain's first request (the gateway POST) and sends WebKit to the canonical URL with
  // one GET, which authenticates normally, so the 307 never happens. WebKit cannot be fulfilled
  // with a redirect status, so a page navigates instead; `route.fetch` already stored the
  // gateway's session cookies in the context.
  webkitLoginBasicAuth: [
    async ({ context, browserName, baseURL, httpCredentials }, use) => {
      if (browserName === 'webkit' && baseURL && httpCredentials) {
        const appOrigin = new URL(baseURL).origin
        await context.route(
          (url) => url.pathname.endsWith('/v3/auth/login'),
          async (route) => {
            const response = await route.fetch({ maxRedirects: 0 })
            const location = response.headers()['location']
            const target = location ? new URL(location, route.request().url()) : undefined
            if (!target || target.origin !== appOrigin) {
              return route.fulfill({ response })
            }
            target.searchParams.sort()
            await route.fulfill({
              status: 200,
              contentType: 'text/html',
              body: `<script>location.replace(${JSON.stringify(target.href)})</script>`,
            })
          }
        )
      }
      await use()
    },
    { auto: true },
  ],
  // The test user is shared by every run, so whatever a spec creates (datasets, workspaces,
  // reports, vessel groups) is deleted after it, passed or failed. A fixture rather than an
  // afterAll hook because it needs the test's logged-in `page`. A killed run still leaves its
  // resources behind, which is why specs also give them unique names.
  // Depends on `testUserLock` so the lock is released only after the deletes, which use the
  // user's token: another test logging in meanwhile would invalidate it.
  userResourcesCleanup: [
    async ({ page, testUserLock: _testUserLock }, use) => {
      const created: Promise<string | undefined>[] = []
      page.on('response', (response) => {
        created.push(
          getCreatedUserResourceUrl(response).catch((error: Error) => {
            console.warn(`Cannot track created resource ${response.url()}: ${error.message}`)
            return undefined
          })
        )
      })
      await use()
      const urls = (await Promise.all(created)).filter((url): url is string => !!url)
      await deleteUserResources(page, urls)
    },
    { auto: true },
  ],
  welcomePopupsDisabled: [
    async ({ page }, use) => {
      await disableWelcomePopups(page)
      await use()
    },
    { auto: true },
  ],
  lowResActivityTiles: [
    async ({ page }, use) => {
      await setLowResActivityTiles(page)
      await use()
    },
    { auto: true },
  ],
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured first argument
  testUserLock: async ({}, use, testInfo) => {
    const lock = new TestUserLock(testInfo)
    try {
      await use(lock)
    } finally {
      await lock.release()
    }
  },
  loginPage: async ({ page, context, testUserLock }, use) => {
    await use(new LoginPage(page, context, testUserLock))
  },
  mapPage: async ({ page }, use) => {
    await use(new MapPage(page))
  },
  reportPage: async ({ page }, use) => {
    await use(new ReportPage(page))
  },
  searchPage: async ({ page }, use) => {
    await use(new SearchPage(page))
  },
  workspacePage: async ({ page }, use) => {
    await use(new WorkspacePage(page))
  },
})

export { expect } from 'playwright/test'

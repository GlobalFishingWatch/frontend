import { test } from '../fixtures'
import { MAP_PATH, USER_PATH } from '../paths'
import { feature, TAGS } from '../tags'

test.describe('from the map', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(USER_PATH)
  })
  test(
    'Login - should allow a user to log in and log out',
    {
      tag: [TAGS.SMOKE],
      annotation: feature('General → Login → Log in and log out, synced across tabs'),
    },
    async ({ loginPage, page }) => {
      await page.goto(USER_PATH)

      await loginPage.login()
      await loginPage.expectUserVisible()

      await loginPage.logout()
      await loginPage.expectGuest()
    }
  )

  test(
    'Login - should persist the session across a reload (server-side)',
    {
      tag: [TAGS.EXTENDED],
      annotation: feature(
        'General → Login → Session survives a reload and refreshes an expired access token'
      ),
    },
    async ({ loginPage, page }) => {
      await loginPage.login()

      await page.reload()

      await loginPage.expectLoggedIn()
      await loginPage.openUserPanel()
      await loginPage.expectUserVisible()
    }
  )

  test(
    'Login - should refresh an expired access token on reload (SSR)',
    {
      tag: [TAGS.EXTENDED],
      annotation: feature(
        'General → Login → Session survives a reload and refreshes an expired access token'
      ),
    },
    async ({ loginPage }) => {
      await loginPage.login()

      // Simulate an expired access token while the refresh token survives.
      await loginPage.clearUserToken()

      await loginPage.expectUserTokenCleared()
      await loginPage.expectRefreshTokenPresent()

      await loginPage.reload()

      await loginPage.expectLoggedIn()
      await loginPage.expectUserTokenPresent()
    }
  )

  test(
    'Login - should fall back to the guest user when cookies are cleared',
    { tag: [TAGS.EXTENDED] },
    async ({ loginPage }) => {
      await loginPage.login()

      await loginPage.clearCookies()
      await loginPage.reload()

      await loginPage.expectGuest()
    }
  )

  test(
    'Login - should sync login across tabs',
    { annotation: feature('General → Login → Log in and log out, synced across tabs') },
    async ({ loginPage }) => {
      const newTabPage = await loginPage.newTab()
      await newTabPage.expectGuest()

      await loginPage.login()

      await newTabPage.expectLoggedIn()
      await newTabPage.close()
    }
  )

  test(
    'Login - should sync logout across tabs',
    { annotation: feature('General → Login → Log in and log out, synced across tabs') },
    async ({ loginPage }) => {
      await loginPage.login()

      const newTabPage = await loginPage.newTab()
      await newTabPage.expectLoggedIn()

      await loginPage.openUserPanel()
      await loginPage.logout()
      await loginPage.expectGuest()

      await newTabPage.expectGuest()
      await newTabPage.close()
    }
  )

  test('Login - a tab opened after a token rotation resolves the rotated session', async ({
    loginPage,
  }) => {
    await loginPage.login()

    await loginPage.clearUserToken()

    await loginPage.expectUserTokenCleared()
    await loginPage.expectRefreshTokenPresent()

    await loginPage.reload()
    await loginPage.expectLoggedIn()

    const newTabPage = await loginPage.newTab()
    await newTabPage.expectLoggedIn()
    await newTabPage.openUserPanel()
    await newTabPage.expectUserVisible()
    await newTabPage.close()
  })

  test('Login - should reject invalid credentials', async ({ loginPage }) => {
    await loginPage.loginExpectingFailure('wrong-password')

    await loginPage.expectGuest()
    await loginPage.expectUserTokenCleared()
  })

  test('Login - should stay guest after cancelling, then succeed on retry', async ({
    loginPage,
  }) => {
    await loginPage.cancelLogin()

    await loginPage.expectGuest()
    await loginPage.expectUserTokenCleared()

    await loginPage.login()
    await loginPage.expectLoggedIn()
  })

  test('Login - should fall back to guest when the refresh token is cleared', async ({
    loginPage,
  }) => {
    await loginPage.login()

    await loginPage.clearUserToken()
    await loginPage.clearRefreshToken()

    await loginPage.expectUserTokenCleared()
    await loginPage.expectRefreshTokenCleared()

    await loginPage.reload()

    await loginPage.expectGuest()
  })

  test('Login - should clear the session on logout even without a refresh token', async ({
    loginPage,
  }) => {
    await loginPage.login()

    await loginPage.clearRefreshToken()

    await loginPage.openUserPanel()
    await loginPage.logout()

    await loginPage.expectGuest()
    await loginPage.expectUserTokenCleared()
  })

  test('Login - concurrent refreshes from two tabs both resolve within the grace window', async ({
    loginPage,
  }) => {
    await loginPage.login()

    const newTabPage = await loginPage.newTab()
    await newTabPage.expectLoggedIn()

    await loginPage.clearUserToken()
    await loginPage.expectUserTokenCleared()
    await loginPage.expectRefreshTokenPresent()

    await Promise.all([loginPage.reload(), newTabPage.reload()])

    await loginPage.expectLoggedIn()
    await newTabPage.expectLoggedIn()
    await loginPage.expectUserTokenPresent()

    await newTabPage.close()
  })

  test('Login - logout should also end the gateway SSO session', async ({ loginPage }) => {
    await loginPage.login()
    await loginPage.expectGatewaySessionPresent()

    await loginPage.openUserPanel()
    const settingsUrl = await loginPage.getSettingsUrl()

    await loginPage.logout()

    await loginPage.expectGuest()
    await loginPage.expectUserTokenCleared()
    await loginPage.expectGatewaySessionCleared()

    await loginPage.expectSettingsRequiresLogin(settingsUrl)
  })

  test('Login - a session ended on the gateway settings page logs the app out', async ({
    loginPage,
  }) => {
    await loginPage.login()
    await loginPage.openUserPanel()

    await loginPage.emitGatewaySessionEnded()

    await loginPage.expectGuest()
    await loginPage.expectUserTokenCleared()
    await loginPage.expectRefreshTokenCleared()
  })

  test('Login - should log in in the same tab when popups are blocked', async ({ loginPage }) => {
    await loginPage.loginWithPopupsBlocked()

    await loginPage.expectLoggedIn()
    await loginPage.expectUserTokenPresent()
    await loginPage.openUserPanel()
    await loginPage.expectUserVisible()
  })

  test('Login - a fresh visit is a guest and the app is usable', async ({ loginPage, page }) => {
    await page.goto(MAP_PATH)
    await loginPage.expectGuest()
    await loginPage.expectAppReady()
  })
})

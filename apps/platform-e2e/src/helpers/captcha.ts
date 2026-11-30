import type { BrowserContext } from 'playwright/test'

// Cloudflare's dummy token format
const E2E_CAPTCHA_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX'

/**
 * Replaces the Turnstile script with a stub that solves every widget at once. Headless browsers
 * get the interactive challenge, which blocked logged-in specs behind the
 * "Confirm you're human" modal whenever the session was refreshed in the browser
 */
export async function stubTurnstile(context: BrowserContext) {
  await context.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
        window.turnstile = {
          render: (container, options) => {
            setTimeout(() => options.callback(${JSON.stringify(E2E_CAPTCHA_TOKEN)}))
            return 'e2e-turnstile'
          },
          remove: () => {},
        }
        window.onTurnstileLoad?.()
      `,
    })
  )
}

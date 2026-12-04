import { createServerFn } from '@tanstack/react-start'

import { getIsUnauthorizedError, GFWAPI, isCaptchaError } from '@globalfishingwatch/api-client'
import type { UserData } from '@globalfishingwatch/api-types'

import { USER_REFRESH_TOKEN_COOKIE_KEY } from 'features/app/app.config'
import type { Tokens } from 'server/auth.server'
import { clearAuthCookies, refreshAuthTokens, setAuthCookies } from 'server/auth.server'
import { SSR_HEADERS } from 'server/ssr-headers.server'

// Turnstile's longest token, printable ASCII only: it goes into a gateway request header
const CAPTCHA_TOKEN_REGEX = /^[\x21-\x7e]{1,2048}$/

export const loginServerFn = createServerFn({ method: 'POST' })
  .validator((data: { accessToken?: string | null }) => data)
  .handler(async ({ data }): Promise<UserData | null> => {
    if (!data.accessToken) return null
    const { setCookie } = await import('@tanstack/react-start/server')
    try {
      const tokens = await GFWAPI.exchangeAccessToken(data.accessToken, SSR_HEADERS)
      setAuthCookies(setCookie, tokens)
      return GFWAPI.fetchUser({ token: tokens.token, headers: SSR_HEADERS })
    } catch (e) {
      console.error('Failed to exchange access token', e)
      throw e
    }
  })

// The captcha token is solved in the browser, the gateway protects the refresh route with it
export const refreshTokenServerFn = createServerFn({ method: 'POST' })
  .validator((data: { captchaToken?: unknown } = {}): { captchaToken?: string } => {
    const { captchaToken } = data
    if (
      captchaToken !== undefined &&
      (typeof captchaToken !== 'string' || !CAPTCHA_TOKEN_REGEX.test(captchaToken))
    ) {
      throw new Error('Invalid captcha token')
    }
    return { captchaToken }
  })
  .handler(async ({ data }): Promise<Tokens> => {
    const { getCookie, setCookie } = await import('@tanstack/react-start/server')
    try {
      return await refreshAuthTokens({
        refreshToken: getCookie(USER_REFRESH_TOKEN_COOKIE_KEY),
        setCookie,
        fromBrowser: { captchaToken: data.captchaToken },
      })
    } catch (e) {
      const error = e as { status?: number; message?: string }
      if (error?.status === 401 && !isCaptchaError(error)) {
        const sessionError = new Error('Invalid refresh token') as Error & { status: number }
        sessionError.status = 401
        throw sessionError
      }
      throw e
    }
  })

export const hasRefreshTokenServerFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<boolean> => {
    const { getCookie } = await import('@tanstack/react-start/server')
    return Boolean(getCookie(USER_REFRESH_TOKEN_COOKIE_KEY))
  }
)

export const clearAuthCookiesServerFn = createServerFn({ method: 'POST' }).handler(
  async (): Promise<boolean> => {
    const { setCookie } = await import('@tanstack/react-start/server')
    clearAuthCookies(setCookie)
    return true
  }
)

export const logoutServerFn = createServerFn({ method: 'POST' }).handler(
  async (): Promise<boolean> => {
    const { getCookie, setCookie } = await import('@tanstack/react-start/server')
    const refreshToken = getCookie(USER_REFRESH_TOKEN_COOKIE_KEY)
    try {
      if (refreshToken) {
        await GFWAPI.revokeRefreshToken(refreshToken, SSR_HEADERS)
      }
    } catch (e) {
      // 401 means the refresh token is already invalid/revoked on the gateway — the
      // local session is still cleared below. Only warn on unexpected failures.
      if (!getIsUnauthorizedError(e as { status?: number })) {
        console.warn('Logout gateway call failed', e)
      }
    } finally {
      clearAuthCookies(setCookie)
    }
    return true
  }
)

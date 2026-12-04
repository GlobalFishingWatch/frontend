import * as Sentry from '@sentry/tanstackstart-react'

// Copied raw into .output/server, so it can only import what Nitro traces there (the Sentry SDK).
// Mirrors CAPTCHA_ERRORS in libs/api-client/src/utils/errors.ts; keep the two in step.
const CAPTCHA_ERROR = /invalid captcha|captcha verification unavailable/

Sentry.init({
  dsn: 'https://f093e15df0145c6c0b1b9afe8f15fdba@o4510353401577472.ingest.us.sentry.io/4510462762942464',
  tracesSampleRate: 0.1,
  dataCollection: { userInfo: true, httpBodies: [] },
  ignoreErrors: [
    /Aborted due to condition callback returning false/,
    /No refresh token/,
    /Invalid refresh token/,
  ],
  // A 401 is expected control flow, not a bug: a missing, expired or revoked session
  // (FRONTEND-ZJ). Every consumer falls back to the guest user. A rejected captcha is also a
  // 401 but means Turnstile or the gateway is misbehaving, so it is still reported.
  beforeSend: (event, hint) => {
    const error = hint.originalException
    return error?.status === 401 && !CAPTCHA_ERROR.test(error.message ?? '') ? null : event
  },
})

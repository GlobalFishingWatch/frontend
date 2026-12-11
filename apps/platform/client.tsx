import { startTransition, StrictMode } from 'react'
import { hydrateRoot } from 'react-dom/client'
import {
  getClient as getSentryClient,
  init as sentryInit,
  lazyLoadIntegration as lazyLoadSentryIntegration,
} from '@sentry/tanstackstart-react'
import { StartClient } from '@tanstack/react-start/client'

import { createCookieTokenStorage, GFWAPI } from '@globalfishingwatch/api-client'

import { clientEnv } from 'data/env'
import { afterPageSettled } from 'features/app/after-page-settled'
import { USER_TOKEN_COOKIE_KEY } from 'features/app/app.config'
import {
  clearAuthCookiesServerFn,
  hasRefreshTokenServerFn,
  refreshTokenServerFn,
} from 'server/auth.serverfn'
import { getLocalStorageItem, removeLocalStorageItem, setLocalStorageItem } from 'utils/dom'

import 'utils/polyfills'

const AUTH_RESET_VERSION = '2026-06-ssr-cookies'
try {
  if (getLocalStorageItem('GFW_AUTH_RESET') !== AUTH_RESET_VERSION) {
    removeLocalStorageItem('GFW_API_USER_TOKEN')
    removeLocalStorageItem('GFW_API_USER_REFRESH_TOKEN')
    setLocalStorageItem('GFW_AUTH_RESET', AUTH_RESET_VERSION)
  }
} catch {
  // localStorage unavailable (private mode / blocked) — nothing to clean up.
}

GFWAPI.configure({
  tokenStorage: createCookieTokenStorage(USER_TOKEN_COOKIE_KEY),
  refreshStrategy: (captchaToken) => refreshTokenServerFn({ data: { captchaToken } }),
  sessionInvalidateStrategy: () => clearAuthCookiesServerFn(),
  hasRefreshTokenStrategy: () => hasRefreshTokenServerFn(),
})

// A failed dynamic import usually means the deployed assets changed between deploys
window.addEventListener('vite:preloadError', () => {
  window.location.reload()
})

sentryInit({
  dsn: 'https://f093e15df0145c6c0b1b9afe8f15fdba@o4510353401577472.ingest.us.sentry.io/4510462762942464',
  enabled: import.meta.env.PROD,
  environment: clientEnv.VITE_WORKSPACE_ENV || 'unknown',
  // RTK aborted errors doesn't need to be sent
  ignoreErrors: [
    /Aborted due to condition callback returning false/,
    /^Script error\.?$/,
    /^uncaught exception: undefined$/,
    /WeakRef is not defined/,
    // GPU blocklisted/disabled or out of contexts. deck.gl rethrows it from an internal promise we
    // cannot catch; DeckGLWrapper's onError shows the user a message instead (FRONTEND-G5, FRONTEND-XM).
    /Failed to create WebGL context/,
    // Injected by the Google app's in-app browser on iOS, not our code (FRONTEND-ZN).
    /window\.webkit\.messageHandlers/,
    // Injected by the SnapTube Android app's WebView bridge, not our code (FRONTEND-YT).
    /Java bridge method invocation error/,
    // Ad/push SDK injected by an extension or adware; our HTML and GTM never load it (FRONTEND-105).
    /notifadz\.com/,
    // Injected by iOS host apps' in-app browsers (e.g. the Google app); we never use it (FRONTEND-ZN)
    /webkit\.messageHandlers/,
  ],
  dataCollection: { userInfo: true, httpBodies: [] },
  tracesSampleRate: 0.1,
  denyUrls: [/googletagmanager\.com/, /google-analytics\.com/, /\/gtm-extras\//],
  // Drop errors thrown outside a .js file: code injected by extensions or host WebViews shows up
  // as `<anonymous>` (FRONTEND-YA, FRONTEND-YQ) or as the page URL itself (Google iOS app,
  // FRONTEND-Z1). Only the throw site (last frame) counts: Sentry's own rAF/timer wrappers add a
  // .js frame below injected code (FRONTEND-10H). Our bundle always runs from .js assets.
  beforeSend(event) {
    // Third-party proxies/scrapers re-host and rewrite our pages and bundle (FRONTEND-10J), so their
    // errors are not ours. A local prod build is dropped too, which is fine.
    if (!/(^|\.)globalfishingwatch\.org$/.test(window.location.hostname)) {
      return null
    }
    const frames = event.exception?.values?.at(-1)?.stacktrace?.frames
    const throwSite = frames?.at(-1)
    if (throwSite && !/\.m?js(\?|#|$)/.test(throwSite.filename ?? '')) {
      return null
    }
    return event
  },
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 1.0,
})

if (import.meta.env.PROD) {
  const loadSentryReplay = () => {
    void Promise.all([
      // The canvas integration must be registered before replayIntegration, otherwise replay starts
      // recording without canvas support and the deck.gl map shows up as an empty box.
      lazyLoadSentryIntegration('replayCanvasIntegration'),
      lazyLoadSentryIntegration('replayIntegration'),
    ])
      .then(([replayCanvasIntegration, replayIntegration]) => {
        const client = getSentryClient()
        client?.addIntegration(replayCanvasIntegration({ quality: 'low' }))
        client?.addIntegration(
          replayIntegration({
            maskAllText: false,
            blockAllMedia: false,
          })
        )
      })
      .catch(() => {
        // Replay is best-effort telemetry; losing it must never surface to the user or to Sentry.
      })
  }
  afterPageSettled(loadSentryReplay)
}

const hydrate = () => {
  startTransition(() => {
    hydrateRoot(
      document,
      <StrictMode>
        <StartClient />
      </StrictMode>
    )
  })
}

// The client entry is an async module script rendered by <Scripts /> in <head>, so a cached bundle
// can run before the streamed HTML reaches <body>. React's root hydration reads
// document.body.firstChild and crashes on a null body (FRONTEND-YH). In that race, wait for the
// parser; otherwise hydrate straight away as before.
if (document.body) {
  hydrate()
} else {
  document.addEventListener('DOMContentLoaded', hydrate, { once: true })
}

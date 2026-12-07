---
name: third-party-after-page-settled
description: Third-party scripts (GTM/gtag, Sentry Replay) load through afterPageSettled, not requestIdleCallback, so they stay out of the LCP window
paths:
  - 'apps/platform/features/app/after-page-settled.ts'
  - 'apps/platform/features/app/analytics.hooks.ts'
  - 'apps/platform/client.tsx'
  - 'libs/react-hooks/src/use-analytics/**'
---

# Third-party scripts wait for `afterPageSettled`

GTM + gtag (~316 KB) and Sentry Replay (~52 KB) start from `afterPageSettled`
(`features/app/after-page-settled.ts`): the first interaction or 4s, then an idle moment.
`useAnalyticsInit` requires it as `deferInit`, so the lib has no scheduling of its own. Sentry Replay
calls it directly in `client.tsx`; it no longer waits for the workspace to be ready.

**Why:** with the default workspace preloaded on the server, hydration ends ~1s before LCP (the
welcome modal image, ~2.1s on dev as of 2026-12-07). A plain `requestIdleCallback` fired in that
gap, so the scripts loaded at 1.4–1.9s and competed with the modal and the first map tiles.

**How to apply:**

- A new third-party or telemetry script uses `afterPageSettled`, not `requestIdleCallback`.
- Events tracked before init are not lost: react-ga4 pushes them to `dataLayer`. The `general`
  pageview fires only after init, so visits that leave within ~4s without interacting are not
  counted.
- Safari 15 has no `requestIdleCallback`; the helper falls back to `setTimeout`.

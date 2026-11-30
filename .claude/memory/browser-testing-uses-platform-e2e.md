---
name: browser-testing-uses-platform-e2e
description: All browser/Playwright testing in this repo must go through apps/platform-e2e, never an ad-hoc Playwright setup
---

# Browser testing always starts from `apps/platform-e2e`

Any time browser automation is needed — verifying a UI change, driving the map, taking
screenshots, reproducing a bug in a real browser — use the **`platform-e2e`** project as the
base. Do not stand up a standalone Playwright script, a new config, a throwaway `npx playwright`
invocation, or an MCP browser session pointed at a hand-rolled URL.

**Why:** `platform-e2e` already carries the whole setup, and re-deriving it wastes time and gets
details wrong:

- `playwright.config.mts` — `baseURL` is **origin only** (`http://localhost:3003`); tests navigate
  via `src/paths.ts` (`appPath()` / `MAP_PATH`) because absolute paths like `/platform/map`
  replace the URL path, so `/platform` cannot live in `baseURL`.
- `httpCredentials` is set **only** when `BASIC_AUTH_USER` exists. Setting it unconditionally makes
  the context credentialed and breaks the app's cross-origin API-gateway requests and the
  guest/login flow against a local dev server. This trap is already handled here.
- Browser matrix is env-driven (`PLAYWRIGHT_BROWSER=all|chromium,firefox|…`), 3-minute test
  timeout, 30s expect timeout, trace/screenshot/video on failure, `maxDiffPixelRatio: 0.01`,
  `snapshotPathTemplate` → `__screenshots__/`.
- `test:local`, `screenshots` and every `test-ci--*` task depend on `platform:start` with
  `waitFor: "ready"`, inferred from `webServer.command` (`pnpm nx run platform:start`). Nx boots the
  dev server (port 3003) and holds Playwright until Vite listens (`nxReadySignal()` in `vite.config.ts`).
  The smoke `test` target opts out (`dependsOn: []`). See [[split-e2e-directives]].
  Pass Playwright flags after `--`: `pnpm nx test:local platform-e2e -- --grep "<name>"` — a bare
  `--project` is read by Nx, not Playwright. Pick the browser with `PLAYWRIGHT_BROWSER=chromium`.
- Existing helpers to reuse instead of rewriting: `src/helpers/hydration.ts` (SSR hydration wait),
  `src/helpers/map.ts`, `src/helpers/modals.ts`, `src/helpers/timeouts.ts`,
  `src/pages/LoginPage.ts`, `src/tags.ts` (`@smoke` / `@extended`).
- `.env` next to the config supplies base URL and basic-auth secrets.

Test files must match `*.e2e.spec.(ts|tsx)` under `src/` or Playwright ignores them.

**How to apply:**

| Need                        | Command                                                      |
| --------------------------- | ------------------------------------------------------------ |
| Full run (server running)   | `pnpm nx test platform-e2e`                                  |
| Run + auto-start dev server | `pnpm nx test:local platform-e2e`                            |
| Headed / UI mode            | `pnpm nx test:local:headed platform-e2e` (or `:ui`)          |
| One spec                    | add `--grep "<name>"`                                        |
| Screenshots                 | `pnpm nx screenshots platform-e2e` (`:update` to rebaseline) |
| Screenshot report           | `pnpm nx screenshots:report platform-e2e`                    |
| HTML report (any run)       | `pnpm nx show-report platform-e2e`                           |

New browser check → add a spec under `apps/platform-e2e/src/tests/`, reuse the fixtures and
helpers, tag it. Ad-hoc interactive poking (Playwright MCP) is fine, but point it at the dev server
on 3003 and reuse `src/paths.ts` URL shapes; anything worth keeping becomes a spec here.

Vitest is not an alternative — see [[platform-testing]].

## Turnstile is stubbed in every spec (since 2026-11-27)

Headless Chromium gets Cloudflare's interactive challenge, so logged-in specs stalled behind the
"Confirm you're human" modal whenever the session refreshed in the browser. That happens in the
map, report, workspace and user specs too, not only `LoginFlow` (measured 2026-11-27: 10 widget
loads in one full run). `GFWAPI` solves the widget in
the browser before the request leaves, so the block is client-side. `src/fixtures.ts` applies
`helpers/captcha.ts#stubTurnstile` as an auto fixture: it serves a fake `api.js` that solves every
widget at once.

If a spec starts failing with `invalid captcha` while the stub is active, ask the API team.
Do not add a captcha exemption for the test user on your own.

## Anything that auto-opens on first visit must be added to `disableWelcomePopups`

`src/fixtures.ts` applies `helpers/modals.ts#disableWelcomePopups` as an **auto** fixture, so every
spec starts with the welcome/hint localStorage keys pre-dismissed. A new first-visit UI that is not
listed there opens in all ~30 specs at once and shifts the layout they assert on — the failures look
unrelated to the feature that caused them.

Added 2026-08-31 with the map onboarding modal — a side panel until 2026-09-02 (`OnboardingPanelDismissed`, set to the string
`'true'` because `usehooks-ts`' `useLocalStorage` JSON-encodes). A spec that tests such a panel opts
back in with its own `page.addInitScript` — init scripts run in registration order, so one added in
the test body wins over the fixture's (`src/tests/OnboardingModal.e2e.spec.ts`).

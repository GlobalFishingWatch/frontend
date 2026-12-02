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
- `test:local`, `screenshots:local` and every `e2e-ci--*` task depend on `platform:serve` with
  `waitFor: "ready"`, inferred from `webServer.command` (`pnpm nx run platform:serve`). Since
  2026-12-01 that is the **production build** (`build:app`, cached), served by
  `scripts/serve-ssr.mjs` on port 3003. Before, it was the Vite dev server (`platform:start`), with
  `i18n:watch` and `i18n-labels:serve` running alongside it. `serve`'s `readyWhen` matches nitro's
  `➜ Listening on:` line. A dev server already on 3003 makes `serve` fail with EADDRINUSE, so stop
  it first. After an app edit, the first run rebuilds (~45s); later runs hit the cache.
  The smoke `e2e` and production `screenshots` targets opt out (`dependsOn: []`; see below).
  See [[split-e2e-directives]].
  Pass Playwright flags after `--`: `pnpm nx test:local platform-e2e -- --grep "<name>"` — a bare
  `--project` is read by Nx, not Playwright. Pick the browser with `PLAYWRIGHT_BROWSER=chromium`.
- Existing helpers to reuse instead of rewriting: `src/helpers/hydration.ts` (SSR hydration wait),
  `src/helpers/map.ts`, `src/helpers/modals.ts`, `src/helpers/timeouts.ts`,
  `src/pages/LoginPage.ts`, `src/tags.ts` (`@smoke` / `@extended`).
- `.env` next to the config supplies base URL and basic-auth secrets.

Test files must match `*.e2e.spec.(ts|tsx)` under `src/` or Playwright ignores them.

**How to apply:**

| Need                        | Command                                                        |
| --------------------------- | -------------------------------------------------------------- |
| Full run (server running)   | `pnpm nx e2e platform-e2e`                                     |
| Run + auto-start dev server | `pnpm nx test:local platform-e2e`                              |
| Headed / UI mode            | `pnpm nx test:local:headed platform-e2e` (or `:ui`)            |
| One spec                    | add `--grep "<name>"`                                          |
| Screenshots of production   | `pnpm nx screenshots platform-e2e` (`-c update` to rebaseline) |
| Screenshots of local build  | `pnpm nx screenshots:local platform-e2e` (`-c update` first)   |
| Screenshot report           | `pnpm nx screenshots:report platform-e2e`                      |
| HTML report (any run)       | `pnpm nx show-report platform-e2e`                             |
| CI run's report (encrypted) | `pnpm nx ci-report platform-e2e --run=<run id>`                |

## Two screenshot targets: production and the local build

The URLs in `screenshots.config.ts` are absolute production URLs, so a screenshot run has two
possible subjects (split on 2026-12-01):

- **`screenshots`** photographs **production** and compares against the committed
  `__screenshots__/*.png`. It starts no server: `dependsOn: []`, and `playwright.config.mts`
  drops `webServer` when `PLAYWRIGHT_SCREENSHOTS` is set without `SCREENSHOTS_BASE_URL`. It
  monitors production and cannot check a code change. Before the split it booted
  `platform:start` and never loaded it, so a deck.gl 10 comparison came back byte-identical.
- **`screenshots:local`** first runs `platform:serve`, which builds the app (`build:app`) and starts
  the production SSR server on **:3003**, the same server the e2e specs use. It waits for that server's `Listening on` line
  (`readyWhen`), and the spec then swaps each URL's origin for `SCREENSHOTS_BASE_URL`. The baselines
  are in `__screenshots__/local/`, which is gitignored. They are renders of your build against the
  dev API, so they never match the production PNGs and belong to one machine.
  To compare two builds, run `-c update` on the before state, then run without `-c update` on the
  after state.

`serve-ssr.mjs` kills any running
`.output/server/index.mjs` on startup, so never run two of these at once, even from different
checkouts.

A second `nx run platform:serve` in the same workspace can exit without starting anything. `serve`
is a continuous task, so when another Nx process in that workspace already runs it, Nx prints
`Waiting for platform:serve in another nx process`, attaches to that process, reports
`Successfully ran target serve` and exits. No new server starts. The cached-build summary on the
same output (`19 out of 20 tasks` from cache) makes it look like `serve` was replayed from cache,
but it was not. `cache: false` would change nothing. The other process may no longer serve
anything: a `serve` started in another checkout kills its server through the `pkill` above, and
Nx still treats the task as running (seen 2026-12-01 while benchmarking three builds in sibling
worktrees). Before you trust a run, check that its output has a `Listening on` line. If it has
the waiting line instead, stop the other Nx process first.

Expect heatmap color-scale noise even with `skipColorDomainSampling=true`. On 2026-12-01, the same
9.4.2 build compared against its own fresh capture gave different legend steps on niue, panama and
guyana from one run to the next, so cells moved between color bins. A heatmap-only diff with the
same cells and a different legend is not a regression. Re-run the page on both builds before you
attribute it.

Until 2026-12-01 `skipColorDomainSampling=true` did the opposite of its name: it _forced_ the 5%
sample (`features.length > MAX_RAMP_VALUES || skipColorDomainSampling`). It now builds the domain
from every cell. That removes sampling, not the noise: the debounced domain still runs over
whichever tiles have loaded at that moment, and on the `default` map the same build still passed
and failed on legend steps alone, with identical map pixels.

New browser check → add a spec under `apps/platform-e2e/src/tests/`, reuse the fixtures and
helpers, tag it. Ad-hoc interactive poking (Playwright MCP) is fine, but point it at the dev server
on 3003 and reuse `src/paths.ts` URL shapes; anything worth keeping becomes a spec here.

Vitest is not an alternative — see [[platform-testing]].

## Anything that auto-opens on first visit must be added to `disableWelcomePopups`

`src/fixtures.ts` applies `helpers/modals.ts#disableWelcomePopups` as an **auto** fixture, so every
spec starts with the welcome/hint localStorage keys pre-dismissed. A new first-visit UI that is not
listed there opens in all ~30 specs at once and shifts the layout they assert on — the failures look
unrelated to the feature that caused them.

Added 2026-08-31 with the map onboarding modal — a side panel until 2026-09-02 (`OnboardingPanelDismissed`, set to the string
`'true'` because `usehooks-ts`' `useLocalStorage` JSON-encodes). A spec that tests such a panel opts
back in with its own `page.addInitScript` — init scripts run in registration order, so one added in
the test body wins over the fixture's (`src/tests/OnboardingModal.e2e.spec.ts`).

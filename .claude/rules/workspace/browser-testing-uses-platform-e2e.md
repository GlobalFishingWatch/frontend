---
name: browser-testing-uses-platform-e2e
description: Any browser automation (verify UI, screenshots, reproduce a bug) starts from apps/platform-e2e — its config, helpers and commands; never a standalone Playwright setup
---

# Browser testing always starts from `apps/platform-e2e`

Use the **`platform-e2e`** project for any browser automation. Do not write a standalone
Playwright script or config, or point an MCP browser at a hand-rolled URL.

**Why:** its setup already handles traps that are easy to get wrong:

- `baseURL` is origin only (`http://localhost:3003`); navigate with `src/paths.ts`
  (`appPath()` / `MAP_PATH`), because an absolute path replaces the URL path.
- `httpCredentials` is set only when `BASIC_AUTH_USER` exists. Setting it always breaks the app's
  cross-origin API requests and the guest/login flow on a local server.
- `test:local`, `screenshots:local` and every `e2e-ci--*` task depend on `platform:serve`: the
  cached production build (`build:app`) served by `scripts/serve-ssr.mjs` on :3003. A dev server
  already on 3003 makes it fail with EADDRINUSE. The first run after an app edit rebuilds (~45s).
- Reuse `src/helpers/{hydration,map,modals,timeouts}.ts`, `src/pages/LoginPage.ts`, `src/tags.ts`
  (`@smoke` / `@extended`). `.env` next to the config holds base URL and basic-auth secrets.
- Specs must match `src/**/*.e2e.spec.(ts|tsx)`.

**How to apply:**

| Need                        | Command                                                        |
| --------------------------- | -------------------------------------------------------------- |
| Run (server already up)     | `pnpm nx e2e platform-e2e`                                     |
| Run + start the server      | `pnpm nx test:local platform-e2e`                              |
| Headed / UI mode            | `pnpm nx test:local platform-e2e -- --headed` (or `-- --ui`)   |
| One spec                    | `pnpm nx test:local platform-e2e -- --grep "<name>"`           |
| Screenshots of production   | `pnpm nx screenshots platform-e2e` (`-c update` to rebaseline) |
| Screenshots of local build  | `pnpm nx screenshots:local platform-e2e` (`-c update` first)   |
| HTML report                 | `pnpm nx show-report platform-e2e`                             |
| CI run's report (encrypted) | `pnpm nx ci-report platform-e2e --run=<run id>`                |

Pass Playwright flags after `--` (a bare `--project` is read by Nx). Pick the browser with
`PLAYWRIGHT_BROWSER=chromium`.

- `screenshots` photographs **production** and starts no server; it cannot check a code change.
  `screenshots:local` builds and serves your code; its baselines (`__screenshots__/local/`,
  gitignored) belong to one machine. To compare two builds: `-c update` on the before state, then
  run without it on the after state.
- `serve-ssr.mjs` kills any running `.output/server/index.mjs`, so never run two at once, even
  from different checkouts. If `serve` prints `Waiting for platform:serve in another nx process`
  instead of `Listening on`, stop the other Nx process — it may serve nothing, or serve a stale
  build: a server started before the last `build:app` renders HTML that points at deleted chunk
  hashes, so assets 404, React never hydrates, and every spec times out in `waitForHydration`.
- Deployed env (staging): `PLAYWRIGHT_BASE_URL=https://fishing-map.staging.globalfishingwatch.org
pnpm nx e2e platform-e2e` — `e2e`, not `e2e-ci`, which builds and serves local code. Its basic
  auth only works in Chromium with `--disable-http2` (set in the chromium project when
  `BASIC_AUTH_USER` exists); over HTTP/2 the first navigation hangs, then `ERR_ABORTED`.
  WebKit never answers the challenge if `httpCredentials` has an `origin`, so every page is a 401
  "Auth Required."; its project sets credentials without `origin` (as of 2026-12). WebKit also
  replays the app's canonical-search 307 on `/platform/login` as an unauthenticated POST (401), so
  the `webkitLoginBasicAuth` fixture in `src/fixtures.ts` rewrites the gateway's login redirect.
- Heatmap legend steps vary between identical runs. A heatmap-only diff with the same cells and a
  different legend is not a regression; re-run both builds before attributing it.
- Any new UI that auto-opens on first visit must be added to `helpers/modals.ts#disableWelcomePopups`
  (an auto fixture), or it opens in every spec and breaks unrelated assertions. A spec testing it
  opts back in with its own `page.addInitScript`.
- Ad-hoc Playwright MCP poking is fine against :3003 with `src/paths.ts` URL shapes; anything worth
  keeping becomes a spec in `src/tests/`. Vitest is not an alternative ([[platform-testing]]).

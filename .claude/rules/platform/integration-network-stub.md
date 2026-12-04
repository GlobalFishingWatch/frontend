---
name: integration-network-stub
description: Integration specs stub globalThis.fetch and replay recorded API responses — why that seam, the record/replay rules (never record private data), near-match rules, and traps
paths:
  - 'apps/platform/test/**'
  - 'apps/platform/vitest.config.ts'
  - 'apps/platform/scripts/*record*'
  - '.github/workflows/record-integration-fixtures.yml'
---

# Integration specs replay the API through a `fetch` stub

`test/utils/network/mock-network.ts` replaces `globalThis.fetch` in `test/setup/vitest.setup.ts`
before any app module loads. Each API-gateway or jsDelivr request is answered by a handler, then
by a recording in `test/fixtures/api/recorded/` (GET only). A miss stays **pending** and fails the
test when it ends (the app cancels requests it no longer needs, so failing on the spot gave false
leaks). `VITEST_RECORD=true` forwards GETs to the dev API and saves them. Usage:
`apps/platform/test/README.md`.

**Why `fetch`, not `GFWAPI.fetch` or MSW:** `GFWAPI`, loaders.gl, pmtiles, i18next and TanStack
RPC all call the global `fetch`, so one stub covers them and auth/status/protobuf handling stays
real. MSW would add a service worker to a page that already routes modules through Playwright.

**How to apply:**

- **Never record private data.** The recorder skips `private-` URLs, never saves `/auth/tokens*`
  or a logged-in 401, anonymises `/auth/me`. Check the fixture diff before committing.
- **Keys:** path + sorted query (host ignored), `[user]` for logged-in requests (guest and
  logged-in responses differ), hash of `x-workspace-password`. Track requests also get an alias
  without thinning params, used only on an exact miss.
- **Near matches** exist only for timing-dependent requests: 4wings interactions, context
  features, `/dataviews?ids=` batches, and logged-in → guest 200. A batch where no id was ever
  recorded is a miss. Do not widen near matches to data a spec asserts on.
- Unrecorded map tiles get an empty 204. 4wings heatmap tiles are synthetic (`tiles.ts`, data on
  `DATA_DAY` only — filling every day OOMs) but use the API's recorded grid
  (`test/fixtures/api/heatmap-grid/`), because clicks send real cell coordinates.
- Clock: `vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })`; a frozen `Date.now`
  stops `use-debounce`.
- `vitest.config.ts` pins `VITE_PLATFORM_MODE=false` and `VITE_PIPE_DATASET_VERSION=5` via
  `process.env` (recorded URLs carry the pipe version). `vi.mock` of `PLATFORM_MODE` hangs the run.
- Wait, never sleep: `waitForLayersLoaded` needs the loaded state to hold for a settle window.
- **Don't edit `vitest.config.ts` or a spec mid-run**: Vite restarts, the browser session is lost,
  and it looks like a hang in the code under test.
- Recordings refresh weekly via `record-integration-fixtures.yml` (one force-pushed draft PR from
  `chore/integration-fixtures`). `scripts/restore-unchanged-recordings.mjs` reverts noise listed
  in `test/fixtures/api/recording-ignore.json`. Only ignore a field the app never uses as an id or
  to build a request. Local recording is fine for a new spec's PR; CI runs the same checks.

See [[platform-testing]].

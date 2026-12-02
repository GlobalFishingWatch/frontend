---
name: deck-viewstate-url-seed
description: DeckGL must not render before the URL viewport is in viewStateAtom, or deck echoes DEFAULT_VIEWPORT back and overwrites it
---

# Deck echoes its first viewState back, so it must be created with the URL one

`viewStateAtom` starts at `DEFAULT_VIEWPORT` (26/19/1.49) so SSR and client agree, and
`useMapViewStateUrlSync` writes the URL `latitude`/`longitude`/`zoom` into it in a layout effect.
That is one render too late if `DeckGLWrapper` already rendered `<DeckGL viewState={...}>`: deck is
constructed with the default, then fires `onViewStateChange` with its own (stale) viewState ~50ms
later, and the handler writes that back into the atom — silently discarding the deep-linked
viewport. `useMapViewStateUrlSync` therefore returns a `synced` flag and `DeckGLWrapper` renders
`null` until it is true.

**Why:** the clobber was invisible on ordinary map URLs because `fitWorkspaceBounds` re-applies
`urlViewport` after the workspace fetch. It is skipped on report routes
(`!isAreaReportLocation`), so only reports kept the wrong camera — and for a **global** report
(`region-world`, no `areaId` in the path) that is fatal: `useReportAreaInViewport` compares the
camera against `useReportAreaCenter`, `reports-timeseries.hooks` refuses to compute while they
disagree, and the only re-fit runs on the `deckMapJustLoaded` edge, which has already passed. The
report sits on `ReportActivityPlaceholder loading` forever. Found 2026-09-22 on a
`periodComparison` global report that worked on first load and hung on every refresh.

**How to apply:**

- Anything that has to be in the atom before the first paint belongs in that same layout effect,
  ahead of the `synced` flip — not in an effect that runs after deck mounts.
- Don't "fix" a stuck report by loosening `isAreaCenterInViewport` tolerances (1e-6 lon/lat,
  1e-3 zoom, floor-compare for the world). They are tight on purpose; a camera that drifts from
  the fit is the symptom, not the cause.
- Reproduce with `platform-e2e`: load a report URL, `page.reload()`, wait — see
  [[browser-testing-uses-platform-e2e]]. A stuck report shows the placeholder while the map sits
  at 26/19/1.49.

## Second clobber: fitting before deck sizes its canvas (fixed 2026-11-20)

Same symptom, different cause, on an EEZ report refresh. `getMapCoordinatesFromBounds` measures
`#map` from the DOM. Right after deck mounts that canvas still has the HTML default **300×150**
until deck's first `onResize`. `useFitAreaInViewport` fitted in that window (zoom 2.15 instead of
5.38 for Italy), then `useReportAreaCenter` recomputed with the real size on `mapSizeAtom` and
nothing re-fitted. `canFit` now also waits for `mapSizeAtom`.

**How to apply:** anything that derives a camera from the map's size must wait for `mapSizeAtom`,
not just for `deckMap`. Reproduce with a report URL and repeated reloads — `playwright-cli`
(global `@playwright/cli`) with a fixed viewport in a `--config` file works; resizing after load
masks the bug because it triggers a fresh fit.

## Third clobber: per-caller throttles reordered writes (fixed 2026-11-27)

Same symptom, triggered by opening an area report while the map is still mounting
(`render()` then `router.navigate()` at once in a spec; a fast click from the landing map in real
use). `useMapSetViewState` was `throttle(…, 1)` created **per hook instance**. Deck's mount echo
went through `DeckGLWrapper`'s throttle and the second echo was deferred as a trailing call. The
report's queued `useFitAreaInViewport` fit replayed in that same millisecond through its own
throttle and applied immediately, and then the stale trailing echo landed on top of it. The camera
ended on the URL viewport, and the report waited on its placeholder indefinitely.

Fixed in `map-view-state.hooks.ts` by deleting the throttle: `useMapSetViewState` writes the atom
synchronously, so writes land in call order. The throttle (added 2024-12, `c67db2a376`, no stated
reason) never reduced work: deck emits about once per frame (~16ms), far wider than the 1ms
window, so it only ever deferred same-millisecond writes, which is exactly what caused the race.

**How to apply:** don't throttle or debounce `viewStateAtom` writes. If a hot path ever needs it,
use one writer shared by every caller, never one per component. Delay is not the danger. The danger is a queued call firing after a newer one from somewhere else.
`Reports.spec.tsx` "Data Comparison" navigates straight after `render()` with no
`waitForLayersLoaded` to exercise this path. Don't add the wait back. It only sometimes hits the
race, though: on 2026-12-02 it passed locally against the old throttled code, so a green run does
not prove the fix.

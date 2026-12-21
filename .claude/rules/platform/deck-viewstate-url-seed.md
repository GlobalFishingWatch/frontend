---
name: deck-viewstate-url-seed
description: DeckGL must not render before the URL viewport is in viewStateAtom, fits must wait for mapSizeAtom, viewStateAtom writes must never be throttled, and fly-to flights use IGNORE interruption — four ways deck clobbers the camera
paths:
  - 'apps/platform/features/_map/map/**'
  - 'apps/platform/features/_reports/report-area/**'
  - 'apps/platform/features/_map/workspace/workspace-load.hook.ts'
---

# Four ways the camera gets clobbered

Cases 1–3 share one symptom: a report (often after a refresh) sits on
`ReportActivityPlaceholder loading` forever while the map shows the wrong camera (often the
default 26/19/1.49). `useReportAreaInViewport` compares the camera against `useReportAreaCenter`,
`reports-timeseries.hooks` refuses to compute while they disagree, and the only re-fit runs on the
`deckMapJustLoaded` edge, which has already passed. Ordinary map URLs hide it because
`fitWorkspaceBounds` re-applies `urlViewport`; that is skipped on report routes.

## 1. Deck echoes its first viewState, so it must be created with the URL one

`viewStateAtom` starts at `DEFAULT_VIEWPORT` (SSR and client agree), and
`useMapViewStateUrlSync` writes the URL viewport in a layout effect. If `<DeckGL>` already
rendered, deck fires `onViewStateChange` with its stale viewState ~50ms later and overwrites the
URL one. So `useMapViewStateUrlSync` returns `synced` and `DeckGLWrapper` renders `null` until it
is true.

**How to apply:** anything that must be in the atom before first paint goes in that same layout
effect, before the `synced` flip.

## 2. Fitting before deck sizes its canvas

`getMapCoordinatesFromBounds` measures `#map` from the DOM, which is 300×150 until deck's first
`onResize`. `canFit` in `useFitAreaInViewport` waits for `mapSizeAtom`.

**How to apply:** anything deriving a camera from the map size must wait for `mapSizeAtom`, not
just `deckMap`. `DeckGLWrapper` clears `mapSizeAtom` on unmount: `<Map>` remounts when
`isWorkspaceReady` flips or after the search route, and a stale size let a world report fit the
placeholder canvas (zoom `log2(90/512)` = -2.508, the 150px height minus 2×30 padding).

## 3. Per-caller throttles reordered writes

`useMapSetViewState` used a `throttle(…, 1)` per hook instance. A stale trailing echo from one
instance landed after a newer fit from another. The throttle was deleted; writes are synchronous
and land in call order.

**How to apply:** never throttle or debounce `viewStateAtom` writes. If a hot path needs it, use
one writer shared by every caller.

## 4. Transition echoes re-target fly-to flights (deck 10, 2026-12-21)

During a `FlyToInterpolator` flight, each `onViewStateChange` frame reaches deck again as a prop
about one frame late. The merged atom still carries `transitionInterpolator`, so with the default
`BREAK` interruption deck treats the stale frame as a new target and the flight stops near its
start (cluster click "doesn't zoom").

**How to apply:** a programmatic flight sets `transitionInterruption: TRANSITION_EVENTS.IGNORE`
(see `useMapFitBounds`) and clears it in `onTransitionEnd`.

Controlled deck also _draws_ the `viewState` prop, and the deck-react 10 reconciler re-sends it on
every React render. Without help, the first frame of a flight draws the target, then snaps back to
the start. `DeckGLWrapper.onViewStateChange` therefore passes each transition frame straight to
`deck.setProps`. A slow React commit can still draw one frame a step behind; don't chase that.

## General

- Don't "fix" a stuck report by loosening `isAreaCenterInViewport` tolerances (1e-6 lon/lat,
  1e-3 zoom). A drifting camera is the symptom, not the cause.
- Reproduce with `platform-e2e`: load a report URL, `page.reload()`, wait
  ([[browser-testing-uses-platform-e2e]]). Use a fixed viewport; resizing after load triggers a
  fresh fit and masks the bug.
- `Reports.spec.tsx` "Data Comparison" navigates right after `render()` with no
  `waitForLayersLoaded` to exercise case 3. Don't add the wait. It hits the race only sometimes,
  so a green run does not prove a fix.

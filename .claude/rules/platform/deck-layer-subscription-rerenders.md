---
name: deck-layer-subscription-rerenders
description: the named layer hooks (useFourwingsLayer, useVesselLayer, …) re-render their component on every timebar frame; subscribe to a selected value with useDeckLayerValue instead
paths:
  - 'libs/deck-layer-composer/src/**'
  - 'apps/platform/features/_map/workspace/**'
  - 'apps/platform/features/_map/timebar/**'
  - 'apps/platform/features/_vessels/vessel/**'
---

# Layer instance hooks re-render on every timebar frame

`deckLayersAtom` (`libs/deck-layer-composer`) holds `{ id, instance, loaded, ready }` per layer,
and the instances are recreated whenever a layer prop changes, the time range included. Every
component calling a named layer hook (`useFourwingsLayer`, `useVesselLayer`, …) or `useDeckLayers`
therefore re-renders on every playback frame, whatever it reads from the layer.

**Why:** found 2026-12-02 profiling 1-year playback on a production build. The activity and
detections sections (through `useVisualizationsOptions`) and every layer panel re-rendered each
frame. Each panel render rebuilds its filter options, and `getFlags()` translates ~250 flags, so
i18next alone allocated ~1.5 GB in 8 s. `useFitWorkspaceBounds` also read the time range through
`useTimerangeConnect`, which subscribed `PlatformLayout` (via `useAppShell`) to every frame; it
now uses the write-only `useSetTimerange`. After both fixes: i18n garbage 77 MB, total garbage
15.5 → 9.4 MB per frame, about 22% more frames drawn.

**How to apply:**

- Need a value derived from a layer (loaded, error, a boolean)? Use
  `useDeckLayerValue(id, select)` with a **module-level** `select` that returns a primitive or a
  stable object. It re-renders only when that value changes (`Object.is`).
- Need only to set the time range? `useSetTimerange`, not `useTimerangeConnect`.
- Need the instance (to call a method, or to read viewport data in an effect)? Use the named hook
  for the layer kind. `useGetDeckLayer` was replaced by these on 2026-12-03: each hook checks the
  class with `instanceof`, so its type is real, and no component passes a class list.
- Common selectors live next to the hooks in the composer (`selectDeckLayerError`,
  `selectIsPositionsAvailable`, `selectDeckLayerInstanceLoaded`). They narrow with `instanceof`
  too; `useDeckLayerValue` no longer takes a layer type argument.
- About 15 instance-hook callers are left as they are (timebar graphs, histogram, popups,
  reports). Convert one when a profile shows it rendering during playback.
- To find why a component renders, a jotai `useAtomValue` wrapper on the dev server (patch
  `node_modules/.vite/deps/jotai.js` via `page.route` and log `new Error().stack`) names the
  subscriber exactly. Comparing a fiber's hooks with its `alternate` does **not** work: a fiber
  React did not touch keeps comparing against a stale alternate and looks re-rendered in every commit.

See [[fourwings-dense-running-totals]] and [[browser-testing-uses-platform-e2e]].

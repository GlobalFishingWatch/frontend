---
name: deck-layer-subscription-rerenders
description: useGetDeckLayer re-renders its component on every timebar frame; subscribe to a selected value with useDeckLayerValue instead
---

# `useGetDeckLayer` re-renders on every timebar frame

`deckLayersAtom` (`libs/deck-layer-composer`) holds `{ id, instance, loaded, ready }` per layer,
and the instances are recreated whenever a layer prop changes, the time range included. Every
component calling `useGetDeckLayer` / `useDeckLayers` therefore re-renders on every playback frame,
whatever it reads from the layer.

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
- About 20 other `useGetDeckLayer` callers were left as they are (legends, popups, reports). Convert one
  when a profile shows it rendering during playback.
- To find why a component renders, a jotai `useAtomValue` wrapper on the dev server (patch
  `node_modules/.vite/deps/jotai.js` via `page.route` and log `new Error().stack`) names the
  subscriber exactly. Comparing a fiber's hooks with its `alternate` does **not** work: a fiber
  React did not touch keeps comparing against a stale alternate and looks re-rendered in every commit.

See [[fourwings-dense-running-totals]] and [[browser-testing-uses-platform-e2e]].

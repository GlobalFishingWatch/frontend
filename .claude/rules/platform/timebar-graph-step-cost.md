---
name: timebar-graph-step-cost
description: The timebar activity graph, not the heatmap layer, dominated the cost of a timebar step; why it reran and why its lookup was slow
paths:
  - 'apps/platform/features/_map/timebar/**'
  - 'libs/deck-loaders/src/fourwings/**'
---

# The timebar graph was most of the cost of a timebar step

Profiled 2026-12-01 on a production build (`platform:serve`, M1 Pro, hardware WebGL, 3-month DAY
range with the AIS and VMS layers). Over 20 timebar steps, `getGraphDataFromFourwingsHeatmap` →
`accumulateSublayerValuesByFrame` took about 3.2 s, roughly 160 ms per step. Deck's whole layer
update took about 0.9 s. Fixing the graph took the 20 steps from 5.6 s to 2.5 s of script and
3.2 s to 0.05 s of long tasks, and playback from 22 to 40 fps.

**Why it reran on every step:** `useHeatmapActivityGraph` lists `highlightedScenesHash` as an
effect dependency, and it read `instance.getLayer()`, which is briefly `undefined` while deck
rebuilds the sublayers. The hash flipped between `undefined` and `','`, so the effect recomputed
the whole graph twice per step. Scenes only matter in positions mode, so the hash is now `''` in
heatmap mode, and "no layer" and "no highlights" hash the same.

**Why each run was slow:** the graph buckets are keyed by timestamp. A timestamp like
`1738368000000` is not an array index, so every `data[timestamp]` read converted the number to a
string key. `getBucketsByFrame` (`deck-loaders` `helpers/timestamps.ts`) maps frame → bucket once
per call; a Node benchmark measured 240 ms vs 71 ms for 40k cells × 150 frames.

**How to apply:**

- A dependency of that effect must be stable across a timebar step. Anything read from
  `instance.getLayer()` is not, unless you normalise its missing value.
- `loaded` still flickers false → true now and then during steps and triggers one extra
  recompute. It was left as is: the graph must rebuild when new tiles finish loading.
- Before optimising the heatmap layer for timebar speed, profile first. Headless Chromium
  defaults to software WebGL, which keeps the main thread busy and hides everything else: pass
  `--use-angle=metal --enable-gpu --ignore-gpu-blocklist` and check the WebGL renderer string.

See [[fourwings-dense-running-totals]] and [[browser-testing-uses-platform-e2e]].

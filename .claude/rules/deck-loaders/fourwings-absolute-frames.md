---
name: fourwings-absolute-frames
description: Fourwings cells carry absolute frames (since the epoch); no per-chunk base anywhere
paths:
  - libs/deck-loaders/src/fourwings/lib/parse-fourwings.ts
  - libs/deck-loaders/src/fourwings/lib/parse-fourwings-vectors.ts
  - libs/deck-loaders/src/fourwings/helpers/timestamps.ts
  - libs/deck-layers/src/layers/fourwings/fourwings.utils.ts
  - libs/deck-layers/src/layers/fourwings/fourwings-tile.utils.ts
  - libs/deck-layers/src/layers/fourwings/heatmap/FourwingsHeatmapTileLayer.ts
  - apps/platform/features/_map/timebar/timebar.utils.ts
---

# Fourwings frames are absolute

Since 2026-12-15 `startOffsets[s]` is the frame since the epoch of the sublayer's first value,
in the tile's interval (0 with temporal aggregation). There is no `tileStartFrame` and no
`bufferedStartDate` parser option. `getIntervalFrames({ startTime, endTime, availableIntervals })`
returns absolute `startFrame`/`endFrame`, and a value index is `frame - startOffset`.

**Why:**

- Frames counted from the chunk the tile was requested for mismatched the window's frames counted
  from the cache's chunk: deck keeps stale tiles while reloading, and the cache debounces. Cells
  from the day before flashed on the map (decision by j8seangel, 2026-12-15).
- With no base, a tile parsed in another interval reads an empty range by itself: HOUR, DAY and
  MONTH frame ranges do not overlap for real dates.
- `bufferedStart` stays in the tile cache key: the request's `date-range` starts there.

**How to apply:**

- Never reintroduce a per-chunk base or a `?? bufferedStart` fallback for frames.
- Timestamp of value `i`: `getFourwingsValueTimestamp(interval, startOffsets[s], i)`.
- MONTH frames count from year 0 (`year * 12 + month`), not the epoch: they meet DAY frames
  around 2036. A stale MONTH tile read with a DAY window then reads values.
- Oracles: `parse-fourwings.running-totals` (parser offsets) and
  `fourwings-heatmap.frame-window` (window frames). After a parser change rebuild the worker
  ([[deck-loaders-parsers-run-in-prebuilt-workers]]).

---
name: fourwings-dense-running-totals
description: Fourwings heatmap cells are dense typed arrays plus running totals; NaN means no data and Avg divides by non-zero frames
paths:
  - 'libs/deck-loaders/src/fourwings/**'
  - 'libs/deck-layers/src/layers/fourwings/**'
  - 'apps/platform/features/_reports/**/*worker*'
---

# Fourwings cells carry dense typed arrays and running totals

Since 2026-12-01 `parseFourwings` emits, per cell and sublayer, views into a few shared
buffers per tile (`helpers/running-totals.ts`):

| field              | type                 | content                                               |
| ------------------ | -------------------- | ----------------------------------------------------- |
| `values[s]`        | `Float32Array`       | dense per-frame values, `NaN` = no data               |
| `sums[s]`          | `Float64Array` (n+1) | running sum of the frames with data                   |
| `counts[s]`        | `Uint32Array` (n+1)  | running count of frames with data                     |
| `nonZeroCounts[s]` | `Uint32Array` (n+1)  | running count of non-zero frames, `avg` datasets only |

A window `[from, to)` is `sums[to] - sums[from]` (`aggregateCellWindow` in deck-layers). The
`initialValues` precomputed aggregate was deleted: every window now costs two reads.

**Why:**

- On every timebar step deck rebuilds the sublayer of every cached tile, and each rebuild ran
  slice + reduce per cell. A Node micro-benchmark measured 20–243 ms per step before, 3–41 ms
  with running totals, same results. See [[tile-layer-render-sublayers-triggers]].
- **In the app the gain is small** (measured 2026-12-01, production build, M1 Pro, 3-month DAY
  range, AIS + VMS): deck layer updates went down about 12%, about 6 ms per step. The timebar
  graph was the real cost of a step ([[timebar-graph-step-cost]]). Keep the layout for the
  worker transfer and for any GPU path, not as a timebar fix on its own.
- loaders.gl's `getTransferList` collects typed-array buffers automatically, so the worker
  transfers a handful of `ArrayBuffer`s instead of structured-cloning nested arrays.
- `counts` is what keeps "no data" (`undefined`) apart from a measured 0. A running sum alone
  cannot tell them apart.
- `sums` is Float64 on purpose: a short window late in a long series subtracts two large totals,
  and Float32 loses that precision.
- **Avg = sum / non-zero frames, everywhere** (decided 2026-12-01). It used to mean three
  things: non-zero frames for map colors, frames with data for `initialValues`, frames with data
  per date for the timebar. The timebar's per-frame avg now also skips zeros.

**How to apply:**

- Never test a value with `=== undefined` or truthiness: a hole is `NaN` now. Use
  `Number.isNaN` / `Number.isFinite`.
- `Array.prototype.flatMap` does not flatten typed arrays. Wrap in `Array.from` first.
- Fixtures: build cells with `getFourwingsCellTotals(values)`, never hand-written `values`.
- The reports worker clones tile data. Never put these buffers in a transfer list there: that
  would detach the map's own tile data.
- AvgDegrees (vectors) can't use running totals; it still slices `values`.
- After touching the parser, rebuild the worker ([[deck-loaders-parsers-run-in-prebuilt-workers]]).

## Memory cost (measured 2026-12-02, 1-year DAY, SE Asia, AIS + presence)

Each frame costs 16 bytes (`values` 4 + `sums` 8 + `counts` 4) against 8 for the old holey array.
`compactFourwingsBuffers` copies each field into one exact-size buffer (the arena kept ~49 MB of
unused chunk tails): retained ArrayBuffer data is 225 MB vs 67 MB on the old layout.

Peak renderer RSS during playback (2–2.8 GB) is GC churn, not retained data, and varies by ~500 MB
between identical runs. Judge memory changes by a heap snapshot or an allocation profile, never by
peak RSS.

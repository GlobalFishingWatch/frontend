# Potential oracles for `@globalfishingwatch/deck-layers`

Explored 2026-12-15 on branch `chore/oracles-testing-deck`, against the unchanged code.
Everything here is a **proposal**: no law below is adopted until a maintainer approves it.
Each section is sized to be handed to one agent ("build oracle N from
`libs/deck-layers/ORACLES.md`").

Before building any of them, the agent reads, in full:
`node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`, and follows the repo
`CLAUDE.md` "Oracle tests" block (probe first, red first, run only through `oracle-gaps`,
green is not done, lint + typecheck each oracle file).

## Already covered

| Oracle file                                                                  | Owns                                                                                                    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `src/layers/fourwings/heatmap/fourwings-heatmap.cell-totals.oracle.test.ts`  | `aggregateCell`, `compareCell`, `aggregateSublayerValues`, `sliceCellValues`, `getCellValuesFrameRange` |
| `src/layers/fourwings/heatmap/fourwings-heatmap.frame-window.oracle.test.ts` | `getIntervalFrames`, `getCellLayerFrames`                                                               |

Both pass with 0 gaps (seed 20261215). Do not duplicate their laws; extend them instead.

## Setup notes for this library

- Oracle files go in `libs/deck-layers/src/**/<name>.oracle.test.ts`; `vitest.config.mts`
  picks them up (node environment).
- Build cells with `getFourwingsCellTotals` from `@globalfishingwatch/deck-loaders`, never
  hand-written `values` (`.claude/rules/deck-loaders/fourwings-dense-running-totals.md`).
  Frames are absolute (`.claude/rules/deck-loaders/fourwings-absolute-frames.md`).
- Gap check, one owned file per run:
  `pnpm exec oracle-gaps --package libs/deck-layers --source src/<owned file>.ts --seed 20261215`.
  When an oracle lands, add its owned file to the "owned today" list in the root `CLAUDE.md`.
- Probes were run with `NODE_OPTIONS=--conditions=development node_modules/.bin/jiti <probe>.ts`
  from a scratch directory (Appendix A).

## Ranking

| #   | Potential oracle                | Owns                                                                                                                                                                  | Why first                                                             | Findings                                                        |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------- |
| 1   | Map and timebar graph agreement | `fourwings/heatmap/FourwingsHeatmapLayer.ts` visibility, with `deck-loaders` `accumulateSublayerValuesByFrame` and `apps/platform` `getGraphDataFromFourwingsHeatmap` | Two paths show the same cells; the user compares them side by side.   | 1 inconsistency confirmed by probe                              |
| 2   | Vector aggregation              | `fourwings/vectors/FourwingsVectorsLayer.ts` (window aggregation)                                                                                                     | Arrows on the map; depends on the parser's no-data frames.            | 1 bug confirmed by probe (see `libs/deck-loaders/ORACLES.md` 1) |
| 3   | Color ramp                      | `fourwings/fourwings.stats.ts`, `fourwings-heatmap.utils.ts#getFourwingsColorDomain`, `#getStepsInRange`, `#getRangeSteps`                                            | Sets the legend and every cell's color.                               | none: guard only                                                |
| 4   | Vessel track segments           | `vessel/vessel.utils.ts#getSegmentsFromData`                                                                                                                          | Cuts every track to the timebar window; spec checks memoization only. | 2 oddities read from code                                       |
| 5   | Positions                       | `fourwings/positions/fourwings-positions.utils.ts#getVesselTracks`, `#getPositionColorIndex`                                                                          | Example specs only.                                                   | none yet                                                        |
| 6   | Vessel resource chunks          | `vessel/vessel.utils.ts#getVesselResourceChunks`                                                                                                                      | Small, untested.                                                      | none yet                                                        |

Left out on purpose: `_shared/tiles.utils.ts` and `context/context.utils.ts` (hashes and
coordinate transforms with little logic), layer classes as a whole (their pure helpers are
the targets above).

---

## 1. Map and timebar graph agreement

**Owns (proposed):** the visibility rule in `FourwingsHeatmapLayer.ts:110-124`; the graph
side lives in `libs/deck-loaders/src/fourwings/helpers/timestamps.ts#accumulateSublayerValuesByFrame`
and `apps/platform/features/_map/timebar/timebar.utils.ts#getGraphDataFromFourwingsHeatmap`.
The oracle file fits best in `apps/platform`, where the graph code is, or in `deck-loaders`
if `getGraphDataFromFourwingsHeatmap` moves next to `accumulateSublayerValuesByFrame`.

| Path              | Where                                                                                         | Cells                           | Visible-value filter applies to |
| ----------------- | --------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------- |
| Map               | `FourwingsHeatmapLayer.ts:110-124`                                                            | every cell of the visible tiles | the cell's window total         |
| Timebar graph     | `timebar.utils.ts:247` → `accumulateSublayerValuesByFrame` (filter at `timestamps.ts:99-102`) | cells in the viewport           | each frame value                |
| Report stats      | `apps/platform/.../reports-activity-timeseries.utils.ts:259-270`                              | report area                     | the cell's aggregate            |
| Report timeseries | `reports-activity-timeseries.utils.ts:87-107`                                                 | report area                     | each frame value                |

### Potential laws

- **L1 Totals agree.** For every set of cells and every window inside the buffered chunk,
  with no visible-value filter, the graph's per-frame values summed over the window equal
  the sum of `aggregateCell` over the same cells (sum), and avg follows the same non-zero
  frame rule.
- **L2 Filter agrees.** For every filter, a cell the map hides adds nothing to the graph,
  and a cell the map shows adds all its window frames. Needs decision 1.1.

### 1.1 Inconsistency (confirmed by probe) — per-cell vs per-frame filter

One DAY cell over two frames, `minVisibleValue: 3`:

```text
[2,2]  min 3 -> map cell: 4  | graph window sum: 0
[1,10] min 3 -> map cell: 11 | graph window sum: 10
```

The map shows both cells; the graph drops a cell it shows and loses one frame of another.
The probe calls the real `aggregateCell` and `accumulateSublayerValuesByFrame`; the map's
`>= min` check is a copy of the visibility rule, not a call to the layer. **Decision
needed:** per cell (the map, report stats) or per frame (the graph, report timeseries)?

---

## 2. Vector aggregation

**Owns:** the window aggregation in `FourwingsVectorsLayer.ts:84-91` (`sliceCellValues` +
`aggregateSublayerValues`, already owned for their own laws).

- **L1** For every cell and window, the arrow's direction is the circular mean of the frames
  with data only, and its speed the mean speed of those frames.

The parser stores no-data frames as direction 0 and velocity 0, so today the mean of
`[90, 90]` becomes 45° once two empty frames join the window. The fix belongs in the parser;
see `libs/deck-loaders/ORACLES.md` section 1. A related design point: the arrow averages
speed and direction separately, decided as intended on 2026-12-15.

## 3. Color ramp

**Owns:** `src/layers/fourwings/fourwings.stats.ts`, `fourwings-heatmap.utils.ts#getFourwingsColorDomain`
(`:541`), `#getStepsInRange` (`:522`), `#getRangeSteps` (`:413`).

- **L1** For every non-empty list, `getSteps(values, n)` returns `n` finite, strictly
  ascending steps (comment at `:13`: no white for a single value). Probe: no break in 20,000
  small inputs with 1–4 unique values.
- **L2** For every list, `removeOutliers` returns an ordered subset of the finite input within
  mean ± kσ (k = 2 for avg, 1 otherwise), never empty for a non-empty finite input, real 0s
  kept (comment at `:30`).
- **L3** For every set of cells and visible-value bounds, the fitted domain lies inside the
  bounds (JSDoc at `:538`), and `extent` contains every aggregated cell value even when
  sampled above `MAX_RAMP_VALUES` (comment at `:472`).
- **L4** `getRangeSteps` returns ascending steps even when high ≤ low.

## 4. Vessel track segments

**Owns:** `src/layers/vessel/vessel.utils.ts#getSegmentsFromData` (`:81`).

- **L1** For every track and window, each segment holds the points inside the window in time
  order, plus at most one point after `endTime`, and no point inside the window is lost.
- **L2** Segments split exactly where the gap between points exceeds the threshold.

Read from code, not probed:

- **4.1** `firstPointAfterEndTimeIncluded` is shared across segments (`:151`), so only one
  segment gets its point after `endTime`. Intended?
- **4.2** `startTime === 0` counts as no bound (`:112`, `:145`): a window starting at the
  epoch is unbounded.

## 5. Positions

**Owns:** `src/layers/fourwings/positions/fourwings-positions.utils.ts#getVesselTracks` (`:100`),
`#getPositionColorIndex` (`:169`).

- **L1** The color index is monotonic in the value and lies in `[0, rampLength)` (JSDoc at `:164`).
- **L2** For every set of positions, each lands in exactly one track, each track is sorted
  by time with no gap above the maximum, and longitude is unwrapped so no step exceeds 180°.

## 6. Vessel resource chunks

**Owns:** `vessel/vessel.utils.ts#getVesselResourceChunks` (`:43`).

- **L1** For every range, the chunks are contiguous years that cover `[start, end)`.

---

## Decisions to make before building (most important first)

1. 1.1 — visible-value filter per cell or per frame, for the graph and the reports.
2. 4.1, 4.2 — after-end point per segment; epoch start as a bound.

Each answer becomes a law (recorded in the oracle file with name, GitHub login and date) or a
stated limit. Bugs go into the oracle first, red on the unchanged code, then the fix.

---

## Appendix A — probes

Run from a scratch directory with
`NODE_OPTIONS=--conditions=development <repo>/node_modules/.bin/jiti <file>.ts`.
Replace `LIBS` with the absolute path of `libs/`.

### map-vs-graph.probe.ts (finding 1.1)

```ts
import { accumulateSublayerValuesByFrame } from 'LIBS/deck-loaders/src/fourwings/helpers/timestamps.ts'
import { CONFIG_BY_INTERVAL } from 'LIBS/deck-loaders/src/fourwings/helpers/time.ts'
import { getFourwingsCellTotals } from 'LIBS/deck-loaders/src/fourwings/helpers/running-totals.ts'
import { aggregateCell } from 'LIBS/deck-layers/src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts'

const start = CONFIG_BY_INTERVAL.DAY.getIntervalFrame(Date.UTC(2026, 0, 1))
for (const values of [
  [2, 2],
  [1, 10],
]) {
  const cell = { ...getFourwingsCellTotals([values]), startOffsets: [start] } as any
  const [total] = aggregateCell({ cell, startFrame: start, endFrame: start + 2 })
  const map = total! >= 3 ? total : 'hidden' // copy of the layer's min-visible check
  const data: any = {}
  for (let f = 0; f < 2; f++)
    data[CONFIG_BY_INTERVAL.DAY.getIntervalTimestamp(start + f)] = { 0: 0, count: [0] }
  accumulateSublayerValuesByFrame({
    interval: 'DAY',
    startOffset: start,
    values: Float32Array.from(values),
    data,
    sublayerIndex: 0,
    minVisibleValue: 3,
  })
  const graph = Object.values(data).reduce((a: number, b: any) => a + b[0], 0)
  console.log(JSON.stringify(values), 'min 3 -> map cell:', map, '| graph window sum:', graph)
}
```

### steps.probe.ts (section 3, L1)

```ts
import { getSteps } from 'LIBS/deck-layers/src/layers/fourwings/fourwings.stats.ts'
let seed = 5
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
let bad = 0,
  notAsc = 0,
  wrongLen = 0
for (let t = 0; t < 20000; t++) {
  const n = 1 + Math.floor(rnd() * 12),
    uniq = 1 + Math.floor(rnd() * 4)
  const s = getSteps(
    Array.from({ length: n }, () => Math.floor(rnd() * uniq) * 3),
    9
  )
  if (s.some((v) => !Number.isFinite(v))) bad++
  if (s.some((v, i) => i && v <= s[i - 1])) notAsc++
  if (s.length !== 9) wrongLen++
}
console.log('non-finite', bad, 'not strictly ascending', notAsc, 'length != 9', wrongLen) // 0 0 0
```

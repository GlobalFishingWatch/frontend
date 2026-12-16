# Potential oracles for `@globalfishingwatch/deck-loaders`

Explored 2026-12-15 on branch `chore/oracles-testing-deck`, against the unchanged code.
Everything here is a **proposal**: no law below is adopted until a maintainer approves it.
Each section is sized to be handed to one agent ("build oracle N from
`libs/deck-loaders/ORACLES.md`").

Before building any of them, the agent reads, in full:
`node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`, and follows the repo
`CLAUDE.md` "Oracle tests" block (probe first, red first, run only through `oracle-gaps`,
green is not done, lint + typecheck each oracle file).

## Already covered

| Oracle file                                                       | Owns                                                                                                                         |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `src/fourwings/lib/parse-fourwings.running-totals.oracle.test.ts` | parsed running totals (`setSublayerTotals`, `fillFourwingsRunningTotals`), `getFourwingsCellTotals`, `createTypedArrayArena` |

It passes with 0 gaps on `helpers/running-totals.ts` and `lib/parse-fourwings.ts` (seed 20261215).
Its laws were chosen while the maintainer was away and are marked "not yet reviewed".

## Setup notes for this library

- Oracle files go in `libs/deck-loaders/src/**/<name>.oracle.test.ts`; `vitest.config.mts`
  picks them up (node environment).
- Build pbf payloads with `src/fourwings/lib/fourwings-test-fixtures.ts`
  (`createHeatmapPbfBuffer`, `createVectorsPbfBuffer`, `createMockTileBBox`).
- Parsers run from a prebuilt worker in the app: after a parser fix, rebuild it
  (`.claude/rules/deck-loaders/deck-loaders-parsers-run-in-prebuilt-workers.md`).
- Gap check, one owned file per run:
  `pnpm exec oracle-gaps --package libs/deck-loaders --source src/<owned file>.ts --seed 20261215`.
  When an oracle lands, add its owned file to the "owned today" list in the root `CLAUDE.md`.
- Probes were run with `NODE_OPTIONS=--conditions=development node_modules/.bin/jiti <probe>.ts`
  from a scratch directory (Appendix A).

## Ranking

| #   | Potential oracle      | Owns                                                                                      | Why first                                                   | Findings                                                           |
| --- | --------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------ |
| 1   | Vectors parser        | `src/fourwings/lib/parse-fourwings-vectors.ts`                                            | Feeds the current/wind arrows; no-data frames skew them.    | 1 bug confirmed by probe, 1 range break (on a copy of the formula) |
| 2   | User track filter     | `src/user/lib/utils.ts#filterTrackByCoordinateProperties`                                 | Every filtered user track goes through it.                  | 1 bug confirmed by probe                                           |
| 3   | Frames and timestamps | `src/fourwings/helpers/time.ts#CONFIG_BY_INTERVAL`, `src/fourwings/helpers/timestamps.ts` | The timebar graph and every value timestamp depend on them. | none yet                                                           |
| 4   | Interval choice       | `src/fourwings/helpers/time.ts#getFourwingsInterval`                                      | Picks HOUR/DAY/MONTH for every heatmap request.             | 1 design question                                                  |

Lower value, left out for now: `simplifyUserTrackBinary` (well covered by
`simplify-user-tracks.spec.ts`), `getVesselGraphExtentClamped` (covered), `parseEventTimestamp`
(output equals the UTC reading), `helpers/cells.ts` (a tile's cells tile it exactly: worth one
small law later).

---

## 1. Vectors parser

**Owns:** `src/fourwings/lib/parse-fourwings-vectors.ts`.

### Potential laws

- **L1 No data stays no data.** For every vector tile, a frame whose u or v is the no-data
  value reads as no data in `velocities` and `directions` (today: velocity 0, direction 0).
- **L2 Direction range.** Every direction lies in `[0, 360)`.
- **L3 Speed.** For every frame with data, velocity is `hypot(u, v)` after descaling, ≥ 0,
  converted to knots or km/h when the unit asks for it.

### 1.1 Bug (confirmed by probe) — no-data frames count as direction 0

`processVectorComponents` returns `null` for missing u/v, and the caller then writes
velocity 0 and direction 0 (`:283-286`). `aggregateSublayerValues` keeps every finite value,
so empty frames pull the mean direction toward north and the mean speed toward 0:

```text
avgDegrees of [90, 90] = 90 ; with two no-data frames stored as 0 = 45
```

The map arrow (`deck-layers` `FourwingsVectorsLayer.ts:84-91`) and the max-velocity scale
(`FourwingsVectorsTileLayer.ts:169-175`, which drops zeros with `filter(Boolean)`) both read
these arrays. **Decision needed:** store `NaN` for no data (and update both readers), or keep
0 and skip it when aggregating?

### 1.2 Range break (on a copy of the formula) — direction can be 360

`calculateDirection` (`:62`) rounds after normalising, so a vector just west of north gives
`Math.round(359.6) = 360`: 87,113 of 100,000 such vectors in the probe. The function is not
exported, so the probe ran a copy of its two lines; the oracle would observe it through the
parser. 360 draws like 0, but breaks the `[0, 360)` range that `aggregateSublayerValues`
promises.

---

## 2. User track filter

**Owns:** `src/user/lib/utils.ts#filterTrackByCoordinateProperties` (with
`getFilteredCoordinates`, `:91`, and `getFilteredLines`).

### Potential laws

- **L1 Matching points kept once.** For every track and filter, each point that matches the
  filter appears exactly once in the output, in input order, with its coordinate properties.
- **L2 Leading point.** Each run of matching points that does not start at the first point is
  preceded by exactly one leading point (the point before the run), so the line starts at the
  filter edge.
- **L3 Splits.** A non-matching point ends the current line; runs become separate lines.

Existing spec (`utils.spec.ts:62-134`) checks only counts (`length > 0`, `<= 3`).

### 2.1 Bug (confirmed by probe) — the first point is duplicated

When the track's first point matches, `leadingPoint` stays `true` (`index > 0` is false), so
the next match pushes `coordinates[0]` again as its leading point:

```text
times filter [1000,2500] -> [[[0,0],[0,0],[1,1]]]   (first point matches: duplicated)
times filter [1500,2500] -> [[[0,0],[1,1]]]         (leading point, correct)
```

Every filtered track whose first point is inside the filter gets a duplicated first point and
duplicated coordinate properties.

---

## 3. Frames and timestamps

**Owns:** `src/fourwings/helpers/time.ts#CONFIG_BY_INTERVAL`,
`src/fourwings/helpers/timestamps.ts` (`getFourwingsValueTimestamp`,
`findFourwingsValueIndexByTimestamp`, `accumulateSublayerValuesByFrame`).

- **L1 Round trip.** For every interval and frame, `getIntervalFrame(getIntervalTimestamp(f)) = f`,
  and every timestamp lies in `[getIntervalTimestamp(getIntervalFrame(t)), next frame)`.
- **L2 Inverse.** For every value index inside the series,
  `findFourwingsValueIndexByTimestamp` inverts `getFourwingsValueTimestamp`; any other
  timestamp gives `-1`.
- **L3 Conservation.** With no visible-value filter, `accumulateSublayerValuesByFrame` adds
  each value with data to the bucket of its frame exactly once, ignores buckets not on a frame
  start (comment at `:60`), and counts only non-zero values in `count`.

Note: MONTH frames count from year 0 (`.claude/rules/deck-loaders/fourwings-absolute-frames.md`).
Its filter semantics disagree with the map: see `libs/deck-layers/ORACLES.md` section 1.

## 4. Interval choice

**Owns:** `src/fourwings/helpers/time.ts#getFourwingsInterval` (`:32`).

- **L1** For every range and non-empty list of available intervals, the result is one of
  them.
- **L2** A longer range never gives a finer interval.
- **4.1 Design question (read from code):** with an empty or invalid start or end it returns
  `availableIntervals[0]` (`:38`, `:44`), which is the finest only when the list is ordered
  like `FOURWINGS_INTERVALS_ORDER`. Should it pick the finest available instead?

---

## Decisions to make before building (most important first)

1. 1.1 — vectors no-data frames: `NaN` in the arrays, or 0 skipped by the readers?
2. 2.1 is a plain bug (no decision needed): oracle first, then the fix.
3. 1.2 — round to 0 instead of 360 (normalise after rounding)?
4. 4.1 — fallback interval for an empty range.
5. Review the "not yet reviewed" laws of `parse-fourwings.running-totals.oracle.test.ts`.

Each answer becomes a law (recorded in the oracle file with name, GitHub login and date) or a
stated limit. Bugs go into the oracle first, red on the unchanged code, then the fix.

---

## Appendix A — probes

Run from a scratch directory with
`NODE_OPTIONS=--conditions=development <repo>/node_modules/.bin/jiti <file>.ts`.
Replace `LIBS` with the absolute path of `libs/`.

### vectors.probe.ts (findings 1.1, 1.2)

```ts
import { aggregateSublayerValues } from 'LIBS/deck-layers/src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts'
// 1.1: no-data frames are stored as direction 0 by the parser (parse-fourwings-vectors.ts:283-286)
console.log(
  'avgDegrees of [90, 90] =',
  aggregateSublayerValues([90, 90], 'avgDegrees' as any),
  '; with two no-data frames stored as 0 =',
  aggregateSublayerValues([90, 90, 0, 0], 'avgDegrees' as any)
)
// 1.2: copy of calculateDirection (parse-fourwings-vectors.ts:62), not exported
const RAD = 180 / Math.PI
const dir = (u: number, v: number) => {
  const a = (90 - Math.atan2(v, u) * RAD) % 360
  return Math.round(a < 0 ? a + 360 : a)
}
let seed = 5,
  d360 = 0
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
for (let t = 0; t < 100000; t++) if (dir(-rnd() * 0.01, 1) === 360) d360++
console.log('direction 360 for', d360, 'of 100000 vectors just west of north')
```

### user-track-filter.probe.ts (finding 2.1)

```ts
import { filterTrackByCoordinateProperties } from 'LIBS/deck-loaders/src/user/lib/utils.ts'
const track = (times: number[]) =>
  ({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: times.map((_, i) => [i, i]) },
        properties: { coordinateProperties: { times } },
      },
    ],
  }) as any
for (const range of [
  [1000, 2500],
  [1500, 2500],
]) {
  const r = filterTrackByCoordinateProperties(track([1000, 2000, 3000]), {
    filters: { times: range },
  })
  console.log(
    'times filter',
    JSON.stringify(range),
    '->',
    JSON.stringify(r.features[0]?.geometry.coordinates)
  )
}
```

### arena.probe.ts (the corrected `createTypedArrayArena` JSDoc)

```ts
import { createTypedArrayArena } from 'LIBS/deck-loaders/src/fourwings/helpers/running-totals.ts'
const alloc = createTypedArrayArena(Float32Array)
let last!: Float32Array
for (const l of [1, 1024, 1025]) last = alloc(l)
console.log('unused tail', last.buffer.byteLength / 4 - (last.byteOffset / 4 + last.length)) // 3071, after 2050 entries
```

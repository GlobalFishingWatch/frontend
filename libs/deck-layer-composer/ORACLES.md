# Potential oracles for `@globalfishingwatch/deck-layer-composer`

Explored 2026-12-15 on branch `chore/oracles-testing-deck`, against the unchanged code.
Everything here is a **proposal**: no law below is adopted until a maintainer approves it.
Each section is sized to be handed to one agent ("build oracle N from
`libs/deck-layer-composer/ORACLES.md`").

Before building any of them, the agent reads, in full:
`node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`, and follows the repo
`CLAUDE.md` "Oracle tests" block (probe first, red first, run only through `oracle-gaps`,
green is not done, lint + typecheck each oracle file).

## Setup notes for this library

- Oracle files go in `libs/deck-layer-composer/src/**/<name>.oracle.test.ts`. The existing
  `vitest.config.mts` already picks them up (`{src,tests}/**/*.{test,spec}.*`, jsdom).
- The resolvers are pure functions over dataview objects: drivers call them directly, no
  React. `hooks/deck-layers-composer.hooks.spec.ts` mocks `getDataviewsResolved` and
  `getDataviewsSorted`, so today they have no real coverage.
- Gap check, one owned file per run:
  `pnpm exec oracle-gaps --package libs/deck-layer-composer --source src/resolvers/dataviews.ts --seed 20261215`.
  When an oracle lands, add its owned file to the "owned today" list in the root `CLAUDE.md`.
- Probes were run with `node_modules/.bin/jiti <probe>.ts` and
  `NODE_OPTIONS=--conditions=development` from a scratch directory (Appendix A).

## Ranking

| #   | Potential oracle    | Owns                                                                                                            | Why first                                                   | Findings                         |
| --- | ------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------- |
| 1   | Layer draw order    | `resolvers/dataviews.ts#getDataviewsSorted`                                                                     | Decides which layer covers which on the map; no real test.  | 1 bug confirmed by probe         |
| 2   | Dataview merge      | `resolvers/dataviews.ts#getDataviewsResolved`, `getFourwingsDataviewsResolved`, `getFourwingsDataviewSublayers` | Every fourwings layer the map draws comes out of it.        | 5 inconsistencies read from code |
| 3   | Available intervals | `resolvers/dataviews.ts#getDataviewAvailableIntervals`, `getAvailableIntervalsInDataviews`                      | The timebar, its frames and the environment report read it. | none yet                         |
| 4   | Context groups      | `resolvers/dataviews.ts#groupContextDataviews`, `getContextDataviewsResolved`                                   | Sidebar categories and report timeseries group with it.     | none yet                         |
| 5   | Comparison mode     | `resolvers/dataviews.ts#getComparisonMode`                                                                      | Small; decides time compare vs bivariate.                   | 1 design question                |

Left out on purpose: `dataviewToDeckLayerResolved` (`resolvers.ts:57`, a type-to-class table
already covered by `resolvers.spec.ts`), the per-layer resolvers in `resolvers/*.ts` taken one
by one (their behavior is reached through oracle 2's driver).

---

## 1. Layer draw order — `getDataviewsSorted`

**Owns:** `src/resolvers/dataviews.ts#getDataviewsSorted` (`:396`).

### Contract (draw order)

```ts
getDataviewsSorted([track, basemap, heatmap]) // → [basemap, heatmap, track]  (DATAVIEWS_LAYER_ORDER)
getDataviewsSorted([positionsHeatmap, track]) // → [track, positionsHeatmap]  (positions mode draws with VesselEvents)
getDataviewsSorted([activity, environment]) // → [environment, activity]    (HEATMAP_ANIMATED_CATEGORIES_ORDER)
```

### Potential laws (draw order)

- **L1 Permutation.** For every list, the output holds exactly the input dataviews.
- **L2 Rank order.** For every list, ranks never decrease along the output, where a
  dataview's rank is its type's index in `DATAVIEWS_LAYER_ORDER`, `VesselEvents`' index for a
  `HeatmapAnimated` in positions mode, and, between two `HeatmapAnimated` of equal rank, the
  category order. Authority: `DATAVIEWS_LAYER_ORDER`, `HEATMAP_ANIMATED_CATEGORIES_ORDER` and
  the comment "bump the position of HeatmapAnimated layers when in positions mode".
- **L3 Input order matters only within a rank.** For every two orderings of the same list,
  the outputs agree except among dataviews of equal rank (where the current code keeps reverse
  input order). Needs the decision in 1.1.

### 1.1 Bug (confirmed by probe) — the comparator has a cycle

Two `HeatmapAnimated` dataviews are compared by category only, which skips the positions
bump. With a detections layer in positions mode (`A`), an activity layer in heatmap mode (`B`)
and a vessel track (`C`): `A < B` by category, `B < C` by type, `C < A` by the bump. The six
input orders give three different draw orders:

```text
detections-positions,activity-heatmap,track -> activity-heatmap,track,detections-positions
activity-heatmap,detections-positions,track -> track,detections-positions,activity-heatmap
track,detections-positions,activity-heatmap -> detections-positions,activity-heatmap,track
```

Why it matters: in two of the three, the activity heatmap draws above the vessel track, and
which one the user gets depends on the workspace's dataview order. Why the tests miss it: the
only test mocks the module. **Decision needed:** compare two `HeatmapAnimated` by category only
when both are in the same mode (L2 as written), or let category win over the positions bump?

---

## 2. Dataview merge — `getDataviewsResolved`

**Owns:** `src/resolvers/dataviews.ts#getDataviewsResolved` (`:467`),
`#getFourwingsDataviewsResolved` (`:154`), `#getFourwingsDataviewSublayers` (`:101`).

### Potential laws (merge)

- **L1 One sublayer each.** For every list, every visible activity, detections or
  vessel-group dataview whose datasets are Done appears as exactly one sublayer of exactly one
  merged layer; comparison dataviews go to their own merged layer (`:196-210`).
- **L2 Unique ids.** Output layer ids are unique.
- **L3 Filters kept.** Each sublayer carries its dataview's `filter`, `filterIds` and
  `vessel-groups` unchanged; no dataset that is not Done is requested. Authority:
  `dataviews.spec.ts` (importing status, value range).
- **L4 Auxiliary layer.** An auxiliary layer exists if and only if a `ContextGeojson`
  dataset config exists and `auxiliarLayerActive` is on.
- **L5 Colors.** A multi-hue ramp becomes a single hue whenever multi-hue is not allowed
  (`:181-185`), for every kind of heatmap dataview (see 2.3).

### Inconsistencies (read from code, not probed)

- **2.1 Auxiliary layer dates.** The auxiliary query uses `timeRange` (`:228-229`), but
  `useResolvedDeckLayers` passes a config without it (`hooks/deck-layers-composer.hooks.ts:37-45`),
  so start and end look always `''`.
- **2.2 Comparison mode.** Environment, static and user-heatmap layers are resolved without
  `comparisonMode` or `timeRange` (`:507`, `:525`, `:554`); activity, detections and vessel
  groups get `getComparisonMode`.
- **2.3 Multi-hue.** `allowMultiHueColorRamp` is passed for environment (`:511`) but not for
  static environment (`:525`).
- **2.4 First dataview wins.** A merged group takes `color`, `maxZoom`, `group` (`:179`,
  `:188-189`) and, for context, `visible`, `pickable`, `type` (`:296-298`) from its first
  dataview only.
- **2.5 maxZoom.** Minimum over sublayers in `fourwings.ts:98-103`, `config.maxZoom` only in
  `vectors.ts:76`, `FOURWINGS_MAX_ZOOM` in `clusters.ts:99`. Also `vectors.ts:34` reads
  `dataset.unit` with no guard when no Fourwings dataset exists.

---

## 3. Available intervals

**Owns:** `#getDataviewAvailableIntervals` (`:57`), `#getAvailableIntervalsInDataviews` (`:88`).

- **L1** For every dataview, the result is a non-empty subset of `FOURWINGS_INTERVALS_ORDER`,
  `[]` for `HeatmapStatic`; priority `config.interval` > dataset intervals > `config.intervals`
  > default.
- **L2** For every list, `getAvailableIntervalsInDataviews` is the deduplicated union of the
  per-dataview results (check the output order against the code before writing the law).

Callers: `apps/platform/features/_map/timebar/Timebar.tsx:110`, `timebar-frames.ts:51`,
`_reports/tabs/environment/ReportEnvironmentGraph.tsx:72`. No tests today.

## 4. Context groups

**Owns:** `#groupContextDataviews` (`:254`), `#getContextDataviewsResolved` (`:266`).

- **L1** For every list, each dataview id lands in exactly one group; user tracks are never
  merged (comment at `:257`).
- **L2** Each resolved layer has one sublayer per grouped dataview, and layer ids are unique.

Callers: `apps/platform/features/_map/dataviews/selectors/dataviews.categories.selectors.ts`,
`_reports/reports-timeseries.hooks.ts:182`. Note 2.4 applies here too.

## 5. Comparison mode

**Owns:** `#getComparisonMode` (`:422`).

- **L1** Time compare if and only if both compare dates are set; otherwise bivariate if and
  only if every dataview is in `bivariateDataviews`.
- **5.1 Design question:** `[].every` is `true`, so an empty list returns bivariate. Callers
  pass non-empty groups today; state it as a limit or return compare.

---

## Decisions to make before building (most important first)

1. 1.1 — between two `HeatmapAnimated` layers, does the positions bump or the category win?
2. 2.1 — should the auxiliary layer query carry the timebar range?
3. 2.2, 2.3 — should environment, static and user-heatmap layers get the same comparison mode
   and multi-hue rule as activity?
4. 2.4, 2.5, 5.1 — first-dataview-wins, maxZoom and empty-list behavior: intended or not.

Each answer becomes a law (recorded in the oracle file with name, GitHub login and date) or a
stated limit. Bugs go into the oracle first, red on the unchanged code, then the fix.

---

## Appendix A — probes

Run from a scratch directory with
`NODE_OPTIONS=--conditions=development <repo>/node_modules/.bin/jiti <file>.ts`.
Replace `SRC` with the absolute path of `libs/deck-layer-composer/src`.

### sort-cycle.probe.ts (finding 1.1)

```ts
import { getDataviewsSorted } from 'SRC/resolvers/dataviews.ts'
const A = {
  id: 'detections-positions',
  category: 'detections',
  config: { type: 'HEATMAP_ANIMATED', visualizationMode: 'positions' },
}
const B = {
  id: 'activity-heatmap',
  category: 'activity',
  config: { type: 'HEATMAP_ANIMATED', visualizationMode: 'heatmap' },
}
const C = { id: 'track', category: 'vessels', config: { type: 'TRACK' } }
const perms = [
  [A, B, C],
  [A, C, B],
  [B, A, C],
  [B, C, A],
  [C, A, B],
  [C, B, A],
]
for (const p of perms)
  console.log(
    p.map((d) => d.id).join(','),
    '->',
    getDataviewsSorted(p as any)
      .map((d) => d.id)
      .join(',')
  )
```

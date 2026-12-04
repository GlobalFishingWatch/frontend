---
name: report-area-antimeridian
description: Antimeridian traps that silently drop features from area reports — a stale geometry.bbox that turf trusts, tile features in repeated world copies, MultiPoints holding both copies, and buffered areas split at ±180
paths:
  - 'apps/platform/features/_reports/**'
  - 'apps/platform/features/data/areas/areas.slice.ts'
  - 'libs/data-transforms/src/wrap-longitudes/**'
  - 'libs/deck-layers/src/layers/_shared/tiles.utils.ts'
  - 'libs/deck-layers/src/layers/context/ContextLayer.ts'
  - 'libs/deck-layers/src/layers/user/**'
  - 'libs/deck-layers/src/layers/fourwings/positions/**'
  - 'libs/deck-layers/src/layers/fourwings/clusters/**'
---

# Area reports lose antimeridian features silently

Found 2026-09-10 on an MPA report over FAO 71 (99°E to 175°W): 949 of 1011 areas. No error, just a
smaller number. Any count or coverage a few percent low on an area crossing ±180 is one of these.
Verify against source data with GDAL (`ogrinfo -dialect SQLITE -sql "… ST_Intersects(…)"`), not
against another part of the app.

## 1. Two bboxes per area, not interchangeable

| value                             | span                       | for                    |
| --------------------------------- | -------------------------- | ---------------------- |
| `Area.bounds`, `wrapGeometryBbox` | unwrapped, maxX can be 185 | fitBounds (continuous) |
| `geometry.bbox`, `getTurfBbox`    | matches the coordinates    | turf's prefilter       |

turf trusts a `bbox` member for fast rejection, so an unwrapped bbox makes
`booleanPointInPolygon([-175.2, -21.1], area)` false. `getTurfBbox` is
`bbox(geometry, { recompute: true })`; `recompute` is load-bearing (`@turf/bbox` returns an
existing member untouched). It is set once per area (`areas.slice.ts`, `selectReportBufferArea`),
not per cell — dropping the member would cost an O(n) walk per predicate call.

**Never store a `wrapGeometryBbox` result as `geometry.bbox`** (`get-turf-bbox.test.ts`).
`filterByPolygon` recomputes a missing member and **widens** an unwrapped one to a superset;
never clamp to `[-180, 180]`.

## 2. Tile features arrive in more than one world copy

A wide viewport makes `getSelectedTilesFeatures` return the same feature at `-180.8` and `179.2`.
A wrapped copy misses both halves of a split area, and `mergePickedFeatures` unions copies into a
360° geometry. `unwrapFeatureLongitudes` (inverse of `wrapFeatureLongitudes`) shifts each ring by
whole worlds and runs in `getSelectedTilesFeatures`, `ContextLayer.getPickingInfo`,
`UserBaseLayer.getPickingInfo` and `UserPointsTileLayer.getFeaturesFilteredByArea`.

- In `UserPointsTileLayer`, unwrap in `getFeaturesFilteredByArea`, **not** `getData`:
  `getViewportData` shares `getData` and feeds the timebar points graph, which filters against
  continuous (unwrapped-space) viewport bounds.
- `unwrapFeatureLongitudes` returns its argument by reference when nothing crossed a boundary
  (asserted with `toBe`). Keep that property.
- MultiPoints can hold a point and its copy one world away; each point is unwrapped on its own,
  and `getPolygonsCoverage` counts a non-polygon overlap by `area_km2`.
- Deliberately untouched (viewport-space consumers): `FourwingsPositionsTileLayer` and
  `FourwingsClustersLayer` `_onViewportLoad`. Fourwings cells are unaffected (coordinates come
  from `tile.bbox`, normalised by deck).

## 3. Buffered antimeridian areas are split, not shifted (fixed 2026-09-14)

`getGeometryDissolved` wraps areas touching ±179.5 to `lon + 360`, so a buffered geometry sits
at 180–185. `getBufferedArea` (`area-reports.utils.ts`, `splitAtAntimeridian`) now **cuts** it
with `splitGeometryAtAntimeridian`, keeps the unwrapped `bounds` for fitBounds and sets
`geometry.bbox` from `getTurfBbox`. Shifting a ring by a whole world cannot fix a ring that
straddles 180.

See [[platform-testing]].

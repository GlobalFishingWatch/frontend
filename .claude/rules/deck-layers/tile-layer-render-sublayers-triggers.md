---
name: tile-layer-render-sublayers-triggers
description: TileLayer caches sublayers per tile and ignores renderSubLayers changes; every value it closes over must be in updateTriggers.renderSubLayers
paths:
  - 'libs/deck-layers/src/layers/**'
---

# TileLayer only rebuilds sublayers when `updateTriggers.renderSubLayers` changes

deck.gl compares function props only when declared `compare: true`, and `TileLayer` declares
`renderSubLayers` as a plain `{ type: 'function' }`
(`@deck.gl/core/dist/lifecycle/prop-types.js`, `function.equal`). A new closure with new
colors or filters is therefore **not** a change. Each tile keeps its cached `tile.layers` until
`propsOrDataChanged` or `updateTriggersChanged` sets them to `null` in `TileLayer.updateState`.

**Why:** `ContextLayer` set `updateTriggers: { renderSubLayers: [highlightedFeaturesHash] }` on
2026-09-11 (`e74b3b9347`). From then on, changing an RFMO filter, color or thickness did
nothing until the next hover changed the highlight hash and the tiles happened to rebuild. It
looked like a dataview/URL bug. Found 2026-10-21.

**How to apply:** when a `renderSubLayers` closure reads a value from props (sublayer color,
thickness, filters, filter operators, highlight state), add that value, or a hash of it, to
`updateTriggers.renderSubLayers` on the TileLayer. `ContextLayer` builds a per-layer
`sublayersHash` for this. Putting the hash in a sublayer's `id` does not help on its own,
because the sublayers are never regenerated to pick up the new id.

Related: tile data handed to sublayers must keep a stable reference across those rebuilds. A
fresh filtered array makes deck re-tessellate every polygon on each hover.
`filterHiddenFeatures` in `context.utils.ts` caches its result per tile in a `WeakMap` for this
reason.

## The other direction: a prop change rebuilds every _cached_ tile, visible or not

When a TileLayer prop or update trigger changes, `updateState` nulls `tile.layers` for all of
`tileset.tiles`, which is the whole cache. `renderLayers` maps that same list, so a sublayer is
recreated for each cached tile. Its accessors (`getFillColor`, …) then run in
`Layer._updateAttributes`, and nothing checks visibility first. `filterSubLayer` only culls the
draw. This is true in 9.4.2 (`dist/tile-layer/tile-layer.js` `updateState` / `renderLayers`) and
in 10.0.0-alpha.3 (`src/tile-layer/tile-layer.ts:278-281`), checked 2026-12-01.

**Why it matters:** the fourwings heatmap passes `startTime`/`endTime` as props, so every timebar
step reruns the per-cell window aggregation and color scale for the whole cache. The cache is
capped at 256 MB, not at the visible tiles. A Node replica of the Sum path measured 20–240 ms per
step for 12–40 cached tiles of about 6k cells each.

**How to apply:** when you profile a slow per-frame TileLayer update, count cached tiles, not
visible ones. Limit the cost to visible tiles, or move the per-frame value into a uniform, before
you reach for GPU compute.

In the app (profiled 2026-12-01) this rebuild cost about 45 ms per step, and the timebar graph
cost about 160 ms ([[timebar-graph-step-cost]]). Profile the whole step before optimising here.

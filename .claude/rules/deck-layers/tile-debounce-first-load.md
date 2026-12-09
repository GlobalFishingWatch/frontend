---
name: tile-debounce-first-load
description: TileLayer debounceTime is fixed when deck builds the tileset; the fourwings heatmap loads its first viewport with no debounce through DebounceUpdatingTileset2D
paths:
  - 'libs/deck-layers/src/layers/fourwings/FourwingsTileLayer.ts'
  - 'libs/deck-layers/src/layers/fourwings/heatmap/FourwingsHeatmapTileLayer.ts'
  - 'libs/deck-layers/src/layers/basemap/BasemapLayer.ts'
  - 'libs/deck-layers/src/layers/context/ContextLayer.ts'
---

# A tile `debounceTime` delays the first paint too

deck's `Tileset2D` builds its loaders.gl `RequestScheduler` once, with the `debounceTime` it has
then, and `setOptions` ignores later changes. The scheduler restarts the timer every time
requests are rescheduled, and the map reschedules during setup (resize, fit bounds, the second
dataset wave). The heatmap's 500ms therefore held the first tiles back ~615ms after the deck
context on a local production build (2026-12-07). With no debounce on the first load: ~93ms.

**Why:** the debounce exists to coalesce pans, zooms and filter bursts. On the first load there
is nothing loaded yet to coalesce, so it is pure latency on the map's first paint.

**How to apply:**

- `FourwingsTileLayer` uses `DebounceUpdatingTileset2D` (forwards `debounceTime` to the private
  `_requestScheduler`, deck.gl 9.x). Recheck it when upgrading deck.gl.
- `FourwingsHeatmapTileLayer` passes `debounceTime: 0` until `state.firstViewportLoaded` (sticky,
  never reset), then the prop. The flag lives in layer state, not in the tileset: the tileset is
  rebuilt on every `getTileData` cache-key change, and those changes must stay debounced.
- Same 8 heatmap requests and no aborts on load as before. The basemap (200ms) and context
  layers (500ms) still debounce their first load; apply the same pattern to them if their first
  tiles matter.

---
name: fourwings-gpu-colors
description: How the gpuColors heatmap path computes Compare colors in the vertex shader, the deck/luma traps it works around, and why the color domain stays on the CPU
---

# `gpuColors` colors Compare heatmap cells in the vertex shader

Since 2026-12-01 `FourwingsHeatmapLayer` renders `FourwingsHeatmapCellsLayer` instead of a
`SolidPolygonLayer` with the `getFillColor` accessor when `gpuColors` is set, the mode is
Compare, and every scale is a clamped ascending polylinear one (`getColorStops`). Off by
default; the platform turns it on with the `gpuColors=true` URL param. Each tile uploads its
running totals ([[fourwings-dense-running-totals]]) once as textures; a timebar step only changes
the `startFrame`/`endFrame` uniforms.

**Why:** with the accessor, every timebar step reran the window aggregation and the color scale
for every cached tile ([[tile-layer-render-sublayers-triggers]]).

**How to apply — traps the layer works around:**

- **The cell index is `rowIndexes`.** `SolidPolygonLayer` 9.4 already has a per-vertex
  `rowIndexes` attribute for picking, equal to the feature index for plain data. No extra
  attribute is needed.
- **Inject at `vs:#main-end`, not `vs:DECKGL_FILTER_COLOR`.** luma places hook functions before
  the layer's main source, so a hook body cannot see `rowIndexes` or `vColor`. `#main-end` runs
  inside `main()` after `calculatePosition`, where both are in scope. It overwrites `vColor`,
  so remember `layer.opacity`.
- **Float and integer textures need a `nearest` sampler.** A `rgba32float` texture with linear
  filtering is incomplete in WebGL2 without `OES_texture_float_linear`, and `texelFetch` then
  reads zeros. Integer textures (`rgba32sint`, the per-cell meta) are never filterable.
- **The 256 MB tile cache must count the textures.** `Tileset2D` reads `content.byteLength` once
  on load and subtracts the same value on eviction. Raising it later breaks the accounting, so
  `FourwingsHeatmapTileLayer._getTileData` adds `getCellsTexturesByteLength` before returning.
- **`aggregatedValues` is no longer a side effect of drawing.** `FourwingsHeatmapLayer.getData()`
  and `getPickingInfo` fill it on read for the current window. Hotspots, the assistant and the
  histograms read it through `getViewportData`.
- **Float32 running totals in the textures.** Colors can land one step off at a bin edge on long
  series with large values (a `ponytail:` comment marks it). Not seen in the A/B below.

## Color domain stays on the CPU (measured 2026-12-01)

A transform-feedback pass that read every cell's window aggregation back from the same shader was
built and measured, then dropped. Dev server, M1 Pro, 3-month DAY range at zoom 2.5: sampled
domain 6–21 ms on the CPU against 8–10 ms on the GPU. The synchronous readback costs about what
the CPU aggregation over running totals costs. `ckmeans` and `removeOutliers` cannot move to the
GPU anyway, and with `skipColorDomainSampling` they are most of the time. Re-measure before
trying again, for example on a much denser viewport.

## Verifying a change to the shader

`FourwingsHeatmapCellsLayer.spec.ts` mirrors the shader's texture reads in JS and checks them
against `aggregateCell` and `writeScaleColor`. It cannot compile GLSL. A shader error shows only
in a browser, as a console error at draw time.

For pixel parity, compare GPU against CPU in a real browser ([[browser-testing-uses-platform-e2e]]).
Two loads of the same build settle on one of a few color domains (seen: 1.2% of pixels differ
CPU vs CPU), and the legend markup does not reveal which. So a GPU capture has to match **one of
two** CPU captures pixel for pixel, not a single one. Measured that way on 2026-12-01: 0 differing
pixels, before and after 3 timebar steps.

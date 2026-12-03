---
name: label-layer-atlas-per-instance
description: deck uploads the font atlas once per TextLayer (~22 MB each); LabelLayer now shares one texture, and per-tile labels must go through it
paths:
  - 'libs/deck-layers/src/layers/labels/**'
  - 'libs/deck-layers/src/layers/basemap/**'
  - 'libs/deck-layers/src/layers/bathymetry-contour/**'
---

# Every `LabelLayer` instance uploads its own font atlas

`LabelLayer` defaults to a `characterSet` of about 700 glyphs (Latin, Cyrillic, Arabic, CJK) as
an SDF atlas: a 1024×4096 RGBA texture with a full mip chain, about 22 MB. deck caches the atlas
_pixels_ per font key, but each `MultiIconLayer` turns its `iconAtlas` prop into its own
texture (`LayerState._updateAsyncProp` → `createTexture`). A `LabelLayer` created in
`renderSubLayers` therefore costs one atlas **per tile**.

**Why:** measured 2026-12-02 with a WebGL allocation tracker on the dev server (live total
matched luma's `GPU Memory` within 5 MB):

- Bathymetry contours, after zooming: 24 atlases, ~540 MB of textures. Fixed by
  `characterSet: '0123456789'` on the contour labels (the atlas becomes 1024×64, ~0.35 MB):
  794 → 164 MB GPU memory, and 955 → 241 MB with every environment layer on.
- Basemap labels (`BasemapLabelsLayer`, also per tile, needs the full set): 463 MB on load,
  ~1.36 GB after panning and zooming over Europe. Fixed the same day by sharing the texture:
  `LabelLayer` renders `SharedAtlasTextLayer`, which passes one texture per device and atlas
  object as the characters sublayer's `iconAtlas` (deck's `createTexture` returns a `Texture`
  unchanged, and `IconManager` never deletes an external one). Same scenario after: ~100 MB, one
  21 MB atlas for every label layer on the map.

**How to apply:**

- A `LabelLayer` that renders a known alphabet (numbers, ids) passes its own small
  `characterSet`.
- Render labels through `LabelLayer`, never a bare `TextLayer`: only `LabelLayer` shares the atlas
  texture. The deck atlas cache key ignores `characterSet`, so every label layer with the same font
  settings shares (and grows) one atlas.
- A texture whose atlas object is replaced (a layer added characters) is never deleted (marked
  `ponytail:` in `LabelLayer.ts`). Add refcounting if growth turns out to be frequent.
- Measure GPU memory with luma's `GPU Memory` stat, and attribute it by patching
  `WebGL2RenderingContext.prototype.texStorage2D` / `bufferData` to log size and stack.

See [[label-layer-sdf-outline-opacity]] and [[deck-collision-priority-range]].

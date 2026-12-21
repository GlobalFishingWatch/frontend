---
name: wgsl-shader-port
description: How to give a custom deck layer a WGSL twin of its GLSL injections, and the WGSL #main-end trap
paths:
  - 'libs/deck-layers/src/layers/user/UserTracksLayer.ts'
  - 'libs/deck-layers/src/layers/vessel/VesselEventIconLayer.ts'
  - 'libs/deck-layers/src/layers/vessel/VesselTrackPathLayer.ts'
  - 'libs/deck-layers/src/layers/fourwings/vectors/VectorsLayer.ts'
  - 'libs/deck-layers/src/layers/fourwings/positions/FourwingsPositionsIconLayer.ts'
  - 'libs/deck-layers/src/layers/labels/LabelLayer.ts'
  - 'libs/deck-layers/src/layers/bathymetry-contour/BathymetryContourLayer.ts'
  - 'libs/deck-layers/src/layers/_shared/wgsl.utils.ts'
---

# Porting a layer's shader injections to WGSL

As of 2026-12-21 (deck 10.0.0-rc.2, luma 10.0.6) every custom layer has a WGSL twin.

**Why:** WebGPU needs WGSL; WebGL (our browser floor and CI) still needs GLSL, so each custom
layer keeps both. Only the expressions should be duplicated, not the declarations.

**How to apply:**

- Declare instance attributes in the plugin's `vertexInputs` and varyings in
  `interStageVariables`. luma generates the GLSL `in`/`out` and the WGSL locations from them.
  Delete the hand-written `glsl:vs:#decl` / `glsl:fs:#decl` lines: luma throws if a name is
  declared twice.
- Uniform module: keep `vs`/`fs` (GLSL) and set `source: getWGSLUniformsSource(name, uniformTypes)`
  (`_shared/wgsl.utils.ts`). It builds the WGSL struct from the same `uniformTypes` that pack the
  buffer, so field order cannot drift. The var name is the module `name`.
- Built-in WGSL hooks differ from GLSL: the WGSL `PathLayer` passes `DECKGL_FILTER_SIZE` the half
  width in **pixels** (GLSL non-billboard: common units, so drop `project_pixel_size`), and has no
  vertex `DECKGL_FILTER_COLOR`; use `DECKGL_FILTER_PATH_COLOR_VERTEX`. Read the layer's
  `*.wgsl.js` in `node_modules/@deck.gl` before porting a hook.
- A `glsl:fs:#main-start` that reads a varying moves to `wgsl:fs:DECKGL_FILTER_COLOR`: varyings are
  copied in after `#main-start` in WGSL. Write `vs:#main-end` work in `DECKGL_FILTER_GL_POSITION`.
- GLSL `mod()` floors, WGSL `%` truncates: write `x - m * floor(x / m)`.
- Hook bodies get pointers in WGSL: `*size *= …`, `(*color).a *= …`.
- **Never use `wgsl:vs:#main-end` to write a varying.** In WGSL it lands after the entry point's
  `return`: Tint warns "code is unreachable" and the varying stays 0. Write it in a hook that runs
  before the return (for example `DECKGL_FILTER_SIZE`). GLSL `#main-end` is fine.
- Assembling is not compiling. Check both languages with the real compiler: assemble with
  `getShaderAssembler(lang)` + `resolveShaderPlugins` (as luma `GPUVectorModel` does, with
  `layerUniforms` in the default modules), then `device.createShaderModule().getCompilationInfo()`
  and WebGL2 `compileShader`/`linkProgram` in Chrome on a localhost page.

## Non-shader traps found on WebGPU

- Textures we create ourselves need `device.generateMipmapsWebGPU(texture)` (WebGL:
  `generateMipmapsWebGL`). A mip chain left empty samples as transparent.
- `transitions` on attributes hide the layer entirely on WebGPU in rc.2. `LabelLayer` passes
  `transitions: {}` there (marked `shortcut:`); re-test on each deck upgrade.
- No GPU validation error is raised for either: bisect visually (swap props on a test layer via
  `deck.setProps({ layers })` in the console) and compare with `type: 'webgl'`.

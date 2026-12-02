import type { DefaultProps, LayerContext, UpdateParameters } from '@deck.gl/core'
import type { SolidPolygonLayerProps } from '@deck.gl/layers'
import { SolidPolygonLayer } from '@deck.gl/layers'

import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'

import type { FourwinsTileLayerScale } from './fourwings-heatmap.types'
import { FourwingsAggregationOperation } from './fourwings-heatmap.types'
import { getColorStops, getSublayersVisibleValuesHash } from './fourwings-heatmap.utils'

type Texture = ReturnType<LayerContext['device']['createTexture']>
type VisibleRange = { minVisibleValue?: number; maxVisibleValue?: number }

type _FourwingsHeatmapCellsLayerProps = {
  /** Window `[startFrame, endFrame)`, in frames since the tile's buffered start */
  startFrame: number
  endFrame: number
  aggregationOperation?: FourwingsAggregationOperation
  /** One clamped ascending scale per sublayer: `getColorStops` must accept every one */
  scales: FourwinsTileLayerScale[]
  sublayers?: VisibleRange[]
}

export type FourwingsHeatmapCellsLayerProps = _FourwingsHeatmapCellsLayerProps &
  SolidPolygonLayerProps

const defaultProps: DefaultProps<FourwingsHeatmapCellsLayerProps> = {
  startFrame: 0,
  endFrame: 0,
  aggregationOperation: FourwingsAggregationOperation.Sum,
  scales: [],
  sublayers: [],
}

// Float32 can't hold Infinity reliably across drivers; any real value sits inside these
const NO_MIN_VISIBLE = -3e38
const NO_MAX_VISIBLE = 3e38

export const isAvgAggregation = (aggregationOperation?: FourwingsAggregationOperation) =>
  aggregationOperation === FourwingsAggregationOperation.Avg

const getFramesChannels = (withNonZeroCounts: boolean) => (withNonZeroCounts ? 4 : 2)

/** Width and height that hold `texels` row by row without passing the device limit */
export function getTextureSize(texels: number, maxDimension: number) {
  const width = Math.max(1, Math.min(texels, maxDimension))
  return { width, height: Math.max(1, Math.ceil(texels / width)) }
}

function countTexels(features: FourwingsFeature[]) {
  let texels = 0
  let sublayerCount = 0
  for (const { properties } of features) {
    sublayerCount = Math.max(sublayerCount, properties.sums.length)
    for (const sums of properties.sums) {
      if (sums) texels += sums.length
    }
  }
  return { texels, sublayerCount }
}

/** Bytes the frames and meta textures take on the GPU, so the tile cache can count them */
export function getCellsTexturesByteLength(
  features: FourwingsFeature[],
  aggregationOperation?: FourwingsAggregationOperation
) {
  const { texels, sublayerCount } = countTexels(features)
  const framesBytes = texels * getFramesChannels(isAvgAggregation(aggregationOperation)) * 4
  const metaBytes = features.length * sublayerCount * 4 * 4
  return framesBytes + metaBytes
}

/**
 * Packs every cell's running totals for the vertex shader.
 * - `frames`: one texel per running-total entry: (sum, count, nonZeroCount) for avg, (sum, count) for sum
 * - `meta`: one texel per `cellIndex * sublayerCount + sublayer`: (first frames texel, startOffset,
 *   values length, 0). A length of 0 means the cell holds no data for that sublayer
 * Both are laid out row by row, `width` texels per row.
 */
export function packCellsTextures(
  features: FourwingsFeature[],
  aggregationOperation: FourwingsAggregationOperation | undefined,
  maxDimension: number
) {
  const withNonZeroCounts = isAvgAggregation(aggregationOperation)
  const channels = getFramesChannels(withNonZeroCounts)
  const { texels, sublayerCount } = countTexels(features)
  const framesSize = getTextureSize(texels, maxDimension)
  const metaSize = getTextureSize(features.length * sublayerCount, maxDimension)
  const frames = new Float32Array(framesSize.width * framesSize.height * channels)
  const meta = new Int32Array(metaSize.width * metaSize.height * 4)

  let base = 0
  features.forEach(({ properties }, cellIndex) => {
    const { sums, counts, nonZeroCounts, startOffsets } = properties
    for (let s = 0; s < sublayerCount; s++) {
      const sublayerSums = sums[s]
      if (!sublayerSums) continue
      const sublayerCounts = counts[s]
      // nonZeroCounts is only parsed for avg datasets; aggregateCellWindow falls back to counts too
      const denominators = nonZeroCounts?.[s] ?? sublayerCounts
      const m = (cellIndex * sublayerCount + s) * 4
      meta[m] = base
      meta[m + 1] = startOffsets[s]
      meta[m + 2] = sublayerSums.length - 1
      for (let i = 0; i < sublayerSums.length; i++) {
        const o = (base + i) * channels
        // ponytail: Float32 running totals lose precision on long series with large values, so a
        // cell at a bin edge can land one color step away from the CPU path. Upgrade path:
        // per-chunk totals relative to the chunk start
        frames[o] = sublayerSums[i]
        frames[o + 1] = sublayerCounts[i]
        if (withNonZeroCounts) frames[o + 2] = denominators[i]
      }
      base += sublayerSums.length
    }
  })
  return { frames, framesSize, meta, metaSize, sublayerCount, channels }
}

/**
 * One row per sublayer: texel 0 = (stops, minVisible, maxVisible, 0), texels 1..stops = domain,
 * then one texel per stop color (r, g, b in 0-255, a in 0-1)
 */
export function packRampsTexture(scales: FourwinsTileLayerScale[], sublayers: VisibleRange[] = []) {
  const stops = scales.map((scale) => getColorStops(scale))
  const maxStops = Math.max(1, ...stops.map((s) => s?.domain.length ?? 0))
  const width = 1 + maxStops * 2
  const height = Math.max(1, scales.length)
  const ramps = new Float32Array(width * height * 4)
  stops.forEach((stop, row) => {
    const o = row * width * 4
    const { minVisibleValue, maxVisibleValue } = sublayers[row] || {}
    ramps[o] = stop?.domain.length ?? 0
    ramps[o + 1] = minVisibleValue ?? NO_MIN_VISIBLE
    ramps[o + 2] = maxVisibleValue ?? NO_MAX_VISIBLE
    if (!stop) return
    const n = stop.domain.length
    stop.domain.forEach((d, i) => {
      ramps[o + (1 + i) * 4] = d
    })
    ramps.set(stop.colors, o + (1 + n) * 4)
  })
  return { ramps, width, height }
}

const uniformBlock = /* glsl */ `\
layout(std140) uniform fourwingsCellsUniforms {
  int startFrame;
  int endFrame;
  int sublayerCount;
  int isAvg;
} fourwingsCells;
`

const vs = /* glsl */ `\
${uniformBlock}
uniform highp sampler2D fourwingsCells_frames;
uniform highp isampler2D fourwingsCells_meta;
uniform highp sampler2D fourwingsCells_ramps;

ivec2 fourwingsCells_texel(int index, ivec2 size) {
  return ivec2(index % size.x, index / size.x);
}

float fourwingsCells_domain(int stop, int sublayer) {
  return texelFetch(fourwingsCells_ramps, ivec2(1 + stop, sublayer), 0).x;
}

// Same steps as aggregateCell + the Compare color accessor + writeScaleColor on the CPU
vec4 fourwingsCells_getColor(int cellIndex) {
  ivec2 framesSize = textureSize(fourwingsCells_frames, 0);
  ivec2 metaSize = textureSize(fourwingsCells_meta, 0);
  int startFrame = fourwingsCells.startFrame;
  int endFrame = fourwingsCells.endFrame;
  int chosen = -1;
  float chosenValue = 0.0;
  for (int s = 0; s < fourwingsCells.sublayerCount; s++) {
    ivec4 meta = texelFetch(
      fourwingsCells_meta,
      fourwingsCells_texel(cellIndex * fourwingsCells.sublayerCount + s, metaSize),
      0
    );
    int base = meta.x;
    int startOffset = meta.y;
    int len = meta.z;
    if (len == 0 || endFrame - startOffset < 0 || startFrame - startOffset >= len) continue;
    int from = max(startFrame - startOffset, 0);
    int to = startFrame == endFrame ? from + 1 : min(endFrame - startOffset, len);
    if (to <= from) continue;
    vec4 a = texelFetch(fourwingsCells_frames, fourwingsCells_texel(base + from, framesSize), 0);
    vec4 b = texelFetch(fourwingsCells_frames, fourwingsCells_texel(base + to, framesSize), 0);
    // no frame with data in the window: undefined, not 0
    if (b.y - a.y == 0.0) continue;
    float value = b.x - a.x;
    if (fourwingsCells.isAvg == 1) {
      float nonZero = b.z - a.z;
      value /= nonZero == 0.0 ? 1.0 : nonZero;
    }
    vec4 head = texelFetch(fourwingsCells_ramps, ivec2(0, s), 0);
    if (value < head.y || value > head.z) continue;
    if (chosen == -1 || value > chosenValue) {
      chosen = s;
      chosenValue = value;
    }
  }
  if (chosen == -1) {
    return vec4(0.0);
  }
  // d3 scaleLinear().clamp(true) over the sublayer's stops
  int stops = int(texelFetch(fourwingsCells_ramps, ivec2(0, chosen), 0).x);
  int last = stops - 1;
  float x = clamp(
    chosenValue,
    fourwingsCells_domain(0, chosen),
    fourwingsCells_domain(last, chosen)
  );
  int i = 1;
  while (i < last && fourwingsCells_domain(i, chosen) <= x) i++;
  i--;
  float d0 = fourwingsCells_domain(i, chosen);
  float span = fourwingsCells_domain(i + 1, chosen) - d0;
  float t = span != 0.0 ? (x - d0) / span : 0.5;
  vec4 lowColor = texelFetch(fourwingsCells_ramps, ivec2(1 + stops + i, chosen), 0);
  vec4 highColor = texelFetch(fourwingsCells_ramps, ivec2(2 + stops + i, chosen), 0);
  vec4 color = mix(lowColor, highColor, t);
  return vec4(color.rgb / 255.0, color.a);
}
`

const fourwingsCellsModule = {
  name: 'fourwingsCells',
  vs,
  uniformTypes: {
    startFrame: 'i32',
    endFrame: 'i32',
    sublayerCount: 'i32',
    isAvg: 'i32',
  },
} as const

type FourwingsHeatmapCellsLayerState = {
  framesTexture?: Texture
  metaTexture?: Texture
  rampsTexture?: Texture
  sublayerCount: number
}

const NEAREST_SAMPLER = { minFilter: 'nearest', magFilter: 'nearest' } as const

/**
 * The Compare heatmap with the per-frame work on the GPU. The cells' running totals live in
 * textures uploaded once per tile; the window aggregation, visible-range filter, max-sublayer pick
 * and color ramp run in the vertex shader. A timebar step only changes `startFrame`/`endFrame`
 * uniforms: no accessor runs and no attribute is uploaded.
 * WebGL2 only (texelFetch on float and integer textures). Bivariate and TimeCompare stay on the CPU.
 */
export class FourwingsHeatmapCellsLayer extends SolidPolygonLayer<
  FourwingsFeature,
  Required<_FourwingsHeatmapCellsLayerProps>
> {
  static layerName = 'FourwingsHeatmapCellsLayer'
  static defaultProps = defaultProps
  declare state: SolidPolygonLayer['state'] & FourwingsHeatmapCellsLayerState

  getShaders(type: 'top' | 'side') {
    const shaders = super.getShaders(type)
    return {
      ...shaders,
      modules: [...(shaders.modules || []), fourwingsCellsModule],
      inject: {
        ...shaders.inject,
        // runs after calculatePosition, where vColor and rowIndexes (the cell index) are in scope
        'vs:#main-end': /* glsl */ `
          vColor = fourwingsCells_getColor(int(rowIndexes));
          vColor.a *= layer.opacity;
        `,
      },
    }
  }

  updateState(params: UpdateParameters<this>) {
    super.updateState(params)
    const { props, oldProps, changeFlags } = params
    const { device } = this.context
    if (
      changeFlags.dataChanged ||
      props.aggregationOperation !== oldProps.aggregationOperation ||
      !this.state.framesTexture
    ) {
      this.state.framesTexture?.destroy()
      this.state.metaTexture?.destroy()
      const { frames, framesSize, meta, metaSize, sublayerCount, channels } = packCellsTextures(
        props.data as FourwingsFeature[],
        props.aggregationOperation,
        device.limits.maxTextureDimension2D
      )
      this.state.framesTexture = device.createTexture({
        format: channels === 4 ? 'rgba32float' : 'rg32float',
        ...framesSize,
        data: frames,
        mipLevels: 1,
        sampler: NEAREST_SAMPLER,
      })
      this.state.metaTexture = device.createTexture({
        format: 'rgba32sint',
        ...metaSize,
        data: meta,
        mipLevels: 1,
        sampler: NEAREST_SAMPLER,
      })
      this.state.sublayerCount = sublayerCount
    }
    if (
      props.scales !== oldProps.scales ||
      getSublayersVisibleValuesHash(props.sublayers) !==
        getSublayersVisibleValuesHash(oldProps.sublayers) ||
      !this.state.rampsTexture
    ) {
      this.state.rampsTexture?.destroy()
      const { ramps, width, height } = packRampsTexture(props.scales, props.sublayers)
      this.state.rampsTexture = device.createTexture({
        format: 'rgba32float',
        width,
        height,
        data: ramps,
        mipLevels: 1,
        sampler: NEAREST_SAMPLER,
      })
    }
  }

  draw(params: any) {
    const { startFrame, endFrame, aggregationOperation } = this.props
    const { framesTexture, metaTexture, rampsTexture, sublayerCount } = this.state
    for (const model of this.getModels()) {
      model.shaderInputs.setProps({
        fourwingsCells: {
          startFrame,
          endFrame,
          sublayerCount,
          isAvg: isAvgAggregation(aggregationOperation) ? 1 : 0,
          fourwingsCells_frames: framesTexture,
          fourwingsCells_meta: metaTexture,
          fourwingsCells_ramps: rampsTexture,
        },
      })
    }
    super.draw(params)
  }

  finalizeState(context: LayerContext) {
    super.finalizeState(context)
    this.state.framesTexture?.destroy()
    this.state.metaTexture?.destroy()
    this.state.rampsTexture?.destroy()
  }
}

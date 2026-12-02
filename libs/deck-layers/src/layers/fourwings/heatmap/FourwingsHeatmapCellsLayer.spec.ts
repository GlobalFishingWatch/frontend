import { scaleLinear } from 'd3-scale'
import { describe, expect, it } from 'vitest'

import { getFourwingsCellTotals } from '@globalfishingwatch/deck-loaders'

import { FourwingsAggregationOperation } from './fourwings-heatmap.types'
import { aggregateCell, writeScaleColor } from './fourwings-heatmap.utils'
import {
  getCellsTexturesByteLength,
  getTextureSize,
  packCellsTextures,
  packRampsTexture,
} from './FourwingsHeatmapCellsLayer'

// A JS mirror of fourwingsCells_getColor's window step, reading the packed textures exactly as the
// shader's texelFetch does. Float32 math like the GPU
function shaderAggregate(
  packed: ReturnType<typeof packCellsTextures>,
  cellIndex: number,
  sublayer: number,
  startFrame: number,
  endFrame: number,
  isAvg: boolean
) {
  const { frames, meta, sublayerCount, channels } = packed
  const m = (cellIndex * sublayerCount + sublayer) * 4
  const [base, startOffset, len] = [meta[m], meta[m + 1], meta[m + 2]]
  if (len === 0 || endFrame - startOffset < 0 || startFrame - startOffset >= len) return undefined
  const from = Math.max(startFrame - startOffset, 0)
  const to = startFrame === endFrame ? from + 1 : Math.min(endFrame - startOffset, len)
  if (to <= from) return undefined
  const a = (base + from) * channels
  const b = (base + to) * channels
  if (frames[b + 1] - frames[a + 1] === 0) return undefined
  const value = Math.fround(frames[b] - frames[a])
  if (!isAvg) return value
  const nonZero = frames[b + 2] - frames[a + 2]
  return Math.fround(value / (nonZero || 1))
}

// seeded so a failure reproduces
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

function randomFeatures(rand: () => number, count: number, sublayers: number) {
  return Array.from({ length: count }, () => {
    const values = Array.from({ length: sublayers }, () =>
      rand() < 0.2
        ? undefined
        : Array.from({ length: 1 + Math.floor(rand() * 40) }, () => {
            const r = rand()
            return r < 0.3 ? undefined : r < 0.45 ? 0 : Math.round(rand() * 1000) / 10
          })
    )
    return {
      properties: {
        ...getFourwingsCellTotals(values, { withNonZeroCounts: true }),
        startOffsets: values.map(() => Math.floor(rand() * 20)),
      },
    } as any
  })
}

describe('FourwingsHeatmapCellsLayer textures', () => {
  it.each([FourwingsAggregationOperation.Sum, FourwingsAggregationOperation.Avg])(
    'reproduces aggregateCell for random windows (%s)',
    (aggregationOperation) => {
      const rand = random(42)
      const features = randomFeatures(rand, 200, 3)
      // a tiny max dimension forces several rows, so the 2D wrapping is exercised too
      const packed = packCellsTextures(features, aggregationOperation, 64)
      const isAvg = aggregationOperation === FourwingsAggregationOperation.Avg
      for (let i = 0; i < 500; i++) {
        const startFrame = Math.floor(rand() * 60)
        const endFrame = startFrame + Math.floor(rand() * 30)
        const cellIndex = Math.floor(rand() * features.length)
        const expected = aggregateCell({
          cell: features[cellIndex].properties,
          startFrame,
          endFrame,
          aggregationOperation,
        })
        expected.forEach((value, s) => {
          const actual = shaderAggregate(packed, cellIndex, s, startFrame, endFrame, isAvg)
          if (value === undefined) {
            expect(actual).toBeUndefined()
          } else {
            expect(actual).toBeCloseTo(value, 2)
          }
        })
      }
    }
  )

  it('wraps texels into rows within the device limit', () => {
    expect(getTextureSize(0, 16)).toEqual({ width: 1, height: 1 })
    expect(getTextureSize(10, 16)).toEqual({ width: 10, height: 1 })
    expect(getTextureSize(33, 16)).toEqual({ width: 16, height: 3 })
  })

  it('counts the GPU bytes of both data textures', () => {
    const features = [
      { properties: { ...getFourwingsCellTotals([[1, 2], undefined]), startOffsets: [0, 0] } },
    ] as any
    // frames: 3 running-total texels × rg32float, meta: 1 cell × 2 sublayers × rgba32sint
    expect(getCellsTexturesByteLength(features)).toBe(3 * 8 + 2 * 16)
    expect(getCellsTexturesByteLength(features, FourwingsAggregationOperation.Avg)).toBe(
      3 * 16 + 2 * 16
    )
  })

  it('packs ramps the shader turns into the same colors as writeScaleColor', () => {
    const color = (r: number, a = 1) => ({ r, g: r / 2, b: 255 - r, a })
    const scale = scaleLinear(
      [0, 5, 20, 100],
      [color(0, 0.2), color(80), color(160), color(255)]
    ).clamp(true) as any
    const { ramps, width } = packRampsTexture([scale], [{ minVisibleValue: 1 }])
    const texel = (x: number) => ramps.subarray(x * 4, x * 4 + 4)
    const [stops, minVisible, maxVisible] = texel(0)
    expect([stops, minVisible]).toEqual([4, 1])
    expect(maxVisible).toBeGreaterThan(1e38)
    expect(width).toBe(1 + 4 * 2)

    const domain = (i: number) => texel(1 + i)[0]
    for (const value of [-3, 0, 2.5, 5, 7, 20, 64, 100, 400]) {
      // the shader's ramp lookup
      const last = stops - 1
      const x = Math.min(Math.max(value, domain(0)), domain(last))
      let i = 1
      while (i < last && domain(i) <= x) i++
      i--
      const span = domain(i + 1) - domain(i)
      const t = span ? (x - domain(i)) / span : 0.5
      const lo = texel(1 + stops + i)
      const hi = texel(2 + stops + i)
      const gpu = [0, 1, 2, 3].map((c) => lo[c] * (1 - t) + hi[c] * t)

      const cpu = [0, 0, 0, 0] as any
      writeScaleColor(scale, value, cpu)
      expect(gpu.slice(0, 3)).toEqual(cpu.slice(0, 3).map((v: number) => expect.closeTo(v, 3)))
      expect(gpu[3] * 255).toBeCloseTo(cpu[3], 3)
    }
  })
})

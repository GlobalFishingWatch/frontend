import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'
import { scaleLinear } from 'd3-scale'
import { describe, expect, it } from 'vitest'

import { getFourwingsCellTotals } from '@globalfishingwatch/deck-loaders'

import { FourwingsAggregationOperation, FourwingsComparisonMode } from './fourwings-heatmap.types'
import { EMPTY_CELL_COLOR } from './fourwings-heatmap.utils'
import { FourwingsHeatmapCellsLayer } from './FourwingsHeatmapCellsLayer'
import { FourwingsHeatmapLayer } from './FourwingsHeatmapLayer'

const startTime = Date.UTC(2023, 0, 1)
const endTime = Date.UTC(2023, 5, 1)

const colorObj = (v: number) => ({ r: v, g: v, b: v, a: 1 })
// 0..100 → black..white, mirrors the scales the tile layer builds
const scale = scaleLinear([0, 100], [colorObj(0), colorObj(255)]).clamp(true) as any

const baseProps = {
  id: 'fourwings-cell-test',
  startTime,
  endTime,
  category: 'activity',
  resolution: 'default',
  tile: { index: { x: 0, y: 0, z: 0 } },
  tilesCache: { bufferedStart: startTime },
  sublayers: [{ id: 'ais' }, { id: 'vms' }],
  aggregationOperation: FourwingsAggregationOperation.Sum,
  comparisonMode: FourwingsComparisonMode.Compare,
  colorDomain: [0, 100],
  colorRanges: [
    [colorObj(0), colorObj(255)],
    [colorObj(0), colorObj(255)],
  ],
  scales: [scale, scale],
} as any

const makeLayer = (props: Record<string, unknown> = {}) => {
  const layer = new FourwingsHeatmapLayer({ ...baseProps, ...props })
  layer.timeRangeKey = '0-2'
  layer.startFrame = 0
  layer.endFrame = 2
  return layer
}

const feature = (values: number[][]) =>
  ({
    properties: {
      ...getFourwingsCellTotals(values),
      startOffsets: values.map(() => 0),
    },
  }) as any

const target = { target: [0, 0, 0, 0] as any }

describe('FourwingsHeatmapLayer', () => {
  describe('getCompareFillColor', () => {
    it('colors the cell by its highest sublayer aggregation', () => {
      const f = feature([
        [10, 10],
        [30, 30],
      ])
      // sublayer aggregations: [20, 60] → chosen 60 → scale(60) = 153
      expect(makeLayer().getCompareFillColor(f, target)).toEqual([153, 153, 153, 255])
      expect(f.aggregatedValues).toEqual([20, 60])
    })

    it('hides cells outside the visible value range', () => {
      const f = feature([[10, 10]])
      // The range lives on the sublayer, not on the layer: several dataviews merge into one
      // heatmap and each keeps its own range
      expect(
        makeLayer({ sublayers: [{ id: 'ais', minVisibleValue: 30 }] }).getCompareFillColor(
          f,
          target
        )
      ).toEqual(EMPTY_CELL_COLOR)
      expect(
        makeLayer({ sublayers: [{ id: 'ais', maxVisibleValue: 10 }] }).getCompareFillColor(
          f,
          target
        )
      ).toEqual(EMPTY_CELL_COLOR)
    })

    it('ignores the layer level range, which only carries the first merged dataview', () => {
      const f = feature([[10, 10]])
      expect(makeLayer({ minVisibleValue: 30 }).getCompareFillColor(f, target)).not.toEqual(
        EMPTY_CELL_COLOR
      )
    })

    it('filters each sublayer by its own visible range before choosing the cell value', () => {
      const f = feature([
        [30, 30],
        [10, 10],
      ])
      // sublayer aggregations: [60, 20]. Without the per sublayer range 60 wins, but ais is
      // filtered out so the cell must fall back to vms → scale(20) = 51
      const layer = makeLayer({
        sublayers: [{ id: 'ais', maxVisibleValue: 50 }, { id: 'vms' }],
      })
      expect(layer.getCompareFillColor(f, target)).toEqual([51, 51, 51, 255])
    })

    it('hides the cell when every sublayer is outside its own visible range', () => {
      const f = feature([
        [30, 30],
        [10, 10],
      ])
      const layer = makeLayer({
        sublayers: [
          { id: 'ais', maxVisibleValue: 50 },
          { id: 'vms', minVisibleValue: 30 },
        ],
      })
      expect(layer.getCompareFillColor(f, target)).toEqual(EMPTY_CELL_COLOR)
    })

    it('returns empty color without a color domain', () => {
      expect(makeLayer({ colorDomain: [] }).getCompareFillColor(feature([[10]]), target)).toEqual(
        EMPTY_CELL_COLOR
      )
    })
  })

  describe('getTimeCompareFillColor', () => {
    const compareProps = {
      comparisonMode: FourwingsComparisonMode.TimeCompare,
      compareStart: Date.UTC(2022, 0, 1),
      compareEnd: Date.UTC(2022, 5, 1),
      colorDomain: [-100, 0, 100],
      scales: [scaleLinear([-100, 100], [colorObj(0), colorObj(255)]).clamp(true)],
    }

    it('colors the cell by the difference between periods', () => {
      const f = feature([[10], [30]])
      // compared - initial = 20 → scale(20) = 153
      expect(makeLayer(compareProps).getTimeCompareFillColor(f, target)).toEqual([
        153, 153, 153, 255,
      ])
      expect(f.aggregatedValues).toEqual([20])
    })

    it('returns empty color without compare range', () => {
      expect(
        makeLayer({ ...compareProps, compareStart: undefined }).getTimeCompareFillColor(
          feature([[10], [30]]),
          target
        )
      ).toEqual(EMPTY_CELL_COLOR)
    })

    it('returns empty color when both periods have no data', () => {
      expect(makeLayer(compareProps).getTimeCompareFillColor(feature([[], []]), target)).toEqual(
        EMPTY_CELL_COLOR
      )
    })
  })

  describe('getBivariateFillColor', () => {
    it('screen-blends both sublayer colors', () => {
      const f = feature([
        [50, 0],
        [80, 0],
      ])
      const color = makeLayer({
        comparisonMode: FourwingsComparisonMode.Bivariate,
      }).getBivariateFillColor(f, target)
      expect(color).toHaveLength(4)
      expect(color).not.toEqual(EMPTY_CELL_COLOR)
    })

    it('returns empty color without scales', () => {
      expect(
        makeLayer({ scales: [] }).getBivariateFillColor(feature([[10], [10]]), target)
      ).toEqual(EMPTY_CELL_COLOR)
    })
  })

  describe('getPickingInfo', () => {
    it('enriches the picked object with sublayer values and interval', () => {
      const info = makeLayer().getPickingInfo({
        info: { object: { aggregatedValues: [42, 7], aggregatedValuesKey: '0-2' } } as any,
      })
      expect(info.object?.sublayers?.map((s: any) => s.value)).toEqual([42, 7])
      expect(info.object?.interval).toBeDefined()
      expect(info.object?.visualizationMode).toBe('heatmap')
    })

    it('drops the object when no sublayer value is within visible limits', () => {
      const info = makeLayer({
        sublayers: [
          { id: 'ais', minVisibleValue: 50 },
          { id: 'vms', minVisibleValue: 50 },
        ],
      }).getPickingInfo({
        info: { object: { aggregatedValues: [42, 7], aggregatedValuesKey: '0-2' } } as any,
      })
      expect(info.object).toBeUndefined()
    })

    it('keeps the object when a sublayer passes its own visible range', () => {
      const info = makeLayer({
        sublayers: [{ id: 'ais', minVisibleValue: 50 }, { id: 'vms' }],
      }).getPickingInfo({
        info: { object: { aggregatedValues: [42, 7], aggregatedValuesKey: '0-2' } } as any,
      })
      expect(info.object).toBeDefined()
    })

    it('aggregates the picked cell when no accessor did (GPU colors)', () => {
      const f = feature([
        [10, 10],
        [30, 30],
      ])
      const info = makeLayer().getPickingInfo({ info: { object: f } as any })
      expect(info.object?.sublayers?.map((s: any) => s.value)).toEqual([20, 60])
      expect(f.aggregatedValuesKey).toBe('0-2')
    })

    it('drops the object when every sublayer fails its own visible range', () => {
      const info = makeLayer({
        sublayers: [
          { id: 'ais', minVisibleValue: 50 },
          { id: 'vms', minVisibleValue: 10 },
        ],
      }).getPickingInfo({
        info: { object: { aggregatedValues: [42, 7], aggregatedValuesKey: '0-2' } } as any,
      })
      expect(info.object).toBeUndefined()
    })
  })

  describe('renderLayers', () => {
    it('renders cells plus highlight path layer', () => {
      const layers = makeLayer({ data: [feature([[10]])] }).renderLayers() as any[]
      expect(layers).toHaveLength(2)
      expect(layers[0]).toBeInstanceOf(SolidPolygonLayer)
      expect(layers[1]).toBeInstanceOf(PathLayer)
    })

    it('colors Compare cells on the GPU when gpuColors is set', () => {
      const data = [feature([[10], [20]])]
      const [cells] = makeLayer({ data, gpuColors: true }).renderLayers() as any[]
      expect(cells).toBeInstanceOf(FourwingsHeatmapCellsLayer)
    })

    it('keeps Bivariate and TimeCompare on the CPU accessor even with gpuColors', () => {
      const data = [feature([[10], [20]])]
      for (const comparisonMode of [
        FourwingsComparisonMode.Bivariate,
        FourwingsComparisonMode.TimeCompare,
      ]) {
        const [cells] = makeLayer({ data, gpuColors: true, comparisonMode }).renderLayers() as any[]
        expect(cells).not.toBeInstanceOf(FourwingsHeatmapCellsLayer)
      }
    })

    it('falls back to the CPU accessor when a sublayer has no scale', () => {
      const data = [feature([[10], [20]])]
      const [cells] = makeLayer({ data, gpuColors: true, scales: [scale] }).renderLayers() as any[]
      expect(cells).not.toBeInstanceOf(FourwingsHeatmapCellsLayer)
    })

    it('renders nothing without color config', () => {
      expect(makeLayer({ data: [feature([[1]])], colorDomain: undefined }).renderLayers()).toEqual(
        []
      )
    })
  })

  describe('getData', () => {
    it('fills aggregatedValues for the current window, which the GPU path never writes', () => {
      const f = feature([
        [1, 2, 4],
        [8, 16, 32],
      ])
      const layer = makeLayer({ data: [f] })
      expect(layer.getData()).toEqual([f])
      expect(f.aggregatedValues).toEqual([3, 24])
      expect(f.aggregatedValuesKey).toBe('0-2')
    })
  })
})

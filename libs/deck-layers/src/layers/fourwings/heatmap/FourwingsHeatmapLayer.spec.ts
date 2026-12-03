import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'
import { scaleLinear } from 'd3-scale'
import { describe, expect, it } from 'vitest'

import { getFourwingsCellTotals } from '@globalfishingwatch/deck-loaders'

import { FourwingsAggregationOperation, FourwingsComparisonMode } from './fourwings-heatmap.types'
import { EMPTY_CELL_COLOR } from './fourwings-heatmap.utils'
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

// what deck passes as the accessor's second argument
const ctx = () => ({ index: 0, data: [], target: [] as number[] })

const feature = (values: number[][]) =>
  ({
    properties: {
      ...getFourwingsCellTotals(values),
      startOffsets: values.map(() => 0),
    },
  }) as any

describe('FourwingsHeatmapLayer', () => {
  describe('getCompareFillColor', () => {
    it('colors the cell by its highest sublayer aggregation', () => {
      const f = feature([
        [10, 10],
        [30, 30],
      ])
      // sublayer aggregations: [20, 60] → chosen 60 → scale(60) = 153
      expect(makeLayer().getCompareFillColor(f, ctx())).toEqual([153, 153, 153, 255])
      expect(f.aggregatedValues).toEqual([20, 60])
    })

    it('hides cells outside the visible value range', () => {
      const f = feature([[10, 10]])
      // The range lives on the sublayer, not on the layer: several dataviews merge into one
      // heatmap and each keeps its own range
      expect(
        makeLayer({ sublayers: [{ id: 'ais', minVisibleValue: 30 }] }).getCompareFillColor(f, ctx())
      ).toEqual(EMPTY_CELL_COLOR)
      expect(
        makeLayer({ sublayers: [{ id: 'ais', maxVisibleValue: 10 }] }).getCompareFillColor(f, ctx())
      ).toEqual(EMPTY_CELL_COLOR)
    })

    it('ignores the layer level range, which only carries the first merged dataview', () => {
      const f = feature([[10, 10]])
      expect(makeLayer({ minVisibleValue: 30 }).getCompareFillColor(f, ctx())).not.toEqual(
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
      expect(layer.getCompareFillColor(f, ctx())).toEqual([51, 51, 51, 255])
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
      expect(layer.getCompareFillColor(f, ctx())).toEqual(EMPTY_CELL_COLOR)
    })

    it('returns empty color without a color domain', () => {
      expect(makeLayer({ colorDomain: [] }).getCompareFillColor(feature([[10]]), ctx())).toEqual(
        EMPTY_CELL_COLOR
      )
    })

    describe('without a scale for the chosen sublayer', () => {
      // The static heatmap builds one scale but one ramp per sublayer, so a second sublayer
      // winning the cell colors it from its own ramp by domain step
      const ramp = [colorObj(10), colorObj(20), colorObj(30)]
      const colorOf = (vmsValue: number) =>
        makeLayer({
          scales: [scale],
          colorDomain: [10, 50, 100],
          colorRanges: [[colorObj(0), colorObj(0), colorObj(0)], ramp],
        }).getCompareFillColor(
          feature([
            [0, 0],
            [vmsValue, 0],
          ]),
          ctx()
        )

      it('gives values at or below the first step the first color', () => {
        expect(colorOf(4)).toEqual([10, 10, 10, 255])
        expect(colorOf(10)).toEqual([10, 10, 10, 255])
      })

      it('gives a value the first step at or above it', () => {
        expect(colorOf(30)).toEqual([20, 20, 20, 255])
        expect(colorOf(50)).toEqual([20, 20, 20, 255])
        expect(colorOf(80)).toEqual([30, 30, 30, 255])
      })

      it('gives values above the last step the last color', () => {
        expect(colorOf(500)).toEqual([30, 30, 30, 255])
      })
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
      expect(makeLayer(compareProps).getTimeCompareFillColor(f, ctx())).toEqual([
        153, 153, 153, 255,
      ])
      expect(f.aggregatedValues).toEqual([20])
    })

    it('returns empty color without compare range', () => {
      expect(
        makeLayer({ ...compareProps, compareStart: undefined }).getTimeCompareFillColor(
          feature([[10], [30]]),
          ctx()
        )
      ).toEqual(EMPTY_CELL_COLOR)
    })

    it('returns empty color when both periods have no data', () => {
      expect(makeLayer(compareProps).getTimeCompareFillColor(feature([[], []]), ctx())).toEqual(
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
      }).getBivariateFillColor(f, ctx())
      expect(color).toHaveLength(4)
      expect(color).not.toEqual(EMPTY_CELL_COLOR)
    })

    it('returns empty color without scales', () => {
      expect(makeLayer({ scales: [] }).getBivariateFillColor(feature([[10], [10]]), ctx())).toEqual(
        EMPTY_CELL_COLOR
      )
    })
  })

  describe('accessor target', () => {
    // deck reuses one target array for a whole update, so filling it avoids one array per cell
    type Case = [
      'getCompareFillColor' | 'getTimeCompareFillColor' | 'getBivariateFillColor',
      Record<string, unknown>,
      number[][],
    ]
    it.each<Case>([
      ['getCompareFillColor', {}, [[10, 10]]],
      [
        'getTimeCompareFillColor',
        {
          comparisonMode: FourwingsComparisonMode.TimeCompare,
          compareStart: Date.UTC(2022, 0, 1),
          compareEnd: Date.UTC(2022, 5, 1),
        },
        [[10], [30]],
      ],
      [
        'getBivariateFillColor',
        { comparisonMode: FourwingsComparisonMode.Bivariate },
        [[50], [80]],
      ],
    ])('%s fills and returns the target', (accessor, props, values) => {
      const context = ctx()
      const color = makeLayer(props)[accessor](feature(values), context)
      expect(color).toBe(context.target)
      expect(context.target).toHaveLength(4)
    })
  })

  describe('getPickingInfo', () => {
    it('enriches the picked object with sublayer values and interval', () => {
      const info = makeLayer().getPickingInfo({
        info: { object: { aggregatedValues: [42, 7] } } as any,
      })
      expect(info.object?.sublayers?.map((s: any) => s.value)).toEqual([42, 7])
      expect(info.object?.interval).toBeDefined()
      expect(info.object?.visualizationMode).toBe('heatmap')
      expect(info.object?.kind).toBe('fourwings-cell')
    })

    it('drops the object when no sublayer value is within visible limits', () => {
      const info = makeLayer({
        sublayers: [
          { id: 'ais', minVisibleValue: 50 },
          { id: 'vms', minVisibleValue: 50 },
        ],
      }).getPickingInfo({ info: { object: { aggregatedValues: [42, 7] } } as any })
      expect(info.object).toBeUndefined()
    })

    it('keeps the object when a sublayer passes its own visible range', () => {
      const info = makeLayer({
        sublayers: [{ id: 'ais', minVisibleValue: 50 }, { id: 'vms' }],
      }).getPickingInfo({ info: { object: { aggregatedValues: [42, 7] } } as any })
      expect(info.object).toBeDefined()
    })

    it('drops the object when every sublayer fails its own visible range', () => {
      const info = makeLayer({
        sublayers: [
          { id: 'ais', minVisibleValue: 50 },
          { id: 'vms', minVisibleValue: 10 },
        ],
      }).getPickingInfo({ info: { object: { aggregatedValues: [42, 7] } } as any })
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

    it('renders nothing without color config', () => {
      expect(makeLayer({ data: [feature([[1]])], colorDomain: undefined }).renderLayers()).toEqual(
        []
      )
    })
  })
})

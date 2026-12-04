import { describe, expect, it } from 'vitest'

import { getFourwingsCellTotals } from '@globalfishingwatch/deck-loaders'

import { EMPTY_CELL_COLOR } from '../heatmap/fourwings-heatmap.utils'

import { FourwingsFootprintLayer } from './FourwingsFootprintLayer'

const startTime = Date.UTC(2023, 0, 1)
const endTime = Date.UTC(2023, 3, 1)

const baseProps = {
  id: 'footprint-cell-test',
  startTime,
  endTime,
  category: 'activity',
  color: '#ff0000',
  tile: { index: { x: 1, y: 2, z: 3 } },
  tilesCache: { bufferedStart: startTime },
  sublayers: [{ id: 'ais', vesselGroups: 'my-group' }],
  data: [],
} as any

const makeLayer = (props: Record<string, unknown> = {}) => {
  const layer = new FourwingsFootprintLayer({ ...baseProps, ...props })
  layer.startFrame = 0
  layer.endFrame = 2
  return layer
}

const feature = (values: number[]) =>
  ({
    coordinates: [0, 0, 1, 0, 1, 1, 0, 1],
    properties: { ...getFourwingsCellTotals([values]), startOffsets: [0] },
  }) as any

describe('FourwingsFootprintLayer', () => {
  describe('_getFillColor', () => {
    it('gets more opaque with more presence', () => {
      expect(makeLayer()._getFillColor(feature([1, 1]))).toEqual([255, 0, 0, 132.6])
      expect(makeLayer()._getFillColor(feature([30, 30]))).toEqual([255, 0, 0, 255])
    })

    it('stores the presence for picking', () => {
      const f = feature([1, 1])
      makeLayer()._getFillColor(f)
      expect(Array.from(f.aggregatedValues)).toEqual([2])
    })

    it('hides cells without presence', () => {
      expect(makeLayer()._getFillColor(feature([0, 0]))).toEqual(EMPTY_CELL_COLOR)
    })
  })

  describe('getPickingInfo', () => {
    it('titles the picked cell with its vessel group', () => {
      const { object } = makeLayer().getPickingInfo({
        info: { object: { ...feature([1]), aggregatedValues: [2] } } as any,
      })
      expect(object).toMatchObject({
        kind: 'fourwings-cell',
        layerId: 'footprint-cell-test',
        id: 'footprint-cell-test',
        title: 'my-group',
        tile: { x: 1, y: 2, z: 3 },
        category: 'activity',
        visualizationMode: 'footprint',
        interval: 'DAY',
      })
      expect(object!.sublayers.map((s: any) => s.value)).toEqual([2])
    })

    it('falls back to the layer id as title', () => {
      const { object } = makeLayer({ sublayers: [{ id: 'ais' }] }).getPickingInfo({
        info: {} as any,
      })
      expect(object!.title).toBe('footprint-cell-test')
    })

    it('drops a picked cell without presence', () => {
      const info = { object: { ...feature([0]), aggregatedValues: [0] } } as any
      expect(makeLayer().getPickingInfo({ info }).object).toBeUndefined()
    })
  })

  describe('highlight', () => {
    it('draws one outline per highlighted cell of this layer', () => {
      const layers = makeLayer({
        data: [feature([1])],
        highlightedFeatures: [
          { layerId: 'footprint-cell-test', coordinates: [] },
          { layerId: 'footprint-cell-test', coordinates: [] },
          { layerId: 'other', coordinates: [] },
        ],
      }).renderLayers() as any[]
      expect(layers.map((l) => l.id)).toEqual([
        'footprint-cell-test-fourwings-tile',
        'footprint-cell-test-fourwings-cell-highlight-0',
        'footprint-cell-test-fourwings-cell-highlight-1',
      ])
    })
  })
})

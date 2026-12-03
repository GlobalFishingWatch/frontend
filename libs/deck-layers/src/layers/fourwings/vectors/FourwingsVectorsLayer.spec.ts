import { describe, expect, it } from 'vitest'

import { FourwingsVectorsLayer } from './FourwingsVectorsLayer'

const startTime = Date.UTC(2023, 0, 1)
const endTime = Date.UTC(2023, 3, 1)

const baseProps = {
  id: 'vectors-cell-test',
  startTime,
  endTime,
  tile: { index: { x: 1, y: 2, z: 3 } },
  tilesCache: { bufferedStart: startTime },
  sublayers: [
    { id: 'u', vector: 'u', datasets: ['ds-u'], color: '#ff0000' },
    { id: 'v', vector: 'v', datasets: ['ds-v'], color: '#ff0000' },
  ],
  data: [],
} as any

const makeLayer = (props: Record<string, unknown> = {}) => {
  const layer = new FourwingsVectorsLayer({ ...baseProps, ...props })
  layer.startFrame = 0
  layer.endFrame = 2
  return layer
}

const cell = (velocities: number[], directions: number[]) =>
  ({
    coordinates: [0, 0, 1, 0, 1, 1, 0, 1],
    properties: { velocities, directions, startOffsets: [0, 0] },
  }) as any

describe('FourwingsVectorsLayer', () => {
  describe('accessors', () => {
    it('averages the velocity over the visible frames into aggregatedValues[0]', () => {
      const feature = cell([2, 4, 6], [0, 0, 0])
      expect(makeLayer().getVelocity(feature)).toBe(3)
      expect(feature.aggregatedValues[0]).toBe(3)
    })

    it('averages the direction as an angle into aggregatedValues[1]', () => {
      const feature = cell([0, 0, 0], [350, 10, 90])
      expect(makeLayer().getDirection(feature)).toBeCloseTo(0)
      expect(feature.aggregatedValues[1]).toBeCloseTo(0)
    })

    it('reads the first value with temporal aggregation', () => {
      const layer = makeLayer({ temporalAggregation: true })
      expect(layer.getVelocity(cell([5, 9], [0]))).toBe(5)
      expect(layer.getDirection(cell([0], [45, 90]))).toBe(45)
    })

    it('hides velocities outside the u sublayer visible range, keeping aggregatedValues', () => {
      const feature = cell([2, 4, 6], [0, 0, 0])
      const layer = makeLayer({
        sublayers: [{ ...baseProps.sublayers[0], minVisibleValue: 5 }, baseProps.sublayers[1]],
      })
      expect(layer.getVelocity(feature)).toBe(0)
      expect(feature.aggregatedValues[0]).toBe(3)
    })

    it('gives 0 for cells without values', () => {
      expect(makeLayer().getVelocity(cell([], []))).toBe(0)
      expect(makeLayer().getDirection(cell([], []))).toBe(0)
    })
  })

  describe('getPickingInfo', () => {
    it('describes the picked cell with its vector values', () => {
      const feature = { ...cell([2, 4, 6], [0, 0, 0]), aggregatedValues: [3, 90] }
      const { object } = makeLayer().getPickingInfo({ info: { object: feature } as any })
      expect(object).toMatchObject({
        kind: 'fourwings-cell',
        layerId: 'vectors-cell-test',
        id: 'vectors-cell-test',
        title: 'vectors-cell-test',
        category: 'environment',
        tile: { x: 1, y: 2, z: 3 },
        startTime,
        endTime,
        interval: 'DAY',
        visualizationMode: 'heatmap',
      })
      expect(object!.sublayers.map((s: any) => s.value)).toEqual([3, 90])
    })

    it('keeps the values when the accessors later overwrite the cell in place', () => {
      const feature = { ...cell([2, 4, 6], [0, 0, 0]), aggregatedValues: [3, 90] }
      const { object } = makeLayer().getPickingInfo({ info: { object: feature } as any })
      feature.aggregatedValues[0] = 100
      expect(object!.aggregatedValues).toEqual([3, 90])
    })

    it('drops the object when no sublayer value is visible', () => {
      const feature = { ...cell([2], [0]), aggregatedValues: [3, 90] }
      const layer = makeLayer({
        sublayers: [
          { ...baseProps.sublayers[0], maxVisibleValue: 1 },
          { ...baseProps.sublayers[1], maxVisibleValue: 1 },
        ],
      })
      expect(layer.getPickingInfo({ info: { object: feature } as any }).object).toBeUndefined()
    })
  })

  describe('highlight', () => {
    const highlighted = (layerId: string, tile: object) =>
      ({ layerId, tile, aggregatedValues: [1, 0] }) as any
    const highlightLayerOf = (highlightedFeatures: unknown[]) =>
      (makeLayer({ highlightedFeatures }).renderLayers() as any[]).find((l) =>
        l.id.endsWith('fourwings-vectors-highlighted')
      )

    it('draws only the features of this layer and tile', () => {
      const own = highlighted('vectors-cell-test', { x: 1, y: 2, z: 3 })
      const layer = highlightLayerOf([
        own,
        highlighted('vectors-cell-test', { x: 0, y: 2, z: 3 }),
        highlighted('other-layer', { x: 1, y: 2, z: 3 }),
      ])
      expect(layer.props.data).toEqual([own])
    })

    it('draws no highlight layer for features of other tiles', () => {
      expect(
        highlightLayerOf([highlighted('vectors-cell-test', { x: 0, y: 0, z: 3 })])
      ).toBeUndefined()
    })
  })
})

import { describe, expect, it } from 'vitest'

import { getTimeseriesStats } from './reports-timeseries.utils'

const DAY = 24 * 60 * 60 * 1000
const START = '2024-01-01T00:00:00.000Z'
const END = '2024-01-04T00:00:00.000Z'

const heatmap = {
  id: 'heatmap',
  props: { sublayers: [{}] },
  getAggregationOperation: () => 'avg',
  getChunk: () => ({ interval: 'DAY' }),
}

// The points of a user layer hold a number by sublayer, not the series of values of a heatmap cell
const pointsFeatures = [
  { instanceId: 'points', contained: [{ properties: { values: [12] } }], overlapping: [] },
]

const heatmapFeatures = [
  {
    instanceId: 'heatmap',
    contained: [
      {
        coordinates: [0, 0, 0.2, 0, 0.2, 0.2, 0, 0.2, 0, 0],
        properties: {
          values: [Float32Array.from([1, 3])],
          startOffsets: [Date.parse(START) / DAY],
        },
      },
    ],
    overlapping: [],
  },
]

const getStats = (featuresFiltered: unknown[]) =>
  getTimeseriesStats({
    instances: [heatmap] as any,
    featuresFiltered: featuresFiltered as any,
    start: START,
    end: END,
  })

describe('getTimeseriesStats', () => {
  it('ignores the features of the layers of the previous report tab', () => {
    expect(getStats([pointsFeatures])).toEqual({})
  })

  it('pairs each layer with its own features whatever their order', () => {
    expect(getStats([pointsFeatures, heatmapFeatures])).toMatchObject({
      heatmap: { min: 1, max: 3, mean: 2 },
    })
  })
})

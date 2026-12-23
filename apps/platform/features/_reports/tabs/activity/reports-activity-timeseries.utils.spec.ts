import { describe, expect, it } from 'vitest'

import { FourwingsAggregationOperation } from '@globalfishingwatch/deck-layers'

import { getFourwingsTimeseriesStats } from './reports-activity-timeseries.utils'

const DAY = 24 * 60 * 60 * 1000
const START = '2024-01-01T00:00:00.000Z'
const END = '2024-01-04T00:00:00.000Z'
const START_FRAME = Date.parse(START) / DAY
// Width in degrees of a cell of a zoom 4 tile
const CELL_WIDTH = 360 / 2 ** 4 / 113

const getCell = (values: number[], startOffset = 0) => ({
  coordinates: [0, 0, CELL_WIDTH, 0, CELL_WIDTH, 1, 0, 1, 0, 0],
  properties: { values: [Float32Array.from(values)], startOffsets: [startOffset] },
})

const getStats = (
  cells: ReturnType<typeof getCell>[],
  params: { isStatic: boolean; operation: FourwingsAggregationOperation }
) =>
  getFourwingsTimeseriesStats({
    features: [{ contained: cells, overlapping: [] }] as any,
    instance: {
      props: { static: params.isStatic, sublayers: [{}] },
      getAggregationOperation: () => params.operation,
      getChunk: () => ({ interval: 'DAY' }),
    } as any,
    start: START,
    end: END,
  })

const OPERATIONS = [FourwingsAggregationOperation.Sum, FourwingsAggregationOperation.Avg]

describe.each(OPERATIONS)('getFourwingsTimeseriesStats of a %s layer', (operation) => {
  it('compares the cells of a static layer and ignores the ones without data', () => {
    expect(
      getStats([getCell([2]), getCell([NaN]), getCell([4])], { isStatic: true, operation })
    ).toEqual({ type: 'fourwings', min: 2, max: 4, mean: 3, cellArea: 500000000 })
  })

  it('compares each interval of each cell inside the time range of a dynamic layer', () => {
    // the first frame of the first cell is before the time range
    const cells = [getCell([100, 1, NaN, 3], START_FRAME - 1), getCell([8], START_FRAME)]
    expect(getStats(cells, { isStatic: false, operation })).toEqual({
      type: 'fourwings',
      min: 1,
      max: 8,
      mean: 4,
      cellArea: 500000000,
    })
  })
})

import { scaleLinear } from 'd3-scale'
import { describe, expect, it } from 'vitest'

import type { TileCell } from '@globalfishingwatch/deck-loaders'
import { getFourwingsCellTotals } from '@globalfishingwatch/deck-loaders'

import {
  FOOTPRINT_HIGH_RES_ID,
  HEATMAP_HIGH_RES_ID,
  HEATMAP_ID,
  HEATMAP_LOW_RES_ID,
  MAX_RAMP_VALUES,
  POSITIONS_ID,
} from '#layers/fourwings/fourwings.config'

import { FourwingsAggregationOperation } from './fourwings-heatmap.types'
import {
  aggregateCell,
  aggregateSublayerValues,
  compareCell,
  filterCells,
  filterCellsByBounds,
  getCellValuesFrameRange,
  getDataUrl,
  getFourwingsChunk,
  getFourwingsColorDomain,
  getIntervalFrames,
  getResolutionByVisualizationMode,
  getURLFromTemplate,
  getVisualizationModeByResolution,
  getZoomOffsetByResolution,
  isSublayerValueVisible,
  sliceCellValues,
  writeScaleColor,
} from './fourwings-heatmap.utils'

describe('aggregateSublayerValues', () => {
  it('sums by default', () => {
    expect(aggregateSublayerValues([1, 2, 3])).toBe(6)
  })

  it('averages ignoring empty values', () => {
    expect(aggregateSublayerValues([2, 4, 0], FourwingsAggregationOperation.Avg)).toBe(3)
  })

  it('avg of all-empty values does not divide by zero', () => {
    expect(aggregateSublayerValues([0, 0], FourwingsAggregationOperation.Avg)).toBe(0)
  })

  it('returns undefined when the slice holds no data, so the cell is not painted as a 0', () => {
    expect(aggregateSublayerValues(new Array(2))).toBeUndefined()
    expect(aggregateSublayerValues(new Array(2), FourwingsAggregationOperation.Avg)).toBeUndefined()
  })

  it('averages degrees across the 0/360 wraparound', () => {
    const avg = aggregateSublayerValues([350, 10], FourwingsAggregationOperation.AvgDegrees)
    expect(avg).toBeCloseTo(0)
  })
})

describe('sliceCellValues', () => {
  const values = [10, 20, 30, 40]

  it('returns empty array for empty values', () => {
    expect(sliceCellValues({ values: [], startFrame: 0, endFrame: 2, startOffset: 0 })).toEqual([])
  })

  it('returns single value when startFrame equals endFrame', () => {
    expect(sliceCellValues({ values, startFrame: 1, endFrame: 1, startOffset: 0 })).toEqual([20])
  })

  it('slices values within the time range', () => {
    expect(sliceCellValues({ values, startFrame: 1, endFrame: 3, startOffset: 0 })).toEqual([
      20, 30,
    ])
  })

  it('clamps start below the offset and keeps the tail when endFrame exceeds length', () => {
    expect(sliceCellValues({ values, startFrame: 0, endFrame: 10, startOffset: 2 })).toEqual(values)
  })

  // isTilePositionsOverLimit reads the window in place instead of slicing, so the arithmetic is
  // shared rather than duplicated — this pins the two to the same answer
  it('reads the same window getCellValuesFrameRange reports', () => {
    const cases = [
      { startFrame: 1, endFrame: 1, startOffset: 0 },
      { startFrame: 1, endFrame: 3, startOffset: 0 },
      { startFrame: 0, endFrame: 10, startOffset: 2 },
      { startFrame: 4, endFrame: 6, startOffset: 4 },
    ]
    for (const { startFrame, endFrame, startOffset } of cases) {
      const [from, to] = getCellValuesFrameRange({
        valuesLength: values.length,
        startFrame,
        endFrame,
        startOffset,
      })
      expect(values.slice(from, to)).toEqual(
        sliceCellValues({ values, startFrame, endFrame, startOffset })
      )
    }
  })
})

type RawCell = ((number | undefined)[] | undefined)[]

const cellOf = (values: RawCell, startOffsets: number[] = values.map(() => 0)) => ({
  ...getFourwingsCellTotals(values, { withNonZeroCounts: true }),
  startOffsets,
})

describe('aggregateCell', () => {
  it('aggregates each sublayer with its own start offset', () => {
    expect(
      aggregateCell({
        cell: cellOf(
          [
            [1, 2, 3],
            [10, 20, 30],
          ],
          [0, 1]
        ),
        startFrame: 1,
        endFrame: 3,
      })
    ).toEqual([5, 30])
  })

  // These returned 0 until 2026-09-03. "No data here" has to be distinguishable from a
  // measured 0, or every no-data cell paints at the bottom of the ramp.
  it('returns undefined for sublayers fully outside the time range', () => {
    expect(aggregateCell({ cell: cellOf([[1, 2, 3]]), startFrame: 10, endFrame: 12 })).toEqual([
      undefined,
    ])
  })

  it('returns undefined when offsets are missing or sublayer has no values', () => {
    expect(aggregateCell({ cell: cellOf([undefined]), startFrame: 0, endFrame: 1 })).toEqual([
      undefined,
    ])
    expect(
      aggregateCell({
        cell: { ...cellOf([[1]]), startOffsets: undefined as any },
        startFrame: 0,
        endFrame: 1,
      })
    ).toEqual([undefined])
  })

  it('overwrites the target in place, stale values and extra entries included', () => {
    const target = [99, 99, 99]
    const result = aggregateCell({
      cell: cellOf([[1, 2, 3], undefined], [0, 0]),
      startFrame: 0,
      endFrame: 2,
      target,
    })
    expect(result).toBe(target)
    expect(result).toEqual([3, undefined])
  })

  it('keeps a measured 0 as a value', () => {
    expect(aggregateCell({ cell: cellOf([[0]]), startFrame: 0, endFrame: 1 })).toEqual([0])
  })

  it('returns undefined when the window only covers no-data frames', () => {
    expect(
      aggregateCell({ cell: cellOf([[1, undefined, undefined, 4]]), startFrame: 1, endFrame: 3 })
    ).toEqual([undefined])
  })

  it('averages over the non-zero frames', () => {
    expect(
      aggregateCell({
        cell: cellOf([[2, 0, undefined, 4]]),
        startFrame: 0,
        endFrame: 4,
        aggregationOperation: FourwingsAggregationOperation.Avg,
      })
    ).toEqual([3])
  })
})

// The slicing implementation the running totals replaced, kept as the reference they must match
function legacyAggregateCell(
  cellValues: RawCell,
  startOffsets: number[],
  startFrame: number,
  endFrame: number,
  aggregationOperation: FourwingsAggregationOperation
) {
  return cellValues.map((sublayerValues, sublayerIndex) => {
    if (!sublayerValues) return undefined
    const startOffset = startOffsets[sublayerIndex]
    if (endFrame - startOffset < 0 || startFrame - startOffset >= sublayerValues.length) {
      return undefined
    }
    const [from, to] = getCellValuesFrameRange({
      valuesLength: sublayerValues.length,
      startFrame,
      endFrame,
      startOffset,
    })
    return aggregateSublayerValues(sublayerValues.slice(from, to), aggregationOperation)
  })
}

describe('aggregateCell matches the slicing implementation', () => {
  // deterministic so a failure reproduces
  let seed = 42
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32
    return seed / 2 ** 32
  }
  const randomSublayer = () =>
    Array.from({ length: 1 + Math.floor(random() * 40) }, () => {
      const r = random()
      // no data, measured zeros, and values exact in Float32, negatives included so a window can
      // sum to exactly 0 while holding data
      return r < 0.25
        ? undefined
        : r < 0.4
          ? 0
          : (r < 0.55 ? -1 : 1) * (Math.round(random() * 8) / 8)
    })

  it.each([FourwingsAggregationOperation.Sum, FourwingsAggregationOperation.Avg])(
    '%s over random windows with holes and zeros',
    (aggregationOperation) => {
      for (let i = 0; i < 500; i++) {
        const cellValues: RawCell = [
          randomSublayer(),
          random() < 0.2 ? undefined : randomSublayer(),
        ]
        const startOffsets = [Math.floor(random() * 10), Math.floor(random() * 10)]
        const startFrame = Math.floor(random() * 50)
        const endFrame = startFrame + Math.floor(random() * 20)
        const expected = legacyAggregateCell(
          cellValues,
          startOffsets,
          startFrame,
          endFrame,
          aggregationOperation
        )
        const actual = aggregateCell({
          cell: cellOf(cellValues, startOffsets),
          startFrame,
          endFrame,
          aggregationOperation,
        })
        actual.forEach((value, index) => {
          if (expected[index] === undefined) {
            expect(value).toBeUndefined()
          } else {
            expect(value).toBeCloseTo(expected[index] as number, 9)
          }
        })
      }
    }
  )
})

describe('compareCell', () => {
  it('returns empty array when both sublayers are empty', () => {
    expect(compareCell({ cell: cellOf([[], []]) })).toEqual([])
  })

  it('returns negative initial value when compared sublayer is empty', () => {
    expect(compareCell({ cell: cellOf([[2, 3], []]) })).toEqual([-5])
  })

  it('returns compared value when initial sublayer is empty', () => {
    expect(compareCell({ cell: cellOf([[], [2, 3]]) })).toEqual([5])
  })

  it('returns the difference when both have values', () => {
    expect(compareCell({ cell: cellOf([[2], [7]]) })).toEqual([5])
  })

  it('keeps a measured 0 instead of treating it as empty', () => {
    expect(compareCell({ cell: cellOf([[0], [0]]) })).toEqual([0])
  })
})

describe('getURLFromTemplate', () => {
  const index = { x: 1, y: 2, z: 3 }

  it('replaces tile index placeholders', () => {
    expect(getURLFromTemplate('https://tiles/{z}/{x}/{y}', { index, id: 'tile' })).toBe(
      'https://tiles/3/1/2'
    )
  })

  it('supports {-y} TMS convention', () => {
    expect(getURLFromTemplate('https://tiles/{z}/{x}/{-y}', { index, id: 'tile' })).toBe(
      'https://tiles/3/1/5'
    )
  })

  it('picks a template from an array deterministically by tile id', () => {
    const templates = ['https://a/{z}/{x}/{y}', 'https://b/{z}/{x}/{y}']
    const first = getURLFromTemplate(templates, { index, id: 'tile' })
    expect(getURLFromTemplate(templates, { index, id: 'tile' })).toBe(first)
  })

  it('returns empty string for empty template', () => {
    expect(getURLFromTemplate('', { index, id: 'tile' })).toBe('')
  })
})

describe('getDataUrl', () => {
  const tile = { index: { x: 1, y: 2, z: 3 }, id: 'tile' }
  const chunk = {
    id: 'year-chunk',
    interval: 'DAY',
    start: Date.UTC(2023, 0, 1),
    end: Date.UTC(2023, 11, 31),
    bufferedStart: Date.UTC(2022, 11, 1),
    bufferedEnd: Date.UTC(2024, 0, 31),
  } as any

  it('throws without sublayers', () => {
    expect(() => getDataUrl({ tile, chunk })).toThrow()
  })

  it('builds the tile url with datasets and date-range', () => {
    const url = getDataUrl({
      tile,
      chunk,
      sublayer: { datasets: ['public-global-fishing'] } as any,
    })
    expect(url).toContain('/3/1/2')
    expect(url).toContain('format=4WINGS')
    expect(url).toContain('interval=DAY')
    expect(url).toContain(encodeURIComponent('public-global-fishing'))
    expect(url).toContain('date-range')
  })

  it('omits date-range for YEAR interval and merges datasets of multiple sublayers', () => {
    const url = getDataUrl({
      tile,
      chunk: { ...chunk, interval: 'YEAR' },
      sublayers: [{ datasets: ['ds-a'] }, { datasets: ['ds-b'] }] as any,
    })
    expect(url).not.toContain('date-range')
    expect(url).toContain(encodeURIComponent('ds-a,ds-b'))
  })
})

describe('filterCellsByBounds', () => {
  const cell = (lon: number, lat: number): TileCell =>
    ({ coordinates: [[[lon, lat]]] }) as unknown as TileCell

  const bounds = { north: 10, south: -10, west: -20, east: 20 }

  it('keeps cells inside bounds and drops the rest', () => {
    const cells = [cell(0, 0), cell(30, 0), cell(0, 30), null as any]
    expect(filterCellsByBounds(cells, bounds)).toEqual([cells[0]])
  })

  it('returns empty array without bounds', () => {
    expect(filterCellsByBounds([cell(0, 0)], undefined as any)).toEqual([])
  })

  it('translates features into a right world copy', () => {
    const cells = [cell(-175, 0)]
    expect(filterCellsByBounds(cells, { north: 10, south: -10, west: 170, east: 190 })).toEqual(
      cells
    )
  })

  it('translates features into a left world copy', () => {
    const cells = [cell(175, 0)]
    expect(filterCellsByBounds(cells, { north: 10, south: -10, west: -190, east: -170 })).toEqual(
      cells
    )
  })
})

describe('getFourwingsChunk', () => {
  it('returns a chunk containing the requested range', () => {
    const start = Date.UTC(2023, 2, 15)
    const end = Date.UTC(2023, 5, 15)
    const chunk = getFourwingsChunk({ start, end, availableIntervals: ['DAY'] })
    expect(chunk.interval).toBe('DAY')
    expect(chunk.start).toBeLessThanOrEqual(start)
    expect(chunk.end).toBeGreaterThanOrEqual(end)
    expect(chunk.bufferedStart).toBeLessThanOrEqual(chunk.start)
    expect(chunk.bufferedEnd).toBeGreaterThanOrEqual(chunk.end)
  })
})

describe('getIntervalFrames', () => {
  it('computes frames relative to the buffered tile start', () => {
    const startTime = Date.UTC(2023, 0, 10)
    const { interval, tileStartFrame, startFrame, endFrame } = getIntervalFrames({
      startTime,
      endTime: Date.UTC(2023, 0, 20),
      availableIntervals: ['DAY'],
      bufferedStart: Date.UTC(2023, 0, 9),
    })
    expect(interval).toBe('DAY')
    expect(tileStartFrame).toBeGreaterThan(0)
    expect(startFrame).toBe(1)
    expect(endFrame - startFrame).toBe(10)
  })

  it('returns the same (cached) result for identical params', () => {
    const params = {
      startTime: Date.UTC(2023, 0, 10),
      endTime: Date.UTC(2023, 0, 20),
      availableIntervals: ['DAY'] as any,
      bufferedStart: Date.UTC(2023, 0, 9),
    }
    expect(getIntervalFrames(params)).toBe(getIntervalFrames(params))
  })
})

describe('filterCells', () => {
  it('samples elements at index % 20 === 1 within min/max', () => {
    expect(filterCells(5, 1)).toBe(true)
    expect(filterCells(5, 2)).toBe(false)
    expect(filterCells(0, 1)).toBeFalsy()
    expect(filterCells(5, 21, 10)).toBe(false)
    expect(filterCells(5, 21, 1, 10)).toBe(true)
    expect(filterCells(15, 21, 1, 10)).toBe(false)
  })
})

describe('resolution/visualization mode mappings', () => {
  it('maps visualization modes to resolutions', () => {
    expect(getResolutionByVisualizationMode(HEATMAP_HIGH_RES_ID)).toBe('high')
    expect(getResolutionByVisualizationMode(FOOTPRINT_HIGH_RES_ID)).toBe('high')
    expect(getResolutionByVisualizationMode(HEATMAP_LOW_RES_ID)).toBe('low')
    expect(getResolutionByVisualizationMode(HEATMAP_ID)).toBe('default')
    expect(getResolutionByVisualizationMode(POSITIONS_ID)).toBe('default')
    expect(getResolutionByVisualizationMode(undefined)).toBe('default')
  })

  it('maps resolutions back to heatmap visualization modes', () => {
    expect(getVisualizationModeByResolution('high')).toBe(HEATMAP_HIGH_RES_ID)
    expect(getVisualizationModeByResolution('low')).toBe(HEATMAP_LOW_RES_ID)
    expect(getVisualizationModeByResolution('default')).toBe(HEATMAP_ID)
    expect(getVisualizationModeByResolution(undefined)).toBe(HEATMAP_ID)
  })

  it('maps resolution and zoom to a zoom offset', () => {
    expect(getZoomOffsetByResolution('high', 5)).toBe(1)
    expect(getZoomOffsetByResolution('low', 5)).toBe(-1)
    expect(getZoomOffsetByResolution('low', 0)).toBe(0)
    expect(getZoomOffsetByResolution('default', 5)).toBe(0)
  })
})

describe('isSublayerValueVisible', () => {
  // A cell the API measured as 0 must render; only a missing value hides it.
  it('treats a measured 0 as visible', () => {
    expect(isSublayerValueVisible(0)).toBe(true)
    expect(isSublayerValueVisible(0, { minVisibleValue: 0 })).toBe(true)
  })

  it('hides missing values', () => {
    expect(isSublayerValueVisible(undefined)).toBe(false)
    expect(isSublayerValueVisible(null)).toBe(false)
    expect(isSublayerValueVisible(NaN)).toBe(false)
  })

  it('still honours the visible value range', () => {
    expect(isSublayerValueVisible(5, { minVisibleValue: 10 })).toBe(false)
    expect(isSublayerValueVisible(0, { minVisibleValue: 1 })).toBe(false)
    expect(isSublayerValueVisible(15, { maxVisibleValue: 10 })).toBe(false)
    expect(isSublayerValueVisible(-3)).toBe(true)
  })
})

describe('getFourwingsColorDomain', () => {
  const KEY = '0-1'
  const cell = (values: number[]) =>
    ({
      coordinates: [],
      properties: cellOf(values.map((value) => [value])),
    }) as any
  // above MAX_RAMP_VALUES, so only every 20th cell (index % 20 === 1) is in the sample
  const sampledCells = () =>
    Array.from({ length: MAX_RAMP_VALUES + 1 }, (_, i) => cell([(i % 50) + 1]))
  const params = { startFrame: 0, endFrame: 1, timeRangeKey: KEY }

  // index 0 is never in the sample, which is where the max outlier used to go missing
  it('takes the extent from every cell, the ones outside the sample too', () => {
    const cells = sampledCells()
    const { domain } = getFourwingsColorDomain({ features: cells, ...params })
    cells[0] = cell([1e6])
    const result = getFourwingsColorDomain({ features: cells, ...params })
    expect(result.extent?.[1]).toBe(1e6)
    // only the sample feeds the steps
    expect(result.domain).toEqual(domain)
  })

  // the sample only holds the values 2, 12, 22, 32 and 42; every cell holds 1..50
  it('feeds every cell to the steps when skipColorDomainSampling is set', () => {
    const cells = sampledCells()
    const sampled = getFourwingsColorDomain({ features: cells, ...params })
    const all = getFourwingsColorDomain({
      features: cells,
      ...params,
      skipColorDomainSampling: true,
    })
    expect(all.domain).not.toEqual(sampled.domain)
  })

  it('reads the render cache only for the same time range', () => {
    const cells = sampledCells()
    cells[0] = { ...cell([1]), aggregatedValues: [1e6], aggregatedValuesKey: 'other' }
    expect(getFourwingsColorDomain({ features: cells, ...params }).extent?.[1]).toBeLessThan(1e6)
    cells[0].aggregatedValuesKey = KEY
    expect(getFourwingsColorDomain({ features: cells, ...params }).extent?.[1]).toBe(1e6)
  })

  it('fits each filtered sublayer from its own values in the same pass', () => {
    const cells = Array.from({ length: 30 }, (_, i) => cell([i + 1, (i + 1) * 10]))
    const { fits, extents } = getFourwingsColorDomain({
      features: cells,
      ...params,
      sublayers: [
        { visible: true, minVisibleValue: 10, maxVisibleValue: 20 },
        { visible: true },
      ] as any,
    })
    expect(extents).toEqual([
      [1, 30],
      [10, 300],
    ])
    expect(fits?.[0]?.extent).toEqual([1, 30])
    expect(Math.min(...(fits?.[0]?.domain as number[]))).toBeGreaterThanOrEqual(10)
    expect(Math.max(...(fits?.[0]?.domain as number[]))).toBeLessThanOrEqual(20)
    expect(fits?.[1]).toBeUndefined()
  })
})

describe('writeScaleColor matches the d3 scale it replaces', () => {
  const ramp = [0, 1, 2, 3, 4].map((i) => ({ r: i * 60, g: 255 - i * 50, b: 30, a: 0.2 * i }))
  const toColor = (c: { r: number; g: number; b: number; a: number } | undefined) =>
    c && [c.r, c.g, c.b, c.a * 255]
  const write = (scale: ReturnType<typeof scaleLinear<any>>, value: number | undefined) => {
    const target: number[] = []
    return writeScaleColor(scale as any, value, target as any) ? target : undefined
  }

  it.each([
    ['ascending', [1, 5, 10, 40, 300]],
    ['repeated stops', [1, 5, 5, 5, 300]],
    ['two stops', [0, 100]],
    ['longer domain than range', [1, 2, 3, 4, 5, 6, 7]],
    ['descending (d3 fallback)', [300, 40, 10, 5, 1]],
  ])('%s', (_, domain) => {
    const scale = scaleLinear(domain, ramp.slice(0, Math.max(2, Math.min(5, domain.length)))).clamp(
      true
    )
    const values = [-10, 0, 1, 3, 5, 7.5, 10, 39.9, 40, 41, 299, 300, 1e6]
    for (let i = 0; i < 200; i++) values.push(Math.random() * 400 - 20)
    for (const value of values) {
      expect(write(scale as any, value)).toEqual(toColor(scale(value) as any))
    }
  })

  it('returns nothing where d3 returns undefined', () => {
    const scale = scaleLinear([0, 10], ramp.slice(0, 2)).clamp(true)
    expect(write(scale as any, undefined)).toBeUndefined()
    expect(write(scale as any, NaN)).toBeUndefined()
  })
})

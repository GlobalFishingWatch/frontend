import type { GeoBoundingBox } from '@deck.gl/geo-layers'
import { PbfReader as Pbf } from 'pbf'

import { assignFourwingsFeaturesByteLength } from '../helpers/byte-length'
import type { BBox } from '../helpers/cells'
import { generateUniqueId, getCellCoordinates, getCellProperties } from '../helpers/cells'
import { createTypedArrayArena, fillFourwingsRunningTotals } from '../helpers/running-totals'
import { CONFIG_BY_INTERVAL } from '../helpers/time'

import type { FourwingsFeature, FourwingsLoaderOptions, ParseFourwingsOptions } from './types'

export const NO_DATA_VALUE = 2 ** 32 - 1
export const SCALE_VALUE = 1
export const OFFSET_VALUE = 0

export function isFourwingsNoDataValue(value: number, noDataValue = NO_DATA_VALUE): boolean {
  return value === noDataValue || value > Number.MAX_SAFE_INTEGER
}

/**
 * Turns a raw 4wings varint into its real value, applying the `X-scale` and `X-offset` response headers.
 * Values travel as unsigned varints, so the offset is what lets a dataset carry negatives.
 */
export function descaleFourwingsValue(
  value: number,
  scale = SCALE_VALUE,
  offset = OFFSET_VALUE
): number {
  return value * scale - offset
}

export const CELL_NUM_INDEX = 0
export const CELL_START_INDEX = 1
export const CELL_END_INDEX = 2
export const CELL_VALUES_START_INDEX = 3

type FourwingsParseData = {
  features: Map<number, FourwingsFeature>
  options?: FourwingsLoaderOptions
  allocate: FourwingsAllocators
}

type FourwingsAllocators = ReturnType<typeof createFourwingsAllocators>

function createFourwingsAllocators(withNonZeroCounts: boolean) {
  return {
    values: createTypedArrayArena(Float32Array),
    sums: createTypedArrayArena(Float64Array),
    counts: createTypedArrayArena(Uint32Array),
    nonZeroCounts: withNonZeroCounts ? createTypedArrayArena(Uint32Array) : undefined,
  }
}

function createFeature({
  cellNum,
  tileBBox,
  cols,
  rows,
  tile,
  sublayersLength,
  tileStartFrame,
  withNonZeroCounts,
}: {
  cellNum: number
  tileBBox: BBox
  cols: number
  rows: number
  tile: ParseFourwingsOptions['tile']
  sublayersLength: number
  tileStartFrame: number
  withNonZeroCounts: boolean
}): FourwingsFeature {
  const cellProperties = getCellProperties(tileBBox, cellNum, cols)
  const { col, row } = cellProperties
  return {
    coordinates: getCellCoordinates({ cellIndex: cellNum, cols, rows, tileBBox, cellProperties }),
    properties: {
      col,
      row,
      values: new Array(sublayersLength),
      sums: new Array(sublayersLength),
      counts: new Array(sublayersLength),
      ...(withNonZeroCounts && { nonZeroCounts: new Array(sublayersLength) }),
      tileStartFrame,
      cellId: generateUniqueId(tile!.index.x, tile!.index.y, cellNum),
      cellNum,
      startOffsets: new Array(sublayersLength),
    },
  }
}

function setSublayerTotals(
  feature: FourwingsFeature,
  subLayerIndex: number,
  allocate: FourwingsAllocators
) {
  const { properties } = feature
  const values = properties.values[subLayerIndex]
  const length = values.length + 1
  properties.sums[subLayerIndex] = allocate.sums(length)
  properties.counts[subLayerIndex] = allocate.counts(length)
  if (properties.nonZeroCounts && allocate.nonZeroCounts) {
    properties.nonZeroCounts[subLayerIndex] = allocate.nonZeroCounts(length)
  }
  fillFourwingsRunningTotals(
    values,
    properties.sums[subLayerIndex],
    properties.counts[subLayerIndex],
    properties.nonZeroCounts?.[subLayerIndex]
  )
}

export const getCellTimeseries = (_: unknown, data: FourwingsParseData, pbf: Pbf) => {
  const {
    bufferedStartDate,
    interval,
    sublayers,
    aggregationOperation = 'sum',
    scale,
    offset,
    noDataValue,
    tile,
    cols,
    rows,
    buffersLength,
  } = data.options?.fourwings || ({} as ParseFourwingsOptions)
  const tileStartFrame = CONFIG_BY_INTERVAL[interval].getIntervalFrame(bufferedStartDate)
  const withNonZeroCounts = aggregationOperation === 'avg'

  const tileBBox: BBox = [
    (tile?.bbox as GeoBoundingBox).west,
    (tile?.bbox as GeoBoundingBox).south,
    (tile?.bbox as GeoBoundingBox).east,
    (tile?.bbox as GeoBoundingBox).north,
  ]

  const sublayersLength = buffersLength.length
  let cellNum = 0
  let startFrame = 0
  // eslint-disable-next-line no-useless-assignment
  let endFrame = 0
  let indexInCell = 0
  let subLayerIndex = buffersLength.findIndex((length) => length > 0)
  let subLayerBreak = buffersLength[subLayerIndex]
  const end = pbf.readPackedEnd()

  while (pbf.pos < end) {
    const value = pbf.readVarint()

    switch (indexInCell) {
      // this number defines the cell index
      case CELL_NUM_INDEX:
        cellNum = value
        break

      // this number defines the cell start frame
      case CELL_START_INDEX:
        startFrame = value - tileStartFrame
        break

      // this number defines the cell end frame
      case CELL_END_INDEX: {
        endFrame = value - tileStartFrame
        let feature = data.features.get(cellNum)
        if (!feature) {
          // add the feature if previous sublayers didn't contain data for it
          feature = createFeature({
            cellNum,
            tileBBox,
            cols: cols[subLayerIndex],
            rows: rows[subLayerIndex],
            tile,
            sublayersLength,
            tileStartFrame,
            withNonZeroCounts,
          })
          data.features.set(cellNum, feature)
        }

        // calculate how many values are in the tile
        const numCellValues = (endFrame - startFrame + 1) * sublayers
        const sublayerScale = scale?.[subLayerIndex] ?? SCALE_VALUE
        const sublayerOffset = offset?.[subLayerIndex] ?? OFFSET_VALUE
        const sublayerNoDataValue = noDataValue?.[subLayerIndex] ?? NO_DATA_VALUE

        for (let j = 0; j < numCellValues; j++) {
          const cellValue = pbf.readVarint()

          if (!isFourwingsNoDataValue(cellValue, sublayerNoDataValue)) {
            if (!feature.properties.values[subLayerIndex]) {
              // create the sublayer values the first time it holds data: frames read before
              // this one stay NaN (no data)
              feature.properties.values[subLayerIndex] = data.allocate
                .values(numCellValues)
                .fill(NaN)
              feature.properties.startOffsets[subLayerIndex] = startFrame
            }
            // no dates array stored: the timestamp of each value is derived as
            // getIntervalTimestamp(tileStartFrame + startOffsets[subLayerIndex] + index)
            feature.properties.values[subLayerIndex][Math.floor(j / sublayers)] =
              descaleFourwingsValue(cellValue, sublayerScale, sublayerOffset)
          }
        }
        if (feature.properties.values[subLayerIndex]) {
          setSublayerTotals(feature, subLayerIndex, data.allocate)
        }

        // resseting indexInCell to start with the new cell
        indexInCell = -1
        break
      }
    }
    while (pbf.pos >= subLayerBreak) {
      subLayerIndex++
      subLayerBreak += buffersLength[subLayerIndex]
    }
    indexInCell++
  }
}

/**
 * Reads with `temporal-aggregation=true`: the API aggrgates the time so each cell is a single `(cellNum, value)`
 * Unlike an MVT tile this still carries `X-scale` / `X-offset` / `X-empty-value`
 */
export const getCellTemporalAggregated = (_: unknown, data: FourwingsParseData, pbf: Pbf) => {
  const {
    scale,
    offset,
    noDataValue,
    tile,
    cols,
    rows,
    buffersLength,
    aggregationOperation = 'sum',
  } = data.options?.fourwings || ({} as ParseFourwingsOptions)
  const withNonZeroCounts = aggregationOperation === 'avg'

  const tileBBox: BBox = [
    (tile?.bbox as GeoBoundingBox).west,
    (tile?.bbox as GeoBoundingBox).south,
    (tile?.bbox as GeoBoundingBox).east,
    (tile?.bbox as GeoBoundingBox).north,
  ]

  const sublayersLength = buffersLength.length
  let cellNum = 0
  let indexInCell = 0
  let subLayerIndex = buffersLength.findIndex((length) => length > 0)
  let subLayerBreak = buffersLength[subLayerIndex]
  const end = pbf.readPackedEnd()

  while (pbf.pos < end) {
    const value = pbf.readVarint()

    if (indexInCell === CELL_NUM_INDEX) {
      cellNum = value
    } else {
      const sublayerScale = scale?.[subLayerIndex] ?? SCALE_VALUE
      const sublayerOffset = offset?.[subLayerIndex] ?? OFFSET_VALUE
      const sublayerNoDataValue = noDataValue?.[subLayerIndex] ?? NO_DATA_VALUE

      if (!isFourwingsNoDataValue(value, sublayerNoDataValue)) {
        let feature = data.features.get(cellNum)
        if (!feature) {
          feature = createFeature({
            cellNum,
            tileBBox,
            cols: cols[subLayerIndex],
            rows: rows[subLayerIndex],
            tile,
            sublayersLength,
            tileStartFrame: 0,
            withNonZeroCounts,
          })
          data.features.set(cellNum, feature)
        }
        // one frame per cell, so the aggregation window is always frame 0
        const values = data.allocate.values(1)
        values[0] = descaleFourwingsValue(value, sublayerScale, sublayerOffset)
        feature.properties.values[subLayerIndex] = values
        feature.properties.startOffsets[subLayerIndex] = 0
        setSublayerTotals(feature, subLayerIndex, data.allocate)
      }
      // resseting indexInCell to start with the new cell
      indexInCell = -1
    }
    while (pbf.pos >= subLayerBreak) {
      subLayerIndex++
      subLayerBreak += buffersLength[subLayerIndex]
    }
    indexInCell++
  }
}

export const parseFourwings = (datasetsBuffer: ArrayBuffer, options?: FourwingsLoaderOptions) => {
  if (!options?.fourwings?.buffersLength?.length) {
    return assignFourwingsFeaturesByteLength([])
  }

  const data: FourwingsParseData = {
    features: new Map<number, FourwingsFeature>(),
    options,
    allocate: createFourwingsAllocators(options.fourwings.aggregationOperation === 'avg'),
  }
  const features: FourwingsFeature[] = Array.from(
    new Pbf(datasetsBuffer)
      .readFields(
        options.fourwings.temporalAggregation ? getCellTemporalAggregated : getCellTimeseries,
        data
      )
      .features.values()
  )
  return assignFourwingsFeaturesByteLength(features)
}

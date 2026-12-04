import type { GeoBoundingBox } from '@deck.gl/geo-layers'
import { PbfReader as Pbf } from 'pbf'

import { CONFIG_BY_INTERVAL } from '../helpers'
import type { BBox } from '../helpers/cells'
import {
  generateUniqueId,
  getCellBounds,
  getCellBoundsCenter,
  getCellProperties,
} from '../helpers/cells'

import { descaleFourwingsValue, isFourwingsNoDataValue, NO_DATA_VALUE } from './parse-fourwings'
import type {
  FourwingsClustersLoaderOptions,
  FourwingsPointFeature,
  ParseFourwingsClustersOptions,
} from './types'

const SCALE_VALUE = 1
const OFFSET_VALUE = 0

type ClustersParseData = {
  features: FourwingsPointFeature[]
  options?: ParseFourwingsClustersOptions
  /** only the first field holds the cells, later ones are skipped */
  read: boolean
}

/**
 * Reads with `temporal-aggregation=true`: each cell is a single `(cellNum, value)` pair.
 * A pbf readFields callback, so varints are decoded while walking the cells, never into an
 * intermediate array.
 */
export const getPointsTemporalAggregated = (_: unknown, data: ClustersParseData, pbf: Pbf) => {
  if (data.read) return
  data.read = true
  const {
    scale = [SCALE_VALUE],
    offset = [OFFSET_VALUE],
    tile,
    cols,
    rows,
  } = data.options || ({} as ParseFourwingsClustersOptions)

  const tileBBox: BBox = [
    (tile?.bbox as GeoBoundingBox).west,
    (tile?.bbox as GeoBoundingBox).south,
    (tile?.bbox as GeoBoundingBox).east,
    (tile?.bbox as GeoBoundingBox).north,
  ]
  const { features } = data
  const end = pbf.readPackedEnd()

  while (pbf.pos < end) {
    const cellNum = pbf.readVarint()
    // a trailing cell number without its value holds no point
    if (pbf.pos >= end) break
    const value = pbf.readVarint()
    const cellProperties = getCellProperties(tileBBox, cellNum, cols[0])
    const { col, row } = cellProperties
    const cellBounds = getCellBounds({
      cellIndex: cellNum,
      cols: cols[0],
      rows: rows[0],
      tileBBox,
      cellProperties,
    })
    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: getCellBoundsCenter(cellBounds),
      },
      properties: {
        // TODO:deck remove the round as won't be needed with real data
        value: Math.round(descaleFourwingsValue(value, scale[0], offset[0])),
        id: generateUniqueId(tile!.index.x, tile!.index.y, cellNum),
        cellNum,
        cellBounds,
        tile: tile?.index,
        col,
        row,
      },
    })
  }
}

/**
 * Reads timeseries cells: `cellNum, startFrame, endFrame` followed by one value per frame.
 * A pbf readFields callback, like getPointsTemporalAggregated.
 */
export const getPoints = (_: unknown, data: ClustersParseData, pbf: Pbf) => {
  if (data.read) return
  data.read = true
  const { scale, offset, noDataValue, tile, cols, rows, interval } =
    data.options || ({} as ParseFourwingsClustersOptions)

  const tileBBox: BBox = [
    (tile?.bbox as GeoBoundingBox).west,
    (tile?.bbox as GeoBoundingBox).south,
    (tile?.bbox as GeoBoundingBox).east,
    (tile?.bbox as GeoBoundingBox).north,
  ]
  const { features } = data
  const end = pbf.readPackedEnd()

  while (pbf.pos < end) {
    const cellNum = pbf.readVarint()
    if (pbf.pos >= end) break
    const startFrame = pbf.readVarint()
    if (pbf.pos >= end) break
    const endFrame = pbf.readVarint()

    const numCellValues = endFrame - startFrame + 1
    const cellProperties = getCellProperties(tileBBox, cellNum, cols[0])
    const { col, row } = cellProperties
    // one bounds and center per cell, shared by all its frame points (read-only downstream)
    const cellBounds = getCellBounds({
      cellIndex: cellNum,
      cols: cols[0],
      rows: rows[0],
      tileBBox,
      cellProperties,
    })
    const coordinates = getCellBoundsCenter(cellBounds)
    const sublayerScale = scale?.[0] ?? SCALE_VALUE
    const sublayerOffset = offset?.[0] ?? OFFSET_VALUE
    const sublayerNoDataValue = noDataValue?.[0] ?? NO_DATA_VALUE
    // stop at the field end: a truncated cell never reads into the next field
    for (let j = 1; j <= numCellValues && pbf.pos < end; j++) {
      const pointValue = pbf.readVarint()
      if (pointValue !== 0 && !isFourwingsNoDataValue(pointValue, sublayerNoDataValue)) {
        const stime = CONFIG_BY_INTERVAL[interval]?.getIntervalTimestamp(startFrame + j - 1) / 1000
        features.push({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates,
          },
          properties: {
            value: Math.round(descaleFourwingsValue(pointValue, sublayerScale, sublayerOffset)),
            id: generateUniqueId(tile!.index.x, tile!.index.y, cellNum + j),
            tile: tile?.index,
            cellNum,
            cellBounds,
            stime,
            col,
            row,
          },
        })
      }
    }
  }
}

export const parseFourwingsClusters = (
  buffer: ArrayBuffer,
  options?: FourwingsClustersLoaderOptions
): FourwingsPointFeature[] => {
  const data: ClustersParseData = {
    features: [],
    options: options?.fourwingsClusters,
    read: false,
  }
  return new Pbf(buffer).readFields(
    options?.fourwingsClusters?.temporalAggregation ? getPointsTemporalAggregated : getPoints,
    data
  ).features
}

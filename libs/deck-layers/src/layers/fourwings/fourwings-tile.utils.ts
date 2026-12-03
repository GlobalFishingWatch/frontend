import type { PickingInfo, Viewport } from '@deck.gl/core'
import type { _Tile2DHeader as Tile2DHeader } from '@deck.gl/geo-layers'

import type { Bounds } from '@globalfishingwatch/data-transforms'
import { filterFeaturesByBounds, isFeatureInBounds } from '@globalfishingwatch/data-transforms'
import type {
  FourwingsFeature,
  FourwingsValuesAndStartFrameFeature,
} from '@globalfishingwatch/deck-loaders'
import { assignFourwingsFeaturesByteLength } from '@globalfishingwatch/deck-loaders'

import type {
  FourwingsHeatmapLayerProps,
  FourwingsHeatmapPickingInfo,
  FourwingsHeatmapPickingObject,
} from '#layers/fourwings/heatmap/fourwings-heatmap.types'
import { FourwingsAggregationOperation } from '#layers/fourwings/heatmap/fourwings-heatmap.types'
import {
  aggregateCellWindow,
  getCellValuesFrameRange,
  isSublayerValueVisible,
} from '#layers/fourwings/heatmap/fourwings-heatmap.utils'

import {
  MAX_POSITIONS_PER_TILE_SUPPORTED,
  MAX_POSITIONS_PER_TILE_VISUALIZED,
} from './fourwings.config'
import type {
  FourwingsDeckSublayer,
  FourwingsDeckVectorSublayer,
  GetViewportDataParams,
} from './fourwings.types'
import { getIntervalFrames } from './fourwings.utils'

/** Reused for stale/aborted tile loads so Tileset2D always sees a finite byteLength. */
export const EMPTY_FOURWINGS_TILE_DATA = assignFourwingsFeaturesByteLength([])

const MAX_PLACEHOLDER_ZOOM_DELTA = 2

const hasTileContent = (tile: Tile2DHeader) => tile.isLoaded || Boolean(tile.content)

/**
 * deck.gl's 'best-available' refinement, but only when MAX_PLACEHOLDER_ZOOM_DELTA zoom levels away.
 * https://deck.gl/docs/api-reference/geo-layers/tile-layer#refinementstrategy
 */
export function fourwingsRefinementStrategy(tiles: Tile2DHeader[]) {
  const visible = new Set<Tile2DHeader>()
  const setAncestorPlaceholder = (selected: Tile2DHeader) => {
    let tile: Tile2DHeader | null = selected
    while (tile && selected.zoom - tile.zoom <= MAX_PLACEHOLDER_ZOOM_DELTA) {
      if (hasTileContent(tile)) {
        visible.add(tile)
        return true
      }
      tile = tile.parent
    }
    return false
  }
  const setChildrenPlaceholder = (tile: Tile2DHeader, depth = 1) => {
    if (depth > MAX_PLACEHOLDER_ZOOM_DELTA) return
    for (const child of tile.children || []) {
      if (hasTileContent(child)) visible.add(child)
      else setChildrenPlaceholder(child, depth + 1)
    }
  }
  for (const tile of tiles) {
    if (tile.isSelected && !setAncestorPlaceholder(tile)) setChildrenPlaceholder(tile)
  }
  for (const tile of tiles) {
    tile.isVisible = visible.has(tile)
  }
}

export type FourwingsTileFrames = {
  startFrame: number
  endFrame: number
}

type VisibleRangeParams = {
  sublayers?: Pick<FourwingsDeckSublayer, 'minVisibleValue' | 'maxVisibleValue'>[]
  aggregationOperation?: FourwingsAggregationOperation
}

/**
 * Single pass over the tile checking both limits:
 * - maxPositions: positions the user would see, so only cells in `bounds` whose aggregated value
 *   passes the sublayer's visible range
 * - maxSupportedPositions: positions the API would return, so every cell in the tile, because the
 *   positions request is neither range-filtered nor viewport-clipped and max-points truncates it
 */
export function isTilePositionsOverLimit({
  tileData,
  maxPositions,
  maxSupportedPositions = Infinity,
  bounds,
  startFrame,
  endFrame,
  sublayers,
  aggregationOperation = FourwingsAggregationOperation.Sum,
}: FourwingsTileFrames &
  VisibleRangeParams & {
    tileData: FourwingsFeature[]
    maxPositions: number
    maxSupportedPositions?: number
    bounds?: Bounds
  }): boolean {
  let tileSum = 0
  let visibleSum = 0
  for (const feature of tileData) {
    const values = feature.properties?.values
    if (!values?.length) {
      continue
    }
    const isInBounds = !bounds || isFeatureInBounds(feature, bounds)
    for (let sublayerIndex = 0; sublayerIndex < values.length; sublayerIndex++) {
      const sublayerValues = values[sublayerIndex]
      if (!sublayerValues) {
        continue
      }
      const [from, frameRangeTo] = getCellValuesFrameRange({
        valuesLength: sublayerValues.length,
        startFrame,
        endFrame,
        startOffset: feature.properties.startOffsets?.[sublayerIndex] ?? 0,
      })
      // a single-frame window past the last value would read beyond the running totals
      const to = Math.min(frameRangeTo, sublayerValues.length)
      const cellSum =
        aggregateCellWindow({ cell: feature.properties, sublayerIndex, from, to }) ?? 0
      tileSum += cellSum
      if (!isInBounds) {
        continue
      }
      const sublayer = sublayers?.[sublayerIndex]
      if (sublayer?.minVisibleValue !== undefined || sublayer?.maxVisibleValue !== undefined) {
        // The range filters the aggregated cell value the heatmap paints, which is only the
        // positions sum when aggregating by Sum
        const cellValue =
          aggregationOperation === FourwingsAggregationOperation.Sum
            ? cellSum
            : aggregateCellWindow({
                cell: feature.properties,
                sublayerIndex,
                from,
                to,
                aggregationOperation,
              })
        if (!isSublayerValueVisible(cellValue, sublayer)) {
          continue
        }
      }
      visibleSum += cellSum
    }
    if (visibleSum > maxPositions || tileSum > maxSupportedPositions) {
      return true
    }
  }
  return false
}

export function getAreTilePositionsAvailable({
  tilesData,
  viewport,
  startFrame,
  endFrame,
  maxPositions = MAX_POSITIONS_PER_TILE_VISUALIZED,
  maxSupportedPositions = MAX_POSITIONS_PER_TILE_SUPPORTED,
  sublayers,
  aggregationOperation,
}: FourwingsTileFrames &
  VisibleRangeParams & {
    tilesData: FourwingsFeature[][]
    viewport: Viewport
    maxPositions?: number
    maxSupportedPositions?: number
  }) {
  const bounds = getViewportBounds(viewport)

  return !tilesData.some((tileData) =>
    isTilePositionsOverLimit({
      tileData,
      bounds,
      maxPositions,
      maxSupportedPositions,
      startFrame,
      endFrame,
      sublayers,
      aggregationOperation,
    })
  )
}

export function getViewportBounds(viewport: Viewport): Bounds {
  const [west, north] = viewport.unproject([0, 0])
  const [east, south] = viewport.unproject([viewport.width, viewport.height])
  return { north, south, west, east }
}

/** Whole cells, unless `onlyValuesAndStartFrame` asks for the slimmer shape */
export function getViewportFeatures(
  viewport: Viewport,
  features: FourwingsFeature[] | undefined,
  params?: { onlyValuesAndStartFrame?: false }
): FourwingsFeature[]
export function getViewportFeatures(
  viewport: Viewport,
  features: FourwingsFeature[] | undefined,
  params?: GetViewportDataParams
): FourwingsFeature[] | FourwingsValuesAndStartFrameFeature[]
export function getViewportFeatures(
  viewport: Viewport,
  features: FourwingsFeature[] | undefined,
  params: GetViewportDataParams = {}
) {
  if (!features?.length) {
    return []
  }
  return filterFeaturesByBounds({
    features,
    bounds: getViewportBounds(viewport),
    ...params,
  }) as FourwingsFeature[] | FourwingsValuesAndStartFrameFeature[]
}

type CacheKeySublayer = Partial<
  Pick<FourwingsDeckSublayer, 'id' | 'datasets' | 'filter' | 'vesselGroups' | 'vesselGroupsLength'>
>

/** Everything about the sublayers that changes the tile request, so a change refetches the tiles */
export function getSublayersCacheKey(
  sublayers?: (CacheKeySublayer | FourwingsDeckVectorSublayer)[]
): string {
  const list = (sublayers || []) as CacheKeySublayer[]
  return [
    list.map((s) => s.id).join(','),
    list.flatMap((s) => s.datasets || []).join(','),
    list.flatMap((s) => s.filter || []).join(','),
    list.map((s) => s.vesselGroups || []).join(','),
    list.map((s) => s.vesselGroupsLength || []).join(','),
  ].join('-')
}

/** What a per-tile cell layer (heatmap, footprint, vectors) needs to place its frames and picks */
type CellLayerProps = Pick<
  FourwingsHeatmapLayerProps,
  | 'id'
  | 'tile'
  | 'startTime'
  | 'endTime'
  | 'availableIntervals'
  | 'tilesCache'
  | 'category'
  | 'subcategory'
> & { sublayers?: FourwingsDeckSublayer[] | FourwingsDeckVectorSublayer[] }

/** Interval and frames of the time range, counted from the start of the tile's loaded chunk */
export function getCellLayerFrames({
  startTime,
  endTime,
  availableIntervals,
  tilesCache,
}: CellLayerProps) {
  return getIntervalFrames({
    startTime,
    endTime,
    availableIntervals,
    bufferedStart: tilesCache.bufferedStart,
  })
}

/**
 * Picking info of a per-tile cell layer: the picked cell, plus each sublayer with its value.
 * Drops the object when no sublayer value is visible. `object` overrides the shared fields.
 */
export function getCellPickingInfo({
  info,
  props,
  layerId,
  object: overrides,
  isValueVisible = isSublayerValueVisible,
}: {
  info: PickingInfo<FourwingsFeature>
  props: CellLayerProps
  layerId: string
  object?: Partial<FourwingsHeatmapPickingObject>
  isValueVisible?: (value: number | undefined, sublayer: FourwingsDeckSublayer) => boolean
}): FourwingsHeatmapPickingInfo {
  const { id, tile, startTime, endTime, category, subcategory, sublayers } = props
  const object: FourwingsHeatmapPickingObject = {
    ...(info.object || ({} as FourwingsFeature)),
    kind: 'fourwings-cell',
    layerId,
    id,
    title: id,
    tile: tile.index,
    category,
    subcategory,
    // the picking type only knows activity sublayers; vector ones lack `visible` and `colorRamp`
    sublayers: sublayers as FourwingsDeckSublayer[],
    startTime,
    endTime,
    interval: getCellLayerFrames(props).interval,
    ...overrides,
  }
  if (info.object) {
    object.sublayers = object.sublayers?.map((sublayer, i) => ({
      ...sublayer,
      value: info.object?.aggregatedValues?.[i],
    }))
    // the accessors overwrite aggregatedValues in place on the next timebar step
    object.aggregatedValues = info.object.aggregatedValues?.slice()
    if (!object.sublayers?.some((sublayer) => isValueVisible(sublayer.value, sublayer))) {
      return { ...info, object: undefined }
    }
  }
  return { ...info, object }
}

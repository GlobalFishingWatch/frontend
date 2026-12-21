import type { PickingInfo } from '@deck.gl/core'
import type { _Tile2DHeader as Tile2DHeader, TileLayerProps } from '@deck.gl/geo-layers'
import type { ScaleLinear } from 'd3-scale'

import type {
  FourwingsCellTotals,
  FourwingsFeature,
  FourwingsFeatureProperties,
  FourwingsInterval,
} from '@globalfishingwatch/deck-loaders'

import type { LayerGroup } from '#config/sort.config'
import type {
  BaseFourwingsLayerProps,
  FourwingsColorObject,
  FourwingsDeckSublayer,
  FourwingsDeckVectorSublayer,
  FourwingsPickingObject,
  FourwingsRampFit,
  FourwingsTileLayerColorDomain,
  FourwingsTileLayerColorRange,
  FourwingsVisualizationMode,
} from '#layers/fourwings/fourwings.types'
import type { DeckPickingObject } from '#types'

export type FourwingsChunk = {
  id: string
  interval: FourwingsInterval
  start: number
  end: number
  bufferedStart: number
  bufferedEnd: number
}

export enum FourwingsAggregationOperation {
  Sum = 'sum',
  Avg = 'avg',
  AvgDegrees = 'avgDegrees',
}

export enum FourwingsComparisonMode {
  // Pick sublayer with highest value and place across this sublayer's color ramp. Works with 0 - n sublayers
  Compare = 'compare',
  // Place values on a 2D bivariate scale where the two axis represent the two sublayers. Works only with 2 sublayers
  Bivariate = 'bivariate',
  // Compare between two time periods. Applies to all visible activity layers.
  TimeCompare = 'timeCompare',
}

export type ColorDomain = number[] | number[][]
export type ColorRange = FourwingsColorObject[]
export type SublayerColorRanges = ColorRange[]

export type FourwingsHeatmapPickingObject = FourwingsFeature<FourwingsFeatureProperties> &
  DeckPickingObject<
    {
      title: string
      color?: string
      tile: { x: number; y: number; z: number }
      startTime: number
      endTime: number
      interval: FourwingsInterval
      value?: number
      sublayers: FourwingsDeckSublayer[]
      visualizationMode?: FourwingsVisualizationMode
      comparisonMode?: FourwingsComparisonMode
    },
    'fourwings-cell'
  >
export type FourwingsHeatmapPickingInfo = PickingInfo<FourwingsHeatmapPickingObject>

/** A parsed cell: dense values, their running totals and where each sublayer starts */
export type FourwingsCell = FourwingsCellTotals & Pick<FourwingsFeatureProperties, 'startOffsets'>

export type AggregateCellParams = {
  cell: FourwingsCell
  startFrame: number
  endFrame: number
  aggregationOperation?: FourwingsAggregationOperation
  // array to overwrite instead of allocating one; the accessors pass the cell's previous result
  target?: (number | undefined)[]
}

export type CompareCellParams = {
  cell: FourwingsCellTotals
  aggregationOperation?: FourwingsAggregationOperation
}

export type FourwingsHeatmapResolution = 'low' | 'default' | 'high'
export type FourwingsHeatmapTileData = FourwingsFeature[]
export type FourwingsIntervalCacheMode = 'DATE' | 'NONE'

export type _FourwingsHeatmapTileLayerProps<DataT = FourwingsFeature> = BaseFourwingsLayerProps & {
  data?: DataT
  static?: boolean
  availableIntervals?: FourwingsInterval[]
  resolution?: FourwingsHeatmapResolution
  colorRampWhiteEnd?: boolean
  comparisonMode?: FourwingsComparisonMode
  compareStart?: number
  compareEnd?: number
  aggregationOperation?: FourwingsAggregationOperation
  /** Builds the color domain from every cell instead of a 5% sample (screenshot tests set it) */
  skipColorDomainSampling?: boolean
  highlightedFeatures?: FourwingsPickingObject[]
  intervalCacheMode?: FourwingsIntervalCacheMode
  bufferedStartTime?: number
  bufferedEndTime?: number
  group?: LayerGroup
}

export type FourwingsHeatmapTileLayerProps = _FourwingsHeatmapTileLayerProps &
  Partial<TileLayerProps<FourwingsFeature[]>>

export type FourwingsHeatmapTilesCache = {
  zoom: number
  start: number
  bufferedStart: number
  end: number
  interval: FourwingsInterval
  compareStart?: number
  compareEnd?: number
  temporalAggregation?: boolean
  /** The `date-range` the tile URL requests (see `getDataDateRange`); keys the tile data cache */
  dataDateRange?: string
}

export type FourwinsTileLayerScale = ScaleLinear<FourwingsColorObject, FourwingsColorObject, never>
export type FourwingsTileLayerState = {
  error: string
  tilesCache: FourwingsHeatmapTilesCache
  colorDomain: FourwingsTileLayerColorDomain
  colorDomainExtent?: [number, number]
  colorDomainExtents?: ([number, number] | undefined)[]
  colorDomainFits?: (FourwingsRampFit | undefined)[]
  colorRanges: FourwingsTileLayerColorRange
  comparisonMode?: FourwingsComparisonMode
  scales?: FourwinsTileLayerScale[]
  rampDirty?: boolean
  viewportLoaded: boolean
  firstViewportLoaded?: boolean
  tilesCacheUpdateTimeout: ReturnType<typeof setTimeout> | null
}

export type FourwingsHeatmapLayerProps = FourwingsHeatmapTileLayerProps & {
  id: string
  tile: Tile2DHeader
  data: FourwingsFeature[]
  colorDomain?: ColorDomain
  colorRanges?: SublayerColorRanges
  tilesCache: FourwingsHeatmapTilesCache
  scales: FourwinsTileLayerScale[]
}

export type FourwingsVectorsLayerProps = Omit<FourwingsHeatmapTileLayerProps, 'sublayers'> & {
  id: string
  tile: Tile2DHeader
  data: FourwingsFeature[]
  sublayers: FourwingsDeckVectorSublayer[]
  maxVelocity?: number
  tilesCache: FourwingsHeatmapTilesCache
  debugTiles?: boolean
  temporalAggregation?: boolean
  highlightedFeatures?: FourwingsPickingObject[]
}

export type _FourwingsHeatmapStaticLayerProps = Omit<_FourwingsHeatmapTileLayerProps, 'data'>

export type FourwingsHeatmapStaticLayerProps = _FourwingsHeatmapStaticLayerProps &
  Partial<TileLayerProps<FourwingsFeature[]>>

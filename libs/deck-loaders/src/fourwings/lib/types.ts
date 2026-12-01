import type { _TileLoadProps as TileLoadProps } from '@deck.gl/geo-layers'
import type { StrictLoaderOptions } from '@loaders.gl/loader-utils'
import type { Feature, Point } from 'geojson'

export type FourwingsRawData = number[]

export type FourwingsTileData = {
  cols: number
  rows: number
  cells: Cell[]
}

export type Cell = number[][]

export type TileCell = Cell & {
  coordinates: [number[]]
}

export type FourwingsInterval = 'YEAR' | 'MONTH' | 'DAY' | 'HOUR'
type FourwingsAggregationOperation = 'sum' | 'avg'

export type ParseFourwingsOptions = {
  cols: number[]
  rows: number[]
  tile?: TileLoadProps
  bufferedStartDate: number
  interval: FourwingsInterval
  /** `temporal-aggregation=true` tiles hold one `(cellNum, value)` pair per cell, no frames */
  temporalAggregation?: boolean
  aggregationOperation: FourwingsAggregationOperation
  scale?: number[]
  offset?: number[]
  noDataValue?: number[]
  sublayers: number
  buffersLength: number[]
  workerUrl?: string
}

export type ParseFourwingsClustersOptions = Omit<
  ParseFourwingsOptions,
  'aggregationOperation' | 'sublayers' | 'bufferedStartDate' | 'buffersLength'
> & {
  temporalAggregation?: boolean
}
export type FourwingsVectorsUnit = 'knots' | 'm/s' | 'km/h'
export type ParseFourwingsVectorsOptions = Omit<
  ParseFourwingsOptions,
  'aggregationOperation' | 'sublayers' | 'buffersLength'
> & { unit?: FourwingsVectorsUnit; temporalAggregation?: boolean }

export type FourwingsLoaderOptions = StrictLoaderOptions & {
  fourwings?: ParseFourwingsOptions
}

export type FourwingsClustersLoaderOptions = StrictLoaderOptions & {
  fourwingsClusters?: ParseFourwingsClustersOptions
}

export type FourwingsVectorsLoaderOptions = StrictLoaderOptions & {
  fourwingsVectors?: ParseFourwingsVectorsOptions
}

/** Per sublayer dense values, `NaN` where the frame holds no data. A sublayer the cell holds no data for is `undefined` */
export type FourwingsFeatureValues = Float32Array[]
/**
 * A cell's values plus their running totals, all indexed by sublayer and frame (relative to
 * `startOffsets[sublayer]`). Running totals are `values[s].length + 1` long, so the window
 * `[from, to)` is `sums[s][to] - sums[s][from]`. Built by the parser through
 * `fillFourwingsRunningTotals`; views share a few ArrayBuffers per tile.
 */
export type FourwingsCellTotals = {
  values: FourwingsFeatureValues
  /** Running sum of the frames with data. Float64 so a short window late in a long series keeps its precision */
  sums: Float64Array[]
  /** Running count of frames with data: a window with count 0 has no data, which is not the same as a 0 total */
  counts: Uint32Array[]
  /** Running count of non-zero frames, the avg denominator. Only parsed for `avg` datasets */
  nonZeroCounts?: Uint32Array[]
}
export type FourwingsFeatureProperties = FourwingsCellTotals & {
  id?: string
  startOffsets: number[]
  // Deprecated: dates are no longer stored. Use getFourwingsSublayerStartFrame and
  // getFourwingsValueTimestamp from ../helpers/timestamps instead.
  // dates?: FourwingsFeatureValues
  // Absolute interval frame of the tile's buffered start; combined with startOffsets
  // to derive each value's timestamp via getFourwingsValueTimestamp.
  tileStartFrame?: number
  cellId: number
  cellNum: number
  col: number
  row: number
  velocities?: number[]
  directions?: number[]
}

export type FourwingsPositionFeatureProperties = {
  id: string
  value: number
  stime: number
  [key: string]: any
}

export type FourwingsPointFeatureProperties = {
  id: number
  value: number
  cellNum: number
  cellBounds: number[]
  [key: string]: any
}

export type FourwingsFeature<Properties = FourwingsFeatureProperties> = {
  coordinates: number[]
  properties: Properties
} & {
  // undefined entries are sublayers the cell holds no data for; 0 is a measured value
  aggregatedValues?: (number | undefined)[]
  // time range key aggregatedValues were computed for, so the color domain never reads a stale one
  aggregatedValuesKey?: string
}

// values in first place, absolute start frame in second: the timestamp of
// values[i] is getIntervalTimestamp(startFrame + i)
export type FourwingsValuesAndStartFrameFeature = [Float32Array, number][]
export type FourwingsPositionFeature = Feature<Point, FourwingsPositionFeatureProperties>
export type FourwingsPointFeature = Feature<Point, FourwingsPointFeatureProperties>

import type { Color } from '@deck.gl/core'
import type { _TileLoadProps as TileLoadProps } from '@deck.gl/geo-layers'
import { DateTime } from 'luxon'
import { stringify } from 'qs'

import type {
  FourwingsFeature,
  FourwingsInterval,
  TileCell,
} from '@globalfishingwatch/deck-loaders'
import { CONFIG_BY_INTERVAL, getFourwingsInterval } from '@globalfishingwatch/deck-loaders'

import { COLOR_RAMP_DEFAULT_NUM_STEPS } from '#config/colorRamps.config'
import {
  FOOTPRINT_HIGH_RES_ID,
  HEATMAP_API_TILES_URL,
  HEATMAP_HIGH_RES_ID,
  HEATMAP_ID,
  HEATMAP_LOW_RES_ID,
  MAX_RAMP_VALUES,
} from '#layers/fourwings/fourwings.config'
import { getSteps, removeOutliers } from '#layers/fourwings/fourwings.stats'
import type {
  FourwingsColorDomainWithExtent,
  FourwingsDeckSublayer,
  FourwingsDeckVectorSublayer,
  FourwingsRampFit,
  FourwingsVisualizationMode,
} from '#layers/fourwings/fourwings.types'
import type { GetChunkByIntervalParams } from '#layers/fourwings/fourwings.utils'
import { getChunkByInterval } from '#layers/fourwings/fourwings.utils'
import { getUTCDateTime } from '#utils'

import type {
  AggregateCellParams,
  CompareCellParams,
  FourwingsChunk,
  FourwingsHeatmapResolution,
  FourwingsHeatmapTilesCache,
  FourwingsIntervalCacheMode,
} from './fourwings-heatmap.types'
import { FourwingsAggregationOperation } from './fourwings-heatmap.types'

/** `undefined` when the slice holds no data. A 0 total is a real total: absent frames travel
 * as the no-data sentinel, which the parser drops, so every number here was measured. */
export function aggregateSublayerValues(
  values: number[],
  aggregationOperation = FourwingsAggregationOperation.Sum
): number | undefined {
  if (!values.some(Number.isFinite)) {
    return undefined
  }
  if (aggregationOperation === FourwingsAggregationOperation.Avg) {
    let nonEmptyValuesLength = 0
    return (
      values.reduce((acc: number, value = 0) => {
        if (value) nonEmptyValuesLength++
        return acc + value
      }, 0) / (nonEmptyValuesLength || 1)
    )
  }
  if (aggregationOperation === FourwingsAggregationOperation.AvgDegrees) {
    const radians = values.map((degree) => degree * (Math.PI / 180))
    const sinSum = radians.reduce((acc, rad) => acc + Math.sin(rad), 0)
    const cosSum = radians.reduce((acc, rad) => acc + Math.cos(rad), 0)

    const avgRad = Math.atan2(sinSum, cosSum)
    const avgDeg = avgRad * (180 / Math.PI)
    return ((avgDeg % 360) + 360) % 360
  }
  return values.reduce((acc: number, value = 0) => {
    return acc + value
  }, 0)
}

export const getCellValuesFrameRange = ({
  valuesLength,
  startFrame,
  endFrame,
  startOffset,
}: {
  valuesLength: number
  startFrame: number
  endFrame: number
  startOffset: number
}): [number, number] => {
  const from = Math.max(startFrame - startOffset, 0)
  if (startFrame === endFrame) {
    return [from, from + 1]
  }
  const to = endFrame - startOffset
  return [from, to < valuesLength ? to : valuesLength]
}

export const sliceCellValues = ({
  values,
  startFrame,
  endFrame,
  startOffset,
}: {
  values: number[]
  startFrame: number
  endFrame: number
  startOffset: number
}): number[] => {
  if (!values || !values.length) {
    return []
  }
  const [from, to] = getCellValuesFrameRange({
    valuesLength: values.length,
    startFrame,
    endFrame,
    startOffset,
  })
  return values.slice(from, to)
}

/**
 * Returns `undefined` — not 0 — for a sublayer the cell holds no data
 */
export const aggregateCell = ({
  cellValues,
  startFrame,
  endFrame,
  cellStartOffsets,
  aggregationOperation = FourwingsAggregationOperation.Sum,
}: AggregateCellParams): (number | undefined)[] => {
  return cellValues.map((sublayerValues, sublayerIndex) => {
    if (!sublayerValues || !cellStartOffsets) {
      return undefined
    }
    const startOffset = cellStartOffsets[sublayerIndex]
    if (
      // all values are before time range
      endFrame - startOffset < 0 ||
      // all values are after time range
      startFrame - startOffset >= sublayerValues.length
    ) {
      return undefined
    }
    return aggregateSublayerValues(
      sliceCellValues({
        values: sublayerValues,
        startFrame,
        endFrame,
        startOffset,
      }),
      aggregationOperation
    )
  })
}

export const compareCell = ({
  cellValues,
  aggregationOperation = FourwingsAggregationOperation.Sum,
}: CompareCellParams): number[] => {
  const [initialValue, comparedValue] = cellValues.map((sublayerValues) => {
    if (!sublayerValues || !sublayerValues?.length) {
      return undefined
    }
    return aggregateSublayerValues(sublayerValues, aggregationOperation)
  })
  if (initialValue === undefined && comparedValue === undefined) {
    return []
  }
  if (comparedValue === undefined) {
    return [-(initialValue as number)]
  }
  if (initialValue === undefined) {
    return [comparedValue]
  }
  return [comparedValue - initialValue]
}

function stringHash(s: string): number {
  return Math.abs(s.split('').reduce((a, b) => ((a << 5) - a + b.charCodeAt(0)) | 0, 0))
}
// Copied from deck.gl as the import doesn't work
export function getURLFromTemplate(
  template: string | string[],
  tile: {
    index: TileLoadProps['index']
    id: string
  }
): string {
  if (!template || !template.length) {
    return ''
  }
  const { index, id } = tile

  if (Array.isArray(template)) {
    const i = stringHash(id) % template.length
    template = template[i]
  }

  let url = decodeURI(template)
  for (const key of Object.keys(index)) {
    const regex = new RegExp(`{${key}}`, 'g')
    url = url.replace(regex, String((index as any)[key]))
  }

  // Back-compatible support for {-y}
  if (Number.isInteger(index.y) && Number.isInteger(index.z)) {
    url = url.replace(/\{-y\}/g, String(Math.pow(2, index.z) - index.y - 1))
  }
  return url
}

type GetDataUrlParams = {
  tile: {
    index: TileLoadProps['index']
    id: string
  }
  chunk: FourwingsChunk
  sublayer?: FourwingsDeckSublayer | FourwingsDeckVectorSublayer
  sublayers?: (FourwingsDeckSublayer | FourwingsDeckVectorSublayer)[]
  tilesUrl?: string
  extentStart?: number
  mergeSublayerDatasets?: boolean
  temporalAggregation?: boolean
  intervalCacheMode?: FourwingsIntervalCacheMode
}

export function getTimeResolved(
  date: number = DateTime.utc().toMillis(),
  cacheInterval: FourwingsIntervalCacheMode = 'DATE',
  roundToUnit: 'day' | 'hour' = 'day'
): string {
  if (cacheInterval === 'NONE') {
    return DateTime.fromMillis(date, { zone: 'utc' }).toISO() as string
  }
  return roundToUnit === 'day'
    ? (getUTCDateTime(date).toISODate() as string)
    : (getUTCDateTime(date).startOf('hour').toISO() as string)
}

/**
 * The `date-range` a tile request sends for a chunk, `undefined` for YEAR tiles, which send none.
 * Clamped to the dataset extent and to tomorrow, so neighbouring chunks often request the same
 * range: the tile data cache keys on this, not on the chunk bounds.
 */
export const getDataDateRange = ({
  chunk,
  extentStart,
  intervalCacheMode = 'DATE',
}: {
  chunk: FourwingsChunk
  extentStart?: number
  intervalCacheMode?: FourwingsIntervalCacheMode
}): string | undefined => {
  if (chunk.interval === 'YEAR') {
    return undefined
  }
  const start = extentStart && extentStart > chunk.start ? extentStart : chunk.bufferedStart
  const tomorrow = DateTime.now().toUTC().endOf('day').plus({ millisecond: 1 }).toMillis()
  const end = tomorrow && tomorrow < chunk.end ? tomorrow : chunk.bufferedEnd
  return [
    getTimeResolved(start < end ? start : end, intervalCacheMode),
    getTimeResolved(end, intervalCacheMode),
  ].join(',')
}

export const getDataUrl = ({
  tile,
  chunk,
  sublayer,
  sublayers,
  tilesUrl = HEATMAP_API_TILES_URL,
  mergeSublayerDatasets,
  temporalAggregation = false,
  extentStart,
  intervalCacheMode = 'DATE',
}: GetDataUrlParams) => {
  const sublayersArray = sublayers || (sublayer ? [sublayer] : [])

  if (sublayersArray.length === 0) {
    throw new Error('At least one sublayer must be provided')
  }

  const shouldMergeDatasets = mergeSublayerDatasets ?? sublayersArray.length > 1

  // Get vessel group from first sublayer (vectors typically have same config for U and V)
  const firstSublayer = sublayersArray[0] as FourwingsDeckSublayer
  const vesselGroup = Array.isArray(firstSublayer.vesselGroups)
    ? firstSublayer.vesselGroups?.[0]
    : firstSublayer.vesselGroups

  const filter = firstSublayer.filter

  const dateRange = getDataDateRange({ chunk, extentStart, intervalCacheMode })
  const params = {
    format: '4WINGS',
    interval: chunk.interval,
    'temporal-aggregation': temporalAggregation,
    datasets: shouldMergeDatasets
      ? [Array.from(new Set(sublayersArray.flatMap((s) => s.datasets))).join(',')]
      : sublayersArray.map((s) => s.datasets.join(',')),
    ...(filter && {
      filters: [filter],
    }),
    ...(vesselGroup && { 'vessel-groups': [vesselGroup] }),
    ...(dateRange && { 'date-range': dateRange }),
  }
  const url = `${tilesUrl}?${stringify(params, {
    arrayFormat: 'indices',
  })}`

  return getURLFromTemplate(url, tile)
}

export interface Bounds {
  north: number
  south: number
  west: number
  east: number
}

export const filterCellsByBounds = (cells: TileCell[], bounds: Bounds) => {
  if (!bounds || cells?.length === 0) {
    return []
  }
  const { north, east, south, west } = bounds
  const rightWorldCopy = east >= 180
  const leftWorldCopy = west <= -180
  return cells.filter((c) => {
    if (!c) return false
    const [lon, lat] = (c.coordinates as any)[0][0]
    if (lat < south || lat > north) {
      return false
    }
    // This tries to translate features longitude for a proper comparison against the viewport
    // when they fall in a left or right copy of the world but not in the center one
    // but... https://c.tenor.com/YwSmqv2CZr8AAAAd/dog-mechanic.gif
    const featureInLeftCopy = lon > 0 && lon - 360 >= west
    const featureInRightCopy = lon < 0 && lon + 360 <= east
    const leftOffset = leftWorldCopy && !rightWorldCopy && featureInLeftCopy ? -360 : 0
    const rightOffset = rightWorldCopy && !leftWorldCopy && featureInRightCopy ? 360 : 0
    return lon + leftOffset + rightOffset > west && lon + leftOffset + rightOffset < east
  })
}

export const EMPTY_CELL_COLOR: Color = [0, 0, 0, 0]

export function getFourwingsChunk(
  params: Omit<GetChunkByIntervalParams, 'interval'> & {
    availableIntervals?: FourwingsInterval[]
  }
): FourwingsChunk {
  const { start, end, availableIntervals, ...rest } = params
  const interval = getFourwingsInterval(start, end, availableIntervals)
  return getChunkByInterval({
    start,
    end,
    interval,
    ...rest,
  })
}

type FourwingsIntervalFrames = {
  interval: FourwingsInterval
  tileStartFrame: number
  startFrame: number
  endFrame: number
}

const INTERVAL_FRAMES_CACHE_MAX_SIZE = 1000
const intervalFramesCache = new Map<string, FourwingsIntervalFrames>()

export function getIntervalFrames({
  startTime,
  endTime,
  availableIntervals,
  bufferedStart,
}: {
  startTime: number
  endTime: number
  availableIntervals?: FourwingsInterval[]
  bufferedStart: number
}): FourwingsIntervalFrames {
  const cacheKey = `${startTime}-${endTime}-${bufferedStart}-${availableIntervals?.join(',')}`

  if (intervalFramesCache.has(cacheKey)) {
    return intervalFramesCache.get(cacheKey)!
  }

  const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
  const intervalConfig = CONFIG_BY_INTERVAL[interval]
  if (!intervalConfig) {
    console.error(`Invalid interval: ${interval}`)
    return { interval, tileStartFrame: 0, startFrame: 0, endFrame: 0 }
  }

  const tileStartFrame = Math.ceil(intervalConfig.getIntervalFrame(bufferedStart) ?? 0)
  const startFrame = Math.ceil(intervalConfig.getIntervalFrame(startTime) - tileStartFrame)
  const endFrame = Math.ceil(intervalConfig.getIntervalFrame(endTime) - tileStartFrame)

  const result = { interval, tileStartFrame, startFrame, endFrame } as FourwingsIntervalFrames
  if (intervalFramesCache.size >= INTERVAL_FRAMES_CACHE_MAX_SIZE) {
    intervalFramesCache.delete(intervalFramesCache.keys().next().value as string)
  }
  intervalFramesCache.set(cacheKey, result)
  return result
}

export function isSublayerValueVisible(
  value: number | undefined | null,
  sublayer?: { minVisibleValue?: number; maxVisibleValue?: number }
): value is number {
  // 0 is a value the API actually measured; only a missing one hides the cell
  if (value === undefined || value === null || Number.isNaN(value)) {
    return false
  }
  const { minVisibleValue, maxVisibleValue } = sublayer || {}
  return (
    (minVisibleValue === undefined || value >= minVisibleValue) &&
    (maxVisibleValue === undefined || value <= maxVisibleValue)
  )
}

export function getSublayersVisibleValuesHash(
  sublayers?: { minVisibleValue?: number; maxVisibleValue?: number }[]
) {
  return (sublayers || []).map((s) => `${s.minVisibleValue}-${s.maxVisibleValue}`).join(',')
}

const getRangeSteps = (
  min: number | undefined,
  max: number | undefined,
  extent: [number, number]
): number[] => {
  const low = min ?? extent[0]
  let high = max ?? extent[1]
  if (high <= low) {
    high = low + (extent[1] - extent[0] || Math.abs(low) || 1)
  }
  return Array.from(
    { length: COLOR_RAMP_DEFAULT_NUM_STEPS },
    (_, i) => low + ((high - low) * i) / (COLOR_RAMP_DEFAULT_NUM_STEPS - 1)
  )
}

export function getRampFitRange(sublayers?: FourwingsDeckSublayer[]) {
  const visibleSublayers = (sublayers || []).filter((sublayer) => sublayer.visible)
  const sublayer = visibleSublayers.length === 1 ? visibleSublayers[0] : undefined
  if (
    !sublayer ||
    (sublayer.minVisibleValue === undefined && sublayer.maxVisibleValue === undefined)
  ) {
    return {}
  }
  const { minVisibleValue, maxVisibleValue } = sublayer
  return { minVisibleValue, maxVisibleValue }
}

export const getRampFitsHash = (fits?: (FourwingsRampFit | undefined)[]) =>
  (fits || []).map((fit) => `${fit?.domain}-${fit?.extent}`).join(',')

export function getSublayersRampFitHash(sublayers?: FourwingsDeckSublayer[]) {
  return (sublayers || [])
    .map((s) => `${s.visible}-${s.minVisibleValue}-${s.maxVisibleValue}`)
    .join(',')
}

export function filterCells(value: any, index: number, minValue?: number, maxValue?: number) {
  // Select only 5% of elements
  return (
    value && index % 20 === 1 && (!minValue || value > minValue) && (!maxValue || value < maxValue)
  )
}

type VisibleRange = { minVisibleValue?: number; maxVisibleValue?: number }
type SublayerExtent = [number, number] | undefined

type ColorDomainParams = {
  features: FourwingsFeature[]
  aggregationOperation?: FourwingsAggregationOperation
  startFrame: number
  endFrame: number
  timeRangeKey: string
  skipColorDomainSampling?: boolean
}

// One pass feeds the shared domain and every fit. Only the sample pays for an aggregation, which
// keeps it capped; the extent also reads every cell whose value is already cached (the parser's
// initialValues, or the render's aggregatedValues for this same time range), so it catches the
// max outliers a 5% sample misses without aggregating the rest
function getSublayersValues({
  features,
  aggregationOperation,
  startFrame,
  endFrame,
  timeRangeKey,
  // note this forces the 5% sample instead of skipping it, matching the previous behaviour
  skipColorDomainSampling,
}: ColorDomainParams) {
  const samples: number[][] = []
  const extents: SublayerExtent[] = []
  const isSampled = features.length > MAX_RAMP_VALUES || skipColorDomainSampling
  features.forEach((feature, i) => {
    const inSample = !isSampled || filterCells(feature, i)
    // Values are passed through directly: filtering out empty entries would compact sparse
    // sublayers out of alignment with startOffsets
    const cellValues =
      feature.properties.initialValues[timeRangeKey] ||
      (feature.aggregatedValuesKey === timeRangeKey ? feature.aggregatedValues : undefined) ||
      (inSample
        ? aggregateCell({
            cellValues: feature.properties.values,
            aggregationOperation,
            startFrame,
            endFrame,
            cellStartOffsets: feature.properties.startOffsets,
          })
        : undefined)
    cellValues?.forEach((value, sublayerIndex) => {
      if (value === undefined) return
      const extent = extents[sublayerIndex]
      if (!extent) {
        extents[sublayerIndex] = [value, value]
      } else if (value < extent[0]) {
        extent[0] = value
      } else if (value > extent[1]) {
        extent[1] = value
      }
      if (inSample) {
        ;(samples[sublayerIndex] ||= []).push(value)
      }
    })
  })
  return { samples, extents }
}

const mergeExtents = (extents: SublayerExtent[]): SublayerExtent =>
  extents.reduce<SublayerExtent>(
    (acc, extent) =>
      !extent
        ? acc
        : !acc
          ? [...extent]
          : [Math.min(acc[0], extent[0]), Math.max(acc[1], extent[1])],
    undefined
  )

const getStepsInRange = (
  values: number[],
  aggregationOperation: FourwingsAggregationOperation | undefined,
  { minVisibleValue, maxVisibleValue }: VisibleRange
) => {
  const visible =
    minVisibleValue === undefined && maxVisibleValue === undefined
      ? values
      : values.filter((value) =>
          isSublayerValueVisible(value, { minVisibleValue, maxVisibleValue })
        )
  return visible.length
    ? getSteps(removeOutliers({ allValues: visible, aggregationOperation }))
    : []
}

/**
 * The shared domain, narrowed to minVisibleValue / maxVisibleValue when passed, plus a fitted ramp
 * for every visible sublayer with its own bounds when `sublayers` is passed
 */
export function getFourwingsColorDomain({
  minVisibleValue,
  maxVisibleValue,
  sublayers,
  ...params
}: ColorDomainParams &
  VisibleRange & { sublayers?: FourwingsDeckSublayer[] }): FourwingsColorDomainWithExtent & {
  domain: number[]
} {
  if (!params.features?.length) {
    return { domain: [] }
  }
  const { samples, extents } = getSublayersValues(params)
  const domain = getStepsInRange(samples.flat(), params.aggregationOperation, {
    minVisibleValue,
    maxVisibleValue,
  })
  const fits = sublayers?.map((sublayer, sublayerIndex): FourwingsRampFit | undefined => {
    const extent = extents[sublayerIndex]
    const { visible, minVisibleValue: min, maxVisibleValue: max } = sublayer
    if (!visible || (min === undefined && max === undefined) || !extent) {
      return undefined
    }
    const fitDomain = getStepsInRange(samples[sublayerIndex] || [], params.aggregationOperation, {
      minVisibleValue: min,
      maxVisibleValue: max,
    })
    return { domain: fitDomain.length ? fitDomain : getRangeSteps(min, max, extent), extent }
  })
  return {
    domain,
    extent: mergeExtents(extents),
    extents,
    fits: fits?.some(Boolean) ? fits : undefined,
  }
}

export const getResolutionByVisualizationMode = (
  visualizationMode?: FourwingsVisualizationMode
) => {
  if (visualizationMode === HEATMAP_HIGH_RES_ID || visualizationMode === FOOTPRINT_HIGH_RES_ID) {
    return 'high'
  } else if (visualizationMode === HEATMAP_LOW_RES_ID) {
    return 'low'
  }
  return 'default'
}

export const getVisualizationModeByResolution = (resolution?: FourwingsHeatmapResolution) => {
  if (resolution === 'high') {
    return HEATMAP_HIGH_RES_ID
  } else if (resolution === 'low') {
    return HEATMAP_LOW_RES_ID
  }
  return HEATMAP_ID
}

export const getZoomOffsetByResolution = (resolution: FourwingsHeatmapResolution, zoom: number) => {
  if (resolution === 'high') {
    return 1
  } else if (resolution === 'low') {
    return zoom > 0.5 ? -1 : 0
  }
  return 0
}

export const getTileDataCache = ({
  zoom,
  startTime,
  endTime,
  bufferedStartTime,
  bufferedEndTime,
  availableIntervals,
  compareStart,
  compareEnd,
  chunksBuffer,
  temporalAggregation,
  intervalCacheMode,
  extentStart,
}: {
  zoom: number
  startTime: number
  endTime: number
  bufferedStartTime?: number
  bufferedEndTime?: number
  availableIntervals?: FourwingsInterval[]
  compareStart?: number
  compareEnd?: number
  chunksBuffer?: number
  temporalAggregation?: boolean
  intervalCacheMode?: FourwingsIntervalCacheMode
  extentStart?: number
}): FourwingsHeatmapTilesCache => {
  const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
  const chunk = getFourwingsChunk({
    start: startTime,
    end: endTime,
    availableIntervals,
    chunksBuffer,
    intervalCacheMode,
    bufferedStartTime,
    bufferedEndTime,
  })
  const { start, end, bufferedStart, bufferedEnd } = chunk
  const cacheStart = intervalCacheMode === 'NONE' ? bufferedStart : start
  const cacheEnd = intervalCacheMode === 'NONE' ? bufferedEnd : end
  return {
    zoom,
    start: temporalAggregation ? startTime : cacheStart,
    end: temporalAggregation ? endTime : cacheEnd,
    bufferedStart,
    interval,
    compareStart,
    compareEnd,
    temporalAggregation,
    dataDateRange: getDataDateRange({ chunk, extentStart, intervalCacheMode }),
  }
}

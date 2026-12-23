import type { DateTimeUnit, DurationUnit } from 'luxon'
import { DateTime } from 'luxon'
import { max, mean, min } from 'simple-statistics'

import { formatDateForInterval, getUTCDateTime } from '@globalfishingwatch/data-transforms'
import { GRID_AREA_BY_ZOOM_LEVEL } from '@globalfishingwatch/deck-layer-composer'
import type {
  FourwingsAggregationOperation,
  FourwingsDeckSublayer,
  FourwingsLayerProps,
} from '@globalfishingwatch/deck-layers'
import {
  aggregateCell,
  FourwingsLayer,
  getFourwingsChunk,
  getIntervalFrames,
  isSublayerValueVisible,
  POSITIONS_ID,
  sliceCellValues,
} from '@globalfishingwatch/deck-layers'
import type {
  FourwingsFeature,
  FourwingsInterval,
  FourwingsPositionFeature,
} from '@globalfishingwatch/deck-loaders'

import { PRIMARY_BLUE_COLOR } from 'data/map/config'
import type { TimeRange } from 'features/_map/timebar/timebar.slice'
import {
  getGraphDataFromFourwingsHeatmap,
  getGraphDataFromFourwingsPositions,
} from 'features/_map/timebar/timebar.utils'
import type { FilteredPolygons } from 'features/_reports/reports-geo.utils'
import type {
  EvolutionGraphData,
  ReportGraphProps,
} from 'features/_reports/reports-timeseries.hooks'
import type { ReportFourwingsDeckLayer } from 'features/_reports/reports-timeseries.utils'
import { frameTimeseriesToDateTimeseries } from 'features/_reports/reports-timeseries-shared.utils'
import i18n from 'features/i18n/i18n'

export type FourwingsFeaturesToTimeseriesParams = {
  start: number
  end: number
  compareStart?: number
  compareEnd?: number
  interval: FourwingsInterval
  staticHeatmap?: boolean
  aggregationOperation?: FourwingsAggregationOperation
  sublayers: FourwingsDeckSublayer[]
}
export const fourwingsFeaturesToTimeseries = (
  filteredFeatures: FilteredPolygons[],
  {
    start,
    end,
    staticHeatmap,
    interval,
    aggregationOperation,
    sublayers,
    compareStart,
    compareEnd,
  }: FourwingsFeaturesToTimeseriesParams
): ReportGraphProps[] => {
  return filteredFeatures.map(({ contained, overlapping }) => {
    const featureToTimeseries: ReportGraphProps = {
      interval,
      sublayers: (sublayers || [])?.map((sublayer) => ({
        id: sublayer?.id,
        legend: {
          color: sublayer?.color || PRIMARY_BLUE_COLOR,
          unit: sublayer?.unit,
        },
      })),
      timeseries: [],
    }
    if (staticHeatmap === true) {
      return featureToTimeseries
    }

    const heatmapParams = {
      sublayers,
      interval,
      start,
      end,
      compareStart,
      compareEnd,
      aggregationOperation,
    }

    const valuesContainedRaw = getGraphDataFromFourwingsHeatmap(
      contained as FourwingsFeature[],
      heatmapParams
    )

    const valuesContained = frameTimeseriesToDateTimeseries(valuesContainedRaw as any)

    let valuesContainedAndOverlapping: typeof valuesContained = []
    if (overlapping.length > 0) {
      if (aggregationOperation === 'avg') {
        // avg is not additive (it divides by the cell count per frame), so the
        // contained+overlapping union must be accumulated in a single pass.
        const raw = getGraphDataFromFourwingsHeatmap(
          [...(contained || []), ...(overlapping || [])] as FourwingsFeature[],
          heatmapParams
        ) as any
        valuesContainedAndOverlapping = frameTimeseriesToDateTimeseries(raw)
      } else {
        // sum is additive: accumulate only the (smaller) overlapping set and add it
        // to the already-computed contained values, skipping a second pass over contained.
        const overlappingRaw = getGraphDataFromFourwingsHeatmap(
          overlapping as FourwingsFeature[],
          heatmapParams
        ) as any
        const overlappingValuesByDate = new Map(
          frameTimeseriesToDateTimeseries(overlappingRaw).map((o) => [o.date, o.values])
        )
        valuesContainedAndOverlapping = valuesContained.map(({ date, values }) => {
          const overlappingValues = overlappingValuesByDate.get(date)
          return {
            date,
            values: overlappingValues
              ? values.map((v, i) => v + (overlappingValues[i] || 0))
              : values,
          }
        })
      }
    }

    featureToTimeseries.timeseries = valuesContained.map(({ values, date }) => {
      const maxValues = valuesContainedAndOverlapping.find(
        (overlap) => overlap.date === date
      )?.values
      // const minValues = values
      return {
        date,
        // TODO take into account multiplier when calling getRealValue
        min: values,
        max: maxValues
          ? maxValues
          : valuesContainedAndOverlapping.length > 0
            ? new Array(values.length).fill(0)
            : values,
      } as EvolutionGraphData
    })
    return featureToTimeseries
  })
}

export type GetFourwingsTimeseriesParams = {
  features: FilteredPolygons[]
  instance: ReportFourwingsDeckLayer
}

const getFourwingsPositionsTimeseries = ({
  features,
  instance,
}: {
  features: FilteredPolygons[]
  instance: FourwingsLayer
}): ReportGraphProps => {
  const { startTime, endTime, availableIntervals } = instance.props
  const { interval, bufferedStart, bufferedEnd } = getFourwingsChunk({
    start: startTime,
    end: endTime,
    availableIntervals,
  })
  const sublayers = instance.getFourwingsLayers()
  const values = getGraphDataFromFourwingsPositions(
    (features[0]?.contained || []) as FourwingsPositionFeature[],
    { start: bufferedStart, end: bufferedEnd, interval, sublayersLength: sublayers.length }
  )
  return {
    interval,
    sublayers: sublayers.map((sublayer) => ({
      id: sublayer?.id,
      legend: { color: sublayer?.color || PRIMARY_BLUE_COLOR, unit: sublayer?.unit },
    })),
    timeseries: frameTimeseriesToDateTimeseries(values as any).map(({ values, date }) => ({
      date,
      min: values,
      max: values,
    })) as EvolutionGraphData[],
  }
}

export const getFourwingsTimeseries = ({ features, instance }: GetFourwingsTimeseriesParams) => {
  if (instance instanceof FourwingsLayer && instance.getMode() === POSITIONS_ID) {
    return getFourwingsPositionsTimeseries({ features, instance })
  }
  if ((instance as FourwingsLayer).props.static || !features || !instance.getChunk) {
    // need to add empty timeseries because they are then used by their index
    return {
      timeseries: [],
      interval: 'MONTH',
      sublayers: [],
    } as ReportGraphProps
  }
  const chunk = instance.getChunk?.()
  if (!chunk) return
  const sublayers = (instance as FourwingsLayer).getFourwingsLayers()
  const props = instance.props as FourwingsLayerProps
  const params: FourwingsFeaturesToTimeseriesParams = {
    staticHeatmap: props.static,
    interval: chunk.interval,
    start: props.comparisonMode === 'timeCompare' ? props.startTime : chunk.bufferedStart,
    end: props.comparisonMode === 'timeCompare' ? props.endTime : chunk.bufferedEnd,
    compareStart: props.compareStart,
    compareEnd: props.compareEnd,
    aggregationOperation: instance.getAggregationOperation(),
    sublayers,
  }
  return fourwingsFeaturesToTimeseries(features, params)[0]
}

// Cells in each side of a tile, as in GRID_AREA_BY_ZOOM_LEVEL
const CELLS_BY_TILE_SIDE = 112

/**
 * Nominal area in m² of a cell, the same the map legend shows. It comes from the cell and not from
 * the zoom of the map, as the tiles stop at the max zoom of the dataset.
 */
const getCellArea = ({ coordinates }: FourwingsFeature) => {
  const cellWidth = Math.abs(coordinates[2]! - coordinates[0]!)
  const zoom = Math.round(Math.log2(360 / CELLS_BY_TILE_SIDE / cellWidth))
  const maxZoom = GRID_AREA_BY_ZOOM_LEVEL.length - 1
  return GRID_AREA_BY_ZOOM_LEVEL[Math.min(Math.max(zoom, 0), maxZoom)]!
}

export const getFourwingsTimeseriesStats = ({
  features,
  instance,
  start,
  end,
}: GetFourwingsTimeseriesParams & TimeRange) => {
  const sublayer = (instance.props as FourwingsLayerProps).sublayers?.[0]
  const hasVisibleValuesFilter =
    sublayer?.minVisibleValue !== undefined || sublayer?.maxVisibleValue !== undefined
  if (features?.[0]?.contained?.length > 0) {
    if ((instance as FourwingsLayer).props.static) {
      // The API already aggregated time away, so a static cell holds a single value
      // and it is the one the filter runs on
      const allValues = (features[0].contained as FourwingsFeature[])
        // Array.from: flatMap only flattens plain arrays, and the values are Float32Arrays
        .flatMap((f) => Array.from(f.properties?.values?.[0] ?? []))
        .filter(
          (value) =>
            !Number.isNaN(value) &&
            (!hasVisibleValuesFilter || isSublayerValueVisible(value, sublayer))
        )
      if (allValues.length > 0) {
        return {
          type: 'fourwings' as const,
          min: min(allValues),
          max: max(allValues),
          mean: mean(allValues),
          cellArea: getCellArea(features[0].contained[0] as FourwingsFeature),
        }
      }
      return
    }
    const chunk = instance.getChunk?.()
    if (!chunk) return
    const frames = getIntervalFrames({
      startTime: DateTime.fromISO(start).toUTC().toMillis(),
      endTime: DateTime.fromISO(end).toUTC().toMillis(),
      availableIntervals: [chunk.interval],
    })
    if (!frames) return
    const { startFrame, endFrame } = frames
    const allValues = (features[0].contained as FourwingsFeature[]).flatMap((f) => {
      // NaN frames hold no data. Array.from: flatMap only flattens plain arrays
      const values = Array.from(
        sliceCellValues({
          values: f.properties.values?.[0] || [0],
          startFrame,
          endFrame,
          startOffset: f.properties.startOffsets?.[0] || 0,
        })
      ).filter((value) => !Number.isNaN(value))
      if (!values.length) {
        return []
      }
      if (!hasVisibleValuesFilter) {
        return values
      }
      const [aggregatedValue] = aggregateCell({
        cell: f.properties,
        startFrame,
        endFrame,
        aggregationOperation: instance.getAggregationOperation(),
      })
      return isSublayerValueVisible(aggregatedValue, sublayer) ? values : []
    })
    if (allValues.length > 0) {
      return {
        type: 'fourwings' as const,
        min: min(allValues),
        max: max(allValues),
        mean: mean(allValues),
        cellArea: getCellArea(features[0].contained[0] as FourwingsFeature),
      }
    }
  }
  return
}

export const formatDateTicks = (tick: string, timeChunkInterval: FourwingsInterval) => {
  const date = getUTCDateTime(tick).setLocale(i18n.language)
  return formatDateForInterval(date, timeChunkInterval)
}

export const formatEvolutionData = (
  data: ReportGraphProps,
  { start, end, timeseriesInterval, removeEmptyValues } = {} as {
    start: string
    end: string
    timeseriesInterval: FourwingsInterval
    removeEmptyValues?: boolean
  },
  comparedData?: ReportGraphProps
) => {
  if (!data?.timeseries) {
    return []
  }
  if (start && end && timeseriesInterval) {
    const isMonthlyComparison =
      comparedData && comparedData.interval === 'MONTH' && data.interval !== comparedData.interval
    const emptyData = new Array(data.sublayers.length).fill(0)
    const unitLower = timeseriesInterval.toLowerCase() as DateTimeUnit & DurationUnit
    const startDT = getUTCDateTime(start).startOf(unitLower)
    const endDT = getUTCDateTime(end).startOf(unitLower)
    const startMillis = startDT.toMillis()

    const intervalDiff = Math.floor(endDT.diff(startDT, unitLower).as(unitLower))

    let lastKnownComparedValue: EvolutionGraphData | undefined = isMonthlyComparison
      ? comparedData?.timeseries[0]
      : undefined

    if (!Number.isFinite(intervalDiff) || intervalDiff < 0) return []

    const dataByDate = new Map(data.timeseries.map((item) => [item.date, item]))
    const comparedByDate = comparedData
      ? new Map(comparedData.timeseries.map((item) => [item.date, item]))
      : undefined

    return Array(intervalDiff)
      .fill(0)
      .map((_, i) => {
        const date = getUTCDateTime(startMillis).plus({ [timeseriesInterval]: i })
        const dateISO = date.toISO()
        let dataValue = dateISO ? dataByDate.get(dateISO) : undefined
        if (!dataValue && data.interval === 'MONTH' && timeseriesInterval === 'DAY') {
          const monthISO = date.startOf('month').toISO()
          dataValue = monthISO ? dataByDate.get(monthISO) : undefined
        }
        if (!dataValue && removeEmptyValues) {
          return {
            date: date.toMillis(),
            range: [null],
            avg: [null],
          }
        }

        const processTimeseries = (value: typeof dataValue) =>
          value
            ? {
                range: value.min.map((m, i) => [m, value.max[i]]),
                avg: value.min.map((m, i) => (m + value.max[i]) / 2),
              }
            : { range: emptyData, avg: emptyData }

        const dataProcessed = processTimeseries(dataValue)
        let range
        let avg

        if (comparedData) {
          let comparedDataValue = dateISO ? comparedByDate?.get(dateISO) : undefined
          if (isMonthlyComparison) {
            if (comparedDataValue) {
              lastKnownComparedValue = comparedDataValue
            } else {
              comparedDataValue = lastKnownComparedValue
            }
          }

          const comparedProcessed = processTimeseries(comparedDataValue)
          range = [...dataProcessed.range, ...comparedProcessed.range].flat()
          avg = [...dataProcessed.avg, ...comparedProcessed.avg].flat()
        } else {
          range = dataProcessed.range
          avg = dataProcessed.avg
        }

        return {
          date: date.toMillis(),
          range,
          avg,
        }
      })
      .filter((d) => {
        if (removeEmptyValues) {
          return true
        }
        return !isNaN(d.avg?.[0] || 0)
      })
  }

  return data?.timeseries
    ?.map(({ date, min, max }) => {
      const range = min.map((m, i) => [m, max[i]])
      const avg = min.map((m, i) => (m + max[i]) / 2)
      return {
        date: new Date(date).getTime(),
        range,
        avg,
      }
    })
    .filter((d) => {
      return !isNaN(d.avg[0])
    })
}

// cleanDatasetComparisonDataviewInstances moved to features/_reports/report-dataview-cleaners.ts —
// workspace.utils.ts is its only consumer, and importing it from here dragged simple-statistics and
// deck-layers into the reducer map.

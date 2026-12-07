import { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import { useSelector } from 'react-redux'
import { uniq } from 'es-toolkit'
import type { Feature, MultiPolygon, Point, Polygon } from 'geojson'
import { atom, useAtom, useAtomValue } from 'jotai'
import type { DateTimeUnit } from 'luxon'
import { memoizeOne } from 'memoize-one'

import { getUTCDateTime, unwrapFeatureLongitudes } from '@globalfishingwatch/data-transforms'
import { getMergedDataviewId } from '@globalfishingwatch/dataviews-client'
import type { DeckLayerAtom, ReportDeckLayer } from '@globalfishingwatch/deck-layer-composer'
import {
  getLayersStateHashAtom,
  groupContextDataviews,
  useReportLayers,
} from '@globalfishingwatch/deck-layer-composer'
import type { ContextPickingObject, UserLayerPickingObject } from '@globalfishingwatch/deck-layers'
import {
  ContextLayer,
  FourwingsLayer,
  POSITIONS_ID,
  UserContextTileLayer,
  UserPointsTileLayer,
} from '@globalfishingwatch/deck-layers'
import {
  type FourwingsFeature,
  type FourwingsInterval,
  getFourwingsInterval,
} from '@globalfishingwatch/deck-loaders'
import { useDebounce } from '@globalfishingwatch/react-hooks'

import { selectReportComparisonDataviews } from 'features/_map/dataviews/selectors/dataviews.categories.selectors'
import { selectActiveReportDataviews } from 'features/_map/dataviews/selectors/dataviews.selectors'
import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'
import { selectTimeRange } from 'features/_map/workspace/selectors/app.timebar.selectors'
import {
  ENTIRE_WORLD_REPORT_AREA_ID,
  REPORT_BUFFER_FEATURE_ID,
} from 'features/_reports/report-area/area-reports.config'
import {
  useRefitAreaOnResize,
  useReportAreaInViewport,
} from 'features/_reports/report-area/area-reports.hooks'
import {
  selectReportArea,
  selectReportBufferHash,
  selectShowTimeComparison,
  selectTimeComparisonHash,
  selectTimeComparisonValues,
} from 'features/_reports/report-area/area-reports.selectors'
import { selectReportActivityGraph } from 'features/_reports/reports.config.selectors'
import { selectReportDatasetId } from 'features/_reports/reports.current.selectors'
import { selectReportCategory, selectReportSubCategory } from 'features/_reports/reports.selectors'
import type { ReportActivityGraph } from 'features/_reports/reports.types'
import { ReportCategory } from 'features/_reports/reports.types'
import type {
  FilterByPolygomParams,
  FilterByPolygonMode,
  FilteredPolygons,
} from 'features/_reports/reports-geo.utils'
import {
  filterPolygonsByAreaInWorker,
  terminateFilterPolygonsWorker,
  useFilterCellsByPolygonWorker,
} from 'features/_reports/reports-geo.utils.workers.hooks'
import {
  filterTimeseriesByTimerange,
  getTimeseries,
  getTimeseriesStats,
} from 'features/_reports/reports-timeseries.utils'

export interface EvolutionGraphData {
  date: string
  compareDate?: string
  min: number[]
  max: number[]
}

interface ReportSublayerGraph {
  id: string
  legend: {
    color?: string
    unit?: string
  }
}

export type ReportGraphMode = 'evolution' | 'time' | 'loading'

export function getReportGraphMode(reportActivityGraph: ReportActivityGraph): ReportGraphMode {
  return reportActivityGraph === 'beforeAfter' || reportActivityGraph === 'periodComparison'
    ? 'time'
    : 'evolution'
}

export interface ReportGraphProps {
  id?: string
  timeseries: (EvolutionGraphData & { mode?: ReportGraphMode })[]
  sublayers: ReportSublayerGraph[]
  interval: FourwingsInterval
  mode?: ReportGraphMode
}

export type FourwingsReportGraphStats = {
  type: 'fourwings'
  mean: number
  /** Only for a SUM layer: an averaged cell's extremes belong to the tile zoom, not the area */
  min?: number
  max?: number
}

export type PointsReportGraphStats = {
  type: 'points'
  total: number
  values: number[]
  count: number
}

export type PolygonsReportTopArea = {
  id: string
  feature: ContextPickingObject | UserLayerPickingObject
  label: string
  km2: number
  ratio: number
}

export type PolygonsReportGraphStats = {
  type: 'polygons'
  contained: number
  overlapping: number
  containedValues: number[]
  overlappingValues: number[]
  areaCoverageRatio?: number
  areaCoverageKm2?: number
  topAreas?: PolygonsReportTopArea[]
}

export type ReportGraphStats = Record<
  string,
  FourwingsReportGraphStats | PointsReportGraphStats | PolygonsReportGraphStats
>

interface ReportState {
  isLoading: boolean
  timeseries: ReportGraphProps[] | undefined
  featuresFiltered: FilteredPolygons[][] | undefined
  stats: ReportGraphStats | undefined
}

const initialReportState: ReportState = {
  isLoading: false,
  timeseries: undefined,
  featuresFiltered: undefined,
  stats: undefined,
}

const reportStateAtom = atom(initialReportState)

export { reportStateAtom }

export function useTimeseriesStats() {
  return useAtomValue(reportStateAtom)?.stats
}

export const useReportInstances = () => {
  const currentCategory = useSelector(selectReportCategory)
  const currentCategoryDataviews = useSelector(selectActiveReportDataviews)
  const reportComparisonDataviews = useSelector(selectReportComparisonDataviews)
  const reportDatasetId = useSelector(selectReportDatasetId)
  let ids = ['']

  if (currentCategoryDataviews?.length > 0) {
    if (
      currentCategory === ReportCategory.Activity ||
      currentCategory === ReportCategory.Detections
    ) {
      ids = [getMergedDataviewId(currentCategoryDataviews)]
    } else if (currentCategory === ReportCategory.Others) {
      const reportDatasetIds = reportDatasetId?.split(',') ?? []
      const othersDataviews = currentCategoryDataviews.filter((d) =>
        d.datasets?.every((ds) => !reportDatasetIds.includes(ds.id))
      )
      ids = Object.values(groupContextDataviews(othersDataviews)).map((dataviews) =>
        getMergedDataviewId(dataviews)
      )
    } else {
      ids = currentCategoryDataviews.map((dataview) => dataview.id)
    }
    if (reportComparisonDataviews?.length > 0) {
      ids.push(...reportComparisonDataviews.map((dataview) => dataview.id))
    }
  }
  return useReportLayers(ids)
}

export const useReportFeaturesLoading = () => {
  return useAtomValue(reportStateAtom)?.isLoading
}

// Memoized function to extract instances to prevent unnecessary re-renders
// layersStateHash is used as a cache key to ensure memoizeOne detects changes
const getInstancesFromLayers = memoizeOne(
  (
    reportLayers: DeckLayerAtom<ReportDeckLayer>[],
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    layersStateHash: string
  ) => reportLayers.map((l) => l.instance)
)

export async function getFeaturesFilteredByArea({
  instances,
  areaId,
  areaGeometry,
  areaProperties,
  filterCellsByPolygon,
  isCancelled,
}: {
  instances: ReportDeckLayer[]
  areaId: string | number
  areaGeometry: Polygon | MultiPolygon
  areaProperties?: Record<string, any> | null
  filterCellsByPolygon: (params: FilterByPolygomParams) => Promise<FilteredPolygons[]>
  /** Checked before each layer: terminating the polygons worker only stops the job in flight,
   * so a cancelled run would otherwise keep queuing jobs ahead of the run that replaced it */
  isCancelled?: () => boolean
}): Promise<FilteredPolygons[][] | null> {
  const featuresFiltered: FilteredPolygons[][] = []
  for (const instance of instances) {
    if (isCancelled?.()) {
      return null
    }
    const isPolygonLayer =
      instance instanceof UserContextTileLayer || instance instanceof ContextLayer
    const viewportLoaded =
      instance instanceof FourwingsLayer
        ? instance?.getLayer()?.viewportLoaded
        : isPolygonLayer
          ? instance.isLoaded
          : instance?.viewportLoaded
    if (instance.isLoaded === false || !viewportLoaded) {
      // Layer is in transitional state - abort and let the caller re-run
      // when the layer state updates
      return null
    }

    if (instance instanceof UserContextTileLayer || instance instanceof ContextLayer) {
      // Merging the tile parts is a polygon union per feature, so it happens in the worker
      const featureGroups = instance.getRenderedFeatureGroups()
      const error = instance instanceof UserContextTileLayer ? instance.getError() : undefined
      if (error || !featureGroups.length) {
        featuresFiltered.push([{ contained: [], overlapping: [], error, instanceId: instance.id }])
        continue
      }
      featuresFiltered.push(
        await filterPolygonsByAreaInWorker({
          instanceId: instance.id,
          featureGroups,
          areaGeometry,
          areaProperties,
          skipFilter: areaId === ENTIRE_WORLD_REPORT_AREA_ID,
        })
      )
      continue
    }

    const isUserPointsTileLayer = instance instanceof UserPointsTileLayer
    const hasTimeFilter = instance.props.startTime || instance.props.endTime

    const features = isUserPointsTileLayer
      ? ((
          instance.getData({
            includeNonTemporalFeatures: true,
            skipTemporalFilter: !hasTimeFilter,
          }) as Feature<Point>[]
        ).map(unwrapFeatureLongitudes) as unknown as FourwingsFeature[])
      : (instance?.getData?.() as FourwingsFeature[])

    const error = instance?.getError?.()
    if (error || !features?.length) {
      featuresFiltered.push([{ contained: [], overlapping: [], error, instanceId: instance.id }])
    } else {
      let mode: FilterByPolygonMode = 'cell'
      if (instance instanceof FourwingsLayer) {
        mode =
          instance.getMode() === POSITIONS_ID
            ? 'point'
            : instance.props.category === 'environment' || instance.props.category === 'user'
              ? 'cellCenter'
              : 'cell'
      } else if (instance.props.category === 'user' || instance.props.category === 'context') {
        mode = 'point'
      }

      const filteredInstanceFeatures =
        areaId === ENTIRE_WORLD_REPORT_AREA_ID
          ? ([
              { contained: features, overlapping: [], instanceId: instance.id },
            ] as FilteredPolygons[])
          : await filterCellsByPolygon({
              layersCells: [features],
              polygon: areaGeometry,
              mode,
              instanceId: instance.id,
            })
      featuresFiltered.push(filteredInstanceFeatures)
    }
  }
  return featuresFiltered
}

const useReportTimeseries = (reportLayers: DeckLayerAtom<ReportDeckLayer>[]) => {
  const [reportState, setReportState] = useAtom(reportStateAtom)
  const filterCellsByPolygon = useFilterCellsByPolygonWorker()
  const area = useSelector(selectReportArea)
  const { start, end } = useSelector(selectTimeRange)
  const availableIntervals = uniq(
    reportLayers.flatMap(({ instance }) =>
      'availableIntervals' in instance.props ? (instance.props.availableIntervals ?? []) : []
    )
  )
  const interval = getFourwingsInterval(start, end, availableIntervals)
  const isAreaInViewport = useReportAreaInViewport()
  const reportCategory = useSelector(selectReportCategory)
  const reportSubCategory = useSelector(selectReportSubCategory)
  const timeComparisonHash = useSelector(selectTimeComparisonHash)
  const timeComparisonValues = useSelector(selectTimeComparisonValues)
  const reportGraph = useSelector(selectReportActivityGraph)
  const reportBufferHash = useSelector(selectReportBufferHash)
  const reportGraphMode = getReportGraphMode(reportGraph)

  const layerIds = useMemo(() => reportLayers.map((l) => l.id), [reportLayers])
  const layerIdsHash = layerIds.join(',')

  const layersStateHashAtom = useMemo(
    () => getLayersStateHashAtom(layerIds),
    // eslint-disable-next-line @eslint-react/exhaustive-deps
    [layerIdsHash]
  )

  const lastProcessedHash = useRef('')
  const [loadedCheckTick, rerender] = useReducer((n: number) => n + 1, 0)
  // processingHash of the run in flight
  const runningHash = useRef('')
  const layersStateHash = useAtomValue(layersStateHashAtom)

  const instances = useMemo(
    () => getInstancesFromLayers(reportLayers, layersStateHash),
    [reportLayers, layersStateHash]
  )
  const debouncedTime = Math.max(
    ...reportLayers.map(({ instance }) =>
      'debounceTime' in instance ? (instance.debounceTime as number) || 0 : 0
    ),
    1
  )
  const debouncedAreaId = useDebounce(area?.id, debouncedTime)

  const isLoaded =
    reportLayers.length > 0 &&
    reportLayers.every(({ instance, loaded }) => instance.isLoaded && loaded)
  const reportLayersLength = reportLayers.length

  // Create processing hash to detect when we need to reprocess
  const processingHash = useMemo(() => {
    // Only return empty if we truly have no area or no layers at all
    // isLoaded can be temporarily false during layer transitions
    if (!debouncedAreaId || reportLayersLength === 0) return ''
    // Include isLoaded in the hash so processing runs when layers finish loading
    return `${debouncedAreaId}|${reportCategory}|${reportSubCategory}|${reportGraphMode}|${timeComparisonHash}|${layersStateHash}|${reportBufferHash}`
  }, [
    debouncedAreaId,
    reportLayersLength,
    reportCategory,
    reportSubCategory,
    reportGraphMode,
    timeComparisonHash,
    layersStateHash,
    reportBufferHash,
  ])

  // Reset state when critical parameters change
  useLayoutEffect(() => {
    if (!isAreaInViewport || processingHash === lastProcessedHash.current) {
      return
    }
    const shouldShowLoading =
      reportCategory && reportCategory !== 'events' && reportCategory !== 'others'

    setReportState((prev) => ({
      ...prev,
      ...initialReportState,
      isLoading:
        reportLayersLength > 0 &&
        (shouldShowLoading || processingHash !== lastProcessedHash.current),
    }))
    lastProcessedHash.current = ''
  }, [
    area,
    interval,
    reportCategory,
    reportSubCategory,
    reportGraphMode,
    reportLayersLength,
    setReportState,
    processingHash,
    isAreaInViewport,
  ])

  useEffect(() => {
    // A run goes stale only when processingHash changes (category switch, layers reloading):
    // its results belong to other layers and would be paired with the current ones by index.
    // `instances` alone gets a new identity on any unrelated map layer update, which must not
    // restart a run that takes tens of seconds on large areas.
    if (runningHash.current && runningHash.current !== processingHash) {
      runningHash.current = ''
      terminateFilterPolygonsWorker()
    }

    if (
      !processingHash ||
      processingHash === lastProcessedHash.current ||
      processingHash === runningHash.current ||
      !isAreaInViewport ||
      !area?.geometry ||
      !debouncedAreaId
    ) {
      return
    }

    if (!isLoaded) {
      if (reportLayers.every(({ loaded }) => loaded)) {
        const frame = requestAnimationFrame(rerender)
        return () => cancelAnimationFrame(frame)
      }
      return
    }

    if (!area?.geometry) {
      return
    }
    if (
      timeComparisonValues &&
      !instances.every(
        (instance) =>
          !(instance instanceof FourwingsLayer) ||
          (instance.props.startTime === getUTCDateTime(timeComparisonValues.start).toMillis() &&
            instance.props.endTime === getUTCDateTime(timeComparisonValues.end).toMillis() &&
            instance.props.compareStart ===
              getUTCDateTime(timeComparisonValues.compareStart).toMillis() &&
            instance.props.compareEnd ===
              getUTCDateTime(timeComparisonValues.compareEnd).toMillis())
      )
    ) {
      return
    }
    const runHash = processingHash
    runningHash.current = runHash
    const isStale = () => runningHash.current !== runHash
    const processFeatures = async () => {
      // Return prev when already loading: a new object re-renders every subscriber, which can hand
      // this effect a new `instances` and re-run it until React aborts with "Maximum update depth".
      setReportState((prev) => (prev.isLoading ? prev : { ...prev, isLoading: true }))
      try {
        // Collecting the rendered features below is synchronous and can take a while on large
        // areas, so yield first to let the browser paint the switched tab with its loading state
        await new Promise((resolve) => setTimeout(resolve))
        if (isStale()) {
          return
        }
        const featuresFiltered = await getFeaturesFilteredByArea({
          instances,
          areaId: area.id,
          areaGeometry: area.geometry!,
          areaProperties: area.id === REPORT_BUFFER_FEATURE_ID ? undefined : area.properties,
          filterCellsByPolygon,
          isCancelled: isStale,
        })
        if (isStale() || featuresFiltered === null) {
          // Stale, or layers still transitioning - effect will re-run once they settle
          return
        }

        const timeseries = getTimeseries({
          featuresFiltered,
          instances,
        })

        setReportState((prev) => ({
          ...prev,
          isLoading: false,
          featuresFiltered,
          timeseries,
        }))
        lastProcessedHash.current = processingHash
      } catch (error) {
        if (isStale()) {
          // the worker was terminated for a newer run
          return
        }
        console.error('Error processing features:', error)
        setReportState((prev) => ({
          ...prev,
          ...initialReportState,
        }))
        lastProcessedHash.current = ''
      } finally {
        // Release the slot unless a newer run already took it, so the next run can start
        if (!isStale()) {
          runningHash.current = ''
        }
      }
    }

    processFeatures()
  }, [
    processingHash,
    debouncedAreaId,
    filterCellsByPolygon,
    setReportState,
    isAreaInViewport,
    isLoaded,
    area?.geometry,
    area?.id,
    area?.properties,
    instances,
    timeComparisonValues,
    reportLayers,
    loadedCheckTick,
  ])

  useEffect(
    () => () => {
      // Leaving the computed categories: drop the run in flight and stop its worker job
      if (runningHash.current) {
        runningHash.current = ''
        terminateFilterPolygonsWorker()
      }
    },
    []
  )

  useEffect(() => {
    const { featuresFiltered } = reportState
    if (!featuresFiltered || !instances.length) {
      return
    }

    setReportState((prev) => {
      if (!prev.featuresFiltered || !instances.length) {
        return prev
      }
      const stats = getTimeseriesStats({
        instances,
        featuresFiltered: prev.featuresFiltered,
        start,
        end,
      })
      return { ...prev, stats }
    })
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [reportState.featuresFiltered, start, end, setReportState])

  return reportState
}

export const useComputeReportTimeSeries = () => {
  const reportLayers = useReportInstances()
  useReportTimeseries(reportLayers)
  useRefitAreaOnResize()
}

export const useReportTimeSeriesErrors = () => {
  const { featuresFiltered } = useAtomValue(reportStateAtom)
  return featuresFiltered?.map((f) => f.flatMap((ff) => ff.error || []).join(','))
}

const memoizedFilterTimeseriesByTimerange = memoizeOne(filterTimeseriesByTimerange)
export const useReportFilteredTimeSeries = () => {
  const { timeseries } = useAtomValue(reportStateAtom)
  const { start: timebarStart, end: timebarEnd } = useTimerangeConnect()
  const showTimeComparison = useSelector(selectShowTimeComparison)

  return useMemo(() => {
    if (!timeseries?.length) return []
    const availableIntervals = uniq((timeseries || []).map((t) => t?.interval))
    const interval = getFourwingsInterval(timebarStart, timebarEnd, availableIntervals)

    const startNormalisedByInterval =
      timebarStart && interval
        ? getUTCDateTime(timebarStart)
            .startOf(interval.toLowerCase() as DateTimeUnit)
            .toISO()
        : null
    const endNormalisedByInterval =
      timebarEnd && interval
        ? getUTCDateTime(timebarEnd)
            .startOf(interval.toLowerCase() as DateTimeUnit)
            .toISO()
        : null

    if (!showTimeComparison && startNormalisedByInterval && endNormalisedByInterval) {
      const memoizedFilteredTimeseries = memoizedFilterTimeseriesByTimerange(
        timeseries,
        startNormalisedByInterval,
        endNormalisedByInterval
      )
      return memoizedFilteredTimeseries
    }
    return timeseries
  }, [timeseries, timebarStart, timebarEnd, showTimeComparison])
}

export const useReportFilteredFeatures = () => {
  return useAtomValue(reportStateAtom)?.featuresFiltered
}

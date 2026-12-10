import type { JSX } from 'react'
import { Fragment, useCallback, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { useRouterState } from '@tanstack/react-router'
import { countBy } from 'es-toolkit'
import { useAtomValue } from 'jotai'
import { useGetStatsByDataviewQuery } from 'queries/map/stats-api'

import {
  type Dataset,
  type Dataview,
  DataviewType,
  DRAW_DATASET_SOURCE,
} from '@globalfishingwatch/api-types'
import {
  getDatasetConfiguration,
  getDatasetConfigurationProperty,
} from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { useLocalStorage } from '@globalfishingwatch/react-hooks'
import { Tooltip } from '@globalfishingwatch/ui-components'
import { RFMO_DATAVIEW_SLUG } from '@platform/config/map/dataviews'

import { FIT_BOUNDS_REPORT_PADDING } from 'data/map/config'
import { getDatasetLabel } from 'features/_map/datasets/datasets.utils'
import { selectVGReportActivityDataviews } from 'features/_map/dataviews/selectors/dataviews.categories.selectors'
import { selectDataviewInstancesResolvedVisible } from 'features/_map/dataviews/selectors/dataviews.instances.selectors'
import { mapSizeAtom } from 'features/_map/map/map.atoms'
import type { FitBoundsParams } from 'features/_map/map/map-bounds.hooks'
import { getMapCoordinatesFromBounds } from 'features/_map/map/map-bounds.hooks'
import { useDeckMap } from 'features/_map/map/map-context.hooks'
import { useSetMapCoordinates } from 'features/_map/map/map-view-state.hooks'
import { useMapViewState } from 'features/_map/map/map-viewport.hooks'
import { useMigramarAreaLabel } from 'features/_map/workspace/environmental/migramar/migramar.hooks'
import { selectScreenshotMode } from 'features/_map/workspace/selectors/app.selectors'
import { selectTimeRange } from 'features/_map/workspace/selectors/app.timebar.selectors'
import type { LastReportStorage } from 'features/_reports/report-area/area-reports.config'
import {
  ENTIRE_WORLD_REPORT_AREA_BOUNDS,
  ENTIRE_WORLD_REPORT_AREA_ID,
  LAST_REPORTS_STORAGE_KEY,
} from 'features/_reports/report-area/area-reports.config'
import {
  selectIsGlobalReport,
  selectReportArea,
  selectReportAreaDataviews,
  selectReportAreaStatus,
  selectReportBufferOperation,
  selectReportBufferUnit,
  selectReportBufferValue,
  selectReportDataviewsWithPermissions,
  selectTimeComparisonValues,
} from 'features/_reports/report-area/area-reports.selectors'
import { getReportAreaStringByLocale } from 'features/_reports/report-area/title/report-title.utils'
import {
  selectPortReportFootprintArea,
  selectPortReportFootprintDatasetId,
} from 'features/_reports/report-port/ports-report.selectors'
import {
  selectCurrentReport,
  selectReportAreaIds,
} from 'features/_reports/reports.current.selectors'
import {
  cancelRunningReport,
  getIsSameReportQuery,
  REPORT_CANCELLED_CODE,
} from 'features/_reports/shared/running-report'
import type { FetchReportVesselsThunkParams } from 'features/_reports/tabs/activity/reports-activity.slice'
import {
  fetchReportVesselsThunk,
  getReportQuery,
  selectReportVesselsData,
  selectReportVesselsError,
  selectReportVesselsStatus,
} from 'features/_reports/tabs/activity/reports-activity.slice'
import { useAppDispatch } from 'features/app/app.hooks'
import {
  fetchAreaDetailThunk,
  selectDatasetAreaDetail,
  selectDatasetAreaStatus,
} from 'features/data/areas/areas.slice'
import {
  selectIsPortReportLocation,
  selectIsVesselGroupReportLocation,
  selectReportId,
  selectReportPortId,
} from 'router/routes.selectors'
import { getCurrentAppUrl } from 'router/routes.utils'
import type { Bbox } from 'types'
import { AsyncReducerStatus } from 'utils/async-slice'
import { getIsBrowser } from 'utils/dom'
import { listAsSentence } from 'utils/shared'

import styles from './title/ReportTitle.module.css'

export type DateTimeSeries = {
  date: string
  values: number[]
}[]

const defaultParams = {} as FitBoundsParams
const LAT_LON_TOLERANCE = 1e-6
const ZOOM_TOLERANCE = 1e-3

const isClose = (a?: number, b?: number, tolerance = LAT_LON_TOLERANCE) => {
  if (a === undefined || b === undefined || a === null || b === null) return false
  return Math.abs(a - b) <= tolerance
}

const getReportAreaCenter = (bounds: Bbox, params: FitBoundsParams, screenshotMode: boolean) => {
  const { latitude, longitude, zoom } = getMapCoordinatesFromBounds(bounds, {
    padding: FIT_BOUNDS_REPORT_PADDING,
    mapWidth: getIsBrowser() ? (screenshotMode ? window.innerWidth : undefined) : 800,
    ...params,
  })
  return {
    latitude: parseFloat(latitude.toFixed(8)),
    longitude: parseFloat(longitude.toFixed(8)),
    zoom: parseFloat(zoom.toFixed(8)),
  }
}

export function useReportAreaCenter(bounds?: Bbox, params = defaultParams) {
  const screenshotMode = useSelector(selectScreenshotMode)
  const mapSize = useAtomValue(mapSizeAtom)
  return useMemo(() => {
    if (!bounds) return null
    return getReportAreaCenter(bounds, params, screenshotMode)
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [bounds, params, screenshotMode, mapSize])
}

export function useStatsBounds(dataview?: UrlDataviewInstance) {
  const urlTimeRange = useSelector(selectTimeRange)
  const {
    data: stats,
    isFetching,
    isSuccess,
  } = useGetStatsByDataviewQuery(
    {
      dataview: dataview!,
      timerange: urlTimeRange as any,
      fields: [],
    },
    {
      skip: !dataview || !urlTimeRange,
    }
  )

  const statsBbox = useMemo(
    () => stats && ([stats.minLon, stats.minLat, stats.maxLon, stats.maxLat] as Bbox),
    [stats]
  )
  const loaded = !isFetching && isSuccess
  return useMemo(
    () => ({
      loaded: loaded,
      bbox: loaded
        ? statsBbox?.some((v) => v === null || v === undefined)
          ? ENTIRE_WORLD_REPORT_AREA_BOUNDS
          : statsBbox!
        : null,
    }),
    [loaded, statsBbox]
  )
}

export function useVesselGroupActivityBounds() {
  const isVesselGroupReportLocation = useSelector(selectIsVesselGroupReportLocation)
  const dataview = useSelector(selectVGReportActivityDataviews)?.[0]
  return useStatsBounds(isVesselGroupReportLocation && dataview ? dataview : undefined)
}

export function useVesselGroupBounds(dataviewId?: string) {
  const dataviews = useSelector(selectDataviewInstancesResolvedVisible)
  const dataview = dataviews?.find((d) => d.id === dataviewId)
  return useStatsBounds(dataview)
}

export function usePortsReportAreaFootprint() {
  const dispatch = useAppDispatch()
  const portReportId = useSelector(selectReportPortId)
  const portReportFootprintArea = useSelector(selectPortReportFootprintArea)
  const portReportFootprintDatasetId = useSelector(selectPortReportFootprintDatasetId)

  useEffect(() => {
    if (!portReportFootprintArea && portReportFootprintDatasetId && portReportId) {
      dispatch(
        fetchAreaDetailThunk({ datasetId: portReportFootprintDatasetId, areaId: portReportId })
      )
    }
  }, [dispatch, portReportFootprintArea, portReportFootprintDatasetId, portReportId])

  return portReportFootprintArea
}

export function usePortsReportAreaFootprintBounds() {
  const portReportFootprintArea = usePortsReportAreaFootprint()
  return useMemo(
    () => ({
      loaded: portReportFootprintArea?.status === AsyncReducerStatus.Finished,
      bbox: portReportFootprintArea?.data?.bounds,
    }),
    [portReportFootprintArea?.data?.bounds, portReportFootprintArea?.status]
  )
}

export function useReportAreaBounds() {
  const isVesselGroupReportLocation = useSelector(selectIsVesselGroupReportLocation)
  const { loaded: vesselGroupLoaded, bbox: vesselGroupBbox } = useVesselGroupActivityBounds()
  const isPortReportLocation = useSelector(selectIsPortReportLocation)
  const { loaded: portLoaded, bbox: portBbox } = usePortsReportAreaFootprintBounds()
  const reportArea = useSelector(selectReportArea)
  const reportAreaStatus = useSelector(selectReportAreaStatus)
  const { areaId } = useSelector(selectReportAreaIds)
  const reportId = useSelector(selectReportId)
  const currentReport = useSelector(selectCurrentReport)
  return useMemo(() => {
    if (isVesselGroupReportLocation) {
      return {
        loaded: vesselGroupLoaded,
        bbox: vesselGroupBbox,
      }
    }
    if (isPortReportLocation) {
      return {
        loaded: portLoaded,
        bbox: portBbox,
      }
    }
    const isResolvingReportById = Boolean(reportId) && !currentReport
    const isResolvingArea =
      Boolean(areaId) &&
      areaId !== ENTIRE_WORLD_REPORT_AREA_ID &&
      reportArea?.id === ENTIRE_WORLD_REPORT_AREA_ID
    if (isResolvingReportById || isResolvingArea) {
      return {
        id: reportArea?.id,
        loaded: false,
        bbox: null,
      }
    }
    return {
      id: reportArea?.id,
      loaded:
        reportArea?.id === ENTIRE_WORLD_REPORT_AREA_ID
          ? true
          : reportAreaStatus === AsyncReducerStatus.Finished,
      bbox: reportArea?.bounds,
    }
  }, [
    areaId,
    currentReport,
    isPortReportLocation,
    isVesselGroupReportLocation,
    portBbox,
    portLoaded,
    reportArea,
    reportAreaStatus,
    reportId,
    vesselGroupBbox,
    vesselGroupLoaded,
  ])
}

const isAreaCenterInViewport = (
  viewState: ReturnType<typeof useMapViewState>,
  areaCenter: ReturnType<typeof useReportAreaCenter>,
  id?: string
) => {
  if (!viewState || !areaCenter) return false
  const lngClose = isClose(viewState.longitude, areaCenter.longitude)
  // This is needed because depending of the viewport size the zoom can't go to the same value as the area center
  const zoomClose =
    id === ENTIRE_WORLD_REPORT_AREA_ID
      ? Math.floor(viewState.zoom) <= Math.floor(areaCenter.zoom)
      : isClose(viewState.zoom, areaCenter.zoom, ZOOM_TOLERANCE)
  // At low zoom, Web Mercator clamps the center latitude toward the equator, so the map can't
  // reach areaCenter.latitude for large/high-latitude areas (e.g. RFMOs). Once lng+zoom match,
  // the fit has been applied, so accept a latitude clamped toward the equator in the same hemisphere.
  const latClose = isClose(viewState.latitude, areaCenter.latitude)
  const latClamped =
    Math.abs(viewState.latitude) <= Math.abs(areaCenter.latitude) + LAT_LON_TOLERANCE &&
    viewState.latitude * areaCenter.latitude >= 0
  return lngClose && zoomClose && (latClose || latClamped)
}

export function useReportAreaInViewport(params = defaultParams) {
  const viewState = useMapViewState()
  const { id, bbox, loaded } = useReportAreaBounds()
  const areaCenter = useReportAreaCenter(bbox as Bbox, params)
  if (!loaded) return false
  return isAreaCenterInViewport(viewState, areaCenter, id)
}

export function useFitAreaInViewport(params = defaultParams) {
  const setMapCoordinates = useSetMapCoordinates()
  const deckMap = useDeckMap()
  const viewState = useMapViewState()
  const screenshotMode = useSelector(selectScreenshotMode)
  const isNavigating = useRouterState({ select: (s) => s.status === 'pending' })
  const { id, bbox } = useReportAreaBounds()
  const pendingFitInAreaRef = useRef(false)
  const mapSize = useAtomValue(mapSizeAtom)
  const canFit = Boolean(deckMap) && Boolean(mapSize) && !isNavigating

  const fitArea = useCallback(() => {
    if (!bbox) return
    const areaCenter = getReportAreaCenter(bbox as Bbox, params, screenshotMode)
    if (!isAreaCenterInViewport(viewState, areaCenter, id)) {
      setMapCoordinates(areaCenter)
    }
  }, [bbox, params, screenshotMode, viewState, id, setMapCoordinates])

  useEffect(() => {
    if (canFit && pendingFitInAreaRef.current) {
      pendingFitInAreaRef.current = false
      fitArea()
    }
  }, [canFit, fitArea])

  return useCallback(() => {
    if (canFit) {
      fitArea()
    } else {
      pendingFitInAreaRef.current = true
    }
  }, [canFit, fitArea])
}

export function useRefitAreaOnResize() {
  const fitAreaInViewport = useFitAreaInViewport()
  const isAreaInViewport = useReportAreaInViewport()
  const mapSize = useAtomValue(mapSizeAtom)
  const wasInViewportRef = useRef(false)
  useEffect(() => {
    if (wasInViewportRef.current && !isAreaInViewport) {
      fitAreaInViewport()
    }
    // only on size changes; the ref below carries the state from before this one
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [mapSize])
  useEffect(() => {
    wasInViewportRef.current = isAreaInViewport
  })
}

// 0 - 20MB No simplifyTrack
// 20 - 200MG SIMPLIFY FINE_SIMPLIFY_TOLERANCE
// > 200 SIMPLIFY COARSE
const COARSE_SIMPLIFY_TOLERANCE = 0.1
const FINE_SIMPLIFY_TOLERANCE = 0.001

export function getSimplificationByDataview(dataview: UrlDataviewInstance | Dataview) {
  return dataview.id === 'seabird-risk-zones' || dataview?.slug === RFMO_DATAVIEW_SLUG
    ? COARSE_SIMPLIFY_TOLERANCE
    : FINE_SIMPLIFY_TOLERANCE
}

export function useFetchReportArea() {
  const dispatch = useAppDispatch()
  const isVesselGroupReportLocation = useSelector(selectIsVesselGroupReportLocation)
  const isGlobalReport = useSelector(selectIsGlobalReport)
  const { datasetId, areaId } = useSelector(selectReportAreaIds)
  const status = useSelector(selectDatasetAreaStatus({ datasetId, areaId }))
  const data = useSelector(selectDatasetAreaDetail({ datasetId, areaId }))
  const areaDataviews = useSelector(selectReportAreaDataviews)

  useEffect(() => {
    if (datasetId && areaId && areaDataviews?.length) {
      const simplify = areaDataviews
        .map((dataview) => getSimplificationByDataview(dataview))
        .join(',')
      dispatch(
        fetchAreaDetailThunk({
          datasetId,
          areaId,
          simplify,
        })
      )
    }
  }, [areaId, datasetId, dispatch, areaDataviews])

  return useMemo(
    () => ({
      status: isVesselGroupReportLocation || isGlobalReport ? AsyncReducerStatus.Finished : status,
      data,
    }),
    [isVesselGroupReportLocation, isGlobalReport, status, data]
  )
}

export function useFetchReportVessel() {
  const dispatch = useAppDispatch()
  const [, setLastReportUrl] = useLocalStorage<LastReportStorage[]>(LAST_REPORTS_STORAGE_KEY, [])
  const timerange = useSelector(selectTimeRange)
  const { datasetId, areaId } = useSelector(selectReportAreaIds)
  const reportDataviews = useSelector(selectReportDataviewsWithPermissions)
  const status = useSelector(selectReportVesselsStatus)
  const error = useSelector(selectReportVesselsError)
  const data = useSelector(selectReportVesselsData)
  const reportBufferUnit = useSelector(selectReportBufferUnit)
  const reportBufferValue = useSelector(selectReportBufferValue)
  const reportBufferOperation = useSelector(selectReportBufferOperation)
  const timeComparisonValues = useSelector(selectTimeComparisonValues)

  const params = useMemo<FetchReportVesselsThunkParams>(
    () => ({
      datasets: reportDataviews.map(({ datasets = [] }) =>
        datasets?.map((d: Dataset) => d.id).join(',')
      ),
      includes: reportDataviews.flatMap(
        ({ datasets = [] }) => datasets.flatMap(({ unit }) => unit || []) || []
      ),
      filters: (reportDataviews as any[]).map(({ filter }) => filter),
      vesselGroups: (reportDataviews as any[]).flatMap(({ vesselGroups }) => vesselGroups || []),
      region: {
        id: areaId || ENTIRE_WORLD_REPORT_AREA_ID,
        dataset: datasetId,
      },
      dateRange: timerange,
      spatialAggregation: true,
      reportBufferUnit,
      reportBufferValue,
      reportBufferOperation,
      timeComparison: timeComparisonValues,
      areaId,
    }),
    [
      areaId,
      datasetId,
      reportBufferOperation,
      reportBufferUnit,
      reportBufferValue,
      reportDataviews,
      timeComparisonValues,
      timerange,
    ]
  )
  const reportQuery = useMemo(() => getReportQuery(params), [params])

  const updateWorkspaceReportUrls = useCallback(
    (reportUrl: string) => {
      setLastReportUrl((lastReportUrls: LastReportStorage[]) => {
        const newReportUrl = { reportUrl, workspaceUrl: getCurrentAppUrl() }
        // Same report (same params) or same workspace: the newest entry replaces it, so the link
        // shown next to a concurrent-report error points at where the report was last started
        const others = (lastReportUrls || []).filter(
          (report) =>
            report.workspaceUrl !== newReportUrl.workspaceUrl &&
            !getIsSameReportQuery(report.reportUrl, reportUrl)
        )
        return [newReportUrl, ...others].slice(0, 2)
      })
    },
    [setLastReportUrl]
  )

  // The request in flight. A new one aborts it: that stops only our polling, the server report
  // keeps running, and asking for the same query again just waits for it (429, then the slot)
  const inFlightRef = useRef<{ query: string; abort: (reason?: string) => void } | null>(null)
  useEffect(() => () => inFlightRef.current?.abort(), [])

  const dispatchFetchReport = useCallback(() => {
    if (inFlightRef.current?.query === reportQuery) {
      return
    }
    inFlightRef.current?.abort()
    updateWorkspaceReportUrls(reportQuery)
    const request = dispatch(fetchReportVesselsThunk(params))
    const inFlight = { query: reportQuery, abort: (reason?: string) => request.abort(reason) }
    inFlightRef.current = inFlight
    request.finally(() => {
      if (inFlightRef.current === inFlight) {
        inFlightRef.current = null
      }
    })
  }, [dispatch, params, reportQuery, updateWorkspaceReportUrls])

  /** Stops our polling, then the report on the server; the report shows as cancelled */
  const cancelFetchReport = useCallback(async () => {
    inFlightRef.current?.abort(REPORT_CANCELLED_CODE)
    try {
      await cancelRunningReport()
    } catch (e) {
      console.warn('Cancelling the report on the server failed', e)
    }
  }, [])

  /**
   * Cancels the other report holding the per-user lock, then sends ours right away instead of
   * waiting for the next slot check. If the lock is not free yet (a BigQuery report cannot be
   * stopped), ours answers 429 and waits again.
   */
  const cancelOtherReport = useCallback(async () => {
    try {
      await cancelRunningReport()
    } catch (e) {
      console.warn('Cancelling the other report failed', e)
    }
    inFlightRef.current?.abort()
    inFlightRef.current = null
    dispatchFetchReport()
  }, [dispatchFetchReport])

  return useMemo(
    () => ({
      status,
      data,
      error,
      reportQuery,
      dispatchFetchReport,
      cancelFetchReport,
      cancelOtherReport,
    }),
    [status, data, error, reportQuery, dispatchFetchReport, cancelFetchReport, cancelOtherReport]
  )
}

export function usePortsReportAreaFootprintFitBounds() {
  const { loaded, bbox } = usePortsReportAreaFootprintBounds()
  const fitAreaInViewport = useFitAreaInViewport()
  const bboxHash = bbox ? bbox.join(',') : ''
  // This ensures that the area is in viewport when then area load finishes
  useEffect(() => {
    if (loaded && bbox?.length) {
      fitAreaInViewport()
    }
  }, [loaded, bboxHash])
}

export function useReportTitle() {
  const { t, i18n } = useTranslation()
  const report = useSelector(selectCurrentReport)
  const reportArea = useSelector(selectReportArea)
  const areaDataviews = useSelector(selectReportAreaDataviews)
  const reportId = useSelector(selectReportId)
  const isGlobalReport = useSelector(selectIsGlobalReport)
  const reportAreaStatus = useSelector(selectReportAreaStatus)
  const urlBufferValue = useSelector(selectReportBufferValue)
  const urlBufferOperation = useSelector(selectReportBufferOperation)
  const urlBufferUnit = useSelector(selectReportBufferUnit)
  const getMigramarAreaLabel = useMigramarAreaLabel(areaDataviews || [])
  const reportTitle = useMemo(() => {
    if (reportId && !report) {
      return ''
    }
    if (!isGlobalReport && reportAreaStatus !== AsyncReducerStatus.Finished) {
      return ''
    }
    if (isGlobalReport && !report?.name) {
      return t((t) => t.common.globalReport)
    }
    let areaName: string | JSX.Element = getReportAreaStringByLocale(
      report?.name || '',
      i18n.language
    )
    if (!areaName) {
      if (areaDataviews?.length > 1) {
        const datasetLabels = areaDataviews.map((d) => getDatasetLabel(d.datasets?.[0]))
        const labelCounts = countBy(datasetLabels, (label) => label)
        const areaNames: string[] | undefined = reportArea?.properties?.areaNames
        areaName = (
          <Tooltip
            content={
              areaNames ? (
                <ul>
                  {areaNames.map((name, index) => (
                    <li key={index}>{`${datasetLabels[index]}: ${name}`}</li>
                  ))}
                </ul>
              ) : (
                reportArea?.name
              )
            }
          >
            <span className={styles.reportTitleTooltip}>
              {`${listAsSentence(Object.entries(labelCounts).map(([label, count]) => `${count} ${label}`))} ${t((t) => t.common.area, { count: areaDataviews.length })}`}
            </span>
          </Tooltip>
        )
      } else {
        const areaDataview = areaDataviews?.[0]
        const dataset = areaDataview?.datasets?.[0]
        const configuration = getDatasetConfiguration(dataset, 'userContextLayerV1')
        const valuePropertyId = configuration.valuePropertyId!
        const valueProperties = getDatasetConfigurationProperty({
          dataset,
          property: 'valueProperties',
        })!
        const valueProperty = Array.isArray(valueProperties) ? valueProperties[0] : valueProperties
        if (
          areaDataview?.config?.type === DataviewType.Context ||
          areaDataview?.config?.type === DataviewType.UserContext ||
          areaDataview?.config?.type === DataviewType.UserPoints
        ) {
          if (reportAreaStatus === AsyncReducerStatus.Finished) {
            if (dataset?.source === DRAW_DATASET_SOURCE) {
              areaName = getDatasetLabel(dataset)
            } else {
              const propertyValue =
                reportArea?.properties?.[valuePropertyId] ||
                reportArea?.properties?.[valueProperty] ||
                (reportArea as any)?.[valuePropertyId?.toLowerCase()] ||
                (reportArea as any)?.[valueProperty?.toLowerCase()]
              areaName =
                // Migramar areas are named in en/es in the areas tab of their spreadsheet
                getMigramarAreaLabel(reportArea?.properties?.id) ||
                (propertyValue && typeof propertyValue === 'string'
                  ? propertyValue
                  : getDatasetLabel(dataset))
              areaName = areaName.replace('Exclusive Economic Zone', 'EEZ')
            }
          }
        }
      }
    }
    if (!urlBufferValue) {
      return areaName
    }
    const bufferUnit = t((t) => t.analysis[urlBufferUnit], { defaultvalue: urlBufferUnit })
    if (areaName && urlBufferOperation === 'difference') {
      return (
        <Fragment>
          {urlBufferValue} {bufferUnit}{' '}
          {t((t) => t.analysis.around, {
            defaultValue: 'around',
          })}{' '}
          {areaName}
        </Fragment>
      )
    }
    if (areaName && urlBufferOperation === 'dissolve') {
      if (urlBufferValue > 0) {
        return (
          <Fragment>
            {areaName} {t((t) => t.common.and)} {urlBufferValue} {bufferUnit}{' '}
            {t((t) => t.analysis.around)}
          </Fragment>
        )
      } else {
        return (
          <Fragment>
            {areaName} {t((t) => t.common.minus)} {Math.abs(urlBufferValue)} {bufferUnit}
          </Fragment>
        )
      }
    }
    return ''
  }, [
    reportId,
    report,
    i18n.language,
    isGlobalReport,
    urlBufferValue,
    urlBufferOperation,
    t,
    reportAreaStatus,
    reportArea,
    urlBufferUnit,
    areaDataviews,
    getMigramarAreaLabel,
  ])

  return reportTitle
}

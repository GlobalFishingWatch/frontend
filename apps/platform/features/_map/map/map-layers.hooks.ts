import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { toast } from 'react-toastify'
import { PolygonLayer } from '@deck.gl/layers'
import { useAtomValue } from 'jotai'

import { GFWAPI } from '@globalfishingwatch/api-client'
import type { DataviewInstance } from '@globalfishingwatch/api-types'
import { DataviewCategory } from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { ResolverGlobalConfig } from '@globalfishingwatch/deck-layer-composer'
import {
  deckLayerInstancesAtom,
  useDeckLayerComposer,
} from '@globalfishingwatch/deck-layer-composer'
import type { FourwingsLayer } from '@globalfishingwatch/deck-layers'
import { HEATMAP_ID } from '@globalfishingwatch/deck-layers'

import { DEFAULT_BASEMAP_DATAVIEW_INSTANCE } from 'data/map/dataviews'
import { selectDataviewInstancesResolvedVisible } from 'features/_map/dataviews/selectors/dataviews.instances.selectors'
import {
  selectActivityMergedDataviewId,
  selectDetectionsMergedDataviewId,
} from 'features/_map/dataviews/selectors/dataviews.selectors'
import { useTimebarTracksGraphExtent } from 'features/_map/map/timebar-graph.hooks'
import { selectRealTimeTimerange } from 'features/_map/timebar/timebar.selectors'
import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'
import { useSetFourwingsVisualizationMode } from 'features/_map/workspace/activity/activity.hooks'
import {
  selectActivityVisualizationMode,
  selectBivariateDataviews,
  selectDetectionsVisualizationMode,
  selectEnvironmentVisualizationMode,
  selectSkipColorDomainSampling,
  selectVesselGroupsVisualizationMode,
} from 'features/_map/workspace/selectors/app.selectors'
import { selectTimebarGraph } from 'features/_map/workspace/selectors/app.timebar.selectors'
import {
  selectTimeMode,
  selectWorkspaceStatus,
  selectWorkspaceVisibleEventsArray,
} from 'features/_map/workspace/workspace.selectors'
import {
  selectShowTimeComparison,
  selectTimeComparisonValues,
} from 'features/_reports/report-area/area-reports.selectors'
import { selectReportHotspotArea } from 'features/_reports/reports.config.selectors'
import { hotspotGeometryAtom } from 'features/_reports/reports-hotspot.hooks'
import { selectDebugOptions } from 'features/debug/debug.slice'
import { selectMigramarLayersConfig } from 'features/migramar/migramar.selectors'
import {
  selectIsAnyReportLocation,
  selectIsIndexLocation,
  selectIsUserLocation,
  selectIsWorkspaceLocation,
} from 'router/routes.selectors'
import { AsyncReducerStatus } from 'utils/async-slice'

import { selectLabelSizeScale } from './controls/screenshot.slice'
import { useDrawLayerInstance } from './overlays/draw/draw.hooks'
import { usePendingDrawOverlayLayer } from './overlays/draw/draw-pending.hooks'
import { useMapRulerInstance } from './overlays/rulers/rulers.hooks'
import { HOTSPOT_COLOR, HOTSPOT_FILL, REPORT_HOTSPOT_ID } from './map.config'
import {
  selectMapReportBufferDataviews,
  selectShowWorkspaceDetail,
  selectWorkspacesListDataview,
} from './map.selectors'

export const useActivityDataviewId = (dataview: UrlDataviewInstance) => {
  const activityMergedDataviewId = useSelector(selectActivityMergedDataviewId)
  const detectionsMergedDataviewId = useSelector(selectDetectionsMergedDataviewId)
  const dataviewId = useMemo(
    () =>
      dataview.category === DataviewCategory.Environment
        ? dataview.id
        : dataview.category === DataviewCategory.Detections
          ? detectionsMergedDataviewId
          : activityMergedDataviewId,
    [activityMergedDataviewId, dataview.category, dataview.id, detectionsMergedDataviewId]
  )
  return dataviewId
}

export const useGlobalConfigConnect = () => {
  const { start, end } = useTimerangeConnect()
  const setFourwingsVisualizationMode = useSetFourwingsVisualizationMode()
  const { t } = useTranslation()
  const isWorkspace = useSelector(selectIsWorkspaceLocation)
  const showTimeComparison = useSelector(selectShowTimeComparison)
  const timeComparisonValues = useSelector(selectTimeComparisonValues)
  const bivariateDataviews = useSelector(selectBivariateDataviews)
  const activityVisualizationMode = useSelector(selectActivityVisualizationMode)
  const detectionsVisualizationMode = useSelector(selectDetectionsVisualizationMode)
  const environmentVisualizationMode = useSelector(selectEnvironmentVisualizationMode)
  const vesselGroupsVisualizationMode = useSelector(selectVesselGroupsVisualizationMode)
  const realTimeTimerange = useSelector(selectRealTimeTimerange)
  const visibleEvents = useSelector(selectWorkspaceVisibleEventsArray)
  const vesselsTimebarGraph = useSelector(selectTimebarGraph)
  const trackGraphExtent = useTimebarTracksGraphExtent()
  const debugOptions = useSelector(selectDebugOptions)
  const isAnyReportLocation = useSelector(selectIsAnyReportLocation)
  const skipColorDomainSampling = useSelector(selectSkipColorDomainSampling)
  const timeMode = useSelector(selectTimeMode)
  const labelSizeScale = useSelector(selectLabelSizeScale)

  const onPositionsMaxPointsError = useCallback(
    (layer: FourwingsLayer) => {
      if (
        layer.props.category === DataviewCategory.Activity ||
        layer.props.category === DataviewCategory.Detections
      ) {
        setFourwingsVisualizationMode(layer.props.category, HEATMAP_ID)
        if (isWorkspace) {
          toast(
            t((t) => t.toasts.maxPointsVisualizationExceeded),
            {
              toastId: 'maxPointsVisualizationExceeded',
            }
          )
        }
      }
    },
    [isWorkspace, setFourwingsVisualizationMode, t]
  )

  return useMemo(() => {
    let globalConfig: ResolverGlobalConfig = {
      activityVisualizationMode,
      bivariateDataviews,
      debugTiles: debugOptions?.debugTiles,
      detectionsVisualizationMode,
      start,
      end,
      ...(timeMode === 'realTime' &&
        realTimeTimerange && {
          bufferedStart: realTimeTimerange.start,
          bufferedEnd: realTimeTimerange.end,
        }),
      environmentVisualizationMode,
      onPositionsMaxPointsError,
      skipColorDomainSampling,
      token: GFWAPI.token,
      trackGraphExtent,
      vectorsTemporalAggregation: isAnyReportLocation ? false : true,
      vesselGroupsVisualizationMode,
      vesselsColorBy: vesselsTimebarGraph === 'none' ? 'track' : vesselsTimebarGraph,
      vesselTrackVisualizationMode: debugOptions.vesselsAsPositions
        ? 'positions'
        : timeMode === 'realTime'
          ? 'points'
          : 'track',
      visibleEvents,
      timeMode,
      labelSizeScale,
    }
    if (showTimeComparison && timeComparisonValues) {
      globalConfig = {
        ...globalConfig,
        ...timeComparisonValues,
      }
    }
    return globalConfig
  }, [
    start,
    end,
    debugOptions,
    bivariateDataviews,
    isAnyReportLocation,
    activityVisualizationMode,
    detectionsVisualizationMode,
    environmentVisualizationMode,
    visibleEvents,
    vesselsTimebarGraph,
    vesselGroupsVisualizationMode,
    trackGraphExtent,
    onPositionsMaxPointsError,
    skipColorDomainSampling,
    showTimeComparison,
    timeComparisonValues,
    timeMode,
    realTimeTimerange,
    labelSizeScale,
  ])
}

export const useMapDataviewsLayers = () => {
  const workspaceStatus = useSelector(selectWorkspaceStatus)
  const workspaceDataviews = useSelector(selectDataviewInstancesResolvedVisible)
  const bufferDataviews = useSelector(selectMapReportBufferDataviews)
  const workspacesListDataview = useSelector(selectWorkspacesListDataview)
  const isIndexLocation = useSelector(selectIsIndexLocation)
  const isUserLocation = useSelector(selectIsUserLocation)
  const showWorkspaceDetail = useSelector(selectShowWorkspaceDetail)
  const workspaceLoading =
    showWorkspaceDetail &&
    (workspaceStatus === AsyncReducerStatus.Idle || workspaceStatus === AsyncReducerStatus.Loading)
  const globalConfig = useGlobalConfigConnect()

  const dataviews = useMemo(() => {
    if (isIndexLocation || isUserLocation) {
      const dataviews = [DEFAULT_BASEMAP_DATAVIEW_INSTANCE]
      if (workspacesListDataview) {
        dataviews.push(workspacesListDataview as DataviewInstance)
      }
      return dataviews
    }
    if (workspaceLoading) {
      return [DEFAULT_BASEMAP_DATAVIEW_INSTANCE]
    }
    return [...(workspaceDataviews || []), ...(bufferDataviews || [])]
  }, [
    bufferDataviews,
    isIndexLocation,
    isUserLocation,
    workspaceDataviews,
    workspaceLoading,
    workspacesListDataview,
  ])

  const migramarLayersConfig = useSelector(selectMigramarLayersConfig)
  const dataviewsWithMigramarConfig = useMemo(
    () =>
      dataviews.map((dataview) =>
        migramarLayersConfig[dataview.id]
          ? { ...dataview, config: { ...dataview.config, ...migramarLayersConfig[dataview.id] } }
          : dataview
      ),
    [dataviews, migramarLayersConfig]
  )

  const layers = useDeckLayerComposer({
    dataviews: dataviewsWithMigramarConfig,
    globalConfig,
  })

  return layers
}

const useHotspotOverlayLayer = () => {
  const hotspotArea = useSelector(selectReportHotspotArea)
  const geometry = useAtomValue(hotspotGeometryAtom)
  return useMemo(() => {
    if (hotspotArea === undefined || !geometry) return null
    return new PolygonLayer({
      id: REPORT_HOTSPOT_ID,
      data: [geometry],
      getPolygon: (f) => f.geometry.coordinates,
      filled: true,
      getFillColor: HOTSPOT_FILL,
      stroked: true,
      getLineColor: HOTSPOT_COLOR,
      getLineWidth: 3,
      lineWidthUnits: 'pixels',
      pickable: true,
    })
  }, [hotspotArea, geometry])
}

const useMapOverlayLayers = () => {
  const drawLayerInstance = useDrawLayerInstance()
  const rulerLayerInstance = useMapRulerInstance()
  const hotspotLayer = useHotspotOverlayLayer()
  const pendingDrawLayer = usePendingDrawOverlayLayer()
  return useMemo(() => {
    return [drawLayerInstance!, rulerLayerInstance!, hotspotLayer!, pendingDrawLayer!].filter(
      Boolean
    )
  }, [drawLayerInstance, rulerLayerInstance, hotspotLayer, pendingDrawLayer])
}

export const useMapLayers = () => {
  // Read from the atom directly — layer composition runs in LayersComposer (a sibling of DeckGLWrapper)
  // so hover changes do not recompose the expensive data/tile layers.
  const dataviewsLayers = useAtomValue(deckLayerInstancesAtom)
  const overlays = useMapOverlayLayers()
  return useMemo(() => [...dataviewsLayers, ...overlays], [dataviewsLayers, overlays])
}

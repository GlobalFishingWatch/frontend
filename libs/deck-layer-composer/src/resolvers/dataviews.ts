import { groupBy, uniq, uniqBy } from 'es-toolkit'

import type { ApiEvent, Dataset, DataviewInstance, EventTypes } from '@globalfishingwatch/api-types'
import {
  DatasetStatus,
  DatasetTypes,
  DataviewCategory,
  DataviewType,
  EndpointId,
} from '@globalfishingwatch/api-types'
import { getDatasetConfiguration } from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import {
  getIsSingleHeatmapDataview,
  getMergedDataviewId,
  isActivityDataview,
  isAnyContextDataview,
  isComparisonDataview,
  isDetectionsDataview,
  isEnvironmentalDataview,
  isHeatmapStaticDataview,
  isHeatmapVectorsDataview,
  isTrackDataview,
  isUserHeatmapDataview,
  isUserTrackDataview,
  isVesselGroupDataview,
} from '@globalfishingwatch/dataviews-client'
import type {
  FOOTPRINT_HIGH_RES_ID,
  FOOTPRINT_ID,
  FourwingsVisualizationMode,
  HEATMAP_ID,
  HEATMAP_LOW_RES_ID,
} from '@globalfishingwatch/deck-layers'
// Leaf subpath for the *value* import: apps reach groupContextDataviews from this module in their
// always-loaded graph, and the deck-layers root barrel would pull all of deck.gl in with it.
import {
  DEFAULT_COLOR_RAMP_ID,
  FourwingsComparisonMode,
} from '@globalfishingwatch/deck-layers/config'
import { isMultiHueColorRampId } from '@globalfishingwatch/deck-layers/utils'
import type { FourwingsInterval } from '@globalfishingwatch/deck-loaders'
import { FOURWINGS_INTERVALS_ORDER } from '@globalfishingwatch/deck-loaders'

import { AUXILIAR_DATAVIEW_SUFIX } from '../constants'
import type {
  FourwingsSublayerConfig,
  ResolvedContextDataviewInstance,
  ResolvedDataviewInstance,
  ResolvedFourwingsDataviewInstance,
} from '../types/dataviews'
import type { TimeRange } from '../types/resolvers'

const getDatasetsAvailableIntervals = (datasets: Dataset[]) =>
  uniq((datasets || [])?.flatMap((d) => getDatasetConfiguration(d, 'fourwingsV1')?.intervals || []))

export const getDataviewAvailableIntervals = (
  dataview: UrlDataviewInstance | ResolvedFourwingsDataviewInstance,
  defaultIntervals = FOURWINGS_INTERVALS_ORDER
): FourwingsInterval[] => {
  if (dataview.config?.type === DataviewType.HeatmapStatic) {
    return []
  }
  const allDatasets = dataview.datasets?.length
    ? dataview.datasets
    : (((dataview as ResolvedFourwingsDataviewInstance)?.config?.sublayers || [])?.flatMap(
        (sublayer) => sublayer.datasets || []
      ) as Dataset[])
  const fourwingsDatasets = allDatasets?.filter(
    (dataset) =>
      dataset.type === DatasetTypes.Fourwings || dataset.type === DatasetTypes.UserFourwings
  )
  const dataviewInterval = dataview.config?.interval
  const dataviewIntervals = dataview.config?.intervals
  const datasetIntervals = getDatasetsAvailableIntervals(fourwingsDatasets)
  let availableIntervals = defaultIntervals

  if (dataviewInterval) {
    availableIntervals = [dataviewInterval as FourwingsInterval]
  } else if (datasetIntervals && datasetIntervals.length > 0) {
    availableIntervals = datasetIntervals
  } else if (dataviewIntervals && dataviewIntervals.length > 0) {
    availableIntervals = dataviewIntervals as FourwingsInterval[]
  }
  return availableIntervals
}

export const getAvailableIntervalsInDataviews = (dataviews: UrlDataviewInstance[]) => {
  return uniq(dataviews.flatMap((dataview) => getDataviewAvailableIntervals(dataview)))
}

type GetMergedHeatmapAnimatedDataviewParams = {
  visualizationMode?: FourwingsVisualizationMode
  comparisonMode?: FourwingsComparisonMode
  timeRange?: TimeRange
  colorRampWhiteEnd?: boolean
  allowMultiHueColorRamp?: boolean
  color?: string
}

export function getFourwingsDataviewSublayers(dataview: UrlDataviewInstance) {
  const { config, datasetsConfig } = dataview

  if (!dataview?.datasets?.length) {
    return []
  }

  if (!config || !datasetsConfig || !datasetsConfig.length) {
    return []
  }

  const activeDatasets = (
    dataview.category === DataviewCategory.Environment ||
    dataview.category === DataviewCategory.User
      ? dataview.datasets
      : dataview.datasets.filter((dataset) => dataview?.config?.datasets?.includes(dataset.id))
  ).filter((dataset) => dataset.status === DatasetStatus.Done)

  if (!activeDatasets?.length) {
    console.warn('No active datasets found on dataview:', dataview)
    return []
  }

  const maxZoomLevels = activeDatasets.flatMap((dataset) => {
    const maxZoom =
      getDatasetConfiguration(dataset, 'fourwingsV1')?.maxZoom ??
      getDatasetConfiguration(dataset, 'userFourwingsV1')?.maxZoom
    return maxZoom !== undefined ? (maxZoom as number) : []
  })
  const maxZoom = maxZoomLevels?.length ? Math.min(...maxZoomLevels) : undefined

  const sublayer: FourwingsSublayerConfig = {
    id: dataview.id,
    datasets: activeDatasets,
    color: config.color as string,
    colorRamp: config.colorRamp as string,
    visible: config.visible,
    filter: config.filter,
    filterIds: config.filterIds,
    highlightedSceneId: config.highlightedSceneId,
    minVisibleValue: config.minVisibleValue,
    maxVisibleValue: config.maxVisibleValue,
    vesselGroups: config['vessel-groups'],
    vesselGroupsLength:
      dataview.vesselGroup?.vesselsSummary?.distinctRelationIds ??
      dataview.vesselGroup?.vessels?.length,
    maxZoom,
  }

  // always an array: the early returns above hand back [], and the only caller flatMaps
  return [sublayer]
}

export function getFourwingsDataviewsResolved(
  dataviews: UrlDataviewInstance | UrlDataviewInstance[],
  {
    timeRange,
    visualizationMode = 'heatmap',
    comparisonMode = FourwingsComparisonMode.Compare,
    colorRampWhiteEnd = false,
    allowMultiHueColorRamp = false,
  } = {} as GetMergedHeatmapAnimatedDataviewParams
) {
  const dataviewsFiltered = [] as UrlDataviewInstance[]
  const dataviewsArray = Array.isArray(dataviews) ? dataviews : [dataviews].filter(Boolean)

  if (!dataviewsArray.length) {
    return []
  }

  const getFourwingsDataviewsMerged = (
    dataviewsToMerge: UrlDataviewInstance[]
  ): ResolvedFourwingsDataviewInstance => {
    return {
      id: getMergedDataviewId(dataviewsToMerge),
      category: dataviewsToMerge[0]?.category,
      config: {
        type: dataviewsToMerge[0]?.config?.type,
        maxZoom: dataviewsToMerge[0]?.config?.maxZoom,
        sublayers: dataviewsToMerge.flatMap(getFourwingsDataviewSublayers).map((sublayer) =>
          !allowMultiHueColorRamp && isMultiHueColorRampId(sublayer.colorRamp)
            ? // config.color is what the single hue ramp is built from, fall back to the default
              // ramp when the dataview only carries a multi hue colorRamp
              { ...sublayer, colorRamp: sublayer.color || DEFAULT_COLOR_RAMP_ID }
            : sublayer
        ),
        colorRampWhiteEnd,
        color: dataviewsToMerge[0].config?.color,
        group: dataviewsToMerge[0].config?.group,
        visualizationMode,
        comparisonMode,
      },
    }
  }

  const fourwingsDataviews = dataviewsArray.filter((d) => !isComparisonDataview(d))
  const comparisonDataviews = dataviewsArray.filter(isComparisonDataview)

  if (fourwingsDataviews.length) {
    const merged = getFourwingsDataviewsMerged(fourwingsDataviews)
    if (merged.config?.sublayers?.length) {
      dataviewsFiltered.push(merged)
    }
  }
  if (comparisonDataviews.length) {
    const merged = getFourwingsDataviewsMerged(comparisonDataviews)
    if (merged.config?.sublayers?.length) {
      dataviewsFiltered.push(merged)
    }
  }

  // New sublayers as auxiliar activity layers
  const activityWithContextDataviews = dataviewsArray.flatMap((dataview) => {
    const auxiliarLayerActive = dataview.config?.auxiliarLayerActive ?? true
    if (
      dataview.datasetsConfig?.some(
        (d) => d.endpoint === EndpointId.ContextGeojson && auxiliarLayerActive
      )
    ) {
      const datasetsConfig = dataview.datasetsConfig?.flatMap((dc) => {
        if (dc.endpoint !== EndpointId.ContextGeojson) {
          return []
        }
        return {
          ...dc,
          query: [
            ...(dc.query || []),
            { id: 'start-date', value: timeRange?.start || '' },
            { id: 'end-date', value: timeRange?.end || '' },
          ],
        }
      })
      // Prepare a new dataview only for the auxiliar activity layer
      const auxiliarDataview: UrlDataviewInstance = {
        ...dataview,
        id: `${dataview.id}-${AUXILIAR_DATAVIEW_SUFIX}`,
        datasets: dataview.datasets?.filter((d) => d.type === DatasetTypes.TemporalContext),
        datasetsConfig,
        config: {
          color: dataview.config?.color,
          visible: auxiliarLayerActive,
          type: DataviewType.Polygons,
          pickable: false,
        },
      }
      return auxiliarDataview
    }
    return []
  })
  dataviewsFiltered.push(...activityWithContextDataviews)
  return dataviewsFiltered
}

export function groupContextDataviews(contextDataviews: UrlDataviewInstance[]) {
  return groupBy(contextDataviews, (d) => {
    if (isUserTrackDataview(d)) {
      // This skips the track dataviews groups as is much harder
      // to load just one dataset because of the data loader filtering logic
      return d.id
    }
    const datasets = d.datasets?.map((d) => d.id).join(',')
    return `${d.dataviewId}_${datasets}` as string
  })
}

export function getContextDataviewsResolved(
  contextDataview: UrlDataviewInstance | UrlDataviewInstance[]
): ResolvedContextDataviewInstance[] {
  const contextDataviews = Array.isArray(contextDataview)
    ? contextDataview
    : [contextDataview].filter(Boolean)

  if (!contextDataviews.length) {
    return []
  }

  const hasSingleUserTrackDataview = contextDataviews.filter(isUserTrackDataview).length === 1
  const contextDataviewsGrouped = groupContextDataviews(contextDataviews)

  return Object.values(contextDataviewsGrouped).flatMap((dataviews) => {
    if (!dataviews.length) {
      return []
    }
    const layers = dataviews.flatMap((d) => {
      if (d.config?.layers?.length) {
        return d.config?.layers
      }
      if (d.datasetsConfig?.length) {
        return d.datasetsConfig?.map((d) => ({ id: d.datasetId, dataset: d.datasetId }))
      }
      return []
    })
    const uniqLayers = uniqBy(layers, (l) => l.id)

    const mergedDataviewConfig: ResolvedContextDataviewInstance['config'] = {
      visible: dataviews[0]?.config?.visible ?? true,
      pickable: dataviews[0]?.config?.pickable ?? true,
      type: dataviews[0]?.config?.type as DataviewType,
      ...(isUserTrackDataview(dataviews[0]) && {
        singleTrack: hasSingleUserTrackDataview,
      }),
      layers: uniqLayers.map((layer) => {
        return {
          id: layer.id,
          dataset: layer.dataset,
          sublayers: dataviews.flatMap((dataview) => {
            return {
              id: layer.id,
              color: dataview.config?.color as string,
              unit: dataview.datasets?.find((d) => d.id === layer.dataset)?.unit,
              dataviewId: dataview.id,
              thickness: dataview.config?.thickness,
              filter: dataview.config?.filter,
              filters: dataview.config?.filters,
              filterOperators: dataview.config?.filterOperators,
              aggregateByProperty: dataview.config?.aggregateByProperty,
              featureColors: dataview.config?.featureColors,
              featureColorProperty: dataview.config?.featureColorProperty,
            }
          }),
        }
      }),
    }
    const mergedContextDataview: ResolvedContextDataviewInstance = {
      ...dataviews[0],
      id: getMergedDataviewId(dataviews),
      config: mergedDataviewConfig,
    }

    return mergedContextDataview
  })
}

/**
 * Generates generator configs to be consumed by LayerComposer, based on the list of dataviews provided,
 * and associates Resources to them when needed for the generator (ie tracks data for a track generator).
 * If workspace is provided, it will only use the dataviews specified in the Workspace,
 * and apply any viewParams or datasetParams from it.
 * @param dataviews
 * @param resources
 * @param options
 */

// TODO: clean this up and decide if merging with ResolverGlobalConfig or move the file to deck-layer-composer
type ResolverGlobalConfig = {
  start?: string
  end?: string
  zoom?: number
  token?: string
  bivariateDataviews?: [string, string] | null
  activityVisualizationMode?: FourwingsVisualizationMode
  detectionsVisualizationMode?: FourwingsVisualizationMode
  environmentVisualizationMode?: typeof HEATMAP_ID | typeof HEATMAP_LOW_RES_ID
  vesselGroupsVisualizationMode?: typeof FOOTPRINT_ID | typeof FOOTPRINT_HIGH_RES_ID
  // TODO review if we can move this to each own dataview
  compareStart?: string
  compareEnd?: string
  locale?: string
  visibleEvents?: EventTypes[]
  debug?: boolean
  timeRange?: TimeRange
  highlightedEvent?: ApiEvent
  highlightedEvents?: string[]
  customGeneratorMapping?: Partial<Record<DataviewType, DataviewType>>
  singleTrack?: boolean
}

const DATAVIEWS_LAYER_ORDER: DataviewType[] = [
  DataviewType.Basemap,
  DataviewType.BasemapImage,
  DataviewType.Context,
  DataviewType.UserContext,
  DataviewType.Polygons,
  DataviewType.HeatmapStatic,
  DataviewType.Heatmap,
  DataviewType.HeatmapAnimated,
  DataviewType.FourwingsVector,
  DataviewType.FourwingsTileCluster,
  DataviewType.Bathymetry,
  DataviewType.Track,
  DataviewType.VesselEvents,
  DataviewType.VesselEventsShapes,
  DataviewType.UserPoints,
  DataviewType.BasemapLabels,
  DataviewType.Graticules,
  DataviewType.Rulers,
  DataviewType.Annotation,
]
const HEATMAP_ANIMATED_CATEGORIES_ORDER: DataviewCategory[] = [
  DataviewCategory.Environment,
  DataviewCategory.Detections,
  DataviewCategory.Activity,
  DataviewCategory.VesselGroups,
]

export function getDataviewsSorted(
  dataviews: (UrlDataviewInstance | DataviewInstance)[],
  order = DATAVIEWS_LAYER_ORDER
) {
  return [...(dataviews || [])].reverse().sort((a, b) => {
    const aType = a.config?.type as DataviewType
    const bType = b.config?.type as DataviewType
    let aPos = order.indexOf(aType)
    let bPos = order.indexOf(bType)
    // bump the position of HeatmapAnimated layers when in positions mode
    if (aType === DataviewType.HeatmapAnimated && a.config?.visualizationMode === 'positions') {
      aPos = order.indexOf(DataviewType.VesselEvents)
    }
    if (bType === DataviewType.HeatmapAnimated && b.config?.visualizationMode === 'positions') {
      bPos = order.indexOf(DataviewType.VesselEvents)
    }
    if (aType === DataviewType.HeatmapAnimated && bType === DataviewType.HeatmapAnimated) {
      return (
        HEATMAP_ANIMATED_CATEGORIES_ORDER.indexOf(a.category as DataviewCategory) -
        HEATMAP_ANIMATED_CATEGORIES_ORDER.indexOf(b.category as DataviewCategory)
      )
    }
    return aPos - bPos
  }) as DataviewInstance[]
}

export function getComparisonMode(
  dataviews: (UrlDataviewInstance | DataviewInstance)[],
  params: ResolverGlobalConfig
) {
  const dataviewsArray = Array.isArray(dataviews) ? dataviews : [dataviews]
  if (params.compareStart && params.compareEnd) {
    return FourwingsComparisonMode.TimeCompare
  }
  return dataviewsArray.every((dataview) => params.bivariateDataviews?.includes(dataview.id))
    ? FourwingsComparisonMode.Bivariate
    : FourwingsComparisonMode.Compare
}

const DATAVIEW_GROUPS_CONFIG = [
  { key: 'activityDataviews' as const, test: isActivityDataview },
  { key: 'detectionDataviews' as const, test: isDetectionsDataview },
  { key: 'environmentalDataviews' as const, test: isEnvironmentalDataview },
  { key: 'staticDataviews' as const, test: isHeatmapStaticDataview },
  { key: 'vectorsDataviews' as const, test: isHeatmapVectorsDataview },
  { key: 'vesselGroupDataview' as const, test: isVesselGroupDataview },
  { key: 'userHeatmapDataviews' as const, test: isUserHeatmapDataview },
  { key: 'vesselTrackDataviews' as const, test: isTrackDataview },
  {
    key: 'contextDataviews' as const,
    test: isAnyContextDataview,
  },
]

type DataviewGroupKey = (typeof DATAVIEW_GROUPS_CONFIG)[number]['key'] | 'otherDataviews'
type DataviewsGrouped = Record<DataviewGroupKey, UrlDataviewInstance[]>

function getDataviewsGrouped(dataviews: UrlDataviewInstance[]): DataviewsGrouped {
  return dataviews.reduce<Record<DataviewGroupKey, UrlDataviewInstance[]>>(
    (acc, dataview) => {
      const key = DATAVIEW_GROUPS_CONFIG.find(({ test }) => test(dataview))?.key || 'otherDataviews'
      if (!acc[key]) {
        acc[key] = []
      }
      acc[key].push(dataview as UrlDataviewInstance)
      return acc
    },
    {} as Record<DataviewGroupKey, UrlDataviewInstance[]>
  )
}

export function getDataviewsResolved(
  dataviews: (UrlDataviewInstance | DataviewInstance)[],
  params: ResolverGlobalConfig = {}
) {
  const {
    activityDataviews = [],
    detectionDataviews = [],
    environmentalDataviews = [],
    staticDataviews = [],
    vectorsDataviews = [],
    vesselGroupDataview = [],
    vesselTrackDataviews = [],
    userHeatmapDataviews = [],
    contextDataviews = [],
    otherDataviews = [],
  } = getDataviewsGrouped(dataviews)

  const singleHeatmapDataview = getIsSingleHeatmapDataview(dataviews as UrlDataviewInstance[])

  const activityComparisonMode = getComparisonMode(activityDataviews, params)
  const detectionsComparisonMode = getComparisonMode(detectionDataviews, params)

  const mergedActivityDataview = activityDataviews?.length
    ? getFourwingsDataviewsResolved(activityDataviews, {
        ...params,
        visualizationMode: params.activityVisualizationMode,
        comparisonMode: activityComparisonMode,
        colorRampWhiteEnd: singleHeatmapDataview,
      })
    : []
  const mergedDetectionsDataview = detectionDataviews.length
    ? getFourwingsDataviewsResolved(detectionDataviews, {
        ...params,
        visualizationMode: params.detectionsVisualizationMode,
        comparisonMode: detectionsComparisonMode,
        colorRampWhiteEnd: singleHeatmapDataview,
      })
    : []
  const environmentalDataviewsParsed = environmentalDataviews.flatMap(
    (d) =>
      getFourwingsDataviewsResolved(d, {
        colorRampWhiteEnd:
          d.config?.type === DataviewType.HeatmapStatic ? false : singleHeatmapDataview,
        allowMultiHueColorRamp: singleHeatmapDataview,
        visualizationMode: params.environmentVisualizationMode,
      }) || []
  )

  const staticDataviewsParsed = staticDataviews.flatMap((d) => {
    let visualizationMode = undefined
    if (d.category === DataviewCategory.Environment) {
      visualizationMode = params.environmentVisualizationMode
    } else if (d.category === DataviewCategory.Activity) {
      visualizationMode = params.activityVisualizationMode
    } else if (d.category === DataviewCategory.Detections) {
      visualizationMode = params.detectionsVisualizationMode
    }
    return (
      getFourwingsDataviewsResolved(d, {
        colorRampWhiteEnd:
          d.config?.type === DataviewType.HeatmapStatic ? false : singleHeatmapDataview,
        visualizationMode,
      }) || []
    )
  })
  const vectorsDataviewsParsed = vectorsDataviews.flatMap((dataview) => {
    return {
      ...dataview,
      config: { ...dataview.config, visualizationMode: params.environmentVisualizationMode },
    }
  })

  const vesselGroupDataviewParsed = vesselGroupDataview.flatMap((d) => {
    const comparisonMode = getComparisonMode([d], params)
    return (
      getFourwingsDataviewsResolved(d, {
        visualizationMode:
          comparisonMode === FourwingsComparisonMode.TimeCompare
            ? 'heatmap'
            : params.vesselGroupsVisualizationMode || 'footprint',
        colorRampWhiteEnd: false,
        comparisonMode,
      }) || []
    )
  })

  const userHeatmapDataviewsParsed = userHeatmapDataviews.flatMap((d) =>
    getFourwingsDataviewsResolved(d)
  )
  const vesselTrackDataviewsParsed = uniqBy<UrlDataviewInstance, string>(
    vesselTrackDataviews.flatMap((d) => ({
      ...d,
      config: {
        ...d.config,
        singleTrack: vesselTrackDataviews.length === 1,
      },
    })),
    (d) => d.id
  )

  const contextDataviewsParsed = getContextDataviewsResolved(contextDataviews)

  const dataviewsMerged = [
    ...otherDataviews,
    ...staticDataviewsParsed,
    ...vectorsDataviewsParsed,
    ...environmentalDataviewsParsed,
    ...vesselGroupDataviewParsed,
    ...mergedDetectionsDataview,
    ...mergedActivityDataview,
    ...vesselTrackDataviewsParsed,
    ...userHeatmapDataviewsParsed,
    ...contextDataviewsParsed,
  ]
  return dataviewsMerged as ResolvedDataviewInstance[]
}

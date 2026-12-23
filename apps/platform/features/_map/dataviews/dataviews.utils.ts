import { kebabCase, omit } from 'es-toolkit'

import type {
  ColorCyclingType,
  Dataset,
  DatasetsMigration,
  Dataview,
  DataviewConfig,
  DataviewConfigVessel,
  DataviewDatasetConfig,
  DataviewInstance,
  DataviewInstanceOrigin,
  DataviewType,
  Workspace,
} from '@globalfishingwatch/api-types'
import {
  DatasetTypes,
  DataviewCategory,
  EndpointId,
  EventTypes,
} from '@globalfishingwatch/api-types'
import { getUTCDateTime } from '@globalfishingwatch/data-transforms/dates'
import {
  getDatasetConfiguration,
  getDatasetConfigurationProperty,
  getDatasetVersion,
  getRelatedDatasetsByType,
  removeDatasetVersion,
} from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import {
  getEncounteredVesselDataviewInstanceId,
  getIsEncounteredVesselDataviewInstanceId,
  getVesselDataviewInstanceId,
  getVesselIdFromInstanceId,
} from '@globalfishingwatch/dataviews-client'
import { FourwingsAggregationOperation, LayerGroup } from '@globalfishingwatch/deck-layers/config'
import { LONGLINE_FISHING_EVENTS_DATASET } from '@platform/config/map/datasets'
import {
  BATHYMETRY_DATAVIEW_PREFIX,
  CLUSTER_DARK_RENDEZVOUS_EVENTS_DATAVIEW_SLUG,
  ENCOUNTER_EVENTS_SOURCE_ID,
  GAPS_EVENTS_SOURCE_ID,
  getDataviewSlugForPipeVersion,
  PORT_VISITS_EVENTS_SOURCE_ID,
  TEMPLATE_ACTIVITY_DATAVIEW_SLUG,
  TEMPLATE_CLUSTERS_DATAVIEW_SLUG,
  TEMPLATE_CONTEXT_DATAVIEW_SLUG,
  TEMPLATE_HEATMAP_STATIC_DATAVIEW_SLUG,
  TEMPLATE_POINTS_DATAVIEW_SLUG,
  TEMPLATE_USER_TRACK_DATAVIEW_SLUG,
  TEMPLATE_VESSEL_DATAVIEW_SLUG,
  TEMPLATE_VESSEL_TRACK_DATAVIEW_SLUG,
} from '@platform/config/map/dataviews'

import { LEGACY_TO_LATEST_DATAVIEWS, REAL_TIME_DATAVIEW_SLUGS } from 'data/map/dataviews'
import type { VesselInstanceDatasets } from 'features/_map/datasets/datasets.utils'
import {
  getActiveDatasetsInDataview,
  getVesselTrackDatasetIds,
  isPrivateDataset,
  isRealTimeDataset,
} from 'features/_map/datasets/datasets.utils'
import { INCLUDES_RELATED_SELF_REPORTED_INFO_ID } from 'features/_vessels/vessel/vessel.config'
import type { TimeMode } from 'types'
import { formatInfoField } from 'utils/info'

const ENCOUNTER_EVENTS_30MIN_SOURCE_ID = 'proto-global-encounters-events-30min'
export const PORT_VISITS_REPORT_DATAVIEW_ID = `${PORT_VISITS_EVENTS_SOURCE_ID}-report`
export const GAPS_AIS_OFF_EVENTS_SOURCE_ID = `${GAPS_EVENTS_SOURCE_ID}s-ais-off`
export const VESSEL_GROUP_DATAVIEW_PREFIX = `vessel-group-`
export const BIG_QUERY_PREFIX = 'bq-'
export const BIG_QUERY_4WINGS_PREFIX = `${BIG_QUERY_PREFIX}4wings-`
export const BIG_QUERY_EVENTS_PREFIX = `${BIG_QUERY_PREFIX}events-`
const CONTEXT_LAYER_PREFIX = 'context-'
export const USER_4WINGS_PREFIX = 'user-4wings-'

export const ENCOUNTER_EVENTS_SOURCES = [
  ENCOUNTER_EVENTS_SOURCE_ID,
  ENCOUNTER_EVENTS_30MIN_SOURCE_ID,
] as const

export const BATHYMETRY_CONTOUR_DATAVIEW_PREFIX = 'bathymetry-contour' as const

export function dataviewHasVesselGroupId(dataview: UrlDataviewInstance, vesselGroupId: string) {
  return dataview.config?.filters?.['vessel-groups']?.includes(vesselGroupId)
}

/** The polygon/point dataset backing a context dataview, whatever tile format it ships in. */
export function getContextDataviewDataset(dataview?: UrlDataviewInstance | Dataview) {
  return dataview?.datasets?.find(
    (d) =>
      d.type === DatasetTypes.UserContext ||
      d.type === DatasetTypes.Context ||
      d.type === DatasetTypes.PMTiles
  )
}

export function dataviewHasUserTimeRange(dataview: UrlDataviewInstance) {
  const dataset = getContextDataviewDataset(dataview)
  const timeFilterType = getDatasetConfigurationProperty({
    dataset,
    property: 'timeFilterType',
  })
  const hasTimeFilter = timeFilterType === 'dateRange' || timeFilterType === 'date'
  return hasTimeFilter
}

export type GetVesselInWorkspaceParams = {
  dataviews: UrlDataviewInstance[]
  vesselId: string
  origin?: DataviewInstanceOrigin
}

export const getVesselDataview = ({
  dataviews = [],
  vesselId = '',
  origin,
}: Omit<GetVesselInWorkspaceParams, 'vesselId'> & { vesselId: string | string[] }) => {
  // A vessel can have several self reported identities, any of them can be the pinned one
  const vesselIds = (Array.isArray(vesselId) ? vesselId : [vesselId]).filter(Boolean)
  if (!vesselIds.length) return null
  const vesselInWorkspace = dataviews.find((v) => {
    const vesselDatasetConfig = v.datasetsConfig?.find(
      (datasetConfig) => datasetConfig.endpoint === EndpointId.Vessel
    )
    const isVesselInEndpointParams = vesselDatasetConfig?.params?.some(
      (p) => p.id === 'vesselId' && vesselIds.includes(p.value as string)
    )
    const matchesOrigin = origin !== undefined ? v.origin === origin : true
    const isInVesselRelatedIds = v.config?.relatedVesselIds?.some((id) => vesselIds.includes(id))
    return (isVesselInEndpointParams || isInVesselRelatedIds) && matchesOrigin
  })
  return vesselInWorkspace
}

/**
 * Track on the map that already draws a vessel as one of its related identities.
 *
 * Fixes the duplicated vessel: a track groups several self reported identities but its id has only
 * one of them, so opening the profile of another one didn't find it and added a second track.
 * To reproduce: pin a vessel with two identities, open the profile of the identity that isn't in the
 * id of the track, and go back to the map keeping the vessel: it is listed twice.
 */
export const findRelatedVesselDataview = <D extends UrlDataviewInstance>(
  dataviews: D[] = [],
  vesselId: string,
  infoDatasetId?: string
): D | undefined =>
  dataviews.find(
    ({ id, config, deleted }) =>
      !deleted &&
      !getIsEncounteredVesselDataviewInstanceId(id) &&
      config?.relatedVesselIds?.includes(vesselId) &&
      // The same vessel id can exist in several datasets
      (!infoDatasetId || !config.info || config.info === infoDatasetId)
  )

export function getHasVesselProfileInstance({
  dataviews = [],
  vesselId = '',
  origin,
}: GetVesselInWorkspaceParams) {
  return dataviews?.some((dataview) => {
    const isSameVesselId = dataview.id === getVesselDataviewInstanceId(vesselId)
    const matchesOrigin = origin !== undefined ? dataview.origin === origin : true
    return isSameVesselId && matchesOrigin
  })
}

export const getVesselInfoDataviewInstanceDatasetConfig = (
  vesselId: string,
  { info }: VesselInstanceDatasets,
  includeRelatedIdentities = true
) => {
  return {
    datasetId: info,
    params: [{ id: 'vesselId', value: vesselId }],
    query: [
      { id: 'dataset', value: info },
      ...(includeRelatedIdentities
        ? [{ id: 'includes', value: [INCLUDES_RELATED_SELF_REPORTED_INFO_ID] }]
        : []),
      {
        id: 'registries-info-data',
        value: 'ALL',
      },
    ],
    endpoint: EndpointId.Vessel,
  } as DataviewDatasetConfig
}

export const getVesselDataviewInstanceDatasetConfig = (
  vesselId: string,
  { track, info, events, trackRealTime, ssvid, relatedVesselIds = [] }: VesselInstanceDatasets
) => {
  const datasetsConfig: DataviewDatasetConfig[] = []
  if (info) {
    datasetsConfig.push(
      getVesselInfoDataviewInstanceDatasetConfig(vesselId, { info: info as string })
    )
  }
  if (track) {
    const vesselIds = relatedVesselIds ? [vesselId, ...relatedVesselIds].join(',') : vesselId
    datasetsConfig.push({
      datasetId: track,
      params: [{ id: 'vesselId', value: vesselIds }],
      endpoint: EndpointId.Tracks,
    })
  }
  if (trackRealTime && ssvid) {
    datasetsConfig.push({
      datasetId: trackRealTime,
      params: [{ id: 'ssvid', value: ssvid }],
      endpoint: EndpointId.TracksRealTime,
    })
  }
  if (events) {
    events.forEach((eventDatasetId) => {
      datasetsConfig.push({
        datasetId: eventDatasetId,
        query: [{ id: 'vessels', value: [vesselId, ...relatedVesselIds] }],
        params: [],
        endpoint: EndpointId.Events,
      })
    })
  }
  return datasetsConfig
}

// Resolves track dataset ids not stored in the url instance config, to avoid
// storing all the datasetConfig in the instance and save url string characters
export const resolveVesselTrackConfig = ({
  config,
  datasets,
}: {
  config: UrlDataviewInstance['config']
  datasets: Dataset[]
}) => {
  const resolvedConfig = { ...config }
  if (!resolvedConfig.info) {
    return resolvedConfig
  }
  const infoDataset = datasets.find((d) => d.id === resolvedConfig.info)
  const { track, trackRealTime } = getVesselTrackDatasetIds(infoDataset, datasets)
  if (!resolvedConfig.track && track) {
    resolvedConfig.track = track
  }
  if (!resolvedConfig.trackRealTime && resolvedConfig.ssvid && trackRealTime) {
    resolvedConfig.trackRealTime = trackRealTime
  }
  // Without events in the instance, resolveDataviews falls back to the template default events
  // datasets, which may belong to another pipe or source than the vessel info dataset
  if (!resolvedConfig.events?.length) {
    const eventsDatasetIds = getRelatedDatasetsByType(infoDataset, DatasetTypes.Events)?.map(
      (d) => d.id
    )
    if (eventsDatasetIds?.length) {
      resolvedConfig.events = eventsDatasetIds
    }
  }
  return resolvedConfig
}

export const resolveVesselDataviewInstance = (
  dataviewInstance: UrlDataviewInstance,
  {
    datasets,
    dataviews,
    trackThinningZoomConfig,
  }: {
    datasets: Dataset[]
    dataviews: Dataview[]
    trackThinningZoomConfig: DataviewConfig['trackThinningZoomConfig']
  }
): UrlDataviewInstance => {
  const newDataviewInstance = {
    ...dataviewInstance,
    config: {
      ...dataviewInstance.config,
      ...(trackThinningZoomConfig && {
        trackThinningZoomConfig,
      }),
    },
  }
  if (!dataviewInstance.datasetsConfig?.length) {
    // Url instances can come with no datasets at all, so we fallback to the dataview template one
    const dataviewInfoDatasetId = dataviews
      .find((dataview) => dataview.slug === dataviewInstance.dataviewId)
      ?.datasetsConfig?.find(
        (datasetConfig) => datasetConfig.endpoint === EndpointId.Vessel
      )?.datasetId
    const config = resolveVesselTrackConfig({
      config: {
        ...dataviewInstance.config,
        info: dataviewInstance.config?.info || dataviewInfoDatasetId,
      },
      datasets,
    })
    const datasetsConfig: DataviewDatasetConfig[] = getVesselDataviewInstanceDatasetConfig(
      getVesselIdFromInstanceId(dataviewInstance.id),
      config
    )
    newDataviewInstance.datasetsConfig = datasetsConfig
  }
  return newDataviewInstance
}

const LONGLINE_EVENTS_INCLUDES = ['fishing.dayNightSummary']

export const withLonglineSetsEvents = (
  dataview: UrlDataviewInstance,
  datasets: Dataset[]
): UrlDataviewInstance => {
  const isFishingEventsConfig = (datasetConfig: DataviewDatasetConfig) =>
    datasetConfig.endpoint === EndpointId.Events &&
    datasets.find(({ id }) => id === datasetConfig.datasetId)?.subcategory === EventTypes.Fishing

  const fishingEventsConfig = dataview.datasetsConfig?.find(isFishingEventsConfig)
  const hasLonglineDataset = datasets.some(({ id }) => id === LONGLINE_FISHING_EVENTS_DATASET)
  if (!fishingEventsConfig || !hasLonglineDataset) {
    return dataview
  }
  const query = fishingEventsConfig.query || []
  const hasIncludesQuery = query.some((q) => q.id === 'includes')
  const nextQuery = hasIncludesQuery
    ? query.map((q) =>
        q.id === 'includes'
          ? { ...q, value: [...(q.value as string[]), ...LONGLINE_EVENTS_INCLUDES] }
          : q
      )
    : [...query, { id: 'includes', value: LONGLINE_EVENTS_INCLUDES }]
  const datasetsConfig = dataview.datasetsConfig!.map((datasetConfig) =>
    datasetConfig === fishingEventsConfig
      ? {
          ...datasetConfig,
          datasetId: LONGLINE_FISHING_EVENTS_DATASET,
          query: nextQuery,
        }
      : datasetConfig
  )
  return {
    ...dataview,
    datasetsConfig,
    datasets: datasetsConfig.flatMap(
      (datasetConfig) => datasets.find(({ id }) => id === datasetConfig.datasetId) || []
    ),
  }
}

type VesselDataviewInstanceTemplateParams = {
  vessel: { id: string; ssvid?: string }
  dataviewSlug: Dataview['slug']
  datasets: VesselInstanceDatasets
  highlightEventStartTime?: number
  highlightEventEndTime?: number
  color?: string
  config?: DataviewConfigVessel
}

const vesselDataviewInstanceTemplate = ({
  dataviewSlug,
  datasets,
  highlightEventStartTime,
  highlightEventEndTime,
  color,
  config,
  vessel,
}: VesselDataviewInstanceTemplateParams) => {
  return {
    // TODO find the way to use different vessel dataviews, for example
    // panama and peru doesn't show events and needed a workaround to work with this
    dataviewId: dataviewSlug,
    config: {
      ...(color
        ? { color }
        : {
            colorCyclingType: 'line' as ColorCyclingType,
          }),
      ...datasets,
      ...(highlightEventStartTime && {
        highlightEventStartTime: getUTCDateTime(highlightEventStartTime).toISO()!,
      }),
      ...(highlightEventEndTime && {
        highlightEventEndTime: getUTCDateTime(highlightEventEndTime).toISO()!,
      }),
      ...(vessel?.ssvid && { ssvid: vessel.ssvid }),
      ...config,
    },
  }
}

// Pick the template matching the vessel info dataset (keeps AIS vs VMS separation).
const getBestVesselTemplateSlug = (
  dataviewTemplates: (Dataview | DataviewInstance | UrlDataviewInstance)[],
  datasets: VesselInstanceDatasets
) => {
  const info = datasets.info
  if (!info) return TEMPLATE_VESSEL_DATAVIEW_SLUG
  const findTemplate = (normalize: (datasetId: string) => string) =>
    dataviewTemplates.find((dataview) =>
      dataview.datasetsConfig?.some((d) => normalize(d.datasetId) === normalize(info))
    )?.slug
  // Falling back to the current pipe template would replace the vessel events with its defaults,
  // so prefer the global template of the info dataset pipe when it is loaded (e.g. v4 workspaces)
  const infoPipeVersion = getDatasetVersion(info)?.match(/^v(\d+)/)?.[1]
  const infoPipeTemplateSlug = getDataviewSlugForPipeVersion(
    TEMPLATE_VESSEL_DATAVIEW_SLUG,
    infoPipeVersion
  )
  const fallbackTemplateSlug = dataviewTemplates.some(({ slug }) => slug === infoPipeTemplateSlug)
    ? infoPipeTemplateSlug
    : TEMPLATE_VESSEL_DATAVIEW_SLUG
  return (
    findTemplate((datasetId) => datasetId) ??
    findTemplate(removeDatasetVersion) ??
    fallbackTemplateSlug
  )
}

export const getVesselDataviewInstance = ({
  vessel,
  datasets,
  highlightEventStartTime,
  highlightEventEndTime,
  dataviewTemplates,
  dataviewTemplateId,
  origin,
  color,
  config,
}: {
  vessel: VesselDataviewInstanceTemplateParams['vessel']
  datasets: VesselInstanceDatasets
  highlightEventStartTime?: number
  highlightEventEndTime?: number
  dataviewTemplates: (Dataview | DataviewInstance | UrlDataviewInstance)[]
  dataviewTemplateId?: Dataview['slug']
  origin?: DataviewInstanceOrigin
  color?: string
  config?: DataviewConfigVessel
}): DataviewInstance => {
  const dataviewTemplate =
    dataviewTemplateId || getBestVesselTemplateSlug(dataviewTemplates, datasets)
  const resolvedDatasets = vessel.ssvid ? datasets : omit(datasets, ['trackRealTime'])
  const vesselDataviewInstance: DataviewInstance = {
    id: getVesselDataviewInstanceId(vessel.id),
    ...vesselDataviewInstanceTemplate({
      dataviewSlug: dataviewTemplate,
      datasets: resolvedDatasets,
      vessel,
      highlightEventStartTime,
      highlightEventEndTime,
      color,
      config,
    }),
    deleted: false,
    ...(origin && { origin }),
  }
  return vesselDataviewInstance
}

export const getVesselEncounterTrackDataviewInstance = ({
  vesselId,
  vesselName,
  track,
  start,
  end,
  highlightEventStartTime,
  highlightEventEndTime,
}: {
  vesselId: string
  vesselName?: string
  track: string
  start: number
  end: number
  highlightEventStartTime?: number
  highlightEventEndTime?: number
}): DataviewInstance => {
  const vesselDataviewInstance: DataviewInstance = {
    id: getEncounteredVesselDataviewInstanceId(vesselId),
    dataviewId: TEMPLATE_VESSEL_TRACK_DATAVIEW_SLUG,
    config: {
      // This instance has no Vessels (info) datasetConfig, so selectDataviewInstancesResolved
      // can't resolve config.name for it and the map popup falls back to "Unknown vessel".
      // The name comes from the encounter event payload instead.
      ...(vesselName && { name: formatInfoField(vesselName, 'shipname') as string }),
      startDate: getUTCDateTime(start).toISO()!,
      endDate: getUTCDateTime(end).toISO()!,
      ...(highlightEventStartTime && {
        highlightEventStartTime: getUTCDateTime(highlightEventStartTime).toISO()!,
      }),
      ...(highlightEventEndTime && {
        highlightEventEndTime: getUTCDateTime(highlightEventEndTime).toISO()!,
      }),
    },
  }
  const datasetsConfig: DataviewDatasetConfig[] = [
    {
      datasetId: track,
      params: [{ id: 'vesselId', value: vesselId }],
      endpoint: EndpointId.Tracks,
    },
  ]
  return { ...vesselDataviewInstance, datasetsConfig }
}

export const getUserPolygonsDataviewInstance = (
  datasetId: string
): DataviewInstance<DataviewType> => {
  return {
    id: `user-polygons-${Date.now()}`,
    config: {
      colorCyclingType: 'line' as ColorCyclingType,
    },
    dataviewId: TEMPLATE_CONTEXT_DATAVIEW_SLUG,
    datasetsConfig: [
      {
        datasetId,
        params: [],
        endpoint: EndpointId.ContextTiles,
      },
    ],
  }
}

export const getUserPointsDataviewInstance = (dataset: Dataset): DataviewInstance<DataviewType> => {
  const circleRadiusProperty = getDatasetConfigurationProperty({ dataset, property: 'pointSize' })
  const startTimeFilterProperty = getDatasetConfigurationProperty({
    dataset,
    property: 'startTime',
  })
  const endTimeFilterProperty = getDatasetConfigurationProperty({
    dataset,
    property: 'endTime',
  })
  const properties = [circleRadiusProperty, startTimeFilterProperty, endTimeFilterProperty]
    .filter(Boolean)
    .flatMap((p) => (p ? p.toString().toLowerCase() : []))
  return {
    id: `user-points-${dataset?.id}`,
    dataviewId: TEMPLATE_POINTS_DATAVIEW_SLUG,
    config: {
      colorCyclingType: 'line' as ColorCyclingType,
    },
    datasetsConfig: [
      {
        datasetId: dataset?.id,
        endpoint: EndpointId.ContextTiles,
        params: [{ id: 'id', value: dataset?.id }],

        ...(properties.length && {
          query: [
            {
              id: 'properties',
              value: properties,
            },
          ],
        }),
      },
    ],
  }
}

export const getUserFourwingsDataviewInstance = (
  dataset: Dataset
): DataviewInstance<DataviewType> => {
  const { aggregationMode, timestampColumn } = getDatasetConfiguration(dataset, 'userFourwingsV1')
  return {
    id: `${USER_4WINGS_PREFIX}${dataset.id}`,
    category: DataviewCategory.User,
    config: {
      colorCyclingType: 'fill' as ColorCyclingType,
      aggregationOperation:
        (aggregationMode?.toLowerCase() as FourwingsAggregationOperation) ||
        FourwingsAggregationOperation.Avg,
      datasets: [dataset.id],
      group: LayerGroup.HeatmapStatic,
    },
    dataviewId: timestampColumn
      ? TEMPLATE_ACTIVITY_DATAVIEW_SLUG
      : TEMPLATE_HEATMAP_STATIC_DATAVIEW_SLUG,
    datasetsConfig: [
      {
        datasetId: dataset.id,
        params: [{ id: 'type', value: 'heatmap' }],
        endpoint: EndpointId.FourwingsTiles,
      },
    ],
  }
}

export const getUserTrackDataviewInstance = (dataset: Dataset) => {
  const datasetsConfig = [
    {
      datasetId: dataset.id,
      endpoint: EndpointId.UserTracks,
      params: [{ id: 'id', value: dataset.id }],
    },
  ]
  const dataviewInstance = {
    id: `user-track-${dataset.id}`,
    dataviewId: TEMPLATE_USER_TRACK_DATAVIEW_SLUG,
    config: {
      colorCyclingType: 'line' as ColorCyclingType,
    },
    datasetsConfig,
  }
  return dataviewInstance
}

export const getContextDataviewInstance = (datasetId: string): DataviewInstance<DataviewType> => {
  const contextDataviewInstance = {
    id: `${CONTEXT_LAYER_PREFIX}${Date.now()}`,
    category: DataviewCategory.Context,
    config: {
      colorCyclingType: 'line' as ColorCyclingType,
    },
    dataviewId: TEMPLATE_CONTEXT_DATAVIEW_SLUG,
    datasetsConfig: [
      {
        datasetId,
        params: [],
        endpoint: EndpointId.ContextTiles,
      },
    ],
  }
  return contextDataviewInstance
}

export const getDataviewInstanceFromDataview = (dataview: Dataview) => {
  return {
    id: `${kebabCase(dataview.name)}-${Date.now()}`,
    dataviewId: dataview.slug,
  }
}

export const getBigQuery4WingsDataviewInstance = (
  datasetId: string,
  { aggregationOperation = FourwingsAggregationOperation.Sum } = {}
): DataviewInstance<DataviewType> => {
  const contextDataviewInstance = {
    id: `${BIG_QUERY_4WINGS_PREFIX}${Date.now()}`,
    config: {
      colorCyclingType: 'fill' as ColorCyclingType,
      aggregationOperation,
      datasets: [datasetId],
    },
    category: DataviewCategory.Activity,
    dataviewId: TEMPLATE_ACTIVITY_DATAVIEW_SLUG,
    datasetsConfig: [
      {
        datasetId,
        params: [
          {
            id: 'type',
            value: 'heatmap',
          },
        ],
        endpoint: EndpointId.FourwingsTiles,
      },
    ],
  }
  return contextDataviewInstance
}

export const getBigQueryEventsDataviewInstance = (
  datasetId: string
): DataviewInstance<DataviewType> => {
  const contextDataviewInstance = {
    id: `${BIG_QUERY_EVENTS_PREFIX}${Date.now()}`,
    dataviewId: TEMPLATE_CLUSTERS_DATAVIEW_SLUG,
    category: DataviewCategory.Events,
    datasetsConfig: [
      {
        datasetId,
        params: [],
        query: [{ id: 'datasets', value: [datasetId] }],
        endpoint: EndpointId.ClusterTiles,
      },
    ],
  }
  return contextDataviewInstance
}

export const dataviewWithPrivateDatasets = (dataview: UrlDataviewInstance) => {
  const datasets = dataview?.datasets || []
  return datasets.some(isPrivateDataset)
}

export const isBathymetryDataview = (dataview: UrlDataviewInstance) => {
  return (
    dataview.id.includes(BATHYMETRY_DATAVIEW_PREFIX) &&
    !dataview.id.includes(BATHYMETRY_CONTOUR_DATAVIEW_PREFIX)
  )
}

export const isBathymetryContourDataview = (dataview: UrlDataviewInstance) => {
  return dataview.id.includes(BATHYMETRY_CONTOUR_DATAVIEW_PREFIX)
}

export const getIsPositionSupportedInDataview = (dataview: UrlDataviewInstance) => {
  const datasets = getActiveDatasetsInDataview(dataview)
  const flattenDatasetFilters = (datasets || [])?.flatMap((d) =>
    d
      ? getDatasetConfigurationProperty({
          dataset: d,
          property: 'extraPropertiesPositionTiles',
          type: 'fourwingsV1',
        }) || []
      : []
  )
  return flattenDatasetFilters?.length > 0
}

export function hasVesselGroupDatasetsDeprecated(
  vesselGroupDatasets: string[] | undefined,
  deprecatedDatasets: DatasetsMigration | undefined
) {
  if (!vesselGroupDatasets || !deprecatedDatasets) {
    return false
  }
  return vesselGroupDatasets.some((dataset) => deprecatedDatasets[dataset])
}

export const getIsVesselGroupDataviewOutdated = (
  dataview: Pick<UrlDataviewInstance, 'category' | 'vesselGroup'>,
  deprecatedDatasets: DatasetsMigration
) =>
  dataview.category === DataviewCategory.VesselGroups &&
  hasVesselGroupDatasetsDeprecated(
    dataview.vesselGroup?.vesselsSummary?.datasets,
    deprecatedDatasets
  )

export function hasVesselGroupDatasetsDeleted(
  vesselGroupDatasets: string[] | undefined,
  deletedDatasets: string[] | undefined
) {
  if (!vesselGroupDatasets || !deletedDatasets?.length) {
    return false
  }
  return vesselGroupDatasets.some((dataset) => deletedDatasets.includes(dataset))
}

export function isDataviewDeprecated(
  dataview: DataviewInstance | UrlDataviewInstance,
  deprecatedDatasets: DatasetsMigration
) {
  if (!dataview || !deprecatedDatasets) {
    return false
  }
  const { datasetsConfig, config, dataviewId } = dataview
  // TODO: remove this static configuration and mark the dataviews as deprecated in the API
  const hasDeprecatedDataviewInstance = LEGACY_TO_LATEST_DATAVIEWS[dataviewId!] !== undefined
  const hasDatasetsDeprecated =
    datasetsConfig?.some((datasetConfig) => deprecatedDatasets[datasetConfig.datasetId]) || false
  const configDatasets = Array.isArray(config?.datasets) ? config.datasets : []
  const hasConfigDeprecated = configDatasets.some((d) => deprecatedDatasets[d])

  const hasVesselInfoDeprecated = config?.info
    ? deprecatedDatasets[config.info] !== undefined
    : false
  const hasVesselTrackDeprecated = config?.track
    ? deprecatedDatasets[config.track] !== undefined
    : false
  const configEvents = Array.isArray(config?.events) ? config.events : []
  const hasVesselEventsDeprecated = configEvents.some((d) => deprecatedDatasets[d])

  const hasDeprecatedVesselGroupVessels = hasVesselGroupDatasetsDeprecated(
    dataview.vesselGroup?.vesselsSummary?.datasets,
    deprecatedDatasets
  )

  return (
    hasDeprecatedDataviewInstance ||
    hasDatasetsDeprecated ||
    hasConfigDeprecated ||
    hasVesselTrackDeprecated ||
    hasVesselEventsDeprecated ||
    hasVesselInfoDeprecated ||
    hasDeprecatedVesselGroupVessels
  )
}

const SUPPORTED_CATEGORIES_REAL_TIME = [
  DataviewCategory.Basemap,
  DataviewCategory.Vessels,
  DataviewCategory.Context,
  DataviewCategory.User,
]

// Activity and events layers are only shown in the time mode their data belongs to
const TIME_MODE_EXCLUSIVE_CATEGORIES = [DataviewCategory.Activity, DataviewCategory.Events]

export function isDarkRendezvousDataview(dataview: UrlDataviewInstance) {
  return dataview.dataviewId === CLUSTER_DARK_RENDEZVOUS_EVENTS_DATAVIEW_SLUG
}

function isRealTimeOnlyDataview(dataview: UrlDataviewInstance) {
  return (
    REAL_TIME_DATAVIEW_SLUGS.includes(dataview.dataviewId as string) ||
    dataview.datasets?.some(isRealTimeDataset) === true
  )
}

export function isRealTimeDataview(dataview: UrlDataviewInstance) {
  if (dataview.category && TIME_MODE_EXCLUSIVE_CATEGORIES.includes(dataview.category)) {
    return isRealTimeOnlyDataview(dataview)
  }
  return !dataview.category || SUPPORTED_CATEGORIES_REAL_TIME.includes(dataview.category)
}

export function isHistoricalDataview(dataview: UrlDataviewInstance) {
  if (dataview.category && TIME_MODE_EXCLUSIVE_CATEGORIES.includes(dataview.category)) {
    return !isRealTimeOnlyDataview(dataview)
  }
  return dataview.datasets ? dataview.datasets?.every((d) => !isRealTimeDataset(d)) : true
}

export function isDataviewInTimeMode(dataview: UrlDataviewInstance, timeMode: TimeMode) {
  return timeMode === 'realTime' ? isRealTimeDataview(dataview) : isHistoricalDataview(dataview)
}

export function hasWorkspaceDataviewsDeprecated(
  workspace: Pick<Workspace<any>, 'dataviewInstances'> | undefined,
  deprecatedDatasets: DatasetsMigration | undefined
) {
  if (!workspace?.dataviewInstances?.length || !deprecatedDatasets) {
    return false
  }
  return workspace.dataviewInstances.some(
    (dataviewInstance) =>
      isDataviewDeprecated(dataviewInstance, deprecatedDatasets) &&
      (dataviewInstance.config?.visible ?? true)
  )
}

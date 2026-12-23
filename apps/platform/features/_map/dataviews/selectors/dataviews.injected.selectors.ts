import { createSelector } from '@reduxjs/toolkit'

import type { DataviewDatasetConfig } from '@globalfishingwatch/api-types'
import {
  DatasetTypes,
  DataviewCategory,
  EndpointId,
  EventTypes,
} from '@globalfishingwatch/api-types'
import { getUTCDateTime } from '@globalfishingwatch/data-transforms/dates'
import {
  getIsVesselDataviewInstanceId,
  mergeWorkspaceUrlDataviewInstances,
  type UrlDataviewInstance,
} from '@globalfishingwatch/dataviews-client'
import type { ColorRampId } from '@globalfishingwatch/deck-layers/config'
import {
  CLUSTER_PORT_VISIT_EVENTS_DATAVIEW_SLUG,
  LAYER_LIBRARY_ID_SEPARATOR,
  PORTS_FOOTPRINT_GLOBAL_DATAVIEW_SLUG,
} from '@platform/config/map/dataviews'

import { VESSEL_PROFILE_DATAVIEWS_INSTANCES } from 'data/map/default-workspaces/context-layers'
import { LIBRARY_LAYERS } from 'data/map/layer-library'
import { selectTracksDatasets } from 'features/_map/datasets/datasets.selectors'
import { selectAllDatasets, selectDatasetsStatus } from 'features/_map/datasets/datasets.slice'
import { getVesselTrackDatasetIds } from 'features/_map/datasets/datasets.utils'
import {
  dataviewHasVesselGroupId,
  findRelatedVesselDataview,
  getHasVesselProfileInstance,
  getVesselDataviewInstance,
  getVesselDataviewInstanceDatasetConfig,
  getVesselEncounterTrackDataviewInstance,
  PORT_VISITS_REPORT_DATAVIEW_ID,
} from 'features/_map/dataviews/dataviews.utils'
import { selectWorkspaceDataviewInstancesMerged } from 'features/_map/dataviews/selectors/dataviews.merged.selectors'
import { selectVesselTemplateDataviews } from 'features/_map/dataviews/selectors/dataviews.static.selectors'
import { getNextColor } from 'features/_map/workspace/workspace.utils'
import {
  getVesselGroupActivityDataviewInstance,
  getVesselGroupActivityFilters,
  getVesselGroupDataviewInstance,
  getVesselGroupEventsDataviewInstance,
  isVesselGroupReportDataview,
} from 'features/_reports/report-vessel-group/vessel-group-report.dataviews'
import {
  selectVGRFishingDataview,
  selectVGRPresenceDataview,
} from 'features/_reports/report-vessel-group/vessel-group-report.dataviews.selectors'
import { REPORT_EVENTS_GRAPH_DATAVIEW_AREA_SLUGS } from 'features/_reports/reports.config'
import {
  selectPortReportDatasetId,
  selectReportCategorySelector,
  selectReportComparisonDataviewIds,
  selectReportEventsGraph,
} from 'features/_reports/reports.config.selectors'
import type {
  ReportActivitySubCategory,
  ReportEventsSubCategory,
} from 'features/_reports/reports.types'
import {
  selectCurrentVesselEvent,
  selectVesselInfoData,
} from 'features/_vessels/vessel/selectors/vessel.selectors'
import { selectIncludeRelatedIdentities } from 'features/_vessels/vessel/vessel.config.selectors'
import {
  getRelatedIdentityVesselIds,
  getVesselProperty,
} from 'features/_vessels/vessel/vessel.utils'
import {
  selectIsAnyVesselLocation,
  selectIsPortReportLocation,
  selectIsVesselGroupReportLocation,
  selectIsVesselLocation,
  selectReportPortId,
  selectReportVesselGroupId,
  selectVesselId,
} from 'router/routes.selectors'
import { AsyncReducerStatus } from 'utils/async-slice'

const REPORT_EVENTS_GRAPH_AREA_DATAVIEW_ID = `report-event-graph-area`
const COMPARISON_INJECTED_DATAVIEW_ORIGIN = 'comparison'
const EVENTS_REPORT_SUBCATEGORIES: ReportEventsSubCategory[] = [
  EventTypes.Encounter,
  EventTypes.Loitering,
  EventTypes.Gap,
  EventTypes.Port,
]

export const selectVesselProfileDataviewInstancesInjected = createSelector(
  [
    selectWorkspaceDataviewInstancesMerged,
    selectVesselTemplateDataviews,
    selectIsAnyVesselLocation,
    selectIsVesselLocation,
    selectCurrentVesselEvent,
    selectVesselId,
    selectVesselInfoData,
    selectTracksDatasets,
    selectIncludeRelatedIdentities,
  ],
  (
    workspaceDataviewInstancesMerged,
    vesselTemplateDataviews,
    isAnyVesselLocation,
    isVesselLocation,
    currentVesselEvent,
    vesselId,
    vesselInfoData,
    trackDatasets,
    includeRelatedIdentities
  ): UrlDataviewInstance[] | undefined => {
    if (!workspaceDataviewInstancesMerged) {
      return [] as UrlDataviewInstance[]
    }
    const dataviewInstancesInjected = [] as UrlDataviewInstance[]
    const hasCurrentEvent = isAnyVesselLocation && currentVesselEvent
    const eventStartDateTime = hasCurrentEvent
      ? getUTCDateTime(currentVesselEvent.start)
      : undefined
    const eventEndDateTime = hasCurrentEvent ? getUTCDateTime(currentVesselEvent.end) : undefined
    if (isAnyVesselLocation) {
      const existingDataviewInstance =
        workspaceDataviewInstancesMerged?.find(({ id }) => vesselId && id?.includes(vesselId)) ||
        (includeRelatedIdentities
          ? findRelatedVesselDataview(
              workspaceDataviewInstancesMerged,
              vesselId,
              vesselInfoData?.info
            )
          : undefined)
      if (!existingDataviewInstance && vesselInfoData?.identities) {
        const { trackRealTime } = getVesselTrackDatasetIds(vesselInfoData.dataset, trackDatasets)
        const vesselDatasets = {
          info: vesselInfoData.info,
          track: vesselInfoData.track,
          trackRealTime,
          ...(vesselInfoData?.events?.length && {
            events: vesselInfoData?.events,
          }),
          relatedVesselIds: getRelatedIdentityVesselIds(vesselInfoData),
        }
        const currentColors = (workspaceDataviewInstancesMerged || []).flatMap((dv) =>
          getIsVesselDataviewInstanceId(dv.id) ? dv.config?.color || [] : []
        )
        const nextColor = getNextColor('line', currentColors)
        const dataviewInstance = getVesselDataviewInstance({
          vessel: { id: vesselId, ssvid: getVesselProperty(vesselInfoData, 'ssvid') },
          datasets: vesselDatasets,
          highlightEventStartTime: eventStartDateTime?.toMillis(),
          highlightEventEndTime: eventEndDateTime?.toMillis(),
          dataviewTemplates: vesselTemplateDataviews,
          color: nextColor?.value,
        })
        if (dataviewInstance) {
          const datasetsConfig: DataviewDatasetConfig[] = getVesselDataviewInstanceDatasetConfig(
            vesselId,
            dataviewInstance.config || {}
          )
          dataviewInstancesInjected.push({ ...dataviewInstance, datasetsConfig })
        }
      }

      if (hasCurrentEvent && currentVesselEvent.type === EventTypes.Encounter) {
        const encounterVesselId = currentVesselEvent.encounter?.vessel.id
        const isEncounterInstanceInWorkspace = getHasVesselProfileInstance({
          dataviews: workspaceDataviewInstancesMerged!,
          vesselId: encounterVesselId!,
          origin: 'vesselProfile',
        })
        if (encounterVesselId && vesselInfoData?.track && !isEncounterInstanceInWorkspace) {
          const encounterTrackDataviewInstance = getVesselEncounterTrackDataviewInstance({
            vesselId: encounterVesselId,
            vesselName: currentVesselEvent.encounter?.vessel?.name,
            track: vesselInfoData.track,
            start: eventStartDateTime!.minus({ month: 1 }).toMillis(),
            end: eventEndDateTime!.plus({ month: 1 }).toMillis(),
            highlightEventStartTime: eventStartDateTime!.toMillis(),
            highlightEventEndTime: eventEndDateTime!.toMillis(),
          })
          dataviewInstancesInjected.push(encounterTrackDataviewInstance)
        }
      }

      if (isVesselLocation) {
        VESSEL_PROFILE_DATAVIEWS_INSTANCES.forEach((dataviewInstance) => {
          if (!dataviewInstancesInjected.find(({ id }) => id === dataviewInstance.id)) {
            dataviewInstancesInjected.push({ ...dataviewInstance })
          }
        })
      }
    }

    return dataviewInstancesInjected.map((d) => ({ ...d, injected: true }))
  }
)

export const selectVGRDataviewInstancesInjected = createSelector(
  [
    selectWorkspaceDataviewInstancesMerged,
    selectIsVesselGroupReportLocation,
    selectReportCategorySelector,
    selectReportVesselGroupId,
    selectVGRPresenceDataview,
    selectVGRFishingDataview,
    selectAllDatasets,
  ],
  (
    workspaceDataviewInstancesMerged,
    isVesselGroupReportLocation,
    reportCategory,
    reportVesselGroupId,
    presenceDataview,
    fishingDataview,
    allDatasets
  ): UrlDataviewInstance[] | undefined => {
    if (!workspaceDataviewInstancesMerged) {
      return [] as UrlDataviewInstance[]
    }
    const dataviewInstancesInjected = [] as UrlDataviewInstance[]
    // What the user changed within the report prevails over the injected config
    const mergeUrlDataviewInstance = (dataviewInstance: UrlDataviewInstance) => {
      const urlDataviewInstance = workspaceDataviewInstancesMerged.find(
        ({ id }) => id === dataviewInstance.id
      )
      return urlDataviewInstance
        ? mergeWorkspaceUrlDataviewInstances([dataviewInstance], [urlDataviewInstance])![0]
        : dataviewInstance
    }
    if (isVesselGroupReportLocation) {
      const { dataviewSlug: presenceDataviewSlug, datasets: vesselGroupPresenceDatasets } =
        presenceDataview
      const { dataviewSlug: fishingDataviewSlug, datasets: vesselGroupFishingDatasets } =
        fishingDataview
      let vesselGroupDataviewInstance = workspaceDataviewInstancesMerged?.find(
        (dataview) =>
          dataviewHasVesselGroupId(dataview, reportVesselGroupId) &&
          // The filters changed within the report are stored in the url with the same vessel group
          !isVesselGroupReportDataview(dataview.id)
      )
      if (!vesselGroupDataviewInstance) {
        vesselGroupDataviewInstance = getVesselGroupDataviewInstance(
          reportVesselGroupId,
          vesselGroupPresenceDatasets,
          presenceDataviewSlug
        )
        if (vesselGroupDataviewInstance) {
          dataviewInstancesInjected.push(vesselGroupDataviewInstance)
        }
      }
      if (reportCategory === 'activity') {
        const supportsPresence = vesselGroupPresenceDatasets.length > 0
        const activityReportSubCategories: ReportActivitySubCategory[] = supportsPresence
          ? ['fishing', 'presence']
          : ['fishing']
        activityReportSubCategories.forEach((category) => {
          const datasets =
            category === 'presence' ? vesselGroupPresenceDatasets : vesselGroupFishingDatasets
          const activitySubcategoryInstance = getVesselGroupActivityDataviewInstance({
            vesselGroupId: reportVesselGroupId,
            color: vesselGroupDataviewInstance?.config?.color,
            colorRamp: vesselGroupDataviewInstance?.config?.colorRamp as ColorRampId,
            activityType: category,
            presenceDataviewId: presenceDataviewSlug,
            fishingDataviewId: fishingDataviewSlug,
            datasets,
            ...getVesselGroupActivityFilters(
              vesselGroupDataviewInstance?.category === DataviewCategory.VesselGroups
                ? vesselGroupDataviewInstance.config
                : undefined,
              datasets,
              allDatasets
            ),
          })
          if (activitySubcategoryInstance) {
            dataviewInstancesInjected.push(mergeUrlDataviewInstance(activitySubcategoryInstance))
          }
        })
      }
      if (reportCategory === 'events') {
        EVENTS_REPORT_SUBCATEGORIES.forEach((category) => {
          const eventsDataviewInstance = getVesselGroupEventsDataviewInstance(
            reportVesselGroupId,
            category
          )
          if (eventsDataviewInstance) {
            dataviewInstancesInjected.push(mergeUrlDataviewInstance(eventsDataviewInstance))
          }
        })
      }
    }
    return dataviewInstancesInjected.map((d) => ({ ...d, injected: true }))
  }
)

// Primitive on purpose to avoid re-runs on every dataset slice change.
// undefined while the dataset is still loading, so the port visits instance waits for it instead of
// requesting the template's default dataset first and swapping once the real one arrives.
const selectHasPortReportEventsDataset = createSelector(
  [selectPortReportDatasetId, selectAllDatasets, selectDatasetsStatus],
  (portReportDatasetId, datasets, datasetsStatus): boolean | undefined => {
    if (!portReportDatasetId) {
      return false
    }
    const dataset = datasets.find((d) => d.id === portReportDatasetId)
    if (dataset) {
      return dataset.type === DatasetTypes.Events
    }
    const isLoading =
      datasetsStatus === AsyncReducerStatus.Idle || datasetsStatus === AsyncReducerStatus.Loading
    return isLoading ? undefined : false
  }
)

// Inject dataviews on the fly for reports and vessel profile
// Also for the vessel profile encounter events to see encountered vessel track
export const selectPortReportDataviewInstancesInjected = createSelector(
  [
    selectWorkspaceDataviewInstancesMerged,
    selectIsPortReportLocation,
    selectReportPortId,
    selectPortReportDatasetId,
    selectHasPortReportEventsDataset,
  ],
  (
    workspaceDataviewInstancesMerged,
    isPortReportLocation,
    reportPortId,
    portReportDatasetId,
    isPortVisitsDataset
  ): UrlDataviewInstance[] | undefined => {
    if (!workspaceDataviewInstancesMerged) {
      return [] as UrlDataviewInstance[]
    }
    const dataviewInstancesInjected = [] as UrlDataviewInstance[]

    if (isPortReportLocation) {
      let footprintDataviewInstance = workspaceDataviewInstancesMerged?.find(
        (dataview) => dataview.id === PORTS_FOOTPRINT_GLOBAL_DATAVIEW_SLUG
      )
      if (footprintDataviewInstance) {
        footprintDataviewInstance.config = {
          ...footprintDataviewInstance.config,
          filters: {
            ...footprintDataviewInstance.config?.filters,
            gfw_id: [reportPortId],
          },
        }
      } else {
        footprintDataviewInstance = {
          id: `${PORTS_FOOTPRINT_GLOBAL_DATAVIEW_SLUG}-${Date.now()}`,
          dataviewId: PORTS_FOOTPRINT_GLOBAL_DATAVIEW_SLUG,
          config: {
            pickable: false,
            visible: true,
            filters: {
              port_id: [reportPortId],
            },
          },
        }
      }
      dataviewInstancesInjected.push(footprintDataviewInstance)

      const hasPortVisitDataviewInstance = workspaceDataviewInstancesMerged?.some(
        (dataview) =>
          !dataview.deleted &&
          dataview.config?.visible &&
          dataview.dataviewId === CLUSTER_PORT_VISIT_EVENTS_DATAVIEW_SLUG
      )
      if (!hasPortVisitDataviewInstance && isPortVisitsDataset !== undefined) {
        const portVisitDataviewInstance: UrlDataviewInstance = {
          id: PORT_VISITS_REPORT_DATAVIEW_ID,
          category: DataviewCategory.Events,
          config: {
            visible: true,
            color: '#9AEEFF',
            clusterMaxZoomLevels: { default: 20 },
            filters: {
              port_id: reportPortId,
            },
          },
          dataviewId: CLUSTER_PORT_VISIT_EVENTS_DATAVIEW_SLUG,
          ...(isPortVisitsDataset && {
            datasetsConfig: [
              {
                params: [],
                endpoint: EndpointId.ClusterTiles,
                datasetId: portReportDatasetId!,
              },
            ],
          }),
        }
        dataviewInstancesInjected.push(portVisitDataviewInstance)
      }
    }
    return dataviewInstancesInjected.map((d) => ({ ...d, injected: true }))
  }
)

// Inject the dataview instance for the events graph report by area
export const selectAreaReportDataviewInstancesInjected = createSelector(
  [
    selectWorkspaceDataviewInstancesMerged,
    selectReportCategorySelector,
    selectReportEventsGraph,
    selectReportComparisonDataviewIds,
  ],
  (
    workspaceDataviewInstancesMerged,
    reportCategory,
    reportEventsGraph,
    reportComparisonDataviewIds
  ): UrlDataviewInstance[] | undefined => {
    if (!workspaceDataviewInstancesMerged) {
      return [] as UrlDataviewInstance[]
    }
    const dataviewInstancesInjected = [] as UrlDataviewInstance[]
    const reportAreaDataviewId =
      REPORT_EVENTS_GRAPH_DATAVIEW_AREA_SLUGS[
        reportEventsGraph as keyof typeof REPORT_EVENTS_GRAPH_DATAVIEW_AREA_SLUGS
      ]
    if (reportCategory === 'events' && reportAreaDataviewId) {
      const contextDataviewInstance: UrlDataviewInstance = {
        id: REPORT_EVENTS_GRAPH_AREA_DATAVIEW_ID,
        dataviewId: reportAreaDataviewId,
        config: {
          visible: true,
        },
      }
      dataviewInstancesInjected.push(contextDataviewInstance)
    }
    if (reportComparisonDataviewIds?.compare) {
      const mainLayer = workspaceDataviewInstancesMerged?.find(
        (dataview) => dataview.id === reportComparisonDataviewIds.main
      )
      const compareLayer = LIBRARY_LAYERS?.find(
        (l) => l.id === reportComparisonDataviewIds.compare?.split(LAYER_LIBRARY_ID_SEPARATOR)[0]
      )
      const areLayersSameColor = mainLayer?.config?.color === compareLayer?.config?.color
      const nextColor = getNextColor('fill', [mainLayer?.config?.color as string])
      if (compareLayer) {
        const compareDataviewInstance = {
          id: reportComparisonDataviewIds.compare,
          origin: COMPARISON_INJECTED_DATAVIEW_ORIGIN,
          category: compareLayer?.category,
          dataviewId: compareLayer?.dataviewId,
          datasetsConfig: compareLayer?.datasetsConfig,
          config: {
            ...(compareLayer?.config && { ...compareLayer?.config }),
            visible: true,
            color: areLayersSameColor ? nextColor.value : compareLayer?.config?.color,
            colorRamp: areLayersSameColor ? nextColor.id : compareLayer?.config?.colorRamp,
          },
        } as UrlDataviewInstance
        dataviewInstancesInjected.push(compareDataviewInstance)
      }
    }

    return dataviewInstancesInjected.map((d) => ({ ...d, injected: true }))
  }
)

// Inject dataviews on the fly for reports and vessel profile
// Also for the vessel profile encounter events to see encountered vessel track
export const selectDataviewInstancesInjected = createSelector(
  [
    selectVesselProfileDataviewInstancesInjected,
    selectVGRDataviewInstancesInjected,
    selectPortReportDataviewInstancesInjected,
    selectAreaReportDataviewInstancesInjected,
  ],
  (
    vesselProfileDataviewInstancesInjected = [],
    vgrDataviewInstancesInjected = [],
    portReportDataviewInstancesInjected = [],
    areaReportDataviewInstancesInjected = []
  ): UrlDataviewInstance[] | undefined => {
    return [
      ...vesselProfileDataviewInstancesInjected,
      ...vgrDataviewInstancesInjected,
      ...portReportDataviewInstancesInjected,
      ...areaReportDataviewInstancesInjected,
    ]
  }
)

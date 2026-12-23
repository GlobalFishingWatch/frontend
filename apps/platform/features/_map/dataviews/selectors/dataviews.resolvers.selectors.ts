import { createSelector } from '@reduxjs/toolkit'
import { uniqBy } from 'es-toolkit'

import type { IdentityVessel, Locale, Resource } from '@globalfishingwatch/api-types'
import { DatasetTypes, DataviewCategory } from '@globalfishingwatch/api-types'
import { getUTCDateTime } from '@globalfishingwatch/data-transforms/dates'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import {
  getIsVesselDataviewInstanceId,
  getResources,
  getVesselDataviewInstanceId,
  resolveDataviewDatasetResource,
  resolveDataviews,
  resolveTrackDataviewsDatasetsConfig,
  selectResources,
} from '@globalfishingwatch/dataviews-client'
import { BASEMAP_LABELS_DATAVIEW_SLUG } from '@platform/config/map/dataviews'

import { selectAllDatasets, selectDeprecatedDatasets } from 'features/_map/datasets/datasets.slice'
import { selectAllDataviews } from 'features/_map/dataviews/dataviews.slice'
import {
  findRelatedVesselDataview,
  isDataviewDeprecated,
  isDataviewInTimeMode,
  resolveVesselDataviewInstance,
  withLonglineSetsEvents,
} from 'features/_map/dataviews/dataviews.utils'
import { selectDataviewInstancesInjected } from 'features/_map/dataviews/selectors/dataviews.injected.selectors'
import { selectWorkspaceDataviewInstancesMerged } from 'features/_map/dataviews/selectors/dataviews.merged.selectors'
import { selectHighlightedTime } from 'features/_map/timebar/timebar.slice'
import { selectTimeMode } from 'features/_map/workspace/workspace.selectors'
import { selectIsGuestUser, selectUserLanguage } from 'features/_user/selectors/user.selectors'
import { selectAllVesselGroups } from 'features/_user/vessel-groups/vessel-groups.slice'
import { selectTrackCorrectionVesselDataviewId } from 'features/_vessels/track-correction/track-correction.slice'
import { selectCurrentVesselEvent } from 'features/_vessels/vessel/selectors/vessel.selectors'
import { selectLonglineSetsOnMap } from 'features/_vessels/vessel/vessel.config.selectors'
import { getVesselProperty } from 'features/_vessels/vessel/vessel.utils'
import { COLOR_SECONDARY_BLUE } from 'features/app/app.config'
import { selectTrackThinningConfig } from 'features/data/resources/resources.selectors.thinning'
import { FAKE_VESSEL_NAME, selectDebugOptions } from 'features/debug/debug.slice'
import { isMigramarDataview } from 'features/migramar/migramar.utils'
import {
  selectIsAnyVesselLocation,
  selectTrackCorrectionId,
  selectUrlDataviewInstancesOrder,
  selectVesselId,
} from 'router/routes.selectors'
import { formatInfoField } from 'utils/info'
import { createDeepEqualSelector } from 'utils/selectors'

const EMPTY_ARRAY: [] = []

export const selectDataviewInstancesMerged = createDeepEqualSelector(
  [selectWorkspaceDataviewInstancesMerged, selectDataviewInstancesInjected],
  (
    dataviewInstances = EMPTY_ARRAY,
    injectedDataviewInstances = EMPTY_ARRAY
  ): UrlDataviewInstance[] | undefined => {
    return [...dataviewInstances, ...injectedDataviewInstances]
  }
)

export const selectDataviewInstancesMergedOrdered = createSelector(
  [selectDataviewInstancesMerged, selectUrlDataviewInstancesOrder],
  (dataviewInstances = [], dataviewInstancesOrder): UrlDataviewInstance[] => {
    if (!dataviewInstancesOrder || !dataviewInstancesOrder.length) {
      return dataviewInstances
    }
    const dataviewInstancesOrdered = dataviewInstances.sort(
      (a, b) => dataviewInstancesOrder.indexOf(a.id) - dataviewInstancesOrder.indexOf(b.id)
    )
    return [...dataviewInstancesOrdered]
  }
)

// Returns highlightedTime only when track correction is active to avoid
// recomputing the entire dataview resolver on every timebar mousemove.
const selectHighlightedTimeForTrackCorrection = createSelector(
  [selectTrackCorrectionVesselDataviewId, selectTrackCorrectionId, selectHighlightedTime],
  (trackCorrectionVesselDataviewId, trackCorrectionId, highlightedTime) => {
    if (!trackCorrectionVesselDataviewId || trackCorrectionId === 'new') {
      return undefined
    }
    return highlightedTime
  }
)

export const selectAllDataviewInstancesResolved = createSelector(
  [
    selectTimeMode,
    selectDataviewInstancesMergedOrdered,
    selectAllDataviews,
    selectAllDatasets,
    selectAllVesselGroups,
    selectTrackThinningConfig,
    selectIsGuestUser,
    selectTrackCorrectionVesselDataviewId,
    selectTrackCorrectionId,
    selectHighlightedTimeForTrackCorrection,
    selectDeprecatedDatasets,
    selectUserLanguage,
    selectLonglineSetsOnMap,
    selectVesselId,
  ],
  (
    timeMode,
    dataviewInstances,
    dataviews,
    datasets,
    vesselGroups,
    trackThinningZoomConfig,
    guestUser,
    trackCorrectionVesselDataviewId,
    trackCorrectionId,
    highlightedTime,
    deprecatedDatasets,
    language,
    longlineSetsOnMap,
    vesselId
  ): UrlDataviewInstance[] | undefined => {
    if (!dataviews?.length || !datasets?.length || !dataviewInstances?.length) {
      return EMPTY_ARRAY
    }

    const dataviewInstancesWithDatasetConfig = dataviewInstances.map((dataviewInstance) =>
      dataviewInstance && getIsVesselDataviewInstanceId(dataviewInstance.id)
        ? resolveVesselDataviewInstance(dataviewInstance, {
            datasets,
            dataviews,
            trackThinningZoomConfig,
          })
        : dataviewInstance
    )

    const dataviewInstancesResolved = resolveDataviews(
      dataviewInstancesWithDatasetConfig,
      dataviews,
      datasets,
      vesselGroups
    )
    const vesselInstanceId = getVesselDataviewInstanceId(vesselId)
    const longlineVesselDataviewInstanceId =
      longlineSetsOnMap && vesselId
        ? (
            dataviewInstancesResolved.find(({ id }) => id === vesselInstanceId) ||
            findRelatedVesselDataview(dataviewInstancesResolved, vesselId)
          )?.id
        : undefined

    const dataviewInstancesResolvedWithConfigInjected = dataviewInstancesResolved.map(
      (dataview) => {
        if (dataview.id === longlineVesselDataviewInstanceId) {
          return withLonglineSetsEvents(dataview, datasets)
        }
        if (dataview.id === trackCorrectionVesselDataviewId) {
          return {
            ...dataview,
            config: {
              ...(dataview.config || {}),
              showVesselIcon: false,
              ...(trackCorrectionId !== 'new' &&
                highlightedTime && {
                  showVesselIcon: true,
                }),
            },
          }
        }
        if (isMigramarDataview(dataview)) {
          return { ...dataview, config: { ...dataview.config, color: COLOR_SECONDARY_BLUE } }
        }
        if (dataview.slug === BASEMAP_LABELS_DATAVIEW_SLUG && language) {
          return {
            ...dataview,
            config: {
              ...(dataview.config || {}),
              locale: language as Locale,
            },
          }
        }
        return dataview
      }
    )
    const dataviewInstancesResolvedExtended = resolveTrackDataviewsDatasetsConfig(
      dataviewInstancesResolvedWithConfigInjected,
      // Guest users can't load vessel tracks or events and get a different vessel info response
      { vesselTracksAndEventsAllowed: !guestUser, infoCache: !guestUser }
    )
    const dataviewInstancesResolvedExtendedUniq = uniqBy(
      dataviewInstancesResolvedExtended,
      (d) => d.id
    )
    if (dataviewInstancesResolvedExtendedUniq.length !== dataviewInstancesResolvedExtended.length) {
      console.warn(
        'Duplicated dataview instance ids:',
        dataviewInstancesResolvedExtended
          .filter((d, index, self) => self.findIndex((t) => t.id === d.id) !== index)
          .map((d) => d.id)
          .join(', '),
        dataviewInstancesResolvedExtended
      )
    }
    const dataviewInstancesResolvedExtendedUniqDeprecated =
      dataviewInstancesResolvedExtendedUniq.map((dataview) => {
        return {
          ...dataview,
          deprecated: dataview.deprecated ?? isDataviewDeprecated(dataview, deprecatedDatasets),
        }
      })

    return dataviewInstancesResolvedExtendedUniqDeprecated.filter((d) =>
      isDataviewInTimeMode(d, timeMode)
    )
  }
)

/**
 * Calls getResources to prepare track dataviews' info resources
 */
export const selectDataviewsResources = createSelector(
  [selectAllDataviewInstancesResolved],
  (dataviewInstances) => {
    return getResources(dataviewInstances || [])
  }
)

const defaultDataviewResolved: UrlDataviewInstance[] = []
export const selectDataviewInstancesResolved = createDeepEqualSelector(
  [
    selectDataviewsResources,
    selectResources,
    selectIsAnyVesselLocation,
    selectCurrentVesselEvent,
    selectDebugOptions,
  ],
  (dataviewsResources, resources, isAnyVesselLocation, currentVesselEvent, debugOptions) => {
    if (!dataviewsResources?.dataviews) {
      return defaultDataviewResolved
    }
    const hasCurrentEvent = isAnyVesselLocation && currentVesselEvent
    const dataviews = dataviewsResources.dataviews.map((dataview) => {
      if (dataview.category !== DataviewCategory.Vessels) {
        return dataview
      }
      const { url } = resolveDataviewDatasetResource(dataview, DatasetTypes.Vessels)
      const infoResource: Resource<IdentityVessel> = resources[url]
      if (!infoResource || !infoResource.data) {
        return dataview
      }
      return {
        ...dataview,
        config: {
          ...dataview.config,
          name: debugOptions?.hideVesselNames
            ? FAKE_VESSEL_NAME
            : formatInfoField(
                getVesselProperty(infoResource.data as IdentityVessel, 'shipname'),
                'shipname'
              ),
          ...(hasCurrentEvent && {
            highlightEventStartTime: getUTCDateTime(currentVesselEvent.start).toISO()!,
            highlightEventEndTime: getUTCDateTime(currentVesselEvent.end).toISO()!,
          }),
        },
      } as UrlDataviewInstance
    })
    return dataviews as UrlDataviewInstance[]
  }
)

import { createSelector } from '@reduxjs/toolkit'

import type { DataviewInstance } from '@globalfishingwatch/api-types'
import { DatasetTypes, DataviewCategory, DataviewType } from '@globalfishingwatch/api-types'
import { DATASET_VERSION_SEPARATOR } from '@globalfishingwatch/datasets-client/constants'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import {
  getIsEncounteredVesselDataviewInstanceId,
  getIsVesselDataviewInstanceId,
  getVesselDataviewInstanceId,
} from '@globalfishingwatch/dataviews-client'
import { CLUSTER_PORT_VISIT_EVENTS_DATAVIEW_SLUG } from '@platform/config/map/dataviews'

import { REPORT_ONLY_VISIBLE_LAYERS } from 'data/map/config'
import { findRelatedVesselDataview } from 'features/_map/dataviews/dataviews.utils'
import {
  getReportCategoryFromDataview,
  getReportSubCategoryFromDataview,
} from 'features/_reports/report-dataview-category.utils'
import {
  getReportVesselGroupVisibleDataviews,
  isVesselGroupActivityDataview,
} from 'features/_reports/report-vessel-group/vessel-group-report.dataviews'
import { selectReportComparisonDataviewIds } from 'features/_reports/reports.config.selectors'
import { selectReportCategory, selectReportSubCategory } from 'features/_reports/reports.selectors'
import { ReportCategory } from 'features/_reports/reports.types'
import { selectCurrentVesselEvent } from 'features/_vessels/vessel/selectors/vessel.selectors'
import { selectVesselDatasetId } from 'features/_vessels/vessel/vessel.config.selectors'
import { getDatasetSourceTranslated } from 'features/i18n/utils.datasets'
import {
  selectIsAnyReportLocation,
  selectIsAnyVesselLocation,
  selectIsPortReportLocation,
  selectIsVesselGroupReportLocation,
  selectReportVesselGroupId,
  selectVesselId,
} from 'router/routes.selectors'
import { createDeepEqualSelector } from 'utils/selectors'

import {
  selectAllDataviewInstancesResolved,
  selectDataviewInstancesMerged,
  selectDataviewInstancesResolved,
} from './dataviews.resolvers.selectors'

export const findVesselProfileDataviewInstance = (
  dataviewInstances: (DataviewInstance | UrlDataviewInstance)[],
  vesselId: string,
  vesselDatasetId: string
) => {
  if (dataviewInstances?.length && vesselId) {
    const vesselProfileDataviewInstances = (dataviewInstances || [])?.filter(
      ({ id }) => vesselId && id && id.includes(vesselId)
    )
    if (vesselProfileDataviewInstances.length === 1) {
      return vesselProfileDataviewInstances[0]
    }
    if (!vesselProfileDataviewInstances.length) {
      return findRelatedVesselDataview(
        dataviewInstances as UrlDataviewInstance[],
        vesselId,
        vesselDatasetId
      )
    }
    // A deprecated vessel and its latest copy can share the id version, but not the dataset
    const datasetMatches = vesselProfileDataviewInstances.filter(
      ({ config }) => config?.info === vesselDatasetId
    )
    if (datasetMatches.length === 1) {
      return datasetMatches[0]
    }
    const vesselDatasetIdVersion = vesselDatasetId.split(DATASET_VERSION_SEPARATOR)[1] as string
    const exactProfileDataviewInstanceMatch = vesselProfileDataviewInstances?.find(({ id }) => {
      return id === getVesselDataviewInstanceId(vesselId, vesselDatasetIdVersion)
    })
    if (exactProfileDataviewInstanceMatch) {
      return exactProfileDataviewInstanceMatch
    }
    // Returns the first vessel profile dataview instance that does not include the dataset version
    return vesselProfileDataviewInstances.find(({ id }) => !id.includes(DATASET_VERSION_SEPARATOR))
  }
}

export const selectDataviewInstancesResolvedVisible = createSelector(
  [
    selectReportComparisonDataviewIds,
    selectDataviewInstancesResolved,
    selectIsAnyReportLocation,
    selectReportCategory,
    selectReportSubCategory,
    selectIsAnyVesselLocation,
    selectVesselId,
    selectVesselDatasetId,
    selectCurrentVesselEvent,
    selectIsPortReportLocation,
    selectIsVesselGroupReportLocation,
    selectReportVesselGroupId,
  ],
  (
    reportComparisonDataviewIds,
    dataviews = [],
    isAnyReportLocation,
    reportCategory,
    reportSubCategory,
    isVesselLocation,
    vesselId,
    vesselDatasetId,
    currentVesselEvent,
    isPortReportLocation,
    isVesselGroupReportLocation,
    reportVesselGroupId
  ) => {
    const visibleDataviews = dataviews.filter((dataview) => dataview.config?.visible)
    if (isVesselLocation && vesselId !== undefined) {
      const filteredDataviews = visibleDataviews.filter(({ id, config, origin }) => {
        if (REPORT_ONLY_VISIBLE_LAYERS.includes(config?.type as DataviewType)) {
          return true
        }
        const vesselProfileDataviewInstance = findVesselProfileDataviewInstance(
          dataviews,
          vesselId,
          vesselDatasetId
        )
        const isSameVessel = id === vesselProfileDataviewInstance?.id
        const isVesselProfileOrigin = origin === 'vesselProfile'
        const isEncounterVesselTrack =
          id.includes(currentVesselEvent?.encounter?.vessel?.id || '') &&
          getIsEncounteredVesselDataviewInstanceId(id)
        return (
          config?.type === DataviewType.Track &&
          (isSameVessel || isVesselProfileOrigin || isEncounterVesselTrack)
        )
      })
      return filteredDataviews
    }
    if (isAnyReportLocation) {
      let reportDataviews = visibleDataviews
      if (isVesselGroupReportLocation && reportVesselGroupId !== undefined) {
        reportDataviews = getReportVesselGroupVisibleDataviews({
          dataviews: visibleDataviews,
          reportVesselGroupId,
          vesselGroupReportSection: reportCategory,
          vesselGroupReportSubSection: reportSubCategory,
        })
      }
      return reportDataviews.filter((dataview) => {
        if (reportComparisonDataviewIds?.compare === dataview.id) return true
        if (
          dataview.category === DataviewCategory.Activity ||
          dataview.category === DataviewCategory.Detections
        ) {
          if (isVesselGroupReportLocation) return false
          const matchesCategory = getReportCategoryFromDataview(dataview) === reportCategory
          const matchesSubcategory =
            getReportSubCategoryFromDataview(dataview) === reportSubCategory
          return matchesCategory && matchesSubcategory
        }
        if (dataview.category === DataviewCategory.VesselGroups) {
          // For vessel groups we can't match the category as we inject the category in the dataviews
          const matchesGroupActivityDataview = isVesselGroupActivityDataview(dataview.id)
          if (reportCategory === ReportCategory.Activity) {
            const matchesSubcategory =
              getReportSubCategoryFromDataview(dataview) === reportSubCategory
            return matchesGroupActivityDataview && matchesSubcategory
          } else if (
            reportCategory === ReportCategory.VesselGroup ||
            reportCategory === ReportCategory.VesselGroupInsights
          ) {
            return !matchesGroupActivityDataview
          }
          return false
        }
        if (dataview.category === DataviewCategory.Events) {
          if (isPortReportLocation) {
            return dataview.dataviewId === CLUSTER_PORT_VISIT_EVENTS_DATAVIEW_SLUG
          }
          const matchesSubcategory =
            getReportSubCategoryFromDataview(dataview) === reportSubCategory
          if (isVesselGroupReportLocation) {
            return matchesSubcategory && getIsVesselDataviewInstanceId(dataview.id)
          }
          return matchesSubcategory
        }
        if (dataview.category === DataviewCategory.Environment) {
          // Polygon environment layers (coral reefs, seagrasses…) stay visible as context
          if (REPORT_ONLY_VISIBLE_LAYERS.includes(dataview.config?.type as DataviewType)) {
            return true
          }
          const matchesCategory = getReportCategoryFromDataview(dataview) === reportCategory
          return matchesCategory
        }
        return true
      })
    }
    return visibleDataviews
  }
)

export const selectDeprecatedDataviewInstances = createSelector(
  [selectDataviewInstancesResolvedVisible],
  (dataviews) => {
    return dataviews?.filter((dataview) => dataview.deprecated)
  }
)

export const selectHasDeprecatedDataviewInstances = createSelector(
  [selectDeprecatedDataviewInstances],
  (dataviews) => {
    return dataviews !== undefined && dataviews.length > 0
  }
)

const selectDataviewInstancesByType = (type: DataviewType) => {
  return createSelector([selectDataviewInstancesResolved], (dataviews) => {
    return dataviews?.filter((dataview) => dataview.config?.type === type)
  })
}

export const selectTrackDataviews = selectDataviewInstancesByType(DataviewType.Track)
export const selectTimebarTrackDataviews = createSelector([selectTrackDataviews], (dataviews) => {
  return dataviews?.filter(
    (d) => d.config?.visible && !getIsEncounteredVesselDataviewInstanceId(d.id)
  )
})

export const selectUserTrackDataviews = createSelector([selectTrackDataviews], (dataviews) => {
  return dataviews?.filter(
    (dataview) =>
      !dataview.datasets ||
      (dataview.datasets?.[0]?.type === DatasetTypes.UserTracks &&
        dataview.category === DataviewCategory.User)
  )
})

export const selectActiveUserTrackDataviews = createSelector(
  [selectUserTrackDataviews],
  (dataviews) => dataviews?.filter((d) => d.config?.visible)
)

export const selectVesselsDataviews = createSelector([selectTrackDataviews], (dataviews) => {
  return dataviews?.filter(
    (dataview) =>
      !dataview.datasets ||
      (dataview.datasets?.[0]?.type !== DatasetTypes.UserTracks &&
        dataview.category === DataviewCategory.Vessels)
  )
})

export const selectTimebarVesselsDataviews = createSelector(
  [selectVesselsDataviews],
  (dataviews) => {
    return dataviews?.filter((d) => !getIsEncounteredVesselDataviewInstanceId(d.id))
  }
)

export const selectVesselProfileDataview = createDeepEqualSelector(
  [selectVesselsDataviews, selectVesselId, selectVesselDatasetId],
  (dataviews, vesselId, vesselDatasetId) =>
    findVesselProfileDataviewInstance(dataviews, vesselId, vesselDatasetId)
)

export const selectVesselProfileSource = createDeepEqualSelector(
  [selectVesselProfileDataview],
  (vesselProfileDataview) => {
    return getDatasetSourceTranslated(vesselProfileDataview?.datasets)
  }
)

export const selectVesselProfileDataviewIntance = createDeepEqualSelector(
  [selectDataviewInstancesMerged, selectVesselId, selectVesselDatasetId],
  (dataviewsInstances = [], vesselId, vesselDatasetId) => {
    return findVesselProfileDataviewInstance(dataviewsInstances, vesselId, vesselDatasetId)
  }
)

export const selectVesselProfileDataviewIntanceResolved = createDeepEqualSelector(
  [selectAllDataviewInstancesResolved, selectVesselId, selectVesselDatasetId],
  (dataviewsInstances = [], vesselId, vesselDatasetId) => {
    return findVesselProfileDataviewInstance(dataviewsInstances, vesselId, vesselDatasetId)
  }
)

export const selectVesselProfileColor = createSelector(
  [selectVesselProfileDataview],
  (dataview) => dataview?.config?.color
)

export const selectActiveTrackDataviews = createDeepEqualSelector(
  [selectTrackDataviews, selectIsAnyVesselLocation, selectVesselId, selectVesselProfileDataview],
  (dataviews, isAnyVesselLocation, vesselId, vesselProfileDataview) => {
    return dataviews?.filter(({ config, id, origin }) => {
      if (isAnyVesselLocation) {
        return (
          (id === getVesselDataviewInstanceId(vesselId) ||
            id === vesselProfileDataview?.id ||
            origin === 'vesselProfile') &&
          config?.visible
        )
      }
      return config?.visible
    })
  }
)

// Vessels without a track dataset (e.g. guest users) have nothing to draw in the timebar
export const selectTimebarActiveTrackDataviews = createSelector(
  [selectActiveTrackDataviews],
  (dataviews) => {
    return dataviews?.filter(
      ({ id, datasets }) =>
        !getIsVesselDataviewInstanceId(id) ||
        datasets?.some(({ type }) => type === DatasetTypes.Tracks)
    )
  }
)

export const selectVectorDataviews = selectDataviewInstancesByType(DataviewType.FourwingsVector)
export const selectActiveVectorDataviews = createDeepEqualSelector(
  [selectVectorDataviews],
  (dataviews) => {
    return dataviews?.filter((dv) => dv.config?.visible)
  }
)

export const selectHasVectorDataviews = createSelector(
  [selectActiveVectorDataviews],
  (vectorDataviews) => {
    return vectorDataviews?.length > 0
  }
)

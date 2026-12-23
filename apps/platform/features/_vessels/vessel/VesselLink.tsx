import { Fragment, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useDispatch, useSelector } from 'react-redux'
import { Link } from '@tanstack/react-router'

import type { Dataview, DataviewConfigVessel, EventType } from '@globalfishingwatch/api-types'
import { VesselIdentitySourceEnum } from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { getIsEncounteredVesselDataviewInstanceId } from '@globalfishingwatch/dataviews-client'
import { Tooltip } from '@globalfishingwatch/ui-components'
import { DEFAULT_WORKSPACE_CATEGORY } from '@platform/config/map/workspaces'
import { ROUTE_PATHS } from '@platform/config/routes'
import { VESSEL_PROFILE_LINK_TESTID } from '@platform/config/selectors/vessels'

import {
  findRelatedVesselDataview,
  getVesselDataviewInstance,
} from 'features/_map/dataviews/dataviews.utils'
import { selectVesselsDataviews } from 'features/_map/dataviews/selectors/dataviews.instances.selectors'
import { selectVesselTemplateDataviews } from 'features/_map/dataviews/selectors/dataviews.static.selectors'
import {
  selectCurrentWorkspaceCategory,
  selectCurrentWorkspaceId,
} from 'features/_map/workspace/workspace.selectors'
import { selectTrackCorrectionOpen } from 'features/_vessels/track-correction/track-selection.selectors'
import { selectVesselInfoDataId } from 'features/_vessels/vessel/selectors/vessel.selectors'
import { DEFAULT_VESSEL_IDENTITY_ID } from 'features/_vessels/vessel/vessel.config'
import type { VesselDataIdentity } from 'features/_vessels/vessel/vessel.slice'
import {
  resetVesselState,
  setVesselEventId,
  setVesselEventType,
  setVesselFitBoundsOnLoad,
} from 'features/_vessels/vessel/vessel.slice'
import { getVesselIdentityId } from 'features/_vessels/vessel/vessel.utils'
import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import {
  selectIsStandaloneSearchLocation,
  selectIsVesselLocation,
  selectLocationQuery,
  selectWorkspaceId as selectUrlWorkspaceId,
} from 'router/routes.selectors'
import type { QueryParams } from 'types'

import styles from './Vessel.module.css'

type VesselLinkProps = {
  children?: any
  className?: string
  datasetId?: string
  dataviewId?: string
  dataviewTemplateId?: Dataview['slug']
  dataviewConfig?: DataviewConfigVessel
  eventId?: string
  eventType?: EventType
  fitBounds?: boolean
  identity?: VesselDataIdentity
  onClick?: (e: MouseEvent, vesselId?: string) => void
  query?: Partial<Record<keyof QueryParams, string | number | string[]>>
  showTooltip?: boolean
  testId?: string
  tooltip?: React.ReactNode
  vesselId?: string
}
const VesselLink = ({
  children = '',
  className = '',
  datasetId,
  dataviewId,
  dataviewTemplateId,
  dataviewConfig,
  eventId,
  eventType,
  fitBounds = false,
  identity,
  onClick,
  query,
  showTooltip = true,
  testId = VESSEL_PROFILE_LINK_TESTID,
  tooltip,
  vesselId: vesselIdProp,
}: VesselLinkProps) => {
  const { t } = useTranslation()
  const workspaceId = useSelector(selectCurrentWorkspaceId)
  const urlWorkspaceId = useSelector(selectUrlWorkspaceId)
  const locationQuery = useSelector(selectLocationQuery)
  const isSearchLocation = useSelector(selectIsStandaloneSearchLocation)
  const isVesselLocation = useSelector(selectIsVesselLocation)
  const vesselInfoDataId = useSelector(selectVesselInfoDataId)
  const workspaceCategory = useSelector(selectCurrentWorkspaceCategory)
  const vesselDataviews = useSelector(selectVesselsDataviews)
  const vesselTemplateDataviews = useSelector(selectVesselTemplateDataviews)
  const dispatch = useDispatch()
  const vesselId = vesselIdProp || identity?.id
  const vesselDatasetId = datasetId || DEFAULT_VESSEL_IDENTITY_ID
  const standaloneLink = isSearchLocation || isVesselLocation
  const isTrackCorrectionOpen = useSelector(selectTrackCorrectionOpen)

  const onLinkClick = useCallback(
    (e: any) => {
      if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (vesselId !== vesselInfoDataId) {
          dispatch(resetVesselState())
        }
        if (eventId) {
          dispatch(setVesselEventId(eventId))
        }
        if (eventType) {
          dispatch(setVesselEventType(eventType))
        }
        // This needs to happen after dispatch resetVesselState so there is no override
        dispatch(setVesselFitBoundsOnLoad(fitBounds))
      }
      if (onClick) {
        onClick(e, vesselId)
        trackEvent({
          category: TrackCategory.SearchVessel,
          action: 'vessel profile link click',
          label: `vesselId: ${vesselId} | datasetId: ${datasetId} | source: ${identity?.sourceCode?.join(', ')}`,
        })
      }
    },
    [
      datasetId,
      dispatch,
      eventId,
      eventType,
      fitBounds,
      identity?.sourceCode,
      onClick,
      vesselId,
      vesselInfoDataId,
    ]
  )

  if (!vesselId) return children

  const vesselTrack = vesselDataviews.find(
    (instance) =>
      (!getIsEncounteredVesselDataviewInstanceId(instance.id) && instance.id.includes(vesselId)) ||
      instance.id === dataviewId
  )
  // A related identity is already drawn by its track, adding its own would duplicate the vessel
  const relatedTrack =
    !vesselTrack && String(query?.includeRelatedIdentities) !== 'false'
      ? findRelatedVesselDataview(vesselDataviews as UrlDataviewInstance[], vesselId, datasetId)
      : undefined
  const dataviewInstanceToUpdateId = (vesselTrack || relatedTrack)?.id

  let dataviewInstances = locationQuery?.dataviewInstances || []
  if (dataviewInstanceToUpdateId || dataviewTemplateId) {
    // When coming from a saved workspace the vessel instance might not be in the url yet
    const isInWorkspace =
      dataviewInstanceToUpdateId &&
      dataviewInstances?.some(({ id }: any) => id === dataviewInstanceToUpdateId)
    if (isInWorkspace) {
      dataviewInstances = dataviewInstances?.map((instance) => {
        const matches = instance.id === dataviewInstanceToUpdateId
        if (matches) {
          return {
            ...instance,
            config: {
              ...instance.config,
              visible: true,
            },
            deleted: false,
          }
        }
        return instance
      })
    } else if (relatedTrack) {
      // The injected track isn't in the url, the profile of the related identity injects its own
      if (!relatedTrack.injected) {
        dataviewInstances = [
          ...dataviewInstances,
          { id: relatedTrack.id, config: { visible: true }, deleted: false },
        ]
      }
    } else {
      const vesselDataviewInstance = getVesselDataviewInstance({
        vessel: { id: vesselId, ssvid: identity?.ssvid },
        datasets: { info: vesselDatasetId },
        dataviewTemplates: vesselTemplateDataviews,
        dataviewTemplateId,
        config: dataviewConfig,
      })
      dataviewInstances = [
        ...dataviewInstances,
        {
          ...vesselDataviewInstance,
          config: {
            ...vesselDataviewInstance.config,
            visible: true,
          },
        },
      ]
    }
  }

  const linkSearch = {
    ...locationQuery,
    // Clean search url when clicking on vessel link
    query: undefined,
    vesselDatasetId,
    ...(identity && {
      vesselIdentitySource: identity.identitySource,
      ...(identity.identitySource === VesselIdentitySourceEnum.SelfReported
        ? {
            vesselSelfReportedId: getVesselIdentityId(identity),
          }
        : { vesselRegistryId: getVesselIdentityId(identity) }),
    }),
    ...(query || {}),
    dataviewInstances,
  }

  const linkTo = standaloneLink ? ROUTE_PATHS.VESSEL : ROUTE_PATHS.WORKSPACE_VESSEL
  const linkParams = standaloneLink
    ? { vesselId }
    : {
        category: workspaceCategory || DEFAULT_WORKSPACE_CATEGORY,
        workspaceId: workspaceId || urlWorkspaceId || '',
        vesselId,
      }

  return isTrackCorrectionOpen ? (
    <Fragment>
      <Tooltip className={styles.linkTooltip} content={t((t) => t.vessel.exitTrackCorrection)}>
        <span>{children}</span>
      </Tooltip>
    </Fragment>
  ) : (
    <Link
      {...(testId && { 'data-testid': testId })}
      className={className}
      to={linkTo}
      params={linkParams}
      search={linkSearch as QueryParams}
      onClick={onLinkClick}
    >
      {showTooltip ? (
        <Tooltip
          className={styles.linkTooltip}
          content={tooltip || t((t) => t.vessel.clickToSeeMore)}
        >
          <span>{children}</span>
        </Tooltip>
      ) : (
        children
      )}
    </Link>
  )
}

export default VesselLink

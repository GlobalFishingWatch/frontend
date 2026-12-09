import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { useParams, useRouterState } from '@tanstack/react-router'

import { trackEvent as trackEventBase, useAnalyticsInit } from '@globalfishingwatch/react-hooks'

import { clientEnv } from 'data/env'
import { GOOGLE_MEASUREMENT_ID, GOOGLE_TAG_MANAGER_ID } from 'data/map/config'
import { selectIsGuestUser, selectUserData } from 'features/_user/selectors/user.selectors'
import { afterPageSettled } from 'features/app/after-page-settled'
import { mapRoutePathToType } from 'router/routes.utils'

const GOOGLE_ANALYTICS_DEBUG_MODE = clientEnv.VITE_GOOGLE_ANALYTICS_TEST_MODE

export enum TrackCategory {
  General = 'general',
  ActivityData = 'activity_data',
  Analysis = 'analysis',
  DataDownloads = 'data_downloads',
  EnvironmentalData = 'environmental_data',
  GlobalReports = 'global_reports',
  HelpHints = 'help_hints',
  I18n = 'internationalization',
  ReferenceLayer = 'reference_layer',
  SearchVessel = 'search_vessel',
  Timebar = 'timebar',
  Tracks = 'tracks',
  User = 'user',
  VesselGroups = 'vessel_groups',
  VesselGroupReport = 'vessel_group_report',
  VesselProfile = 'vessel_profile',
  WorkspaceManagement = 'workspace_management',
  MapInteraction = 'map_interaction',
}

export const trackEvent = trackEventBase<TrackCategory>

export const useAnalytics = () => {
  const { i18n } = useTranslation()
  const user = useSelector(selectUserData)
  const locationType = useRouterState({
    select: (state) => {
      const fullPath = state.matches[state.matches.length - 1]?.fullPath
      return fullPath ? mapRoutePathToType(fullPath) : undefined
    },
  })
  const { category: locationCategory } = useParams({ strict: false })
  const isGuestUser = useSelector(selectIsGuestUser)

  const { initialized, setConfig } = useAnalyticsInit({
    debugMode: GOOGLE_ANALYTICS_DEBUG_MODE,
    googleMeasurementId: GOOGLE_MEASUREMENT_ID,
    googleTagManagerId: GOOGLE_TAG_MANAGER_ID,
    deferInit: afterPageSettled,
  })

  useEffect(() => {
    if (initialized && locationType && (isGuestUser || (user && user.id))) {
      trackEvent({
        category: TrackCategory.General,
        action: 'general',
        other: {
          pagetype:
            locationType === 'WORKSPACES_LIST'
              ? locationType + ' (' + locationCategory + ')'
              : locationType,
          language: i18n.language,
          user_login_state: isGuestUser ? 'logged out' : 'Logged in',
          ...(!isGuestUser && {
            user_id: user?.id,
            // customer_email: user?.email,
            // customer_email_hashed: user?.email ? btoa(user.email) : '',
            organization_type: user?.organizationType,
            organization_type_hashed: user?.organizationType ? btoa(user.organizationType) : '',
            country: user?.country,
            user_cohort: Array.isArray(user?.cohort) ? user.cohort.join(',') : user?.cohort,
            user_group: user?.groups.join(','),
          }),
        },
      } as any)
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [initialized, locationType, user, isGuestUser, locationCategory])

  useEffect(() => {
    if (initialized && user && !isGuestUser) {
      setConfig({
        user_id: user.id ?? '',
        user_country: user.country ?? '',
        user_cohort: user?.cohort,
        user_group: user.groups?.join(',') ?? '',
        user_org_type: user.organizationType ?? '',
        user_organization: user.organization ?? '',
        user_language: user.language ?? '',
      })
    }
  }, [initialized, user, isGuestUser, setConfig])

  return initialized
}

import { Fragment, lazy, Suspense, useEffect } from 'react'
import { useSelector } from 'react-redux'
import cx from 'classnames'

import { useSmallScreen } from '@globalfishingwatch/react-hooks'

import Footer from 'features/_map/footer/Footer'
import { selectScreenshotMode } from 'features/_map/workspace/selectors/app.selectors'
import {
  selectIsWorkspaceReady,
  selectWorkspaceStatus,
} from 'features/_map/workspace/workspace.selectors'
import { selectUrlTimeRangeFix } from 'features/_map/workspace/workspace-time-range.selectors'
import { selectShowTimeComparison } from 'features/_reports/report-area/area-reports.selectors'
import { useIsClientHydrated } from 'hooks/ssr.hooks'
import { SEARCH, VESSEL, WORKSPACE_VESSEL } from 'router/routes'
import {
  selectIsAnyAreaReportLocation,
  selectIsPortReportLocation,
  selectIsVesselGroupReportLocation,
  selectIsWorkspaceLocation,
  selectLinkErrors,
  selectLocationType,
} from 'router/routes.selectors'
import { AsyncReducerStatus } from 'utils/async-slice'

import styles from './layouts.module.css'

const importMap = () => import('features/_map/map/Map')
const importTimebar = () => import('features/_map/timebar/Timebar')
const Map = lazy(importMap)
const Timebar = lazy(importTimebar)

const Main = () => {
  const isWorkspaceLocation = useSelector(selectIsWorkspaceLocation)
  const isVesselGroupReportLocation = useSelector(selectIsVesselGroupReportLocation)
  const isPortReportLocation = useSelector(selectIsPortReportLocation)
  const screenshotMode = useSelector(selectScreenshotMode)
  const locationType = useSelector(selectLocationType)
  const reportLocation = useSelector(selectIsAnyAreaReportLocation)
  const workspaceStatus = useSelector(selectWorkspaceStatus)
  const isTimeComparisonReport = useSelector(selectShowTimeComparison)
  const isSmallScreen = useSmallScreen()

  const isRouteWithTimebar = locationType === VESSEL
  const isRouteWithMap = locationType !== SEARCH
  const isWorkspacesRouteWithTimebar =
    isWorkspaceLocation ||
    locationType === WORKSPACE_VESSEL ||
    isPortReportLocation ||
    (isVesselGroupReportLocation && !isTimeComparisonReport) ||
    (reportLocation && !isTimeComparisonReport)
  const isWorkspaceReady = useSelector(selectIsWorkspaceReady)
  const hasUrlTimeRangeError = useSelector(selectUrlTimeRangeFix) !== null
  const hasLinkErrors = !!useSelector(selectLinkErrors)?.length && isWorkspaceLocation
  const isMapReady = isWorkspaceReady && !hasUrlTimeRangeError && !hasLinkErrors
  const isClientHydrated = useIsClientHydrated()
  const showTimebar =
    isRouteWithTimebar ||
    (isWorkspacesRouteWithTimebar && workspaceStatus === AsyncReducerStatus.Finished)

  // Map and Timebar only render once the workspace is ready; download their chunks while the
  // workspace requests are in flight instead of after them. Not on mount: on slow networks that
  // delays the workspace request itself.
  const isWorkspaceLoading = workspaceStatus === AsyncReducerStatus.Loading
  useEffect(() => {
    if (isRouteWithMap && isWorkspaceLoading) {
      // Errors surface again (and are handled) when lazy() imports them for real
      importMap().catch(() => {})
      importTimebar().catch(() => {})
    }
  }, [isRouteWithMap, isWorkspaceLoading])

  return (
    <Fragment>
      {isRouteWithMap && (
        <div
          className={cx(styles.mapContainer, {
            [styles.withTimebar]: showTimebar && isMapReady,
            [styles.withSmallScreenSwitch]: isSmallScreen,
            [styles.withTimebarAndSmallScreenSwitch]: showTimebar && isSmallScreen,
          })}
        >
          {isMapReady && isClientHydrated && (
            <Suspense fallback={null}>
              <Map />
            </Suspense>
          )}
        </div>
      )}
      {showTimebar && isMapReady && isClientHydrated && (
        <Suspense fallback={null}>
          <Timebar />
        </Suspense>
      )}
      {!screenshotMode && <Footer />}
    </Fragment>
  )
}

export default Main

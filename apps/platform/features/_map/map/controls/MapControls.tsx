import {
  Fragment,
  lazy,
  memo,
  Suspense,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'

import { DataviewType } from '@globalfishingwatch/api-types'
import { useHasDeckLayers, useIsDeckLayersLoading } from '@globalfishingwatch/deck-layer-composer'
import { BasemapType } from '@globalfishingwatch/deck-layers'
import { IconButton, MiniGlobe } from '@globalfishingwatch/ui-components'
import { MAP_LOADING_SPINNER_TESTID } from '@platform/config/selectors/map'

import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import BasemapSwitcher from 'features/_map/map/controls/BasemapSwitcher'
import ReferenceLayersControl from 'features/_map/map/controls/ReferenceLayersControl'
import ReportControls from 'features/_map/map/controls/ReportControl'
import { useMapBoundsLive } from 'features/_map/map/map-bounds.hooks'
import { useSetMapCoordinates } from 'features/_map/map/map-view-state.hooks'
import { useMapViewState } from 'features/_map/map/map-viewport.hooks'
import { selectScreenshotMode } from 'features/_map/workspace/selectors/app.selectors'
import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import { selectReportAreaStatus } from 'features/_reports/report-area/area-reports.selectors'
import { selectIsGFWUser } from 'features/_user/selectors/user.selectors'
import {
  selectIsAnyAreaReportLocation,
  selectIsAnyReportLocation,
  selectIsAnyVesselLocation,
  selectIsMapDrawing,
  selectIsWorkspaceLocation,
} from 'router/routes.selectors'
import { AsyncReducerStatus } from 'utils/async-slice'

import styles from './MapControls.module.css'

const MiniGlobeInfo = lazy(() => import('./MiniGlobeInfo'))
const MapControlScreenshot = lazy(() => import('./MapControlScreenshot'))
const MapSearch = lazy(() => import('./MapSearch'))
const Rulers = lazy(() => import('features/_map/map/controls/RulersControl'))
const AnnotationsControl = lazy(() => import('features/_map/map/controls/AnnotationsControl'))

const MapControls = ({
  onMouseEnter,
}: {
  onMouseEnter?: () => void
}): React.ReactElement<any> | null => {
  const { t } = useTranslation()
  const [miniGlobeHovered, setMiniGlobeHovered] = useState(false)
  const isClient = useSyncExternalStore(
    () => () => {},
    () => true, // client
    () => false // server
  )
  const resolvedDataviewInstances = useSelector(selectDataviewInstancesResolved)
  const gfwUser = useSelector(selectIsGFWUser)
  const isAreaReportLocation = useSelector(selectIsAnyAreaReportLocation)
  const reportAreaStatus = useSelector(selectReportAreaStatus)
  const isDeckLayersLoading = useIsDeckLayersLoading()
  const isReportAreaLoading = useMemo(
    () => isAreaReportLocation && reportAreaStatus === AsyncReducerStatus.Loading,
    [isAreaReportLocation, reportAreaStatus]
  )
  const mapLoading = isDeckLayersLoading || isReportAreaLoading
  const hasDeckLayers = useHasDeckLayers()
  const { upsertDataviewInstance } = useDataviewInstancesConnect()
  const isWorkspaceLocation = useSelector(selectIsWorkspaceLocation)
  const isAnyReportLocation = useSelector(selectIsAnyReportLocation)
  const isAnyVesselLocation = useSelector(selectIsAnyVesselLocation)
  const isMapDrawing = useSelector(selectIsMapDrawing)
  const screenshotMode = useSelector(selectScreenshotMode)
  const showExtendedControls =
    (isWorkspaceLocation || isAnyVesselLocation || isAnyReportLocation) && !isMapDrawing

  const setMapCoordinates = useSetMapCoordinates()
  const viewState = useMapViewState()
  const { latitude, longitude, zoom } = viewState

  const { bounds } = useMapBoundsLive()

  const center = useMemo(
    () => ({
      latitude,
      longitude,
    }),
    [latitude, longitude]
  )

  const onZoomInClick = useCallback(() => {
    setMapCoordinates({ zoom: zoom + 1 })
  }, [setMapCoordinates, zoom])

  const onZoomOutClick = useCallback(() => {
    setMapCoordinates({ zoom: Math.max(zoom - 1, 0) })
  }, [setMapCoordinates, zoom])

  const basemapDataviewInstance = useMemo(
    () => resolvedDataviewInstances?.find((d) => d.config?.type === DataviewType.Basemap),
    [resolvedDataviewInstances]
  )

  const currentBasemap = useMemo(
    () => basemapDataviewInstance?.config?.basemap ?? BasemapType.Default,
    [basemapDataviewInstance?.config?.basemap]
  )

  const switchBasemap = useCallback(
    (basemap: BasemapType) => {
      upsertDataviewInstance({ id: basemapDataviewInstance?.id, config: { basemap } })
    },
    [basemapDataviewInstance?.id, upsertDataviewInstance]
  )

  const enterMiniGlobeHandler = useCallback(() => setMiniGlobeHovered(true), [])
  const leaveMiniGlobeHandler = useCallback(() => setMiniGlobeHovered(false), [])

  if (!isClient) {
    return null
  }

  // Always rendered so e2e can read `aria-busy`.
  // Reports busy before the first layer registers.
  // Visual state still follows `mapLoading` only.
  const loadingIndicator = (
    <IconButton
      testId={MAP_LOADING_SPINNER_TESTID}
      type="map-tool"
      tooltip={t((t) => t.map.loading)}
      tooltipPlacement="left"
      loading={mapLoading}
      aria-busy={mapLoading || !hasDeckLayers}
      className={cx(styles.loadingBtn, { [styles.visible]: mapLoading && !screenshotMode })}
    />
  )

  return (
    <Fragment>
      <div className={styles.mapControls} onMouseEnter={onMouseEnter}>
        <div onMouseEnter={enterMiniGlobeHandler} onMouseLeave={leaveMiniGlobeHandler}>
          <Suspense fallback={null}>
            <MiniGlobe
              className={styles.miniglobe}
              size={60}
              viewportThickness={3}
              bounds={bounds}
              center={center}
            />
          </Suspense>
          {miniGlobeHovered && (
            <Suspense fallback={null}>
              <MiniGlobeInfo viewport={viewState} />
            </Suspense>
          )}
        </div>
        {!screenshotMode && (
          <div className={cx('print-hidden', styles.controlsNested)}>
            {(isWorkspaceLocation || isAnyVesselLocation) && !isMapDrawing && (
              <Suspense fallback={null}>
                <MapSearch />
              </Suspense>
            )}
            <IconButton
              icon="plus"
              type="map-tool"
              tooltip={t((t) => t.map.zoom_in)}
              tooltipPlacement="left"
              onClick={onZoomInClick}
              data-testid="map-control-zoom-in"
            />
            <IconButton
              icon="minus"
              type="map-tool"
              tooltip={t((t) => t.map.zoom_out)}
              tooltipPlacement="left"
              onClick={onZoomOutClick}
              data-testid="map-control-zoom-out"
            />
            {showExtendedControls && (
              <Fragment>
                <Suspense fallback={null}>
                  <Rulers />
                </Suspense>
                <Suspense fallback={null}>
                  <AnnotationsControl />
                </Suspense>
                {gfwUser && <ReportControls disabled={mapLoading} />}
                <Suspense fallback={null}>
                  <MapControlScreenshot mapLoading={mapLoading} />
                </Suspense>
                <BasemapSwitcher basemap={currentBasemap as BasemapType} onChange={switchBasemap} />
              </Fragment>
            )}
            {(isAnyVesselLocation || isAnyReportLocation) && <ReferenceLayersControl />}
            {loadingIndicator}
          </div>
        )}
        {screenshotMode && loadingIndicator}
      </div>
    </Fragment>
  )
}

export default memo(MapControls)

import { Fragment, lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { Link } from '@tanstack/react-router'
import cx from 'classnames'
import { uniq } from 'es-toolkit'
import { useSetAtom } from 'jotai'
import { DateTime } from 'luxon'

import type { DetectionThumbnail } from '@globalfishingwatch/api-types'
import { DatasetTypes } from '@globalfishingwatch/api-types'
import {
  getDatasetConfiguration,
  getRelatedDatasetByType,
} from '@globalfishingwatch/datasets-client'
import type { FourwingsPositionsPickingObject } from '@globalfishingwatch/deck-layers'
import {
  getDetectionSceneId,
  getIsActivityPositionMatched,
  getIsDetectionsPositionMatched,
} from '@globalfishingwatch/deck-layers'
import { Choice, IconButton, Spinner } from '@globalfishingwatch/ui-components'
import { DEFAULT_WORKSPACE_CATEGORY, DEFAULT_WORKSPACE_ID } from '@platform/config/map/workspaces'
import { ROUTE_PATHS } from '@platform/config/routes'

import { selectAllDatasets } from 'features/_map/datasets/datasets.slice'
import { isRealTimeDataview } from 'features/_map/dataviews/dataviews.utils'
import { selectAllDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import type { PositionRealTimeVessel } from 'features/_map/map/map.slice'
import { fetchDetectionThumbnailsThunk } from 'features/_map/map/map.slice'
import { interactionPromisesAtom } from 'features/_map/map/map-interactions.atoms'
import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import { selectWorkspace } from 'features/_map/workspace/workspace.selectors'
import VesselLink from 'features/_vessels/vessel/VesselLink'
import VesselPin from 'features/_vessels/vessel/VesselPin'
import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import { useAppDispatch } from 'features/app/app.hooks'
import { FAKE_VESSEL_NAME, selectDebugOptions } from 'features/debug/debug.slice'
import I18nDate from 'features/i18n/i18nDate'
import { openDetectionFeedbackModal } from 'features/modals/modals.slice'
import { pickDateFormatByPrecision } from 'utils/dates'
import { formatInfoField, upperFirst } from 'utils/info'

import { getPositionsDataviewInstanceId } from '../map-popups.utils'

import popupStyles from '../Popup.module.css'

const DetectionThumbnailImage = lazy(() => import('./DetectionThumbnail'))

type PositionsTooltipRowProps = {
  loading: boolean
  error: string
  feature: FourwingsPositionsPickingObject
  showFeaturesDetails: boolean
  expanded?: boolean
  onToggleExpand?: () => void
}

// e.g. 20250603_planet_..._RGB.png -> RGB
const getThumbnailBand = (name: string) =>
  name
    .replace(/\.png$/i, '')
    .split(/[_.-]/)
    .pop() || name

const isRGBThumbnail = (name: string) => getThumbnailBand(name).toUpperCase() === 'RGB'

function DetectionThumbnails({
  thumbnails,
  scale,
  datasetId,
  detectionId,
  dataviewInstanceId,
  highlightedSceneId,
}: {
  thumbnails: DetectionThumbnail[]
  scale?: number
  datasetId?: string
  detectionId?: string
  dataviewInstanceId?: string
  highlightedSceneId?: string
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()

  const [selectedName, setSelectedName] = useState<string>()
  const { upsertDataviewInstance } = useDataviewInstancesConnect()
  const sceneId = getDetectionSceneId(detectionId)
  const isSceneHighlighted = sceneId !== undefined && highlightedSceneId === sceneId
  if (!thumbnails.length) {
    return null
  }
  // Show RGB by default
  const sorted = thumbnails.toSorted(
    (a, b) => Number(isRGBThumbnail(b.name)) - Number(isRGBThumbnail(a.name))
  )
  const thumbnail = sorted.find(({ name }) => name === selectedName) ?? sorted[0]
  const bandTooltips: Record<string, string> = {
    RGB: t((t) => t.detectionBands.rgb),
    NIR: t((t) => t.detectionBands.nir),
  }
  const options = sorted.map(({ name }) => {
    const band = getThumbnailBand(name)
    return { id: name, label: band, tooltip: bandTooltips[band.toUpperCase()] }
  })
  return (
    <div className={popupStyles.thumbnailContainer}>
      <Suspense fallback={<Spinner className={popupStyles.loading} size="small" />}>
        <DetectionThumbnailImage
          key={thumbnail.name}
          id={thumbnail.name}
          data={thumbnail.data}
          scale={scale}
          datasetId={datasetId}
        />
      </Suspense>
      <div className={popupStyles.thumbnailControls}>
        {sceneId && dataviewInstanceId && (
          <IconButton
            icon={isSceneHighlighted ? 'satellite-off' : 'satellite'}
            size="small"
            className={popupStyles.thumbnailSceneButton}
            tooltip={
              isSceneHighlighted
                ? t((t) => t.detectionScene.removeHighlight)
                : t((t) => t.detectionScene.addHighlight)
            }
            onClick={() =>
              upsertDataviewInstance({
                id: dataviewInstanceId,
                config: { highlightedSceneId: isSceneHighlighted ? undefined : sceneId },
              })
            }
          />
        )}
        <IconButton
          icon="feedback"
          size="small"
          className={popupStyles.thumbnailSceneButton}
          tooltip={t((t) => t.detectionFeedback.title)}
          onClick={() => dispatch(openDetectionFeedbackModal({ datasetId, detectionId }))}
        />
        {options.length > 1 && (
          <Choice
            size="small"
            options={options}
            activeOption={thumbnail.name}
            onSelect={({ id }) => setSelectedName(id)}
            containerClassName={popupStyles.thumbnailBands}
          />
        )}
      </div>
    </div>
  )
}

function PositionsTooltipRow({
  loading,
  error,
  feature,
  showFeaturesDetails,
  expanded,
  onToggleExpand,
}: PositionsTooltipRowProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const setInteractionPromises = useSetAtom(interactionPromisesAtom)
  const allDatasets = useSelector(selectAllDatasets)
  const workspace = useSelector(selectWorkspace)
  const hideVesselNames = useSelector(selectDebugOptions)?.hideVesselNames
  const dataviewInstances = useSelector(selectAllDataviewInstancesResolved)
  const dataviewInstanceId = getPositionsDataviewInstanceId(feature)
  const featureDataview = dataviewInstances?.find((instance) => instance.id === dataviewInstanceId)
  const thumbnailsDatasetId = getRelatedDatasetByType(
    featureDataview?.datasets?.[0],
    DatasetTypes.Thumbnails
  )?.id
  const isRealTime = featureDataview ? isRealTimeDataview(featureDataview) : false
  const isPositionThumbnail = feature.category === 'detections' && thumbnailsDatasetId !== undefined
  const thumbnailsDataset = thumbnailsDatasetId
    ? allDatasets.find((dataset) => dataset.id === thumbnailsDatasetId)
    : undefined

  const needsThumbnails =
    showFeaturesDetails &&
    isPositionThumbnail &&
    expanded !== false &&
    feature.properties.thumbnails === undefined
  const requestedThumbnailsRef = useRef<string>(undefined)
  useEffect(() => {
    if (!needsThumbnails || requestedThumbnailsRef.current === feature.id) {
      return
    }
    requestedThumbnailsRef.current = feature.id
    const promise = dispatch(fetchDetectionThumbnailsThunk({ detectionFeatures: [feature] }))
    setInteractionPromises((prev) => ({ ...prev, detectionPositions: promise }))
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [needsThumbnails, feature.id])

  const isPositionMatched =
    feature.category === 'activity'
      ? getIsActivityPositionMatched(feature)
      : getIsDetectionsPositionMatched(feature)

  // Realtime tiles only have the MMSI, the vessel identity is resolved by the interaction thunk
  const realTimeVessel = feature.properties.realTimeVessel as PositionRealTimeVessel | undefined
  const realTimeIdentity = realTimeVessel?.identity

  const activityDatasets = uniq(
    feature.sublayers?.flatMap((sublayer) => sublayer.datasets || []) || []
  )
  const searchDatasets = allDatasets.flatMap((dataset) => {
    if (activityDatasets.includes(dataset.id)) {
      const relatedVesselDataset = getRelatedDatasetByType(dataset, DatasetTypes.Vessels)
      return relatedVesselDataset?.id || []
    }
    return []
  })

  const stimeFormat = isRealTime
    ? DateTime.DATETIME_MED_WITH_SECONDS
    : pickDateFormatByPrecision(feature.properties.stime * 1000)
  const vesselId = feature.properties.vessel_id || feature.properties.id
  const datasetId = feature.sublayers?.[0]?.datasets?.[0]
  // No realtime identity means there was no match or several vessels sharing the MMSI, so we can't pick one for the user
  // this adds a link to the advanced search to allow the user to pick one manually
  const showRealTimeSearchLink = isRealTime && !loading && !realTimeIdentity

  const renderShipname = () => {
    if (hideVesselNames) {
      return FAKE_VESSEL_NAME
    }
    if (isRealTime) {
      const mmsi = (
        <span>
          {t((t) => t.vessel.mmsi)}: {feature.properties.id}
        </span>
      )
      if (realTimeIdentity) {
        return (
          <span>
            <VesselLink
              vesselId={realTimeIdentity.id}
              identity={realTimeIdentity}
              datasetId={realTimeIdentity.dataset}
              className={popupStyles.marginRight}
            >
              {formatInfoField(realTimeIdentity.shipname, 'shipname') as string}
            </VesselLink>
            ({mmsi})
          </span>
        )
      }
      return mmsi
    } else if (isPositionMatched) {
      return (
        <VesselLink vesselId={vesselId} className={popupStyles.marginRight}>
          {formatInfoField(feature.properties.shipname, 'shipname') as string}
        </VesselLink>
      )
    }
    return (
      <span className={popupStyles.marginRight}>{upperFirst(t((t) => t.vessel.unmatched))}</span>
    )
  }

  const renderVesselPin = () => {
    if (!showFeaturesDetails) {
      return null
    }
    if (isRealTime) {
      if (loading) {
        return <Spinner size="tiny" className={popupStyles.marginRight} />
      }
      return realTimeVessel ? <VesselPin vessel={realTimeVessel.vessel} /> : null
    }
    if (isPositionMatched && !isRealTime) {
      return (
        <VesselPin
          vesselToSearch={{
            id: vesselId,
            name: feature.properties.shipname,
            datasets: searchDatasets,
          }}
        />
      )
    }
    return null
  }

  const renderSearchLink = () => {
    if (!showFeaturesDetails || !showRealTimeSearchLink) {
      return null
    }
    return (
      <Link
        className="print-hidden"
        to={ROUTE_PATHS.WORKSPACE_SEARCH}
        params={{
          category: workspace?.category || DEFAULT_WORKSPACE_CATEGORY,
          workspaceId: workspace?.id || DEFAULT_WORKSPACE_ID,
        }}
        search={{ searchOption: 'advanced', ssvid: feature.properties.id }}
      >
        <IconButton
          icon="search"
          size="tiny"
          tooltip={t((t) => t.vessel.skylightSearch)}
          onClick={() => {
            trackEvent({
              category: TrackCategory.MapInteraction,
              action: 'click_realtime_search_from_popup',
            })
          }}
        />
      </Link>
    )
  }

  return (
    <Fragment>
      <div className={popupStyles.rowCenter}>
        <span className={cx(popupStyles.rowText, popupStyles.vesselTitle)}>
          {renderSearchLink()}
          {renderVesselPin()}
          {renderShipname()}{' '}
          {feature.properties.stime && (
            <span className={popupStyles.secondary}>
              <I18nDate date={feature.properties.stime * 1000} format={stimeFormat} />
            </span>
          )}
        </span>
        {onToggleExpand && (
          <div className={cx(popupStyles.rowActions, popupStyles.rowActionsEnd, 'print-hidden')}>
            <IconButton
              icon={expanded ? 'section-collapse' : 'section-expand'}
              size="small"
              tooltip={t((t) => (expanded ? t.common.collapseSection : t.common.expandSection))}
              onClick={onToggleExpand}
            />
          </div>
        )}
      </div>
      {expanded !== false && loading && isPositionThumbnail && (
        <div className={cx(popupStyles.loading, popupStyles.thumbnailLoading)}>
          <Spinner size="small" />
        </div>
      )}
      {expanded !== false && !loading && error && <p className={popupStyles.error}>{error}</p>}
      {expanded !== false &&
        !loading &&
        feature.category === 'detections' &&
        feature.properties.thumbnails?.length > 0 && (
          <DetectionThumbnails
            thumbnails={feature.properties.thumbnails}
            scale={getDatasetConfiguration(thumbnailsDataset, 'thumbnailsV1')?.scale}
            datasetId={datasetId}
            detectionId={feature.properties.id}
            dataviewInstanceId={dataviewInstanceId}
            highlightedSceneId={featureDataview?.config?.highlightedSceneId}
          />
        )}
    </Fragment>
  )
}

export default PositionsTooltipRow

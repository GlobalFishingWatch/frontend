import { Fragment, useMemo } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'
import { groupBy } from 'es-toolkit'

import type {
  ApiEvent,
  DataviewInstanceOrigin,
  IdentityVessel,
  SelfReportedInfo,
} from '@globalfishingwatch/api-types'
import { DatasetTypes, EventTypes } from '@globalfishingwatch/api-types'
import type { VesselEventPickingObject } from '@globalfishingwatch/deck-layers'
import { isLonglineSetEvent } from '@globalfishingwatch/deck-loaders'
import { Button, IconButton } from '@globalfishingwatch/ui-components'

import { selectVesselsDataviews } from 'features/_map/dataviews/selectors/dataviews.instances.selectors'
import { selectWorkspace } from 'features/_map/workspace/workspace.selectors'
import PortsReportLink from 'features/_reports/report-port/PortsReportLink'
import { DEFAULT_VESSEL_IDENTITY_ID } from 'features/_vessels/vessel/vessel.config'
import { getVesselProperty } from 'features/_vessels/vessel/vessel.utils'
import type { VesselPinOnClickCb } from 'features/_vessels/vessel/vessel-pin.hooks'
import VesselLink from 'features/_vessels/vessel/VesselLink'
import VesselPin from 'features/_vessels/vessel/VesselPin'
import { selectVisibleResources } from 'features/data/resources/resources.selectors'
import { getDatasetSourceTranslated } from 'features/i18n/utils.datasets'
import { selectIsAnyVesselLocation, selectIsPortReportLocation } from 'router/routes.selectors'
import { getEventDescription, getTimeLabels } from 'utils/events'
import { formatInfoField } from 'utils/info'

import { MAX_TOOLTIP_LIST } from '../../map.slice'
import PopupSectionLayout from '../shared/PopupSectionLayout'

import styles from '../Popup.module.css'

function EventDescription({
  event,
  className = '',
  vesselOrigin,
  onVesselPinClick,
}: {
  event: ApiEvent | VesselEventPickingObject
  className?: string
  vesselOrigin?: DataviewInstanceOrigin
  onVesselPinClick?: VesselPinOnClickCb
}) {
  const dataviews = useSelector(selectVesselsDataviews)
  const pickingObject = 'kind' in event ? event : undefined
  const vesselDataview = dataviews.find((dataview) => dataview.id === pickingObject?.layerId)
  const vesselId = pickingObject?.vesselId
  const vesselInfoDataset = vesselDataview?.datasets?.find((d) => d.type === DatasetTypes.Vessels)

  const { start, end, type, encounter } = event
  const encounterVesselName = encounter?.vessel?.name
  const encounterVesselId = encounter?.vessel?.id

  const LinkComponent =
    vesselId && vesselInfoDataset && !isLonglineSetEvent(event) ? (
      <VesselLink
        vesselId={vesselId}
        datasetId={vesselInfoDataset.id}
        eventId={event.id ? event.id.split('.')[0] : undefined}
        eventType={type}
      >
        <IconButton icon="arrow-right" size="tiny" className="print-hidden" />
      </VesselLink>
    ) : null

  if (type === EventTypes.Encounter && encounterVesselName && encounterVesselId) {
    const time = getTimeLabels({ start, end })
    return (
      <Fragment>
        <p className={className}>
          <Trans
            i18nKey={(t) => t.event.encounterActionWithVesselsPin}
            defaults="had an encounter with <pin></pin>{{encounterVessel}} starting at {{start}} for {{duration}}"
            values={{
              encounterVessel: formatInfoField(encounterVesselName, 'shipname') as string,
              ...time,
            }}
            components={{
              pin: (
                <VesselPin
                  vesselToResolve={{
                    id: encounterVesselId,
                    datasetId: vesselInfoDataset?.id || DEFAULT_VESSEL_IDENTITY_ID,
                  }}
                  size="tiny"
                  onClick={onVesselPinClick}
                  origin={vesselOrigin}
                  style={{ top: '4px' }}
                />
              ),
            }}
          ></Trans>
        </p>
        {LinkComponent}
      </Fragment>
    )
  }

  return (
    <Fragment>
      <p className={className}>
        {
          getEventDescription(event, {
            source: getDatasetSourceTranslated(vesselDataview?.datasets),
          })?.description
        }
      </p>
      {LinkComponent}
    </Fragment>
  )
}

const getEventPortId = (event: VesselEventPickingObject) =>
  event.type === EventTypes.Port ? event.port_visit?.intermediateAnchorage?.id : undefined

function EventPortReportLink({ event }: { event: VesselEventPickingObject }) {
  const { t } = useTranslation()
  const dataviews = useSelector(selectVesselsDataviews)
  const workspace = useSelector(selectWorkspace)
  const isPortReportLocation = useSelector(selectIsPortReportLocation)
  const { id, name, flag } = event.port_visit?.intermediateAnchorage ?? {}

  // The report needs a workspace, standalone vessel profiles may not have one
  if (event.type !== EventTypes.Port || !id || !workspace || isPortReportLocation) {
    return null
  }

  const portDataset = dataviews
    .find((dataview) => dataview.id === event.layerId)
    ?.datasets?.find((dataset) => dataset.subcategory === EventTypes.Port)

  return (
    <PortsReportLink port={{ id, name, country: flag, datasetId: portDataset?.id }}>
      <Button size="small" className={cx(styles.btnLarge, styles.portReportBtn, 'print-hidden')}>
        <span className={styles.btnLabel}>{t((t) => t.portsReport.seePortReport)}</span>
      </Button>
    </PortsReportLink>
  )
}

type VesselEventsTooltipSectionProps = {
  features: VesselEventPickingObject[]
  showFeaturesDetails?: boolean
}

function VesselEventsTooltipSection({
  features,
  showFeaturesDetails,
}: VesselEventsTooltipSectionProps) {
  const { t } = useTranslation()
  const overflows = features?.length > MAX_TOOLTIP_LIST
  const featuresByType = useMemo(() => {
    const maxFeatures = overflows ? features.slice(0, MAX_TOOLTIP_LIST) : features
    return groupBy(maxFeatures, (f) => f.vesselId)
  }, [overflows, features])

  // Several visits to the same port share one link, after the last of them
  const lastEventByPort = useMemo(
    () =>
      new Map(Object.values(featuresByType).flatMap((f) => f.map((e) => [getEventPortId(e), e]))),
    [featuresByType]
  )

  const resources = useSelector(selectVisibleResources)
  const isAnyVesselLocation = useSelector(selectIsAnyVesselLocation)
  const dataviews = useSelector(selectVesselsDataviews)
  const vesselDataview = dataviews.find((dataview) => dataview.id === features[0]?.layerId)
  const source = getDatasetSourceTranslated(vesselDataview?.datasets)

  const vesselNamesByType = useMemo(() => {
    return Object.values(featuresByType).map((features) => {
      const vesselId = features[0]?.vesselId
      const vesselResource = Object.values(resources).find((resource) => {
        return (resource.data as IdentityVessel)?.selfReportedInfo?.some(
          (identity: SelfReportedInfo) => vesselId?.includes(identity.id)
        )
      })

      return vesselResource
        ? getVesselProperty(vesselResource.data as IdentityVessel, 'shipname')
        : ''
    })
  }, [resources, featuresByType])

  return (
    <Fragment>
      {Object.values(featuresByType).map((featureByType, index) => (
        <PopupSectionLayout
          key={`${featureByType[0].title}-${index}`}
          icon="vessel"
          iconColor={featureByType[0].color}
          title={
            vesselNamesByType[index] && showFeaturesDetails
              ? formatInfoField(vesselNamesByType[index], 'shipname')
              : undefined
          }
        >
          {featureByType.map((feature, index) => {
            return (
              <Fragment key={index}>
                <div className={styles.row}>
                  {showFeaturesDetails ? (
                    <EventDescription
                      event={feature}
                      vesselOrigin={isAnyVesselLocation ? 'vesselProfile' : undefined}
                    />
                  ) : (
                    getEventDescription(feature, { source })?.description
                  )}
                </div>
                {showFeaturesDetails &&
                  lastEventByPort.get(getEventPortId(feature)) === feature && (
                    <EventPortReportLink event={feature} />
                  )}
              </Fragment>
            )
          })}
          {overflows && (
            <div className={styles.vesselsMore}>
              + {features.length - MAX_TOOLTIP_LIST} {t((t) => t.common.more)}
            </div>
          )}
        </PopupSectionLayout>
      ))}
    </Fragment>
  )
}

export default VesselEventsTooltipSection

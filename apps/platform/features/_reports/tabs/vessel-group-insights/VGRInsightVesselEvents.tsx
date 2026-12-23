import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { useGetVesselEventsQuery } from 'queries/map/vessel-events-api'

import type { RegionType } from '@globalfishingwatch/api-types'
import { VesselIdentitySourceEnum } from '@globalfishingwatch/api-types'
import { IconButton, Spinner } from '@globalfishingwatch/ui-components'

import { selectVisibleEvents } from 'features/_map/workspace/selectors/app.selectors'
import { isVesselEventVisible } from 'features/_map/workspace/vessels/vessel-events.hooks'
import Event from 'features/_vessels/vessel/activity/event/Event'
import { getEventBaseId } from 'features/_vessels/vessel/activity/event/event-activity.hooks'
import { removeNonTunaRFMO } from 'features/_vessels/vessel/insights/insights.utils'
import VesselLink from 'features/_vessels/vessel/VesselLink'

import styles from './VGRInsights.module.css'

const VesselGroupReportInsightVesselEvents = ({
  ids,
  vesselId,
  datasetId,
  start,
  end,
  regionsPriority,
  vesselDatasetId,
  onVesselClick,
}: {
  ids?: string[]
  vesselId: string
  datasetId: string
  start: string
  end: string
  regionsPriority?: RegionType[]
  vesselDatasetId?: string
  onVesselClick?: (e: MouseEvent, vesselId?: string) => void
}) => {
  const { t } = useTranslation()
  const visibleEvents = useSelector(selectVisibleEvents)
  const { data, isLoading, error } = useGetVesselEventsQuery(
    {
      vessels: [vesselId],
      ...(ids && { ids }),
      datasets: [datasetId],
      'start-date': start,
      'end-date': end,
    },
    { skip: !ids && !vesselId }
  )

  if (isLoading) {
    return <Spinner size="small" />
  } else if (error) {
    return (
      <p className={styles.secondary}>
        {t((t) => t.vesselGroupReport.insights.fishingEventsError)}
      </p>
    )
  } else if (!data) {
    return null
  }

  return (
    <ul className={styles.eventDetailsList}>
      {data.map(removeNonTunaRFMO).map((event) => (
        <Event key={event.id} event={event} regionsPriority={regionsPriority}>
          {vesselDatasetId && (
            <VesselLink
              vesselId={vesselId}
              datasetId={vesselDatasetId}
              eventId={getEventBaseId(event.id)}
              eventType={event.type}
              onClick={onVesselClick}
              query={{
                vesselIdentitySource: VesselIdentitySourceEnum.SelfReported,
                vesselSection: 'activity',
                vesselActivityMode: 'type',
                // The profile can't scroll to an event of a hidden type
                ...(!isVesselEventVisible(visibleEvents, event.type) && {
                  visibleEvents: Array.isArray(visibleEvents)
                    ? [...visibleEvents, event.type]
                    : [event.type],
                }),
              }}
            >
              <IconButton icon="arrow-right" size="small" />
            </VesselLink>
          )}
        </Event>
      ))}
    </ul>
  )
}

export default VesselGroupReportInsightVesselEvents

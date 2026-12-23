import { useCallback, useMemo } from 'react'
import { useSelector } from 'react-redux'

import {
  type ActivityEvent,
  selectEventsGroupedByVoyages,
} from 'features/_vessels/vessel/activity/vessels-activity.selectors'
import { selectVesselActivityMode } from 'features/_vessels/vessel/vessel.config.selectors'
import {
  selectVesselEventType,
  selectVesselVoyage,
  setVesselEventId,
  setVesselEventType,
  setVesselVoyage,
} from 'features/_vessels/vessel/vessel.slice'
import { useAppDispatch } from 'features/app/app.hooks'

export const getEventBaseId = (id: string) => id.split('.')[0]

export const useEventActivityToggle = () => {
  const dispatch = useAppDispatch()
  const activityMode = useSelector(selectVesselActivityMode)
  const vesselEventType = useSelector(selectVesselEventType)
  const expandedVoyage = useSelector(selectVesselVoyage)
  const eventsGroupedByVoyages = useSelector(selectEventsGroupedByVoyages)

  const setEventGroup = useCallback(
    (event: ActivityEvent | null) => {
      if (activityMode === 'voyage') {
        const voyage = event
          ? event.voyage ||
            Object.values(eventsGroupedByVoyages)
              .flat()
              .find((e) => getEventBaseId(e.id) === getEventBaseId(event.id))?.voyage ||
            null
          : null
        dispatch(setVesselVoyage(voyage))
        dispatch(setVesselEventId(null))
        return voyage
      } else {
        const eventType = event ? event.type : null
        dispatch(setVesselEventType(eventType))
        dispatch(setVesselEventId(null))
        return eventType
      }
    },
    [activityMode, dispatch, eventsGroupedByVoyages]
  )

  return useMemo(() => {
    return [activityMode === 'voyage' ? expandedVoyage : vesselEventType, setEventGroup] as const
  }, [activityMode, expandedVoyage, setEventGroup, vesselEventType])
}

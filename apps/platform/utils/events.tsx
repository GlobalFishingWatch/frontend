import type { Duration } from 'luxon'
import { DateTime } from 'luxon'

import type { ApiEvent } from '@globalfishingwatch/api-types'
import { EventTypes } from '@globalfishingwatch/api-types'
import type { SupportedDateType } from '@globalfishingwatch/data-transforms'
import type { DatasetEventSource } from '@globalfishingwatch/datasets-client'
import type { LonglineCategory } from '@globalfishingwatch/deck-loaders'
import { getLonglineCategory, isLonglineSetEvent } from '@globalfishingwatch/deck-loaders'

import { EVENTS_COLORS } from 'data/map/config'
import { t } from 'features/i18n/i18n'
import { formatI18nDate } from 'features/i18n/i18nDate.utils'

import { getUTCDateTime } from './dates'
import { formatInfoField } from './info'

export const getEventColors = ({ type }: { type: ApiEvent['type'] }) => {
  const colorKey = type
  // TODO not supporting authorization status yet
  // if (event.type === 'encounter' && showAuthorizationStatus) {
  //   colorKey = `${colorKey}${event.encounter?.authorizationStatus}`
  // }
  const color = EVENTS_COLORS[colorKey]
  const labelsKey = `${colorKey}Labels` as keyof typeof EVENTS_COLORS
  const colorLabels = EVENTS_COLORS[labelsKey]
  return {
    color,
    colorLabels,
  }
}

const getEventDurationLabel = ({ durationRaw }: { durationRaw: Duration }): string => {
  const duration = durationRaw.toObject()
  return [
    duration.days && duration.days > 0
      ? t((t) => t.event.dayAbbreviated, { count: duration.days })
      : '',
    duration.hours && duration.hours > 0 && durationRaw.as('days') < 10
      ? t((t) => t.event.hourAbbreviated, { count: duration.hours })
      : '',
    duration.minutes && duration.minutes > 0 && durationRaw.as('hours') < 10
      ? t((t) => t.event.minuteAbbreviated, {
          count: Math.round(duration.minutes as number),
        })
      : '',
  ].join(' ')
}

type TimeLabels = {
  start: string
  duration: string
}
export const getTimeLabels = ({
  start,
  end,
}: {
  start: SupportedDateType
  end: SupportedDateType
}): TimeLabels => {
  const startDT = getUTCDateTime(start)
  const endDT = getUTCDateTime(end)
  const durationRaw = endDT.diff(startDT, ['days', 'hours', 'minutes'])

  const startLabel = formatI18nDate(start, { format: DateTime.DATETIME_MED, showUTCLabel: true })

  const durationLabel = getEventDurationLabel({ durationRaw })
  return {
    start: startLabel,
    duration: durationLabel,
  }
}

const getLonglineCategoryLabel = (category: LonglineCategory) => {
  switch (category) {
    case 'entirelyDay':
      return t((t) => t.event.longlineCategoryEntirelyDay)
    case 'dayAndNight':
      return t((t) => t.event.longlineCategoryDayAndNight)
    case 'entirelyNight':
      return t((t) => t.event.longlineCategoryEntirelyNight)
  }
}

export const getEventDescription = (
  { start, end, type, vessel, encounter, port_visit, fishing }: ApiEvent,
  { source }: { source?: DatasetEventSource } = {}
) => {
  const time = getTimeLabels({ start, end })
  let description: string
  let descriptionGeneric: string
  if (isLonglineSetEvent({ fishing })) {
    const category = getLonglineCategoryLabel(getLonglineCategory({ fishing }))
    return {
      description: t((t) => t.event.longlineSetAction, {
        start: time.start,
        duration: time.duration,
        category,
      }),
      descriptionGeneric: t((t) => t.event.longlineSet, { category }),
    }
  }
  switch (type) {
    case EventTypes.Encounter: {
      const mainVesselName = vessel?.name
      const encounterVesselName = encounter?.vessel?.name
      if (mainVesselName && encounterVesselName) {
        description = t((t) => t.event.encounterActionWithVessels, {
          start: time.start,
          duration: time.duration,
          encounterVessel: encounterVesselName,
        })
      } else {
        description = t((t) => t.event.encounterActionWith, {
          start: time.start,
          duration: time.duration,
          vessel: encounterVesselName
            ? encounterVesselName
            : t((t) => t.event.encounterAnotherVessel),
        })
      }

      descriptionGeneric = t((t) => t.event.encounter)
      break
    }
    case EventTypes.Port: {
      const portName =
        port_visit?.intermediateAnchorage?.name || port_visit?.intermediateAnchorage?.id
      const portFlag = port_visit?.intermediateAnchorage.flag
      if (portName && portFlag) {
        const portLabel = [
          formatInfoField(portName, 'port'),
          formatInfoField(portFlag, 'flag'),
        ].join(', ')
        description = t((t) => t.event.portAt, {
          start: time.start,
          duration: time.duration,
          port: portLabel,
        })
      } else {
        description = t((t) => t.event.portAction, time)
      }
      descriptionGeneric = t((t) => t.event.port)
      break
    }
    case EventTypes.Loitering:
      description = t((t) => t.event.loiteringAction, time)
      descriptionGeneric = t((t) => t.event.loitering)
      break
    case EventTypes.Fishing:
      description = t((t) => t.event.fishingAction, time)
      descriptionGeneric = t((t) => t.event.fishing)
      break
    case EventTypes.Gap:
    case EventTypes.Gaps:
      description = t((t) => t.event.gapAction, {
        start: time.start,
        duration: time.duration,
        source: source === 'VMS' ? t((t) => t.common.vms) : t((t) => t.common.ais),
      })
      descriptionGeneric = t((t) => t.event.gap, {
        source: source === 'VMS' ? t((t) => t.common.vms) : t((t) => t.common.ais),
      })
      break
    default:
      description = t((t) => t.event.unknown)
      descriptionGeneric = t((t) => t.event.unknown)
  }

  return {
    description,
    descriptionGeneric,
  }
}

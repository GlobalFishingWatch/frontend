import type { ApiEvent } from '@globalfishingwatch/api-types'

import type { VesselDeckLayersEventData } from './types'
import {
  EVENTS_COLORS,
  getLonglineCategory,
  isLonglineSetEvent,
  LONGLINE_CATEGORY_COLORS,
} from './types'

// ISO date-times without `Z` or an offset: Date.parse would read them as local time
const ISO_DATE_TIME_WITHOUT_ZONE = /T[^Z+-]*$/i

/**
 * Event dates to epoch ms, read as UTC. The API sends ISO strings with `Z`, or epoch ms when
 * asked for that timestamp format. Date.parse is ~18x faster than luxon's fromISO here.
 */
export function parseEventTimestamp(date: string | number): number {
  if (typeof date === 'number') return date
  return Date.parse(ISO_DATE_TIME_WITHOUT_ZONE.test(date) ? `${date}Z` : date)
}

function decodeEventsBuffer(arrayBuffer: ArrayBuffer) {
  const data = JSON.parse(new TextDecoder().decode(arrayBuffer))
  return data.entries as ApiEvent[]
}

export function parseEvents(arrayBuffer: ArrayBuffer): VesselDeckLayersEventData[] {
  const events = decodeEventsBuffer(arrayBuffer)
  return events?.map((event) => {
    const { position, start, end, type, ...attributes } = event
    return {
      ...attributes,
      type,
      coordinates: [position.lon, position.lat],
      start: parseEventTimestamp(start),
      end: parseEventTimestamp(end),
      props: {
        color: isLonglineSetEvent(event)
          ? LONGLINE_CATEGORY_COLORS[getLonglineCategory(event)]
          : EVENTS_COLORS[event.type],
      },
    }
  })
}

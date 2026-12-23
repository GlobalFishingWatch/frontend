import { getUTCDate, stickToClosestInterval } from '@globalfishingwatch/data-transforms/dates'
import { getFourwingsInterval } from '@globalfishingwatch/deck-loaders/fourwings/helpers'

import type { TimeRange } from './timebar.slice'

const toISODate = (value: unknown) => {
  try {
    // Old links can carry the dates encoded twice
    return getUTCDate(decodeURIComponent(String(value))).toISOString()
  } catch {
    return null
  }
}

export const parseUrlTimeRange = (start: unknown, end: unknown): TimeRange | null => {
  if (!start || !end) return null
  const startDate = toISODate(start)
  const endDate = toISODate(end)
  return startDate && endDate ? { start: startDate, end: endDate } : null
}

const isReversed = ({ start, end }: TimeRange) => Date.parse(start) > Date.parse(end)

const isSameTimeRange = (a: TimeRange, b: TimeRange) =>
  Date.parse(a.start) === Date.parse(b.start) && Date.parse(a.end) === Date.parse(b.end)

export const alignTimeRange = (timerange: TimeRange): TimeRange =>
  stickToClosestInterval(
    isReversed(timerange) ? { start: timerange.end, end: timerange.start } : timerange
  )

const clampTimeRange = (
  { start, end }: TimeRange,
  { start: availableStart, end: availableEnd }: TimeRange
): TimeRange | null => {
  // The available end is the last millisecond of a day, and the ranges end when the next one starts
  const isStartOut = Date.parse(start) < Date.parse(availableStart)
  const isEndOut = Date.parse(end) > Date.parse(availableEnd) + 1
  if (!isStartOut && !isEndOut) return { start, end }
  const clamped = {
    start: isStartOut ? availableStart : start,
    end: isEndOut ? availableEnd : end,
  }
  return Date.parse(clamped.start) < Date.parse(clamped.end) ? alignTimeRange(clamped) : null
}

type UrlTimeRangeFixParams = {
  start?: string
  end?: string
  available: TimeRange
  /** Used when the dates cannot be read or have no data at all */
  fallback: TimeRange
}

/**
 * The range to use instead of the one in the link, or null when the link is fine.
 * Dates that only need aligning to the 4wings interval are fine: the map aligns them itself, and
 * getUrlTimeRangeAdjustment tells the user.
 */
export const getUrlTimeRangeFix = ({
  start,
  end,
  available,
  fallback,
}: UrlTimeRangeFixParams): TimeRange | null => {
  if (!start || !end) {
    return null
  }
  const timerange = parseUrlTimeRange(start, end)
  if (!timerange) {
    return alignTimeRange(fallback)
  }
  const aligned = alignTimeRange(timerange)
  const fix = clampTimeRange(aligned, available) || alignTimeRange(fallback)
  return !isReversed(timerange) && isSameTimeRange(fix, aligned) ? null : fix
}

const DAY_MS = 24 * 60 * 60 * 1000

export type UrlTimeRangeAdjustment = {
  interval: 'MONTH' | 'YEAR'
  requested: TimeRange
  adjusted: TimeRange
}

/** How the map aligns a long range to full months or years, or null when no day changes */
export const getUrlTimeRangeAdjustment = (
  start: unknown,
  end: unknown
): UrlTimeRangeAdjustment | null => {
  const requested = parseUrlTimeRange(start, end)
  if (!requested || isReversed(requested)) {
    return null
  }
  const interval = getFourwingsInterval(requested.start, requested.end)
  if (interval !== 'MONTH' && interval !== 'YEAR') {
    return null
  }
  const adjusted = alignTimeRange(requested)
  const isDayChanged = (['start', 'end'] as const).some(
    (key) => Math.abs(Date.parse(adjusted[key]) - Date.parse(requested[key])) >= DAY_MS
  )
  return isDayChanged ? { interval, requested, adjusted } : null
}

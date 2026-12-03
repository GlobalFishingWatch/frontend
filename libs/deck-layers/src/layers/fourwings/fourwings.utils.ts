import { DateTime, Duration } from 'luxon'

import type { FourwingsInterval } from '@globalfishingwatch/deck-loaders'
import { CONFIG_BY_INTERVAL, getFourwingsInterval } from '@globalfishingwatch/deck-loaders'
import { LIMITS_BY_INTERVAL } from '@globalfishingwatch/deck-loaders/fourwings/helpers'

import { getUTCDateTime } from '#utils/dates'

import { CHUNKS_BUFFER } from './fourwings.config'
import type { FourwingsChunk, FourwingsIntervalCacheMode } from './fourwings.types'

export const getDateInIntervalResolution = (date: number, interval: FourwingsInterval): number => {
  return DateTime.fromMillis(date)
    .toUTC()
    .startOf(interval as any)
    .toMillis()
}

export type GetChunkByIntervalParams = {
  start: number
  end: number
  bufferedStartTime?: number
  bufferedEndTime?: number
  interval: FourwingsInterval
  chunksBuffer?: number
  intervalCacheMode?: FourwingsIntervalCacheMode
}
// TODO: validate if worth to make this dynamic for the playback
export const getChunkByInterval = ({
  start,
  end,
  bufferedStartTime,
  bufferedEndTime,
  interval,
  chunksBuffer = CHUNKS_BUFFER,
  intervalCacheMode = 'DATE',
}: GetChunkByIntervalParams): FourwingsChunk => {
  const intervalUnit = LIMITS_BY_INTERVAL[interval]?.unit
  if (!intervalUnit || intervalCacheMode === 'NONE') {
    const id = intervalCacheMode === 'NONE' ? 'real-time-range' : 'full-time-range'
    return {
      id,
      interval,
      start,
      end,
      bufferedStart: bufferedStartTime ?? start,
      bufferedEnd: bufferedEndTime ?? end,
    }
  }
  const startDate = getUTCDateTime(start).startOf(intervalUnit as any)
  const bufferedStartDate = startDate.minus({ [intervalUnit]: chunksBuffer })
  const now = DateTime.now().toUTC().startOf('day')
  const endDateInterval = interval.toLowerCase() as 'month' | 'day' | 'hour'
  let endDate = getUTCDateTime(end)
  endDate = endDate
    .endOf(
      // eg: when interval day and endDate is more than first day of the month, we move to end of month
      endDate[endDateInterval] > 1 ? (intervalUnit as typeof endDateInterval) : endDateInterval
    )
    .plus({ millisecond: 1 })
  const bufferedEndDate = endDate.plus({ [intervalUnit]: chunksBuffer })
  return {
    id: `${intervalUnit}-chunk`,
    interval,
    start: startDate.toMillis(),
    end: Math.min(endDate.toMillis(), now.toMillis()),
    bufferedStart: bufferedStartDate.toMillis(),
    bufferedEnd: Math.min(bufferedEndDate.toMillis(), now.toMillis()),
  }
}

export const getChunkBuffer = (interval: FourwingsInterval) => {
  const { buffer, unit } = LIMITS_BY_INTERVAL[interval] || {}
  if (!unit) {
    return 0
  }
  return Duration.fromObject({ [unit]: buffer }).toMillis()
}

export function getFourwingsChunk(
  params: Omit<GetChunkByIntervalParams, 'interval'> & {
    availableIntervals?: FourwingsInterval[]
  }
): FourwingsChunk {
  const { start, end, availableIntervals, ...rest } = params
  const interval = getFourwingsInterval(start, end, availableIntervals)
  return getChunkByInterval({
    start,
    end,
    interval,
    ...rest,
  })
}

type FourwingsIntervalFrames = {
  interval: FourwingsInterval
  tileStartFrame: number
  startFrame: number
  endFrame: number
}

const INTERVAL_FRAMES_CACHE_MAX_SIZE = 1000
const intervalFramesCache = new Map<string, FourwingsIntervalFrames>()

export function getIntervalFrames({
  startTime,
  endTime,
  availableIntervals,
  bufferedStart,
}: {
  startTime: number
  endTime: number
  availableIntervals?: FourwingsInterval[]
  bufferedStart: number
}): FourwingsIntervalFrames {
  const cacheKey = `${startTime}-${endTime}-${bufferedStart}-${availableIntervals?.join(',')}`

  if (intervalFramesCache.has(cacheKey)) {
    return intervalFramesCache.get(cacheKey)!
  }

  const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
  const intervalConfig = CONFIG_BY_INTERVAL[interval]
  if (!intervalConfig) {
    console.error(`Invalid interval: ${interval}`)
    return { interval, tileStartFrame: 0, startFrame: 0, endFrame: 0 }
  }

  const tileStartFrame = Math.ceil(intervalConfig.getIntervalFrame(bufferedStart) ?? 0)
  const startFrame = Math.ceil(intervalConfig.getIntervalFrame(startTime) - tileStartFrame)
  const endFrame = Math.ceil(intervalConfig.getIntervalFrame(endTime) - tileStartFrame)

  const result = { interval, tileStartFrame, startFrame, endFrame } as FourwingsIntervalFrames
  if (intervalFramesCache.size >= INTERVAL_FRAMES_CACHE_MAX_SIZE) {
    intervalFramesCache.delete(intervalFramesCache.keys().next().value as string)
  }
  intervalFramesCache.set(cacheKey, result)
  return result
}

import type { FourwingsFeatureProperties, FourwingsInterval } from '../lib/types'

import { CONFIG_BY_INTERVAL } from './time'

/** Absolute interval frame for a sublayer. Use as startOffset only when tileStartFrame is 0. */
export function getFourwingsSublayerStartFrame(
  // Partial: both are defaulted to 0 below, so callers may pass neither.
  properties: Partial<Pick<FourwingsFeatureProperties, 'tileStartFrame' | 'startOffsets'>>,
  sublayerIndex: number
) {
  return (properties.tileStartFrame ?? 0) + (properties.startOffsets?.[sublayerIndex] ?? 0)
}

export function getFourwingsValueTimestamp(
  interval: FourwingsInterval,
  tileStartFrame: number,
  startOffset: number,
  valueIndex: number
): number {
  return CONFIG_BY_INTERVAL[interval].getIntervalTimestamp(
    tileStartFrame + startOffset + valueIndex
  )
}

export function findFourwingsValueIndexByTimestamp({
  interval,
  tileStartFrame = 0,
  startOffset = 0,
  valuesLength,
  timestamp,
}: {
  interval: FourwingsInterval
  tileStartFrame?: number
  startOffset?: number
  valuesLength: number
  timestamp: number
}): number {
  for (let valueIndex = 0; valueIndex < valuesLength; valueIndex++) {
    if (
      getFourwingsValueTimestamp(interval, tileStartFrame, startOffset, valueIndex) === timestamp
    ) {
      return valueIndex
    }
  }
  return -1
}

export type FourwingsDateBucket = Record<number, number> & { count?: number[] }

type BucketsByFrame = { interval: FourwingsInterval; buckets: Map<number, FourwingsDateBucket> }
const bucketsByFrameCache = new WeakMap<object, BucketsByFrame>()

/**
 * `data` is keyed by timestamps, which are too large to be array indices, so every
 * `data[timestamp]` read converted the number to a string key: the timebar graph spent most of
 * its time there. Frames are small integers, so a Map keyed by frame is a fast lookup. Built once
 * per `data` object, the dates are all populated before any value is accumulated
 */
function getBucketsByFrame(
  data: Record<number, FourwingsDateBucket>,
  interval: FourwingsInterval
): Map<number, FourwingsDateBucket> {
  const cached = bucketsByFrameCache.get(data)
  if (cached?.interval === interval) {
    return cached.buckets
  }
  const { getIntervalFrame, getIntervalTimestamp } = CONFIG_BY_INTERVAL[interval]
  const buckets = new Map<number, FourwingsDateBucket>()
  for (const key of Object.keys(data)) {
    const timestamp = Number(key)
    const frame = getIntervalFrame(timestamp)
    // only dates on a frame start: the timestamp lookup this replaces never matched the others
    // (the clamped `now` date, for example)
    if (getIntervalTimestamp(frame) === timestamp) {
      buckets.set(frame, data[timestamp])
    }
  }
  bucketsByFrameCache.set(data, { interval, buckets })
  return buckets
}

export function accumulateSublayerValuesByFrame({
  interval,
  tileStartFrame = 0,
  startOffset = 0,
  values,
  data,
  sublayerIndex,
  minVisibleValue,
  maxVisibleValue,
}: {
  interval: FourwingsInterval
  tileStartFrame?: number
  startOffset?: number
  /** `NaN` or `undefined` = no data */
  values: ArrayLike<number | undefined>
  data: Record<number, FourwingsDateBucket>
  sublayerIndex: number
  minVisibleValue?: number
  maxVisibleValue?: number
}) {
  const hasMinVisibleValue = minVisibleValue !== undefined
  const hasMaxVisibleValue = maxVisibleValue !== undefined
  const bucketsByFrame = getBucketsByFrame(data, interval)
  const firstFrame = tileStartFrame + startOffset

  for (let valueIndex = 0; valueIndex < values.length; valueIndex++) {
    const value = values[valueIndex]
    if (value === undefined || Number.isNaN(value)) {
      continue
    }
    const sublayerDateData = bucketsByFrame.get(firstFrame + valueIndex)
    if (
      sublayerDateData &&
      (!hasMinVisibleValue || value >= minVisibleValue!) &&
      (!hasMaxVisibleValue || value <= maxVisibleValue!)
    ) {
      sublayerDateData[sublayerIndex] += value
      // count is the avg denominator, which counts non-zero values only, like aggregateSublayerValues
      if (value !== 0) {
        sublayerDateData.count![sublayerIndex]++
      }
    }
  }
}

export function accumulateFourwingsSublayerByFrame({
  interval,
  properties,
  chunkBufferedStart,
  sublayerIndex,
  values,
  data,
  minVisibleValue,
  maxVisibleValue,
}: {
  interval: FourwingsInterval
  properties: Pick<FourwingsFeatureProperties, 'tileStartFrame' | 'startOffsets'>
  chunkBufferedStart: number
  sublayerIndex: number
  values: ArrayLike<number | undefined>
  data: Record<number, FourwingsDateBucket>
  minVisibleValue?: number
  maxVisibleValue?: number
}) {
  const chunkTileStartFrame = CONFIG_BY_INTERVAL[interval].getIntervalFrame(chunkBufferedStart)

  return accumulateSublayerValuesByFrame({
    interval,
    tileStartFrame: 0,
    startOffset: getFourwingsSublayerStartFrame(
      {
        tileStartFrame: properties.tileStartFrame ?? chunkTileStartFrame,
        startOffsets: properties.startOffsets,
      },
      sublayerIndex
    ),
    values,
    data,
    sublayerIndex,
    minVisibleValue,
    maxVisibleValue,
  })
}

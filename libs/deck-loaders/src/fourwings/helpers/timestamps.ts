import type { FourwingsInterval } from '../lib/types'

import { CONFIG_BY_INTERVAL } from './time'

/** Timestamp of a cell's value: `startOffset` is the sublayer's absolute first frame */
export function getFourwingsValueTimestamp(
  interval: FourwingsInterval,
  startOffset: number,
  valueIndex: number
): number {
  return CONFIG_BY_INTERVAL[interval].getIntervalTimestamp(startOffset + valueIndex)
}

/** Index of the value at `timestamp`, -1 when no value starts exactly there */
export function findFourwingsValueIndexByTimestamp({
  interval,
  startOffset = 0,
  valuesLength,
  timestamp,
}: {
  interval: FourwingsInterval
  startOffset?: number
  valuesLength: number
  timestamp: number
}): number {
  const frame = CONFIG_BY_INTERVAL[interval].getIntervalFrame(timestamp)
  const valueIndex = frame - startOffset
  return Number.isInteger(valueIndex) &&
    valueIndex >= 0 &&
    valueIndex < valuesLength &&
    getFourwingsValueTimestamp(interval, startOffset, valueIndex) === timestamp
    ? valueIndex
    : -1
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
  startOffset = 0,
  values,
  data,
  sublayerIndex,
  minVisibleValue,
  maxVisibleValue,
}: {
  interval: FourwingsInterval
  /** The sublayer's absolute first frame */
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

  for (let valueIndex = 0; valueIndex < values.length; valueIndex++) {
    const value = values[valueIndex]
    if (value === undefined || Number.isNaN(value)) {
      continue
    }
    const sublayerDateData = bucketsByFrame.get(startOffset + valueIndex)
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

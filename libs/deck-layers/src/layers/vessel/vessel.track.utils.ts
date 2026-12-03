import { rhumbBearing } from '@turf/turf'
import type { Position } from 'geojson'

import type { TrackPoint, TrackSegment } from '@globalfishingwatch/api-types'
import type { VesselTrackData } from '@globalfishingwatch/deck-loaders'
import { toRelativeTimestamp } from '@globalfishingwatch/deck-loaders'

import { createLonLatBounds, extendLonLatBounds, lonLatBoundsToBbox } from '#utils/bounds'

import type { VesselTrackPositionFeature } from './VesselPositionLayer'

export function sortedFirstIndexAfter(points: TrackPoint[], time: number) {
  let lo = 0
  let hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (points[mid].timestamp! <= time) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

export function sortedFirstIndexAtOrAfter(points: TrackPoint[], time: number) {
  let lo = 0
  let hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (points[mid].timestamp! < time) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

export function getPositions(
  points: TrackPoint[],
  { startTime, endTime }: { startTime: number; endTime: number }
): VesselTrackPositionFeature[] {
  const startIndex = sortedFirstIndexAfter(points, startTime)
  const endIndex = sortedFirstIndexAtOrAfter(points, endTime)
  const positions: VesselTrackPositionFeature[] = []
  for (let index = startIndex; index < endIndex; index++) {
    const point = points[index]
    if (!point.timestamp) {
      continue
    }
    positions.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [point.longitude, point.latitude] as Position,
      },
      properties: {
        course: point.course,
        timestamp: point.timestamp,
        pointIndex: index,
      },
    } as VesselTrackPositionFeature)
  }
  return positions
}

/** Bbox of the points between `startTime` and `endTime` (inclusive), `null` when none */
export function getTrackBbox(
  data: VesselTrackData,
  { startTime, endTime }: { startTime: number; endTime: number }
) {
  const positions = data.attributes?.getPath?.value
  const positionsSize = data.attributes?.getPath?.size
  const timestamps = data.attributes?.getTimestamp?.value
  if (!timestamps?.length) return null
  // getTimestamp values are relative to data.timestampBase - rebase the bounds to match.
  const timestampBase = data.timestampBase ?? 0
  const relativeStartTime = toRelativeTimestamp(startTime, timestampBase)
  const relativeEndTime = toRelativeTimestamp(endTime, timestampBase)
  const timestampSize = data.attributes?.getTimestamp?.size || 1
  const pointCount = Math.floor(timestamps.length / timestampSize)
  const bounds = createLonLatBounds()
  // Every point is tested against the range instead of scanning between a first and a last
  // matching index: a vessel track holds the segments of every related identity concatenated,
  // so timestamps only ascend within a segment. An index range between the first and last match
  // therefore swallows whole segments that fall outside the range - for an 82 minute event it
  // was keeping 600 of 790 points and fitting the map to most of the year.
  for (let index = 0; index < pointCount; index++) {
    const timestamp = timestamps[index * timestampSize]
    if (timestamp < relativeStartTime || timestamp > relativeEndTime) continue
    extendLonLatBounds(
      bounds,
      positions[index * positionsSize],
      positions[index * positionsSize + 1]
    )
  }
  return lonLatBoundsToBbox(bounds)
}

export function getPointsWithCourse(segments: TrackSegment[]): TrackPoint[] {
  // getSegments already splits the track at gaps, so compute the course per segment:
  // it resets at every gap boundary and never bridges a hidden gap.
  return segments.flatMap((segment) => {
    if (!segment.length) return []
    return segment.flatMap((point, index) => {
      if (index < segment.length - 1) {
        const nextPoint = segment[index + 1]
        if (nextPoint.latitude === point.latitude && nextPoint.longitude === point.longitude) {
          return []
        }
        if (point.longitude && point.latitude && nextPoint?.longitude && nextPoint?.latitude) {
          try {
            const course = rhumbBearing(
              [point.longitude, point.latitude] as Position,
              [nextPoint.longitude, nextPoint.latitude] as Position
            )
            return { ...point, course }
          } catch {
            return []
          }
        }
        return []
      }
      return { ...point, course: 0 }
    })
  })
}

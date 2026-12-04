import type { Bbox } from '@globalfishingwatch/data-transforms'

/**
 * Running lon/lat extent. Longitudes are tracked both raw (-180..180) and shifted (0..360), so
 * the narrower span can be picked for tracks that cross the antimeridian.
 */
export type LonLatBounds = {
  minLon: number
  maxLon: number
  minShiftedLon: number
  maxShiftedLon: number
  minLat: number
  maxLat: number
}

export function createLonLatBounds(): LonLatBounds {
  return {
    minLon: Infinity,
    maxLon: -Infinity,
    minShiftedLon: Infinity,
    maxShiftedLon: -Infinity,
    minLat: Infinity,
    maxLat: -Infinity,
  }
}

export function extendLonLatBounds(bounds: LonLatBounds, longitude: number, latitude: number) {
  const shiftedLon = longitude < 0 ? longitude + 360 : longitude
  if (longitude < bounds.minLon) bounds.minLon = longitude
  if (longitude > bounds.maxLon) bounds.maxLon = longitude
  if (shiftedLon < bounds.minShiftedLon) bounds.minShiftedLon = shiftedLon
  if (shiftedLon > bounds.maxShiftedLon) bounds.maxShiftedLon = shiftedLon
  if (latitude < bounds.minLat) bounds.minLat = latitude
  if (latitude > bounds.maxLat) bounds.maxLat = latitude
}

/**
 * Picks the narrower of two longitude spans: raw (-180..180) and shifted (0..360).
 */
export function getNarrowestLonSpan(
  minLon: number,
  maxLon: number,
  minShiftedLon: number,
  maxShiftedLon: number
): [number, number] {
  if (maxShiftedLon - minShiftedLon >= maxLon - minLon) {
    return [minLon, maxLon]
  }
  return minShiftedLon > 180
    ? [minShiftedLon - 360, maxShiftedLon - 360]
    : [minShiftedLon, maxShiftedLon]
}

/** `null` when no point was added */
export function lonLatBoundsToBbox(bounds: LonLatBounds): Bbox | null {
  if (bounds.minLon === Infinity) return null
  const { minLon, maxLon, minShiftedLon, maxShiftedLon, minLat, maxLat } = bounds
  const [west, east] = getNarrowestLonSpan(minLon, maxLon, minShiftedLon, maxShiftedLon)
  return [west, minLat, east, maxLat]
}

/**
 * Each bbox is shifted by ±360 when that keeps the union narrower,
 * so tracks crossing the antimeridian don't span the whole world.
 */
export function mergeBboxes(bboxes: Bbox[]): Bbox {
  return bboxes.reduce((merged, current) => {
    const [west, south, east, north] = current
    const candidates: Bbox[] = [
      current,
      [west + 360, south, east + 360, north],
      [west - 360, south, east - 360, north],
    ]
    const best = candidates.reduce((a, b) =>
      Math.max(merged[2], b[2]) - Math.min(merged[0], b[0]) <
      Math.max(merged[2], a[2]) - Math.min(merged[0], a[0])
        ? b
        : a
    )
    return [
      Math.min(merged[0], best[0]),
      Math.min(merged[1], best[1]),
      Math.max(merged[2], best[2]),
      Math.max(merged[3], best[3]),
    ] as Bbox
  })
}

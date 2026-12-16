// Probe: numeric-string coordinates (CSV cells papaparse leaves as strings) through listToTrackSegments
import fc from '../../../node_modules/fast-check'
import { listToTrackSegments } from '../src/list-to-track-segments/list-to-track-segments'

const kept = (lat: any, lon: any) =>
  listToTrackSegments({
    records: [{ lat, lon }],
    latitude: 'lat',
    longitude: 'lon',
    lineColorBarOptions: [{ value: '#a' }],
  } as any).segments.flat(2)
for (const [a, b] of [
  ['45.5', '10.25'],
  ['45', '10'],
  ['-45.5', '-10.25'],
  ['0', '0'],
  ['45.5', 10],
  [45.5, '10'],
])
  console.log(
    JSON.stringify([a, b]),
    '->',
    JSON.stringify(kept(a, b).map((p) => [p.latitude, p.longitude]))
  )
let n = 0,
  dropped = 0,
  wrong = 0
fc.assert(
  fc.property(
    fc.double({ min: -90, max: 90, noNaN: true }),
    fc.double({ min: -180, max: 180, noNaN: true }),
    fc.integer({ min: 0, max: 6 }),
    (lat, lon, d) => {
      n++
      const pts = kept(lat.toFixed(d), lon.toFixed(d))
      if (!pts.length) dropped++
      else if (
        Math.abs(pts[0].latitude - Number(lat.toFixed(d))) > 1e-9 ||
        Math.abs(pts[0].longitude - Number(lon.toFixed(d))) > 1e-9
      )
        wrong++
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `numeric-string coordinate pairs (0..6 decimals): ${dropped} of ${n} dropped, ${wrong} kept with a different value`
)

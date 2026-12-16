// Probe: realistic vessel tracks (random walk, CSV rows shuffled) through getTrackFromList's two calls
import fc from '../../../node_modules/fast-check'
import { listToTrackSegments } from '../src/list-to-track-segments/list-to-track-segments'
import segmentsToGeoJSON from '../src/segments/segments-to-geojson'

const COLORS = [{ value: '#a' }]
const run = (records: any[]) =>
  listToTrackSegments({
    records,
    latitude: 'lat',
    longitude: 'lon',
    startTime: 't',
    lineId: 'id',
    lineColorBarOptions: COLORS,
  } as any)

// a walk of 3..60 points, steps of up to 2 degrees, start anywhere; one point per hour
const walk = (startLon: fc.Arbitrary<number>) =>
  fc
    .record({
      lon0: startLon,
      lat0: fc.double({ min: -60, max: 60, noNaN: true }),
      steps: fc.array(
        fc.tuple(
          fc.double({ min: -2, max: 2, noNaN: true }),
          fc.double({ min: -1, max: 1, noNaN: true })
        ),
        { minLength: 2, maxLength: 59 }
      ),
    })
    .map(({ lon0, lat0, steps }) => {
      let lon = lon0,
        lat = lat0
      const pts = [{ lon, lat }]
      for (const [dl, da] of steps) {
        lon += dl
        if (lon > 180) lon -= 360
        if (lon < -180) lon += 360
        lat += da
        pts.push({ lon, lat })
      }
      return pts.map((p, i) => ({
        id: 'v',
        lat: p.lat,
        lon: p.lon,
        t: 1_700_000_000_000 + i * 3_600_000,
      }))
    })

// 1. Rows in any order, one empty time cell (papaparse gives null): are the timed points in time order?
let n = 0,
  bad = 0
fc.assert(
  fc.property(
    walk(fc.double({ min: -170, max: 170, noNaN: true })),
    fc.nat(),
    fc.nat(),
    (rows, seedA, nullAt) => {
      n++
      const shuffled = [...rows].sort(
        (a, b) => ((a.t * 7919 + seedA) % 101) - ((b.t * 7919 + seedA) % 101)
      )
      shuffled[nullAt % shuffled.length] = { ...shuffled[nullAt % shuffled.length], t: null as any }
      const ts = run(shuffled)
        .segments.flat(2)
        .map((p) => p.timestamp)
        .filter((t) => t !== undefined) as number[]
      if (ts.some((t, i) => i > 0 && t < ts[i - 1])) bad++
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `shuffled tracks with ONE empty time cell: ${bad} of ${n} come out with timed points out of order`
)

// control: same, no null
let n0 = 0,
  bad0 = 0
fc.assert(
  fc.property(walk(fc.double({ min: -170, max: 170, noNaN: true })), fc.nat(), (rows, seedA) => {
    n0++
    const shuffled = [...rows].sort(
      (a, b) => ((a.t * 7919 + seedA) % 101) - ((b.t * 7919 + seedA) % 101)
    )
    const ts = run(shuffled)
      .segments.flat(2)
      .map((p) => p.timestamp!)
    if (ts.some((t, i) => i > 0 && t < ts[i - 1])) bad0++
    return true
  }),
  { seed: 20261215, numRuns: 2000 }
)
console.log(`control, no empty time cell: ${bad0} of ${n0} out of order`)

// 2. Tracks crossing the antimeridian: does the map geometry keep every point and connect across?
let crossing = 0,
  lost = 0,
  totalLost = 0,
  totalPts = 0
fc.assert(
  fc.property(walk(fc.double({ min: 175, max: 180, noNaN: true })), (rows) => {
    const lons = rows.map((r) => r.lon)
    if (!lons.some((l, i) => i > 0 && Math.abs(l - lons[i - 1]) > 180)) return true
    crossing++
    const gj = segmentsToGeoJSON(run(rows).segments)
    const kept = gj.features.flatMap((f) => f.geometry.coordinates).length
    totalPts += rows.length
    if (kept < rows.length) {
      lost++
      totalLost += rows.length - kept
    }
    return true
  }),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `antimeridian-crossing tracks: ${crossing}; with points missing from the geojson: ${lost} (${totalLost} of ${totalPts} points)`
)

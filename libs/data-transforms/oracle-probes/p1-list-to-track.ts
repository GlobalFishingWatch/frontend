// Probe: listToTrackSegments (+ segmentsToGeoJSON, as getTrackFromList calls them)
import fc from '../../../node_modules/fast-check'
import { listToTrackSegments } from '../src/list-to-track-segments/list-to-track-segments'
import segmentsToGeoJSON from '../src/segments/segments-to-geojson'

const COLORS = [{ value: '#a' }, { value: '#b' }, { value: '#c' }]
const cols = { latitude: 'lat', longitude: 'lon', startTime: 't', lineId: 'id' }
const run = (records: any[], extra: any = {}) =>
  listToTrackSegments({ records, ...cols, lineColorBarOptions: COLORS, ...extra } as any)

// --- fixed cases
console.log(
  'A sort with a null timestamp:',
  JSON.stringify(
    run([
      { id: 'a', lat: 1, lon: 1, t: '2025-01-03T00:00:00Z' },
      { id: 'a', lat: 2, lon: 2, t: null },
      { id: 'a', lat: 3, lon: 3, t: '2025-01-01T00:00:00Z' },
    ]).segments[0][0].map((p) => p.timestamp)
  )
)
console.log(
  'B epoch timestamp 0:',
  JSON.stringify(
    run([
      { id: 'a', lat: 1, lon: 1, t: 0 },
      { id: 'a', lat: 2, lon: 2, t: 1000 },
    ]).segments[0][0].map((p) => p.timestamp)
  )
)
console.log(
  'C lineId 0 point id:',
  run([
    { id: 0, lat: 1, lon: 1, t: 1 },
    { id: 0, lat: 2, lon: 2, t: 2 },
  ]).segments[0][0][0].id
)
const antimeridian = run([
  { id: 'a', lat: 1, lon: 179, t: 1 },
  { id: 'a', lat: 1.5, lon: 179.5, t: 2 },
  { id: 'a', lat: 2, lon: -179.5, t: 3 },
])
const gj = segmentsToGeoJSON(antimeridian.segments, antimeridian.metadata)
console.log(
  'D antimeridian geojson coords:',
  JSON.stringify(gj.features.map((f) => f.geometry.coordinates))
)
console.log(
  'E lon 200 kept:',
  JSON.stringify(
    run([
      { id: 'a', lat: 1, lon: 200, t: 1 },
      { id: 'a', lat: 1, lon: 10, t: 2 },
    ]).segments
  )
)
console.log(
  'F DMS strings:',
  JSON.stringify(run([{ id: 'a', lat: "45°30'N", lon: "10°15'E", t: 1 }]).segments)
)
console.log(
  'G line order with numeric ids 10,2:',
  JSON.stringify(
    run([
      { id: 10, lat: 1, lon: 1, t: 1 },
      { id: 2, lat: 1, lon: 1, t: 2 },
    ]).segments.map((l) => l[0][0].properties)
  )
)

// --- generated: one line, numeric lat/lon as papaparse dynamicTyping gives them, some null timestamps
const rec = fc.record({
  lat: fc.oneof(fc.integer({ min: -90, max: 90 }), fc.double({ min: -90, max: 90, noNaN: true })),
  lon: fc.oneof(
    fc.integer({ min: -180, max: 180 }),
    fc.double({ min: -180, max: 180, noNaN: true })
  ),
  t: fc.option(fc.integer({ min: 1, max: 2_000_000_000_000 }), { freq: 5 }),
})
let n = 0,
  unsorted = 0,
  lostInSegments = 0,
  bigJump = 0,
  lostInGeoJSON = 0
fc.assert(
  fc.property(fc.array(rec, { minLength: 2, maxLength: 40 }), (records) => {
    n++
    const rs = records.map((r) => ({ id: 'a', ...r }))
    const { segments } = run(rs)
    const pts = segments.flat(2)
    const ts = segments
      .flatMap((line) => line.flatMap((s) => s))
      .map((p) => p.timestamp)
      .filter((t) => t !== undefined) as number[]
    if (ts.some((t, i) => i > 0 && t < ts[i - 1])) unsorted++
    if (pts.length !== rs.length) lostInSegments++
    if (
      segments
        .flat()
        .some((s) => s.some((p, i) => i > 0 && Math.abs(p.longitude! - s[i - 1].longitude!) > 180))
    )
      bigJump++
    const coords = segmentsToGeoJSON(segments).features.flatMap((f) => f.geometry.coordinates)
    if (coords.length !== rs.length) lostInGeoJSON++
    return true
  }),
  { seed: 20261215, numRuns: 2000 }
)
console.log(`generated ${n} single-line tracks (~1 in 6 timestamps null):`)
console.log(`  timed points out of time order: ${unsorted}`)
console.log(`  valid records missing from segments: ${lostInSegments}`)
console.log(`  segment with |dLon|>180: ${bigJump}`)
console.log(`  valid records missing from geojson coordinates: ${lostInGeoJSON}`)

// generated, all timestamps present: does the geojson keep every point?
let n2 = 0,
  lost2 = 0,
  unsorted2 = 0
fc.assert(
  fc.property(
    fc.array(
      fc.record({
        lat: fc.double({ min: -90, max: 90, noNaN: true }),
        lon: fc.double({ min: -180, max: 180, noNaN: true }),
        t: fc.integer({ min: 1, max: 2_000_000_000_000 }),
      }),
      { minLength: 2, maxLength: 40 }
    ),
    (records) => {
      n2++
      const { segments } = run(records.map((r) => ({ id: 'a', ...r })))
      const ts = segments.flat(2).map((p) => p.timestamp!)
      if (ts.some((t, i) => i > 0 && t < ts[i - 1])) unsorted2++
      if (
        segmentsToGeoJSON(segments).features.flatMap((f) => f.geometry.coordinates).length !==
        records.length
      )
        lost2++
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `generated ${n2} tracks, every timestamp present: out of order ${unsorted2}, points lost in geojson ${lost2}`
)

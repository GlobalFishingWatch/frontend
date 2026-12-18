// Probe: trackValueArrayToSegments against an independent encoder of the vessels API valueArray format
// format: [nullValue, numSegments, ...segmentStartOffsets (in values), ...point values field by field]
import fc from '../../../node_modules/fast-check'
import {
  DEFAULT_NULL_VALUE,
  trackValueArrayToSegments,
} from '../src/track-value-array-to-segments/track-value-array-to-segments'

const SCALE: Record<string, number> = {
  longitude: 1e6,
  latitude: 1e6,
  speed: 1e6,
  course: 1e6,
  timestamp: 1e-3,
  elevation: 1,
  night: 1,
  fishing: 1,
  distance_from_port: 1,
}
const FIELDS = ['lonlat', 'timestamp', 'speed', 'course', 'elevation', 'night'] as const
const DECODED = ['longitude', 'latitude', 'timestamp', 'speed', 'course', 'elevation', 'night']

const encode = (segments: (number | null)[][][]) => {
  const offsets: number[] = []
  const values: number[] = []
  for (const seg of segments) {
    offsets.push(values.length)
    for (const p of seg) for (const v of p) values.push(v === null ? DEFAULT_NULL_VALUE : v)
  }
  return [DEFAULT_NULL_VALUE, segments.length, ...offsets, ...values]
}
// a point as encoded ints (or null), one per decoded field
const pointArb = fc.tuple(
  ...DECODED.map(() =>
    fc.option(fc.integer({ min: -2_000_000_000, max: 2_000_000_000 }), { freq: 8 })
  )
)
const expected = (segments: (number | null)[][][]) =>
  segments
    .filter((s) => s.length)
    .map((s) =>
      s.map((p) =>
        Object.fromEntries(DECODED.map((f, i) => [f, p[i] === null ? null : p[i]! / SCALE[f]]))
      )
    )

let n = 0,
  bad = 0,
  firstBad: any
fc.assert(
  fc.property(
    fc.array(fc.array(pointArb, { minLength: 1, maxLength: 6 }), { minLength: 0, maxLength: 6 }),
    (segs) => {
      n++
      const got = trackValueArrayToSegments(encode(segs), [...FIELDS] as any)
      if (JSON.stringify(got) !== JSON.stringify(expected(segs))) {
        bad++
        firstBad ??= { segs, got }
      }
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(`non-empty segments: ${bad} of ${n} decode differently from the encoder`)

// empty segments in the middle / at the end
let n2 = 0,
  bad2 = 0,
  ex2: any
fc.assert(
  fc.property(
    fc.array(fc.array(pointArb, { minLength: 0, maxLength: 4 }), { minLength: 1, maxLength: 6 }),
    (segs) => {
      n2++
      const got = trackValueArrayToSegments(encode(segs), [...FIELDS] as any)
      if (JSON.stringify(got) !== JSON.stringify(expected(segs))) {
        bad2++
        ex2 ??= { segs: segs.map((s) => s.length), got: got.map((s) => s.length) }
      }
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `segments that may be empty: ${bad2} of ${n2} differ (empty segments expected to vanish)`,
  ex2 ? JSON.stringify(ex2) : ''
)

// empty input
try {
  console.log(
    'empty valueArray ->',
    JSON.stringify(trackValueArrayToSegments([], [...FIELDS] as any))
  )
} catch (e) {
  console.log('empty valueArray throws', e)
}

// cost: segmentIndices.includes runs once per value
for (const k of [10, 1000, 10000]) {
  const segs = Array.from({ length: k }, () =>
    Array.from({ length: Math.floor(200000 / k) }, () => DECODED.map(() => 1))
  )
  const arr = encode(segs)
  const t0 = performance.now()
  trackValueArrayToSegments(arr, [...FIELDS] as any)
  console.log(`${arr.length} values in ${k} segments: ${(performance.now() - t0).toFixed(0)} ms`)
}

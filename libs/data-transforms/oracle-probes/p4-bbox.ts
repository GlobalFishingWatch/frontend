// Probe: segmentsToBbox (FitBounds.tsx, SearchBasicResult.tsx, track-labeler) against min/max of the points
import fc from '../../../node_modules/fast-check'
import { filterSegmentsByTimerange } from '../src/segments/segments-timerange-filter'
import { segmentsToBbox } from '../src/segments/segments-to-bbox'

const P = (longitude: number, latitude: number, timestamp?: number) => ({
  longitude,
  latitude,
  timestamp,
})
console.log(
  'equator crossing [(-5,-2),(0,0),(5,0)] ->',
  JSON.stringify(segmentsToBbox([[P(-5, -2), P(0, 0), P(5, 0)]]))
)
console.log('track along the equator only ->', JSON.stringify(segmentsToBbox([[P(1, 0), P(3, 0)]])))
console.log(
  'prime meridian then west: [(0,10),(-3,12)] ->',
  JSON.stringify(segmentsToBbox([[P(0, 10), P(-3, 12)]]))
)
console.log(
  'wrap skip after lon 0: [(170,1),(0,1)... no] [(0,1),(179,1),(-179,1)] ->',
  JSON.stringify(segmentsToBbox([[P(10, 1), P(179, 1), P(-179, 1)]]))
)
console.log(
  'timerange [1000,2000] on t=1000,1500,2000 ->',
  JSON.stringify(
    filterSegmentsByTimerange([[P(1, 1, 1000), P(1, 1, 1500), P(1, 1, 2000)]], {
      start: 1000,
      end: 2000,
    })
  )
)

// generated: tracks within lon [-90, 90] (no antimeridian question), lat on a 0.5 degree grid (GPS rounding)
const pt = fc.record({
  longitude: fc.integer({ min: -180, max: 180 }).map((x) => x / 2),
  latitude: fc.integer({ min: -60, max: 60 }).map((x) => x / 2),
})
let n = 0,
  bad = 0,
  ex: any
fc.assert(
  fc.property(
    fc.array(fc.array(pt, { minLength: 2, maxLength: 20 }), { minLength: 1, maxLength: 3 }),
    (segs) => {
      n++
      const pts = segs.flat()
      const model = [
        Math.min(...pts.map((p) => p.longitude)),
        Math.min(...pts.map((p) => p.latitude)),
        Math.max(...pts.map((p) => p.longitude)),
        Math.max(...pts.map((p) => p.latitude)),
      ]
      const got = segmentsToBbox(segs as any)
      if (JSON.stringify(got) !== JSON.stringify(model)) {
        bad++
        ex ??= { segs, got, model }
      }
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `tracks on a 0.5 degree grid: bbox differs from min/max of the points in ${bad} of ${n}`
)
console.log(
  'smallest-looking example model vs got:',
  JSON.stringify(ex && { model: ex.model, got: ex.got })
)

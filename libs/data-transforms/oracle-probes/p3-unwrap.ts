// unwrapFeatureLongitudes: does every part land in [-180,180], keep each position equal mod 360, and keep a polygon's rings together?
import { booleanPointInPolygon } from '../../../node_modules/@turf/turf'
import fc from '../../../node_modules/fast-check'
import { unwrapFeatureLongitudes } from '../src/wrap-longitudes/wrap-longitudes.ts'

const sq = (x0: number, y0: number, w: number) => [
  [x0, y0],
  [x0 + w, y0],
  [x0 + w, y0 + w],
  [x0, y0 + w],
  [x0, y0],
]
const f = (geometry: any) => ({ type: 'Feature', properties: {}, geometry }) as any
// outer ring 178..188 (one world east, centred 183 -> shifted), hole 181..183
const holed = f({ type: 'Polygon', coordinates: [sq(175, 0, 10), sq(181, 2, 2)] })
const out = unwrapFeatureLongitudes(holed).geometry.coordinates
console.log(
  'outer',
  JSON.stringify(out[0].map((p: number[]) => p[0])),
  'hole',
  JSON.stringify(out[1].map((p: number[]) => p[0]))
)
console.log(
  'hole centre inside outer after unwrap?',
  booleanPointInPolygon([out[1][0][0] + 1, 3], { type: 'Polygon', coordinates: [out[0]] })
)
// a ring straddling the seam
console.log(
  'straddling ring 179..181 ->',
  JSON.stringify(
    unwrapFeatureLongitudes(
      f({ type: 'Polygon', coordinates: [sq(179, 0, 2)] })
    ).geometry.coordinates[0].map((p: number[]) => p[0])
  )
)
console.log(
  'LineString vs MultiPoint same positions:',
  JSON.stringify(
    unwrapFeatureLongitudes(
      f({
        type: 'LineString',
        coordinates: [
          [170, 0],
          [-190, 0],
        ],
      })
    ).geometry.coordinates
  ),
  JSON.stringify(
    unwrapFeatureLongitudes(
      f({
        type: 'MultiPoint',
        coordinates: [
          [170, 0],
          [-190, 0],
        ],
      })
    ).geometry.coordinates
  )
)
console.log(
  'lon exactly 180 / 540:',
  JSON.stringify(
    unwrapFeatureLongitudes(f({ type: 'Point', coordinates: [180, 0] })).geometry.coordinates
  ),
  JSON.stringify(
    unwrapFeatureLongitudes(f({ type: 'Point', coordinates: [540, 0] })).geometry.coordinates
  ),
  JSON.stringify(
    unwrapFeatureLongitudes(f({ type: 'Point', coordinates: [-180, 0] })).geometry.coordinates
  )
)
console.log(
  'GeometryCollection untouched:',
  JSON.stringify(
    unwrapFeatureLongitudes(
      f({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [-181, 0] }] })
    ).geometry
  )
)

// holed polygons in a world copy: outer square, hole fully inside, both shifted by k worlds
let n = 0,
  split = 0,
  outOfRange = 0
let ex: any
fc.assert(
  fc.property(
    fc.integer({ min: -200, max: 170 }),
    fc.integer({ min: 4, max: 40 }),
    fc.double({ min: 0.1, max: 0.8, noNaN: true }),
    fc.constantFrom(-360, 0, 360),
    (x0, w, t, k) => {
      const hx = x0 + w * t,
        hw = Math.min(1, (x0 + w - hx) / 2)
      const g = f({ type: 'Polygon', coordinates: [sq(x0 + k, 0, w), sq(hx + k, 1, hw)] })
      n++
      const [o, h] = unwrapFeatureLongitudes(g).geometry.coordinates
      const shiftO = o[0][0] - (x0 + k),
        shiftH = h[0][0] - (hx + k)
      if (shiftO !== shiftH) {
        split++
        if (!ex || w < ex.w) ex = { x0: x0 + k, w, hx: hx + k, shiftO, shiftH }
      }
      if ([...o, ...h].some(([lon]: number[]) => lon < -180 || lon > 180)) outOfRange++
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `holed polygons whose hole moves to a different world than its outer ring: ${split} of ${n}`
)
console.log(`holed polygons left with a vertex outside [-180,180]: ${outOfRange} of ${n}`)
console.log('smallest', JSON.stringify(ex))

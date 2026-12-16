// splitGeometryAtAntimeridian: is every point of the world inside the output exactly when one of its world copies is inside the input?
import { booleanPointInPolygon } from '../../../node_modules/@turf/turf'
import fc from '../../../node_modules/fast-check'
import {
  splitGeometryAtAntimeridian,
  wrapGeometryBbox,
} from '../src/wrap-longitudes/wrap-longitudes.ts'

const rect = (x0: number, x1: number, y0 = -10, y1 = 10) => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ],
]
const inside = (g: any, p: number[]) => booleanPointInPolygon(p, g, { ignoreBoundary: true })
const insideAnyCopy = (g: any, [x, y]: number[]) =>
  [-360, 0, 360].some((k) => inside(g, [x + k, y]))
const show = (name: string, g: any) => {
  const out = splitGeometryAtAntimeridian(g) as any
  const lons = JSON.stringify(out.coordinates).match(/-?\d+(\.\d+)?(?=,-?\d)/g)
  console.log(
    name,
    '->',
    out.type,
    'parts',
    out.type === 'MultiPolygon' ? out.coordinates.length : 1,
    'lon range',
    Math.min(...lons!.map(Number)),
    Math.max(...lons!.map(Number))
  )
  return out
}
const both = { type: 'MultiPolygon', coordinates: [rect(170, 190), rect(-190, -170)] }
const o = show('spills over both seams (170..190 and -190..-170)', both)
for (const p of [
  [175, 0],
  [-175, 0],
  [-185 + 360, 0],
  [185 - 360, 0],
])
  console.log('  point', p, 'in input copy', insideAnyCopy(both, p), 'in output', inside(o, p))
show('two worlds east (530..550)', { type: 'Polygon', coordinates: rect(530, 550) })

const lonPairs = fc.tuple(fc.integer({ min: -250, max: 250 }), fc.integer({ min: 2, max: 60 }))
let n = 0,
  wrong = 0,
  outRange = 0
let ex: any
fc.assert(
  fc.property(fc.array(lonPairs, { minLength: 1, maxLength: 3 }), (parts) => {
    // disjoint parts so the input is a valid MultiPolygon
    const sorted = [...parts].sort((a, b) => a[0] - b[0])
    const polys: any[] = []
    let last = -Infinity
    for (const [x0, w] of sorted) {
      if (x0 <= last + 1) continue
      polys.push(rect(x0, x0 + w))
      last = x0 + w
    }
    const g = { type: 'MultiPolygon', coordinates: polys }
    const lo = Math.min(...polys.map((p) => p[0][0][0])),
      hi = Math.max(...polys.map((p) => p[0][1][0]))
    if (hi - lo >= 360) return true
    n++
    const out = splitGeometryAtAntimeridian(g as any) as any
    if (
      JSON.stringify(out.coordinates)
        .match(/-?\d+(\.\d+)?(?=,-?\d)/g)!
        .some((v) => Math.abs(Number(v)) > 180)
    )
      outRange++
    for (let x = -179.5; x < 180; x += 1) {
      if (insideAnyCopy(g, [x, 0]) !== inside(out, [x, 0])) {
        wrong++
        if (!ex || polys.length < ex.polys.length)
          ex = { polys: polys.map((p) => [p[0][0][0], p[0][1][0]]), x }
        break
      }
    }
    return true
  }),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `geometries where some longitude's membership changes: ${wrong} of ${n}; output with a lon outside ±180: ${outRange}`
)
console.log('smallest', JSON.stringify(ex))
console.log('wrapGeometryBbox of the both-seams input', wrapGeometryBbox(both as any))
const westAndEast = { type: 'MultiPolygon', coordinates: [rect(170, 190), rect(-200, -185)] }
const o2 = splitGeometryAtAntimeridian(westAndEast as any) as any
for (const p of [
  [165, 0],
  [-175, 0],
])
  console.log(
    'west+east spill, point',
    p,
    'in input copy',
    insideAnyCopy(westAndEast, p),
    'in output',
    inside(o2, p)
  )
const far = splitGeometryAtAntimeridian({
  type: 'Polygon',
  coordinates: rect(530, 550),
} as any) as any
console.log(
  '530..550, point -175 in input copy (via +720)',
  inside({ type: 'Polygon', coordinates: rect(530, 550) }, [-175 + 720, 0]),
  'in output',
  inside(far, [-175, 0])
)

import fc from '../../../node_modules/fast-check'
import { isValidLngLat, parseCoords, toLngLatCoordinates } from '../src/coordinates/coordinates.ts'
import { wrapGeometryBbox } from '../src/wrap-longitudes/wrap-longitudes.ts'

const tri = (lons: number[]) =>
  ({
    type: 'MultiPolygon',
    coordinates: lons.map((x) => [
      [
        [x, 0],
        [x + 1, 0],
        [x, 1],
        [x, 0],
      ],
    ]),
  }) as any
console.log(
  'parts at -170,-10,10,170 ->',
  wrapGeometryBbox(tri([-170, -10, 9, 169])),
  'narrowest cover is 9..190 (width 181)'
)
// minimal covering arc vs wrapGeometryBbox width, for multipolygons of small parts
const minArc = (xs: number[]) => {
  const s = [...xs].map((x) => ((x % 360) + 360) % 360).sort((a, b) => a - b)
  let gap = 360 - (s[s.length - 1] - s[0])
  for (let i = 1; i < s.length; i++) gap = Math.max(gap, s[i] - s[i - 1])
  return 360 - gap
}
let n = 0,
  wider = 0,
  notCover = 0
let ex: any
fc.assert(
  fc.property(
    fc.array(fc.integer({ min: -179, max: 178 }), { minLength: 1, maxLength: 5 }),
    (lons) => {
      n++
      const g = tri(lons)
      const xs = g.coordinates.flat(2).map((p: number[]) => p[0])
      const b = wrapGeometryBbox(g)
      if (xs.some((x: number) => ![-360, 0, 360].some((k) => x + k >= b[0] && x + k <= b[2])))
        notCover++
      if (b[2] - b[0] > minArc(xs) + 1e-9) {
        wider++
        if (!ex || lons.length < ex.lons.length) ex = { lons, b, min: minArc(xs) }
      }
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `bbox misses a vertex: ${notCover} of ${n}; bbox wider than the narrowest cover: ${wider} of ${n}`,
  JSON.stringify(ex)
)

console.log(
  'parseCoords numbers',
  JSON.stringify(parseCoords(123, 45)),
  'vs strings',
  JSON.stringify(parseCoords('123', '45'))
)
console.log(
  'parseCoords NaN',
  JSON.stringify(parseCoords(NaN, 3)),
  'Infinity',
  JSON.stringify(parseCoords(Infinity, 3))
)
console.log(
  'isValidLngLat(500, 0)',
  isValidLngLat(500, 0),
  'toLngLat(true, 0)',
  JSON.stringify(toLngLatCoordinates(true, 0)),
  "toLngLat('0x10','1e1')",
  JSON.stringify(toLngLatCoordinates('0x10', '1e1'))
)

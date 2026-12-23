// segmentsToBbox / eventsToBbox: does the bbox cover every track point (in some world copy) and stay narrower than 360?
import fc from '../../../node_modules/fast-check'
import { eventsToBbox } from '../src/events/events-to-bbox.ts'
import { segmentsToBbox } from '../src/segments/segments-to-bbox.ts'

const seg = (pts: [number, number][]) =>
  [pts.map(([longitude, latitude]) => ({ longitude, latitude }))] as any
console.log(
  'equator crossing  ',
  segmentsToBbox(
    seg([
      [10, 5],
      [11, 0],
      [12, -5],
    ])
  ),
  '(expected [10,-5,12,5])'
)
console.log(
  'prime meridian    ',
  segmentsToBbox(
    seg([
      [-5, 40],
      [0, 50],
      [5, 45],
    ])
  ),
  '(expected [-5,40,5,50])'
)
console.log('only point at lat0', segmentsToBbox(seg([[3, 0]])), '(expected [3,0,3,0])')
console.log(
  'antimeridian      ',
  segmentsToBbox(
    seg([
      [179, 1],
      [-179, 2],
    ])
  ),
  '(expected [179,1,181,2])'
)
console.log(
  'antimeridian after a lon 0 point',
  segmentsToBbox(
    seg([
      [0, 1],
      [-170, 1],
      [170, 1],
    ])
  )
)
console.log(
  'events lat 0      ',
  eventsToBbox([{ coordinates: [10, 0] }, { coordinates: [20, 5] }] as any),
  '(expected [10,0,20,5])'
)

const covers = (b: number[], [lon, lat]: number[]) =>
  lat >= b[1] &&
  lat <= b[3] &&
  [-360, 0, 360].some((k) => lon + k >= b[0] - 1e-9 && lon + k <= b[2] + 1e-9)
// a track is a random walk with steps < 180 deg, as a real vessel track; one coordinate snapped to a grid sometimes
const track = fc.tuple(
  fc.integer({ min: -179, max: 179 }),
  fc.integer({ min: -80, max: 80 }),
  fc.array(fc.tuple(fc.integer({ min: -30, max: 30 }), fc.integer({ min: -5, max: 5 })), {
    minLength: 1,
    maxLength: 30,
  })
)
let n = 0,
  notCovering = 0,
  tooWide = 0,
  nonZeroMiss = 0
let example: any
fc.assert(
  fc.property(track, ([lon0, lat0, steps]) => {
    const pts: [number, number][] = [[lon0, lat0]]
    for (const [dx, dy] of steps) {
      const [lon, lat] = pts[pts.length - 1]
      let nl = lon + dx
      if (nl > 180) nl -= 360
      if (nl < -180) nl += 360
      pts.push([nl, Math.max(-85, Math.min(85, lat + dy))])
    }
    n++
    const b = segmentsToBbox(seg(pts))
    const missed = pts.filter((p) => !covers(b, p))
    if (missed.some(([a, c]) => a !== 0 && c !== 0)) nonZeroMiss++
    if (missed.length) {
      notCovering++
      if (!example || pts.length < example.pts.length) example = { pts, b, missed }
    }
    if (b[2] - b[0] > 360) tooWide++
    return true
  }),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `tracks whose bbox misses a point: ${notCovering} of ${n}; wider than 360: ${tooWide}; misses of a point with no 0 coordinate: ${nonZeroMiss}`
)
console.log('smallest', JSON.stringify(example))

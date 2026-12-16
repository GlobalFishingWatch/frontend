// isFeatureInBounds / filterFeaturesByBounds: does a cell's membership match "some world copy of its SW corner lies inside the viewport"?
import fc from '../../../node_modules/fast-check'
import {
  filterFeaturesByBounds,
  isFeatureInBounds,
} from '../src/features/filter-features-by-bounds.ts'

const cell = (lon: number, lat: number) =>
  ({ coordinates: [lon, lat, lon + 1, lat], properties: { values: [], startOffsets: [] } }) as any
const bounds = { west: -10, east: 10, south: -10, north: 10 }
console.log('cell lon=0  lat=5 ', isFeatureInBounds(cell(0, 5), bounds), '(expected true)')
console.log('cell lon=5  lat=0 ', isFeatureInBounds(cell(5, 0), bounds), '(expected true)')
console.log('cell lon=1e-9 lat=5', isFeatureInBounds(cell(1e-9, 5), bounds))
console.log(
  'point lon=0 lat=5 ',
  isFeatureInBounds(
    { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 5] }, properties: {} } as any,
    bounds
  )
)
console.log(
  'lat outside, lat=0 trick: lat=0 with south=1',
  isFeatureInBounds(cell(5, 0), { west: -10, east: 10, south: 1, north: 10 }),
  '(expected false)'
)
console.log(
  'edges: lon==west',
  isFeatureInBounds(cell(-10, 5), bounds),
  'lat==north',
  isFeatureInBounds(cell(5, 10), bounds)
)

// grid of 1-degree cells (SW corners on integer degrees, like a fourwings grid) over random viewports
const model = (lon: number, lat: number, b: typeof bounds) =>
  lat >= b.south &&
  lat <= b.north &&
  [-360, 0, 360].some((k) => lon + k > b.west && lon + k < b.east)
let viewports = 0,
  broken = 0,
  cellsWrong = 0,
  cellsTotal = 0
let smallest: any
const cls = { lon0: 0, lat0: 0, other: 0 }
fc.assert(
  fc.property(
    fc.integer({ min: -170, max: 160 }),
    fc.integer({ min: 2, max: 60 }),
    fc.integer({ min: -80, max: 70 }),
    fc.integer({ min: 2, max: 20 }),
    (w, width, s, height) => {
      const b = { west: w + 0.5, east: w + 0.5 + width, south: s + 0.5, north: s + 0.5 + height }
      viewports++
      let wrong = 0
      for (let lon = -180; lon < 180; lon++)
        for (let lat = s - 2; lat <= s + height + 2; lat++) {
          cellsTotal++
          if (isFeatureInBounds(cell(lon, lat), b) !== model(lon, lat, b)) {
            wrong++
            if (lon === 0) cls.lon0++
            else if (lat === 0) cls.lat0++
            else cls.other++
            if (!smallest || width < smallest.width) smallest = { b, lon, lat, width }
          }
        }
      if (wrong) {
        broken++
        cellsWrong += wrong
      }
      return true
    }
  ),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `viewports where some cell's membership is wrong: ${broken} of ${viewports}; wrong cells ${cellsWrong} of ${cellsTotal}`
)
console.log('wrong cells by class', JSON.stringify(cls))
console.log('example', JSON.stringify(smallest))
const out = filterFeaturesByBounds({ features: [cell(0, 5), cell(1, 5), cell(-1, 5)], bounds })
console.log(
  'filterFeaturesByBounds keeps',
  out.map((f: any) => f.coordinates[0]),
  '(expected [0,1,-1])'
)

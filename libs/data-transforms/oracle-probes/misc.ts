import fc from '../../../node_modules/fast-check'
import { stickToClosestInterval } from '../src/dates/dates.ts'
import { toFiniteNumber } from '../src/numbers/numbers.ts'
import { pointsListToGeojson } from '../src/points/points-to-geojson.ts'

for (const v of [
  0,
  '0',
  '',
  ' ',
  '\n',
  null,
  undefined,
  false,
  true,
  [],
  [7],
  'NaN',
  'Infinity',
  '1e3',
  '0x10',
])
  console.log('toFiniteNumber', JSON.stringify(v), '→', toFiniteNumber(v))
let n = 0,
  bad = 0
fc.assert(
  fc.property(fc.stringMatching(/^[ \t\n\r]{1,4}$/), (s) => {
    n++
    if (toFiniteNumber(s) !== undefined) bad++
    return true
  }),
  { seed: 20261215, numRuns: 500 }
)
console.log(`whitespace-only strings read as a number: ${bad}/${n}`)
console.log(
  'stick reversed',
  JSON.stringify(
    stickToClosestInterval({ start: '2024-03-10T00:00:00.000Z', end: '2024-03-01T00:00:00.000Z' })
  )
)
// ids: the id column holds 0 / '' / duplicates
const rows = [
  { lat: 1, lon: 1, vid: 'a' },
  { lat: 1, lon: 1, vid: 0 },
  { lat: 'x', lon: 1, vid: 'b' },
  { lat: 1, lon: 1, vid: 1 },
  { lat: 1, lon: 1, vid: null },
  { lat: 1, lon: 1, vid: 4 },
]
const g = pointsListToGeojson(rows, { latitude: 'lat', longitude: 'lon', id: 'vid' } as any) as any
console.log(
  'ids',
  JSON.stringify(g.features.map((f: any) => f.properties.id)),
  'vid',
  JSON.stringify(g.features.map((f: any) => f.properties.vid))
)
// Share: rows with unique non-null ids in the id column, how often do output ids collide?
const arb = fc.uniqueArray(fc.integer({ min: 0, max: 20 }), { minLength: 2, maxLength: 10 })
let m = 0,
  coll = 0,
  changed = 0
fc.assert(
  fc.property(arb, (ids) => {
    m++
    const f = (
      pointsListToGeojson(
        ids.map((vid) => ({ lat: 1, lon: 1, vid })),
        { latitude: 'lat', longitude: 'lon', id: 'vid' } as any
      ) as any
    ).features.map((x: any) => x.properties.id)
    if (new Set(f).size !== f.length) coll++
    if (f.some((x: any, i: number) => x !== ids[i])) changed++
    return true
  }),
  { seed: 20261215, numRuns: 1000 }
)
console.log(
  `unique id columns: output id differs from the cell ${changed}/${m}, output ids collide ${coll}/${m}`
)

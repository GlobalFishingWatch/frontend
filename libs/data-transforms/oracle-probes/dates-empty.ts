import fc from '../../../node_modules/fast-check'
import { getISODateByInterval, getUTCDate, getUTCDateTime } from '../src/dates/dates.ts'
import { pointsListToGeojson } from '../src/points/points-to-geojson.ts'

const iso = (d: Date) => (isNaN(d.getTime()) ? 'Invalid Date' : d.toISOString())
console.log('TZ', process.env.TZ ?? '(system)')
for (const v of [
  '',
  ' ',
  null,
  undefined,
  '2024',
  '20240115',
  '1705312800',
  'n/a',
  '2024-01-15',
  '2024-01-15T10:00',
  '2024-01-15 10:00:00',
  '15/01/2024 10:00',
  'Mon, 15 Jan 2024 10:00:00',
]) {
  console.log('getUTCDate', JSON.stringify(v), '→', iso(getUTCDate(v as any)))
}
console.log('getUTCDateTime("n/a") →', getUTCDateTime('n/a').toISO(), '(now?)')
console.log('getISODateByInterval("n/a","DAY") →', getISODateByInterval('n/a', 'DAY'))
// Upload flow: a CSV row whose time cell is empty / missing
const rows = [
  { lat: 1, lon: 2, time: '2024-01-15T10:00:00Z' },
  { lat: 1, lon: 2, time: '' },
  { lat: 1, lon: 2, time: null },
  { lat: 1, lon: 2 },
  { lat: 1, lon: 2, time: 'n/a' },
]
const fcol = pointsListToGeojson(rows, {
  latitude: 'lat',
  longitude: 'lon',
  startTime: 'time',
} as any) as any
fcol.features.forEach((f: any, i: number) =>
  console.log(
    'row',
    i,
    JSON.stringify(rows[i].time),
    '→ time',
    f.properties.time,
    f.properties.time != null && !isNaN(f.properties.time)
      ? new Date(f.properties.time).toISOString()
      : ''
  )
)
console.log('metadata', JSON.stringify(fcol.metadata))
// Share: rows whose time cell is empty-like (null/''/whitespace/missing) and still get a valid date
const emptyLike = fc.constantFrom<any>('', ' ', '  ', '\t', null, undefined)
let n = 0,
  bad = 0
fc.assert(
  fc.property(emptyLike, (v) => {
    n++
    if (!isNaN(getUTCDate(v).getTime())) bad++
    return true
  }),
  { seed: 20261215, numRuns: 500 }
)
console.log(`empty-like cells read as a real date: ${bad}/${n}`)
// Share: day-only ISO / dd/MM/yyyy strings read at UTC midnight regardless of TZ
const day = fc
  .date({ min: new Date('1990-01-01'), max: new Date('2030-12-31'), noInvalidDate: true })
  .map((d) => d.toISOString().slice(0, 10))
let m = 0,
  off = 0
fc.assert(
  fc.property(day, (s) => {
    m++
    const [y, mo, d] = s.split('-')
    for (const v of [s, `${d}/${mo}/${y}`, `${s} 00:00:00`])
      if (iso(getUTCDate(v)) !== `${s}T00:00:00.000Z`) off++
    return true
  }),
  { seed: 20261215, numRuns: 1000 }
)
console.log(`day strings not read as UTC midnight: ${off}/${m * 3}`)

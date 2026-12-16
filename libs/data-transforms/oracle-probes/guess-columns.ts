import fc from '../../../node_modules/fast-check'
import { guessColumnsFromFilters } from '../src/schema/guess-columns.ts'

const filtersOf = (cols: string[]) =>
  ({ userContextLayers: cols.map((id) => ({ id, label: id, type: 'string' })) }) as any
const show = (cols: string[]) =>
  console.log(JSON.stringify(cols), '→', JSON.stringify(guessColumnsFromFilters(filtersOf(cols))))
// hand cases (ids as getFilterIdClean produces them)
show(['platform', 'lat_dd', 'lon_dd', 'obs_time'])
show(['lat_long', 'speed'])
show(['vessel_name', 'salon', 'latitude_wgs84', 'longitude_wgs84'])
show(['last_update', 'event_time', 'gps_lat', 'gps_lon'])
show(['lat', 'lon', 'flag'])
// Generated: one true lat, one true lon, one true time column, plus ordinary decoy headers, shuffled
const decoys = [
  'platform',
  'plate_number',
  'relation',
  'translation',
  'colony',
  'salon',
  'balloon_id',
  'along_track',
  'updated',
  'last_update',
  'mandate',
  'validated',
  'lifetime',
  'runtime',
  'vessel_name',
  'flag',
  'speed',
  'catch_kg',
]
const trueLat = ['lat_dd', 'gps_lat', 'latitude_wgs84', 'decimal_latitude', 'lat_deg']
const trueLon = ['lon_dd', 'gps_lon', 'longitude_wgs84', 'decimal_longitude', 'lon_deg']
const trueTime = ['obs_time', 'start_time', 'event_date', 'date_utc', 'timestamp_utc']
const arb = fc
  .tuple(fc.subarray(decoys, { maxLength: 4 }), fc.nat(4), fc.nat(4), fc.nat(4))
  .chain(([d, a, b, c]) =>
    fc
      .shuffledSubarray([...d, trueLat[a], trueLon[b], trueTime[c]], { minLength: d.length + 3 })
      .map((cols) => ({ cols, lat: trueLat[a], lon: trueLon[b], time: trueTime[c] }))
  )
let n = 0
const wrong = { latitude: 0, longitude: 0, timestamp: 0, same: 0 }
const ex: string[] = []
fc.assert(
  fc.property(arb, ({ cols, lat, lon, time }) => {
    n++
    const g = guessColumnsFromFilters(filtersOf(cols))
    if (g.latitude !== lat) wrong.latitude++
    if (g.longitude !== lon) wrong.longitude++
    if (g.timestamp !== time) wrong.timestamp++
    if (g.latitude && g.latitude === g.longitude) wrong.same++
    if ((g.latitude !== lat || g.longitude !== lon) && ex.length < 3)
      ex.push(`${JSON.stringify(cols)} → ${JSON.stringify(g)}`)
    return true
  }),
  { seed: 20261215, numRuns: 2000 }
)
console.log(
  `of ${n}: wrong latitude ${wrong.latitude}, wrong longitude ${wrong.longitude}, wrong timestamp ${wrong.timestamp}, lat===lon ${wrong.same}`
)
ex.forEach((e) => console.log(' ', e))

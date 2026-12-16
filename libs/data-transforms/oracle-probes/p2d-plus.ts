// Probe: CSV cells with an explicit '+' sign (papaparse keeps them as strings) through listToTrackSegments
import { listToTrackSegments } from '../src/list-to-track-segments/list-to-track-segments'

for (const [lat, lon] of [
  ['+45.5', '+10.25'],
  ['+45.5', '-10.25'],
  ['-45.5', '-10.25'],
  ['-45.123456', '-10.987654'],
])
  console.log(
    lat,
    lon,
    '->',
    JSON.stringify(
      listToTrackSegments({
        records: [{ lat, lon }],
        latitude: 'lat',
        longitude: 'lon',
        lineColorBarOptions: [{ value: '#a' }],
      } as any)
        .segments.flat(2)
        .map((p) => [p.latitude, p.longitude])
    )
  )

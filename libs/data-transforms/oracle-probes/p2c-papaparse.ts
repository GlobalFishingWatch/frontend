// Probe: which coordinate cells reach listToTrackSegments as strings after papaparse dynamicTyping (the CSV upload path)
import papaparse from '../../../node_modules/papaparse'

const csv =
  'lat,lon\n-45.5,-10.25\n" -45.5"," -10.25"\n+45.5,+10.25\n"45,5","10,25"\n45°30\'S,10°15\'W\n0x10,0x10\n'
for (const row of papaparse.parse(csv, { header: true, dynamicTyping: true, skipEmptyLines: true })
  .data as any[])
  console.log(JSON.stringify(row), typeof row.lat)

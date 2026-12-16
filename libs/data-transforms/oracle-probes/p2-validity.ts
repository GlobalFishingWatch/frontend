// Probe: does checkRecordValidity (the upload gate, NewTrackDataset.tsx) agree with what listToTrackSegments keeps?
import fc from '../../../node_modules/fast-check'
import { checkRecordValidity } from '../src/list-to-track-segments/check-record-validity'
import { listToTrackSegments } from '../src/list-to-track-segments/list-to-track-segments'

const cols = { latitude: 'lat', longitude: 'lon' }
const kept = (r: any) =>
  listToTrackSegments({
    records: [r],
    ...cols,
    lineColorBarOptions: [{ value: '#a' }],
  } as any).segments.flat(2).length === 1
const accepted = (r: any) => checkRecordValidity({ record: r, ...cols } as any).length === 0

for (const [lat, lon] of [
  [45, 200],
  ['45abc', 10],
  ["45°30'N", "10°15'E"],
  [' ', 10],
  [true, 10],
  ['0x10', 10],
  [90.5, 10],
  ['1e1', '2e1'],
] as any[]) {
  const r = { lat, lon }
  console.log(JSON.stringify(r), 'gate accepts:', accepted(r), ' track keeps:', kept(r))
}

// cells as papaparse dynamicTyping produces them: numbers, numeric/odd strings, null, booleans
const cell = fc.oneof(
  fc.double({ min: -250, max: 250, noNaN: true }),
  fc.integer({ min: -250, max: 250 }),
  fc.double({ min: -250, max: 250, noNaN: true }).map((d) => d.toFixed(3)),
  fc.constantFrom(null, '', ' ', true, false, 'N/A', "45°30'N", '12,5', '1e2', '45abc')
)
let n = 0,
  disagree = 0
const kinds: Record<string, number> = {}
fc.assert(
  fc.property(cell, cell, (lat, lon) => {
    n++
    const r = { lat, lon }
    const a = accepted(r),
      k = kept(r)
    if (a !== k) {
      disagree++
      const key = `gate ${a ? 'accepts' : 'rejects'}, track ${k ? 'keeps' : 'drops'}`
      kinds[key] = (kinds[key] || 0) + 1
    }
    return true
  }),
  { seed: 20261215, numRuns: 2000 }
)
console.log(`generated ${n} (lat, lon) cells: gate and track disagree on ${disagree}`, kinds)

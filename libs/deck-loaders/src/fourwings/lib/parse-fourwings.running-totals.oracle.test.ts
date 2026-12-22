/*
This oracle owns the running totals a parsed fourwings tile carries: the dense
`values`, `startOffsets`, `sums`, `counts` and `nonZeroCounts` that `parseFourwings`
builds for every cell and sublayer, through `setSublayerTotals`,
`fillFourwingsRunningTotals` and the shared buffers of `createTypedArrayArena`, and
the same totals `getFourwingsCellTotals` builds for data that never went through the
parser.

```ts
parseFourwings(tile with cell 3 = frames 2..5 → [4, noData, 0, 6], { aggregationOperation: 'avg' })
// → cell 3: values [4, NaN, 0, 6], startOffsets [2],
//           sums [0, 4, 4, 4, 10], counts [0, 1, 1, 2, 3], nonZeroCounts [0, 1, 1, 1, 2]
getFourwingsCellTotals([[4, null, 0, 6]])   // → the same values, sums and counts
```

A tile holds thousands of cells, and their totals are views into a few shared
buffers that grow in chunks. If two views overlapped, filling the totals of one cell
would overwrite the totals of a cell parsed earlier, and the map would show a wrong
total for that earlier cell. Each cell's own totals would still look correct at the
moment they were written. Is every cell's total still its own once the whole tile is
parsed?

Three parts make the behavior. A tile is one buffer per visible sublayer,
concatenated, with `buffersLength` giving each one's byte length (0 for a sublayer
the API had no tile for). A record is a cell number, its first and last absolute
frame, and one varint per frame; a varint equal to the sublayer's no-data value is a
hole. With temporal aggregation a record is a cell number and one varint. A value is
the varint descaled by the sublayer's `X-scale` and `X-offset` headers, stored as
Float32.

Running totals: for every tile, after the whole tile is parsed, every cell's
sublayer that holds data in its record has `values` equal to the record's descaled
values with `NaN` for holes, `startOffsets` equal to the record's first absolute frame
(frames since the epoch in the tile's interval, whatever chunk the tile was requested
for; 0 with temporal aggregation), and `sums`, `counts` and
`nonZeroCounts` equal to the prefix sum of the values with data, the prefix count of
frames with data and the prefix count of non-zero frames, each `values.length + 1`
long; `nonZeroCounts` exists exactly for avg tiles; a sublayer whose record holds no
data, or that has no record for the cell, has no values (JSDoc of
`FourwingsCellTotals` and `fillFourwingsRunningTotals`;
`.claude/rules/deck-loaders/fourwings-dense-running-totals.md`). Builder: for every
list of plain sublayer values, `getFourwingsCellTotals` returns the same values and
totals (its JSDoc).

The model sees only the records the history lists. It places each varint on its
frame, descales it, rounds it to Float32 and adds the prefix totals one frame at a
time. The driver encodes the records with the spec's own pbf fixtures, concatenates
the sublayer buffers the way loaders.gl joins the fetched buffers, parses, and
records every cell once the whole tile is parsed. Sums compare within 1e-9 of the
prefix's absolute total; everything else compares exactly.

Limits: up to 3 sublayers, up to 40 cells per sublayer, records of up to 40 frames,
varints up to 5000, scale 1, 0.1 or 0.01, offset 0 or 50. `sublayers` is always 1,
as `fetchFourwingsTileData` sends. Each cell appears at most once per sublayer, as
the API sends it. Not checked: cell geometry, ids, `byteLength`, which cells without
data appear as features, and the vectors and clusters parsers. Chosen by Claude on
2026-12-15 while j8seangel (GitHub j8seangel) was away: review the law before
trusting it.
*/
import type { Observation, Verdict } from '@tanstack/oracles'
import { oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import { createTypedArrayArena, getFourwingsCellTotals } from '../helpers/running-totals'
import { CONFIG_BY_INTERVAL } from '../helpers/time'

import {
  createAggregatedHeatmapPbfBuffer,
  createHeatmapPbfBuffer,
  createMockTileBBox,
} from './fourwings-test-fixtures'
import { NO_DATA_VALUE, parseFourwings } from './parse-fourwings'
import type { FourwingsFeature, ParseFourwingsOptions } from './types'

// ---------------------------------------------------------------------------
// Histories: the records each sublayer's tile holds, as the API sends them.
// `null` is a hole (the sublayer's no-data varint).
// ---------------------------------------------------------------------------

type TileRecord = { cellNum: number; start: number; varints: (number | null)[] }
type SublayerTile = {
  records: TileRecord[]
  scale: number
  offset: number
  noDataValue: number | null
}
type TileHistory = {
  op: 'sum' | 'avg'
  temporalAggregation: boolean
  sublayers: SublayerTile[]
}

const INTERVAL = 'DAY' as const
// records name absolute frames: a record's `start` counts from this realistic one
const FIRST_FRAME = CONFIG_BY_INTERVAL[INTERVAL].getIntervalFrame(Date.UTC(2026, 0, 1))

const varint = fc.oneof(
  { arbitrary: fc.integer({ min: 0, max: 20 }), weight: 3 },
  { arbitrary: fc.integer({ min: 0, max: 5000 }), weight: 2 },
  { arbitrary: fc.constant(null), weight: 2 }
)

// with temporal aggregation a record carries only its first varint
const record = fc.record({
  cellNum: fc.integer({ min: 0, max: 200 }),
  start: fc.integer({ min: 0, max: 30 }),
  varints: fc.array(varint, { minLength: 1, maxLength: 40 }),
})

const sublayerTile = fc.record({
  records: fc.uniqueArray(record, { maxLength: 40, selector: (r) => r.cellNum }),
  scale: fc.constantFrom(1, 0.1, 0.01),
  offset: fc.constantFrom(0, 50),
  noDataValue: fc.constantFrom<number | null>(null, null, 65535),
})

const tileHistory = fc.record({
  op: fc.constantFrom<'sum' | 'avg'>('sum', 'avg'),
  temporalAggregation: fc.boolean(),
  sublayers: fc.array(sublayerTile, { minLength: 1, maxLength: 3 }),
})

/** The varints the tile carries for a record */
const sent = (h: TileHistory, r: TileRecord) =>
  h.temporalAggregation ? r.varints.slice(0, 1) : r.varints

// ---------------------------------------------------------------------------
// Model: plain prefix totals of the descaled values. Never reads production.
// ---------------------------------------------------------------------------

type Totals = {
  startOffset: number
  values: (number | 'NaN')[]
  sums: number[]
  counts: number[]
  nonZeroCounts: number[] | null
}
type CellExpectation = { cellNum: number; sublayers: (Totals | 'none')[] }

function plainTotals(values: (number | null)[], withNonZeroCounts: boolean) {
  const sums = [0]
  const counts = [0]
  const nonZeroCounts = [0]
  for (const v of values) {
    sums.push(sums.at(-1)! + (v ?? 0))
    counts.push(counts.at(-1)! + (v === null ? 0 : 1))
    nonZeroCounts.push(nonZeroCounts.at(-1)! + (v !== null && v !== 0 ? 1 : 0))
  }
  return {
    values: values.map((v) => (v === null ? ('NaN' as const) : v)),
    sums,
    counts,
    nonZeroCounts: withNonZeroCounts ? nonZeroCounts : null,
  }
}

function modelTile(h: TileHistory): CellExpectation[] {
  const cellNums = [...new Set(h.sublayers.flatMap((s) => s.records.map((r) => r.cellNum)))]
  return cellNums
    .sort((a, b) => a - b)
    .map((cellNum) => ({
      cellNum,
      sublayers: h.sublayers.map((s) => {
        const r = s.records.find((rec) => rec.cellNum === cellNum)
        if (!r || sent(h, r).every((v) => v === null)) return 'none'
        const values = sent(h, r).map((v) =>
          v === null ? null : Math.fround(v * s.scale - s.offset)
        )
        return {
          // the frame the record names on the wire, not one counted from the requested chunk
          startOffset: h.temporalAggregation ? 0 : FIRST_FRAME + r.start,
          ...plainTotals(values, h.op === 'avg'),
        }
      }),
    }))
}

// ---------------------------------------------------------------------------
// Driver: encodes the records, joins the sublayer buffers and parses the tile.
// ---------------------------------------------------------------------------

const noDataOf = (s: SublayerTile) => s.noDataValue ?? NO_DATA_VALUE

function encodeSublayer(h: TileHistory, s: SublayerTile): ArrayBuffer | undefined {
  if (!s.records.length) return undefined // the API had no tile: 404, length 0
  return h.temporalAggregation
    ? createAggregatedHeatmapPbfBuffer(
        s.records.map((r) => ({ cellNum: r.cellNum, value: r.varints[0] ?? noDataOf(s) }))
      )
    : createHeatmapPbfBuffer(
        s.records.map((r) => ({
          cellNum: r.cellNum,
          startAbs: FIRST_FRAME + r.start,
          endAbs: FIRST_FRAME + r.start + r.varints.length - 1,
          values: r.varints.map((v) => v ?? noDataOf(s)),
        }))
      )
}

function parseTile(h: TileHistory): FourwingsFeature[] {
  const buffers = h.sublayers.map((s) => encodeSublayer(h, s))
  const buffersLength = buffers.map((b) => b?.byteLength ?? 0)
  // loaders.gl joins the fetched buffers into one before the parser reads them
  const joined = new Uint8Array(buffersLength.reduce((a, b) => a + b, 0))
  let at = 0
  for (const b of buffers) {
    if (!b) continue
    joined.set(new Uint8Array(b), at)
    at += b.byteLength
  }
  return parseFourwings(joined.buffer, {
    fourwings: {
      sublayers: 1,
      cols: h.sublayers.map(() => 113),
      rows: h.sublayers.map(() => 53),
      scale: h.sublayers.map((s) => s.scale),
      offset: h.sublayers.map((s) => s.offset),
      noDataValue: h.sublayers.map(noDataOf),
      interval: INTERVAL,
      temporalAggregation: h.temporalAggregation,
      tile: createMockTileBBox(),
      aggregationOperation: h.op,
      buffersLength,
    } as unknown as ParseFourwingsOptions,
  }) as FourwingsFeature[]
}

const plain = (array: ArrayLike<number>) =>
  Array.from(array, (v) => (Number.isNaN(v) ? ('NaN' as const) : v))

type ObservedTotals = {
  startOffset: number | 'undefined'
  values: (number | 'NaN')[]
  sums: (number | 'NaN')[] | 'undefined'
  counts: (number | 'NaN')[] | 'undefined'
  nonZeroCounts: (number | 'NaN')[] | null
}

function recordCell(f: FourwingsFeature, sublayers: number) {
  const p = f.properties
  return {
    cellNum: p.cellNum,
    sublayers: Array.from({ length: sublayers }, (_, s): ObservedTotals | 'none' => {
      if (!p.values[s]) return 'none'
      return {
        startOffset: p.startOffsets[s] ?? 'undefined',
        values: plain(p.values[s]),
        sums: p.sums[s] ? plain(p.sums[s]) : 'undefined',
        counts: p.counts[s] ? plain(p.counts[s]) : 'undefined',
        nonZeroCounts: p.nonZeroCounts?.[s] ? plain(p.nonZeroCounts[s]) : null,
      }
    }),
  }
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

type ObservedCell = ReturnType<typeof recordCell>

const errorOf = (trace: readonly Observation[], law: string): Verdict | undefined => {
  const error = trace.find((o) => o.checkpoint === 'error')
  return error ? violation('error', `threw ${String(error.value)}`, law) : undefined
}

function sameList(
  actual: (number | 'NaN')[] | 'undefined' | null,
  expected: (number | 'NaN')[] | null,
  tolerance: boolean
): boolean {
  if (actual === null || expected === null) return actual === expected
  if (actual === 'undefined' || actual.length !== expected.length) return false
  const scale = expected.reduce<number>((a, v) => a + (v === 'NaN' ? 0 : Math.abs(v)), 0)
  return actual.every((v, i) => {
    const e = expected[i]
    if (v === 'NaN' || e === 'NaN') return v === e
    return tolerance ? Math.abs(v - e) <= 1e-9 * Math.max(1, scale) : v === e
  })
}

function checkCells(
  checkpoint: string,
  law: string,
  actual: ObservedCell[] | undefined,
  expected: CellExpectation[]
): Verdict {
  if (!actual) return violation(checkpoint, 'no result recorded', law)
  for (const e of expected) {
    const a = actual.find((c) => c.cellNum === e.cellNum)
    const holdsData = e.sublayers.some((s) => s !== 'none')
    if (!a) {
      if (holdsData) return violation(checkpoint, `cell ${e.cellNum} missing`, law)
      continue
    }
    for (let s = 0; s < e.sublayers.length; s++) {
      const want = e.sublayers[s]
      const got = a.sublayers[s]
      const where = `cell ${e.cellNum} sublayer ${s}`
      if (want === 'none' || got === 'none') {
        if (want !== got)
          return violation(
            checkpoint,
            `${where}: got ${got === 'none' ? 'no values' : 'values'}, owed ${want === 'none' ? 'no values' : 'values'}`,
            law,
            { actual: got, expected: want }
          )
        continue
      }
      const fields: [string, boolean][] = [
        ['startOffset', got.startOffset === want.startOffset],
        ['values', sameList(got.values, want.values, false)],
        ['sums', sameList(got.sums, want.sums, true)],
        ['counts', sameList(got.counts, want.counts, false)],
        ['nonZeroCounts', sameList(got.nonZeroCounts, want.nonZeroCounts, false)],
      ]
      const wrong = fields.find(([, ok]) => !ok)
      if (wrong) {
        const field = wrong[0] as keyof Totals
        return violation(checkpoint, `${where}: ${field} differs`, law, {
          actual: got[field as keyof ObservedTotals],
          expected: want[field],
        })
      }
    }
  }
  return pass
}

// ---------------------------------------------------------------------------
// Reach
// ---------------------------------------------------------------------------

const totalFrames = (h: TileHistory) =>
  h.sublayers.reduce((a, s) => a + s.records.reduce((b, r) => b + sent(h, r).length, 0), 0)

function tileStates(h: TileHistory): string[] {
  const states: string[] = []
  const records = h.sublayers.flatMap((s) => s.records.map((r) => ({ ...r, varints: sent(h, r) })))
  if (h.temporalAggregation) states.push('temporal aggregation')
  // the first chunk of every arena holds 1024 entries
  if (totalFrames(h) + records.length > 1024) states.push('buffers grow past their first chunk')
  if (h.sublayers.some((s) => !s.records.length)) states.push('sublayer without a tile')
  if (records.some((r) => r.varints.every((v) => v === null))) states.push('record without data')
  if (records.some((r) => r.varints[0] === null && r.varints.some((v) => v !== null)))
    states.push('record starting with a hole')
  if (h.op === 'avg' && records.some((r) => r.varints.includes(0)))
    states.push('avg tile with measured zeros')
  if (h.sublayers.length > 1) {
    const [first, ...rest] = h.sublayers.map((s) => new Set(s.records.map((r) => r.cellNum)))
    if ([...first].some((c) => rest.some((set) => set.has(c))))
      states.push('cell in several sublayers')
  }
  if (h.sublayers.some((s) => s.scale !== 1 || s.offset !== 0)) states.push('descaled values')
  return states
}

const sub = (records: TileRecord[], extra: Partial<SublayerTile> = {}): SublayerTile => ({
  records,
  scale: 1,
  offset: 0,
  noDataValue: null,
  ...extra,
})

/** 30 cells of 40 frames per sublayer, 2 sublayers: about 2,400 frames, past the first chunk */
const bigTile = (b: TileHistory): TileHistory => ({
  ...b,
  temporalAggregation: false,
  sublayers: [0, 1].map((s) =>
    sub(
      Array.from({ length: 30 }, (_, i) => ({
        cellNum: i * 3 + s,
        start: i % 7,
        varints: Array.from({ length: 40 }, (_, f) => ((i + f) % 5 === 0 ? null : (i * f + s) % 9)),
      }))
    )
  ),
})

// ---------------------------------------------------------------------------
// Law: running totals of a parsed tile
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'parsed-running-totals',
  owns: [
    'src/fourwings/helpers/running-totals.ts#createTypedArrayArena',
    'src/fourwings/helpers/running-totals.ts#fillFourwingsRunningTotals',
    'src/fourwings/lib/parse-fourwings.ts#setSublayerTotals',
  ],
  law: {
    statement:
      "For every tile, once the whole tile is parsed, each cell's sublayer with data in its record has the record's descaled values (NaN for holes), the record's first absolute frame as its start offset (0 with temporal aggregation), and sums, counts and nonZeroCounts equal to the prefix sum, prefix count of frames with data and prefix count of non-zero frames, each values.length + 1 long; nonZeroCounts exists exactly for avg tiles; a sublayer without data in its record has no values.",
    authority:
      'JSDoc of FourwingsCellTotals and fillFourwingsRunningTotals (libs/deck-loaders/src/fourwings/lib/types.ts, helpers/running-totals.ts); .claude/rules/deck-loaders/fourwings-dense-running-totals.md. Chosen by Claude on 2026-12-15 at the request of j8seangel (GitHub j8seangel), not yet reviewed. Decision by j8seangel (GitHub j8seangel), 2026-12-15: start offsets are absolute frames, with no per-chunk base.',
    limits:
      'Up to 3 sublayers, 40 cells per sublayer, 40 frames per record, varints up to 5000, scale 1/0.1/0.01, offset 0/50; sublayers option 1; one record per cell per sublayer.',
  },
  histories: {
    arbitrary: tileHistory,
    runs: 100,
    fixedSeeds: [20261215],
    states: [
      'buffers grow past their first chunk',
      'sublayer without a tile',
      'record without data',
      'record starting with a hole',
      'avg tile with measured zeros',
      'cell in several sublayers',
      'descaled values',
      'temporal aggregation',
    ],
    constructed: [
      {
        name: 'tile past the first buffer chunk',
        enters: ['buffers grow past their first chunk'],
        build: (b): TileHistory => bigTile(b),
      },
      {
        name: 'avg tile with a hole first and a measured zero',
        enters: ['record starting with a hole', 'avg tile with measured zeros'],
        build: (): TileHistory => ({
          op: 'avg',
          temporalAggregation: false,
          sublayers: [sub([{ cellNum: 3, start: 2, varints: [null, 4, 0, 6] }])],
        }),
      },
      {
        name: 'middle sublayer without a tile',
        enters: ['sublayer without a tile', 'cell in several sublayers'],
        build: (b): TileHistory => ({
          ...b,
          temporalAggregation: false,
          sublayers: [
            sub([{ cellNum: 1, start: 0, varints: [1, 2] }]),
            sub([]),
            sub([{ cellNum: 1, start: 1, varints: [7] }]),
          ],
        }),
      },
      {
        name: 'record without data',
        enters: ['record without data', 'cell in several sublayers'],
        build: (b): TileHistory => ({
          ...b,
          temporalAggregation: false,
          sublayers: [
            sub([{ cellNum: 5, start: 0, varints: [null, null] }]),
            sub([{ cellNum: 5, start: 0, varints: [3] }]),
          ],
        }),
      },
      {
        name: 'descaled values with a custom no-data value',
        enters: ['descaled values'],
        build: (b): TileHistory => ({
          ...b,
          temporalAggregation: false,
          sublayers: [
            sub([{ cellNum: 9, start: 4, varints: [150, null, 50] }], {
              scale: 0.1,
              offset: 50,
              noDataValue: 65535,
            }),
          ],
        }),
      },
      {
        name: 'temporal aggregation',
        enters: ['temporal aggregation'],
        build: (): TileHistory => ({
          op: 'avg',
          temporalAggregation: true,
          sublayers: [
            sub([
              { cellNum: 2, start: 0, varints: [5] },
              { cellNum: 4, start: 0, varints: [null] },
              { cellNum: 6, start: 0, varints: [0] },
            ]),
          ],
        }),
      },
    ],
  },
  // a running total is one pass over the frames: an extra pass or a wasted chunk shows as work
  work: { ratio: 1.01 },
  reached: (h) => tileStates(h),
  model: (h) => modelTile(h),
  driver: (h, observe) => {
    try {
      const features = parseTile(h)
      observe(
        'parseFourwings',
        features.map((f) => recordCell(f, h.sublayers.length)).sort((a, b) => a.cellNum - b.cellNum)
      )
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_h, trace, expected) =>
    errorOf(trace, 'running totals') ??
    checkCells(
      'parseFourwings',
      'running totals',
      trace.find((o) => o.checkpoint === 'parseFourwings')?.value as ObservedCell[] | undefined,
      expected
    ),
  calibrations: [
    {
      name: 'an earlier cell overwritten by a later one',
      law: 'running totals',
      history: { constructed: 'tile past the first buffer chunk' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'parseFourwings') return o
          const cells = structuredClone(o.value as ObservedCell[])
          const target = cells[0].sublayers.find((s) => s !== 'none') as ObservedTotals
          const source = cells.at(-1)!.sublayers.find((s) => s !== 'none') as ObservedTotals
          target.sums = source.sums
          return { ...o, value: cells }
        }),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: the builder for data that never went through the parser
// ---------------------------------------------------------------------------

// withNonZeroCounts null: the caller passes no options at all
type BuilderHistory = {
  withNonZeroCounts: boolean | null
  sublayers: ((number | null)[] | null)[]
}

oracleProperty({
  id: 'running-totals-builder',
  owns: [
    'src/fourwings/helpers/running-totals.ts#getFourwingsCellTotals',
    'src/fourwings/helpers/running-totals.ts#fillFourwingsRunningTotals',
  ],
  law: {
    statement:
      'For every list of plain sublayer values (null a hole, a missing list a sublayer without data), getFourwingsCellTotals returns Float32 values with NaN for holes and the prefix sums, counts and, when asked for, non-zero counts of those values; a missing list stays missing.',
    authority:
      'JSDoc of getFourwingsCellTotals and fillFourwingsRunningTotals (helpers/running-totals.ts). Chosen by Claude on 2026-12-15 at the request of j8seangel (GitHub j8seangel), not yet reviewed.',
    limits: 'Up to 3 sublayers of up to 40 values, Float32 numbers within ±1e6.',
  },
  histories: {
    arbitrary: fc.record({
      withNonZeroCounts: fc.constantFrom<boolean | null>(true, false, null),
      sublayers: fc.array(
        fc.option(
          fc.array(
            fc.option(
              fc.oneof(
                fc.integer({ min: -5, max: 20 }),
                fc.float({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true })
              ),
              { nil: null }
            ),
            { maxLength: 40 }
          ),
          { nil: null, freq: 6 }
        ),
        { maxLength: 3 }
      ),
    }),
    runs: 100,
    fixedSeeds: [20261215],
    states: ['missing sublayer', 'holes and zeros', 'no options'],
    measured: ['values with data'],
    constructed: [
      {
        name: 'holes and zeros with a missing sublayer',
        enters: ['missing sublayer', 'holes and zeros'],
        build: (): BuilderHistory => ({
          withNonZeroCounts: true,
          sublayers: [[4, null, 0, 6], null],
        }),
      },
      {
        name: 'no options',
        enters: ['no options'],
        build: (): BuilderHistory => ({ withNonZeroCounts: null, sublayers: [[4, 0]] }),
      },
    ],
  },
  reached: (h) => {
    const states: string[] = []
    if (h.sublayers.some((s) => s === null)) states.push('missing sublayer')
    const all = h.sublayers.flatMap((s) => s ?? [])
    if (all.includes(null) && all.includes(0)) states.push('holes and zeros')
    if (all.some((v) => v !== null)) states.push('values with data')
    if (h.withNonZeroCounts === null) states.push('no options')
    return states
  },
  model: (h) =>
    h.sublayers.map((s) =>
      s === null
        ? 'none'
        : plainTotals(
            s.map((v) => (v === null ? null : Math.fround(v))),
            h.withNonZeroCounts === true
          )
    ),
  driver: (h, observe) => {
    try {
      const sublayers = h.sublayers.map((s) => s ?? undefined)
      const totals =
        h.withNonZeroCounts === null
          ? getFourwingsCellTotals(sublayers)
          : getFourwingsCellTotals(sublayers, { withNonZeroCounts: h.withNonZeroCounts })
      observe(
        'getFourwingsCellTotals',
        h.sublayers.map((_, s) =>
          totals.values[s]
            ? {
                values: plain(totals.values[s]),
                sums: totals.sums[s] ? plain(totals.sums[s]) : 'undefined',
                counts: totals.counts[s] ? plain(totals.counts[s]) : 'undefined',
                nonZeroCounts: totals.nonZeroCounts?.[s] ? plain(totals.nonZeroCounts[s]) : null,
              }
            : 'none'
        )
      )
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_h, trace, expected) => {
    const error = errorOf(trace, 'builder')
    if (error) return error
    const actual = trace.find((o) => o.checkpoint === 'getFourwingsCellTotals')?.value as
      (Omit<ObservedTotals, 'startOffset'> | 'none')[] | undefined
    if (!actual) return violation('getFourwingsCellTotals', 'no result recorded', 'builder')
    if (actual.length !== expected.length)
      return violation('getFourwingsCellTotals', 'sublayer count differs', 'builder', {
        actual: actual.length,
        expected: expected.length,
      })
    for (let s = 0; s < expected.length; s++) {
      const want = expected[s]
      const got = actual[s]
      if (want === 'none' || got === 'none') {
        if (want !== got)
          return violation('getFourwingsCellTotals', `sublayer ${s}: presence differs`, 'builder', {
            actual: got,
            expected: want,
          })
        continue
      }
      const ok =
        sameList(got.values, want.values, false) &&
        sameList(got.sums, want.sums, true) &&
        sameList(got.counts, want.counts, false) &&
        sameList(got.nonZeroCounts, want.nonZeroCounts, false)
      if (!ok)
        return violation('getFourwingsCellTotals', `sublayer ${s}: totals differ`, 'builder', {
          actual: got,
          expected: want,
        })
    }
    return pass
  },
  calibrations: [
    {
      name: 'a hole counted as data',
      law: 'builder',
      history: { constructed: 'holes and zeros with a missing sublayer' },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== 'getFourwingsCellTotals') return o
          const value = structuredClone(o.value as { counts: number[] }[])
          value[0].counts = value[0].counts.map((c, i) => (i >= 2 ? c + 1 : c))
          return { ...o, value }
        }),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: the shared buffers. Every cell's totals are views into a few buffers per
// tile; a view must be its own memory, and a new buffer starts only when the
// next view does not fit in what is left of the current one.
// ---------------------------------------------------------------------------

type ArenaHistory = { kind: 'float32' | 'uint32'; lengths: number[] }
type ArenaView = { buffer: number; offset: number; length: number; bufferLength: number }

const arenaStates = (h: ArenaHistory) => {
  const states: string[] = []
  let total = 0
  for (const length of h.lengths) {
    total += length
    // 1024 is the first chunk (ARENA_FIRST_CHUNK)
    if (total === 1024) states.push('views fill the first chunk exactly')
  }
  if (h.lengths.includes(0)) states.push('empty view')
  if (h.lengths.some((l) => l > 2048)) states.push('view larger than a chunk')
  if (total > 1024) states.push('more than one buffer')
  return [...new Set(states)]
}

oracleProperty({
  id: 'running-totals-arena',
  owns: ['src/fourwings/helpers/running-totals.ts#createTypedArrayArena'],
  law: {
    statement:
      'For every sequence of requested lengths, each view has the requested length, views never overlap, a buffer is never returned to once left, and a new buffer starts only when the next view does not fit in what is left of the current one.',
    authority:
      'JSDoc of createTypedArrayArena ("hands out views into a few shared buffers"); .claude/rules/deck-loaders/fourwings-dense-running-totals.md (the worker transfers a handful of ArrayBuffers). Chosen by Claude on 2026-12-15 at the request of j8seangel (GitHub j8seangel), not yet reviewed.',
    limits:
      'Up to 60 views of up to 3000 entries. Chunk sizes are not checked: they decide how much memory a tile wastes, not which values a cell reads (JSDoc of createTypedArrayArena, corrected 2026-12-15).',
  },
  histories: {
    arbitrary: fc.record({
      kind: fc.constantFrom<'float32' | 'uint32'>('float32', 'uint32'),
      lengths: fc.array(
        fc.oneof(
          { arbitrary: fc.integer({ min: 0, max: 64 }), weight: 4 },
          { arbitrary: fc.integer({ min: 0, max: 3000 }), weight: 1 }
        ),
        { maxLength: 60 }
      ),
    }),
    runs: 100,
    fixedSeeds: [20261215],
    states: [
      'views fill the first chunk exactly',
      'empty view',
      'view larger than a chunk',
      'more than one buffer',
    ],
    constructed: [
      {
        name: 'views fill the first chunk exactly',
        enters: ['views fill the first chunk exactly', 'more than one buffer'],
        build: (b): ArenaHistory => ({ ...b, lengths: [1000, 24, 5] }),
      },
      {
        name: 'empty view',
        enters: ['empty view'],
        build: (b): ArenaHistory => ({ ...b, lengths: [0, 5, 0] }),
      },
      {
        name: 'view larger than a chunk',
        enters: ['view larger than a chunk', 'more than one buffer'],
        build: (b): ArenaHistory => ({ ...b, lengths: [10, 3000, 10] }),
      },
    ],
  },
  reached: (h) => arenaStates(h),
  model: (h) => h.lengths,
  driver: (h, observe) => {
    try {
      const allocate =
        h.kind === 'float32'
          ? createTypedArrayArena(Float32Array)
          : createTypedArrayArena(Uint32Array)
      const buffers = new Map<ArrayBufferLike, number>()
      const views: ArenaView[] = h.lengths.map((length) => {
        const view = allocate(length)
        if (!buffers.has(view.buffer)) buffers.set(view.buffer, buffers.size)
        return {
          buffer: buffers.get(view.buffer)!,
          offset: view.byteOffset / view.BYTES_PER_ELEMENT,
          length: view.length,
          bufferLength: view.buffer.byteLength / view.BYTES_PER_ELEMENT,
        }
      })
      observe('views', views)
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_h, trace, lengths) => {
    const error = errorOf(trace, 'arena')
    if (error) return error
    const views = trace.find((o) => o.checkpoint === 'views')?.value as ArenaView[] | undefined
    if (!views || views.length !== lengths.length)
      return violation('views', 'wrong number of views', 'arena', {
        actual: views?.length,
        expected: lengths.length,
      })
    for (let i = 0; i < views.length; i++) {
      const v = views[i]
      if (v.length !== lengths[i])
        return violation('views', `view ${i}: length ${v.length}, owed ${lengths[i]}`, 'arena', {
          actual: v.length,
          expected: lengths[i],
        })
      if (v.offset < 0 || v.offset + v.length > v.bufferLength)
        return violation('views', `view ${i} lies outside its buffer`, 'arena', {
          actual: v,
          expected: 'inside the buffer',
        })
      const overlap = views
        .slice(0, i)
        .find(
          (w) =>
            w.buffer === v.buffer &&
            w.length > 0 &&
            v.length > 0 &&
            w.offset < v.offset + v.length &&
            v.offset < w.offset + w.length
        )
      if (overlap)
        return violation('views', `view ${i} overlaps an earlier view`, 'arena', {
          actual: v,
          expected: 'no overlap',
        })
      if (i === 0) continue
      const previous = views[i - 1]
      if (v.buffer < previous.buffer)
        return violation('views', `view ${i} returns to a buffer already left`, 'arena', {
          actual: v.buffer,
          expected: previous.buffer,
        })
      const left = previous.bufferLength - (previous.offset + previous.length)
      if (v.buffer !== previous.buffer && v.length <= left)
        return violation(
          'views',
          `view ${i} (${v.length}) starts a new buffer though ${left} entries are left`,
          'arena',
          { actual: v.buffer, expected: previous.buffer }
        )
    }
    return pass
  },
  calibrations: [
    {
      name: 'a new buffer while the view still fits',
      law: 'arena',
      history: { constructed: 'views fill the first chunk exactly' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'views'
            ? {
                ...o,
                value: (o.value as ArenaView[]).map((v, i) =>
                  i === 1
                    ? { ...v, buffer: v.buffer + 1, offset: 0 }
                    : i > 1
                      ? { ...v, buffer: v.buffer + 1 }
                      : v
                ),
              }
            : o
        ),
    },
  ],
})

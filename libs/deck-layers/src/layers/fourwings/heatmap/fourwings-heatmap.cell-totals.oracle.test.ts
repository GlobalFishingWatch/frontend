/*
This oracle owns the heatmap's per-cell totals over the timebar window: the value
`aggregateCell` returns for each sublayer of a parsed cell, and the time-compare
difference `compareCell` returns, the raw-slice aggregate `aggregateSublayerValues`
returns, and the frames `sliceCellValues` cuts for the vectors layer and the reports.
It owns those four in `fourwings-heatmap.utils.ts`, with the window helpers they call
(`getCellValuesFrameRange`, `aggregateCellWindow`, `hasFrames`).

```ts
aggregateCell({ cell: totals([[1, NaN, 0, 3]], offsets [0]), startFrame: 0, endFrame: 4 })        // → [4]
aggregateCell({ …[[2, 0, NaN, 4]]…, startFrame: 0, endFrame: 4, aggregationOperation: 'avg' })   // → [3], non-zero frames, when the cell has nonZeroCounts
aggregateCell({ …[[1, NaN, NaN, 4]]…, startFrame: 1, endFrame: 3 })                              // → [undefined]: no data, not 0
compareCell({ cell: totals([[1, 2], [5]]) })                                                     // → [2]: compared − initial
aggregateCell({ …, target })                                                                     // → target itself, every entry rewritten
aggregateSublayerValues([2, NaN, 0, 4], 'avg')                                                   // → 3: non-zero values
```

A cell `[1000.5, 0.25, -0.25]` over frames 1 to 3 holds data that adds up to
exactly 0. The running totals read it as `sums[3] - sums[1]`, a difference of two
large partial sums, so the easy shortcut "a zero sum means no data" paints a
measured 0 as an empty cell. Which answer is owed, 0 or `undefined`?

Three parts make the behavior. The window is the frames from `startFrame` up to,
not including, `endFrame`, or the single frame `startFrame` when the two are equal;
each sublayer places its values at its own start offset, so frame `startOffset + i`
holds value `i`. A hole is a frame without data (`NaN` in the dense values, `null`
or `undefined` before parsing); a measured 0 is data. The running totals are what
production reads instead of the frames.

Window total: for every cell, sublayer and window, and for sum and the circular
average of degrees, the result is the plain aggregate of the frames with data in
the window, and `undefined` exactly when no frame in the window holds data (JSDoc of
`aggregateSublayerValues` and `aggregateCell`). Avg denominator: for every window,
avg is the window's sum over its non-zero frames when the cell carries
`nonZeroCounts`, and over its frames with data when it does not; a window whose data
are all 0 averages 0 (JSDoc
of `aggregateCellWindow`; decision by j8seangel, 2026-12-15, for cells without
`nonZeroCounts`). Comparison: `compareCell` is the second sublayer's whole-series
total minus the first's, a side without data counting as 0, a zero difference being
0 and never -0 (a tooltip shows -0 as "-0"; decision by j8seangel, 2026-12-15), and
`[]` when neither side holds data. Raw slice aggregate: for every slice, `aggregateSublayerValues`
returns `undefined` when no value is finite, else the sum of the finite values, their
avg over the non-zero ones (0 when every finite value is 0), or their circular mean (its JSDoc; spec
"averages ignoring empty values"). Reused target: the result is the `target` passed in, as long as
the cell's sublayer list, holding the values a fresh call returns. No throw: every
valid cell returns, and a cell whose `sums` have not been built yet gives
`undefined` for every sublayer and an empty comparison (commit d7f7a79021). Frame range: `sliceCellValues`
returns exactly the values of the series frames inside the window, in order, and none
outside it (decision by j8seangel, 2026-12-15: frames outside the window are a bug).

The model sees only the plain values and offsets the history lists. It places each
value on its frame, keeps the frames inside the window that hold data, and
aggregates them the plain way, in order, with no running totals. The driver builds
the cell with `getFourwingsCellTotals`, which fills the running totals with the
parser's own `fillFourwingsRunningTotals`, and records every returned array. Sums and
avgs compare within the rounding that subtracting two Float64 partial sums allows:
1e-12 of the sublayer's absolute total, since a tiny window late in a large series
reads the difference of two large totals. An empty window returns before it reads the
running totals; the window total law carries a work bound (1.03× the unmodified
code's site evaluations) so that shortcut stays.

Every cell carries `startOffsets`, and frames are never `NaN` (decision by j8seangel
(GitHub j8seangel), 2026-12-15).

Limits: frames are whole numbers between -3 and 60, series hold up to 40 frames, and
values are Float32 numbers within ±1e6; a real chunk holds hundreds of DAY frames and
thousands of HOUR frames. Directions whose unit vectors sum to less than 1e-6 per
value (`[90, 270]`) have no mean direction; there the oracle checks only that a
number in [0, 360) is returned. Cells come from `getFourwingsCellTotals`, not from the
parser's shared buffers, padded frames, or one-frame temporal-aggregation cells; the
running totals and their builder are owned by the deck-loaders oracle
`parse-fourwings.running-totals.oracle.test.ts`.
`compareCell` is checked for sum and avg only: time compare is not offered for the
direction layers that use avgDegrees.
*/
import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import { getFourwingsCellTotals } from '@globalfishingwatch/deck-loaders'

import type { FourwingsAggregationOperation, FourwingsCell } from './fourwings-heatmap.types'
import {
  aggregateCell,
  aggregateSublayerValues,
  compareCell,
  sliceCellValues,
} from './fourwings-heatmap.utils'

// ---------------------------------------------------------------------------
// Histories: plain values per sublayer, as the API delivers them before parsing.
// `null` is a hole; a `null` values list is a sublayer the cell has no data for;
// a `null` start offset is a sublayer the cell has no offset for.
// ---------------------------------------------------------------------------

type Op = 'sum' | 'avg' | 'avgDegrees'
type Sublayer = { values: (number | null)[] | null; startOffset: number | null }
type History = {
  op: Op
  withNonZeroCounts: boolean
  missingSums: boolean
  sublayers: Sublayer[]
  startFrame: number
  endFrame: number
  target: (number | null)[] | null
}

// Float32 values, as the cell stores them: small integers so that zeros, repeats and
// exact cancellations are common, any float within ±1e6, and tiny fractions that a
// late window reads as the difference of two large running totals
const value = fc.oneof(
  { arbitrary: fc.integer({ min: -5, max: 20 }), weight: 3 },
  {
    arbitrary: fc.float({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
    weight: 2,
  },
  {
    arbitrary: fc.float({ min: Math.fround(-1e-3), max: Math.fround(1e-3), noNaN: true }),
    weight: 1,
  }
)
const sublayer = fc.record({
  values: fc.option(fc.array(fc.option(value, { nil: null }), { maxLength: 40 }), {
    nil: null,
    freq: 8,
  }),
  startOffset: fc.option(fc.integer({ min: 0, max: 20 }), { nil: null, freq: 10 }),
})
const frame = fc.integer({ min: -3, max: 60 })
const rare = fc.oneof(
  { arbitrary: fc.constant(false), weight: 9 },
  { arbitrary: fc.constant(true), weight: 1 }
)

const historyArbitrary = (options: {
  ops: readonly Op[]
  sublayers: { minLength: number; maxLength: number }
  missingSums: boolean
  target: boolean
}) =>
  fc.record({
    op: fc.constantFrom(...options.ops),
    withNonZeroCounts: fc.boolean(),
    missingSums: options.missingSums ? rare : fc.constant(false),
    sublayers: fc.array(sublayer, options.sublayers),
    startFrame: frame,
    endFrame: frame,
    target: options.target
      ? fc.option(
          fc.array(fc.option(fc.integer({ min: -9, max: 9 }), { nil: null }), { maxLength: 5 }),
          {
            nil: null,
            freq: 3,
          }
        )
      : fc.constant(null),
  })

// ---------------------------------------------------------------------------
// Model: the plain aggregate of the frames in the window. Never reads production.
// ---------------------------------------------------------------------------

/** Frames a window covers: [startFrame, endFrame), or startFrame alone when equal */
const inWindow = (h: Pick<History, 'startFrame' | 'endFrame'>, f: number) =>
  h.startFrame === h.endFrame ? f === h.startFrame : f >= h.startFrame && f < h.endFrame

/** The values with data of a sublayer that fall inside the window, in frame order */
function windowData(h: History, s: Sublayer): number[] | undefined {
  if (!s.values || s.startOffset === null) return undefined
  const data: number[] = []
  s.values.forEach((v, i) => {
    if (v !== null && inWindow(h, s.startOffset! + i)) data.push(Math.fround(v))
  })
  return data
}

/** `scale`: the absolute total the rounding tolerance is relative to; `circular`: a direction in degrees */
type Expected = {
  value: number | undefined
  scale: number
  circular: boolean
  noDirection: boolean
}

/** The plain aggregate of `data`: undefined when it holds nothing */
function plainAggregate(data: number[], op: Op, withNonZeroCounts: boolean): Expected {
  const scale = data.reduce((acc, v) => acc + Math.abs(v), 0)
  const circular = op === 'avgDegrees'
  if (!data.length) return { value: undefined, scale, circular, noDirection: false }
  const sum = data.reduce((acc, v) => acc + v, 0)
  if (op === 'sum') return { value: sum, scale, circular, noDirection: false }
  if (op === 'avg') {
    // decision 2026-12-15: non-zero frames with nonZeroCounts, frames with data without
    const denominator = withNonZeroCounts ? data.filter((v) => v !== 0).length : data.length
    // a window whose data are all 0 averages 0
    return { value: denominator ? sum / denominator : 0, scale, circular, noDirection: false }
  }
  // circular mean: the direction of the summed unit vectors, in [0, 360)
  const x = data.reduce((acc, d) => acc + Math.cos((d * Math.PI) / 180), 0)
  const y = data.reduce((acc, d) => acc + Math.sin((d * Math.PI) / 180), 0)
  const degrees = (Math.atan2(y, x) * 180) / Math.PI
  return {
    value: ((degrees % 360) + 360) % 360,
    scale,
    circular,
    noDirection: Math.hypot(x, y) < 1e-6 * data.length,
  }
}

/** |v| summed over every value of the sublayer: the running totals production subtracts */
const sublayerScale = (s: Sublayer) =>
  (s.values ?? []).reduce<number>((acc, v) => acc + (v === null ? 0 : Math.abs(Math.fround(v))), 0)

function modelWindow(h: History): Expected[] {
  return h.sublayers.map((s) => {
    const data = windowData(h, s)
    return data
      ? { ...plainAggregate(data, h.op, h.withNonZeroCounts), scale: sublayerScale(s) }
      : { value: undefined, scale: 0, circular: h.op === 'avgDegrees', noDirection: false }
  })
}

/** Whole-series totals of sublayers 0 and 1, then compared − initial */
function modelCompare(h: History): Expected[] {
  const [initial, compared] = [0, 1].map((i) => {
    const values = h.sublayers[i]?.values
    const data = (values ?? []).filter((v): v is number => v !== null).map(Math.fround)
    return values
      ? plainAggregate(data, h.op, h.withNonZeroCounts)
      : plainAggregate([], h.op, false)
  })
  if (initial.value === undefined && compared.value === undefined) return []
  return [
    {
      value: (compared.value ?? 0) - (initial.value ?? 0),
      scale: initial.scale + compared.scale,
      circular: false,
      noDirection: false,
    },
  ]
}

// ---------------------------------------------------------------------------
// Driver: builds the cell the way parsed data looks and calls production.
// ---------------------------------------------------------------------------

function buildCell(h: History): FourwingsCell {
  const totals = getFourwingsCellTotals(
    h.sublayers.map((s) => s.values ?? undefined),
    { withNonZeroCounts: h.withNonZeroCounts }
  )
  const cell = {
    ...totals,
    startOffsets: h.sublayers.map((s) => s.startOffset ?? undefined),
  } as unknown as FourwingsCell
  if (h.missingSums) {
    // the cell before its running totals exist
    delete (cell as Partial<FourwingsCell>).sums
  }
  return cell
}

// Array.from: an entry production never wrote reads as undefined, not as a hole
const record = (result: (number | undefined)[]) =>
  Array.from(result, (v) => (v === undefined ? 'undefined' : Number.isNaN(v) ? 'NaN' : v))

function driveAggregate(h: History, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const result = aggregateCell({
      cell: buildCell(h),
      startFrame: h.startFrame,
      endFrame: h.endFrame,
      aggregationOperation: h.op as FourwingsAggregationOperation,
    })
    observe('aggregateCell', record(result))
  } catch (error) {
    observe('error', String(error))
  }
}

// ---------------------------------------------------------------------------
// Check helpers
// ---------------------------------------------------------------------------

type Recorded = (number | 'undefined' | 'NaN')[]

const observed = (trace: readonly Observation[], checkpoint: string) =>
  trace.find((o) => o.checkpoint === checkpoint)?.value as Recorded | undefined

const errorOf = (trace: readonly Observation[], law: string): Verdict | undefined => {
  const error = trace.find((o) => o.checkpoint === 'error')
  return error ? violation('error', `production threw: ${String(error.value)}`, law) : undefined
}

/** One sublayer's result against the model; `values` decides whether numbers are compared */
function compareValue(
  checkpoint: string,
  law: string,
  index: number,
  actual: number | 'undefined' | 'NaN' | undefined,
  expected: Expected,
  values: boolean
): Verdict | undefined {
  const owed = expected.value === undefined ? 'undefined' : 'a number'
  const got =
    actual === 'undefined' ? 'undefined' : typeof actual === 'number' ? 'a number' : String(actual)
  if (got !== owed) {
    return violation(checkpoint, `sublayer ${index}: got ${got}, owed ${owed}`, law, {
      actual,
      expected: expected.value ?? 'undefined',
    })
  }
  if (!values || typeof actual !== 'number' || expected.value === undefined) return undefined
  if (expected.circular && !(actual >= 0 && actual < 360)) {
    return violation(checkpoint, `sublayer ${index}: direction ${actual} outside [0, 360)`, law, {
      actual,
      expected: expected.value,
    })
  }
  if (expected.noDirection) return undefined
  const error = Math.abs(actual - expected.value)
  const within = expected.circular
    ? // a direction just under 360 and one just over 0 are the same direction
      Math.min(error, 360 - error) <= 1e-9
    : // the rounding that subtracting two Float64 partial sums allows
      error <= 1e-12 * Math.max(1, expected.scale)
  return within
    ? undefined
    : violation(checkpoint, `sublayer ${index}: ${actual} differs from ${expected.value}`, law, {
        actual,
        expected: expected.value,
      })
}

function checkList(
  checkpoint: string,
  law: string,
  actual: Recorded | undefined,
  expected: Expected[],
  values: (index: number) => boolean
): Verdict {
  if (!actual) return violation(checkpoint, 'no result recorded', law)
  if (actual.length !== expected.length) {
    return violation(checkpoint, `got ${actual.length} entries, owed ${expected.length}`, law, {
      actual: actual.length,
      expected: expected.length,
    })
  }
  for (let i = 0; i < expected.length; i++) {
    const verdict = compareValue(checkpoint, law, i, actual[i], expected[i], values(i))
    if (verdict) return verdict
  }
  return pass
}

// ---------------------------------------------------------------------------
// Reach: predicates over the history
// ---------------------------------------------------------------------------

const windowEnd = (h: History) => (h.startFrame === h.endFrame ? h.startFrame + 1 : h.endFrame)
const placed = (h: History) =>
  h.sublayers.filter(
    (s): s is { values: (number | null)[]; startOffset: number } =>
      s.values !== null && s.startOffset !== null
  )

function windowStates(h: History): string[] {
  const states: string[] = []
  if (h.startFrame === h.endFrame) states.push('single frame')
  if (
    h.startFrame === h.endFrame &&
    placed(h).some((s) => s.values.length && s.startOffset === h.startFrame)
  )
    states.push('single frame on the first frame')
  if (
    h.startFrame === h.endFrame &&
    placed(h).some((s) => h.startFrame === s.startOffset + s.values.length)
  )
    states.push('single frame just after the sublayer')
  if (h.startFrame === h.endFrame && placed(h).some((s) => h.startFrame === s.startOffset - 1))
    states.push('single frame just before the sublayer')
  if (
    placed(h).some((s) => s.values.length > 2 && windowEnd(h) === s.startOffset + s.values.length)
  )
    states.push('window at the end of a longer series')
  if (h.endFrame < h.startFrame) states.push('start after end')
  if (h.sublayers.some((s) => s.values === null)) states.push('sublayer without values')
  if (h.sublayers.some((s) => s.values !== null && s.startOffset === null))
    states.push('sublayer without offset')
  for (const s of placed(h)) {
    const last = s.startOffset + s.values.length
    if (h.startFrame < s.startOffset && windowEnd(h) > s.startOffset)
      states.push('window starts before sublayer')
    if (windowEnd(h) > last && h.startFrame < last && h.startFrame >= s.startOffset)
      states.push('window ends after sublayer')
    const data = windowData(h, s)!
    const overlaps = s.values.some((_, i) => inWindow(h, s.startOffset + i))
    if (overlaps && !data.length) states.push('window holds only holes')
    if (data.length && data.every((v) => v === 0)) states.push('window holds only measured zeros')
    if (data.some((v) => v !== 0) && data.reduce((a, v) => a + v, 0) === 0)
      states.push('window data cancels to zero')
    if (data.length) states.push('window holds data')
  }
  return [...new Set(states)]
}

// ---------------------------------------------------------------------------
// Law 1: window total
// ---------------------------------------------------------------------------

const windowHistories = historyArbitrary({
  ops: ['sum', 'avg', 'avgDegrees'],
  sublayers: { minLength: 1, maxLength: 3 },
  missingSums: false,
  target: false,
})

const one = (
  base: History,
  values: (number | null)[],
  startOffset: number,
  startFrame: number,
  endFrame: number
): History => ({
  ...base,
  missingSums: false,
  target: null,
  sublayers: [{ values, startOffset }, ...base.sublayers.slice(1)],
  startFrame,
  endFrame,
})

oracleProperty({
  id: 'cell-totals-window-total',
  // an empty window returns before reading the running totals
  work: { ratio: 1.03 },
  owns: [
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#aggregateCell',
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#compareCell',
  ],
  law: {
    statement:
      "For every cell, sublayer and window, aggregateCell returns the plain sum (sum) or circular mean (avgDegrees) of the frames with data inside the window, placed at the sublayer's start offset, and undefined exactly when no frame in the window holds data (for avg too); a measured 0 is data. The window is [startFrame, endFrame), or the single frame startFrame when the two are equal.",
    authority:
      'JSDoc of aggregateSublayerValues ("undefined when the slice holds no data ... A 0 total is a real total") and aggregateCell ("Returns undefined — not 0 — for a sublayer the cell holds no data"), fourwings-heatmap.utils.ts:49-51 and :173; the legacy slicing reference in fourwings-heatmap.utils.spec.ts.',
    limits:
      "Whole-number frames in [-3, 60], series of up to 40 frames, Float32 values within ±1e6. Avg values are judged by the avg denominator law. Directions whose unit vectors sum to less than 1e-6 per value are checked only to be in [0, 360). Cells come from getFourwingsCellTotals, not from the parser's shared buffers.",
  },
  histories: {
    arbitrary: windowHistories,
    runs: 100,
    fixedSeeds: [20261215],
    states: [
      'window holds data',
      'window holds only holes',
      'window holds only measured zeros',
      'window data cancels to zero',
      'single frame',
      'single frame on the first frame',
      'single frame just after the sublayer',
      'single frame just before the sublayer',
      'window at the end of a longer series',
      'start after end',
      'window starts before sublayer',
      'window ends after sublayer',
      'sublayer without values',
      'sublayer without offset',
    ],
    constructed: [
      {
        name: 'data with a hole',
        enters: ['window holds data'],
        build: (b): History => ({ ...one(b, [2, null, 5], 1, 0, 4), op: 'sum' }),
      },
      {
        name: 'only holes in the window',
        enters: ['window holds only holes'],
        build: (b): History => one(b, [1, null, null, 4], 0, 1, 3),
      },
      {
        name: 'measured zeros',
        enters: ['window holds only measured zeros'],
        build: (b): History => one(b, [0, 0], 0, 0, 2),
      },
      {
        name: 'cancels to zero',
        enters: ['window data cancels to zero'],
        build: (b): History => ({ ...one(b, [1000.5, 0.25, -0.25], 0, 1, 3), op: 'sum' }),
      },
      {
        name: 'single frame',
        enters: ['single frame'],
        build: (b): History => one(b, [3, 7, 9], 2, 3, 3),
      },
      {
        name: 'single frame on the first frame of the sublayer',
        enters: ['single frame', 'single frame on the first frame'],
        build: (b): History => one(b, [3, 7, 9], 2, 2, 2),
      },
      {
        name: 'single frame just after the sublayer',
        enters: ['single frame', 'single frame just after the sublayer'],
        build: (b): History => one(b, [3, 7, 9], 2, 5, 5),
      },
      {
        name: 'single frame just before the sublayer',
        enters: ['single frame', 'single frame just before the sublayer'],
        build: (b): History => one(b, [3, 7, 9], 2, 1, 1),
      },
      {
        name: 'tiny window after a large running total',
        enters: ['window holds data', 'window at the end of a longer series'],
        build: (b): History => ({ ...one(b, [1e6, 1e6, 1e6, 1e-4], 0, 3, 4), op: 'sum' }),
      },
      {
        name: 'start after end',
        enters: ['start after end'],
        build: (b): History => one(b, [3, 7, 9], 0, 2, 1),
      },
      {
        name: 'starts before the sublayer',
        enters: ['window starts before sublayer'],
        build: (b): History => one(b, [1, 2, 3], 5, 2, 7),
      },
      {
        name: 'ends after the sublayer',
        enters: ['window ends after sublayer'],
        build: (b): History => one(b, [1, 2, 3], 0, 1, 9),
      },
      {
        name: 'sublayer without values',
        enters: ['sublayer without values'],
        build: (b): History => ({
          ...one(b, [4, 5], 0, 0, 2),
          sublayers: [
            { values: [4, 5], startOffset: 0 },
            { values: null, startOffset: 0 },
          ],
        }),
      },
      {
        name: 'sublayer without offset',
        enters: ['sublayer without offset'],
        build: (b): History => ({
          ...one(b, [4, 5], 0, 0, 2),
          sublayers: [
            { values: [4, 5], startOffset: 0 },
            { values: [6], startOffset: null },
          ],
        }),
      },
    ],
  },
  reached: (h) => windowStates(h),
  model: (h) => modelWindow(h),
  driver: (h, observe) => driveAggregate(h, observe),
  check: (h, trace, expected) =>
    errorOf(trace, 'window total') ??
    checkList(
      'aggregateCell',
      'window total',
      observed(trace, 'aggregateCell'),
      expected,
      () => h.op !== 'avg'
    ),
  calibrations: [
    {
      name: 'a total off by one',
      law: 'window total',
      history: { constructed: 'data with a hole' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'aggregateCell'
            ? {
                ...o,
                value: (o.value as Recorded).map((v, i) =>
                  i === 0 && typeof v === 'number' ? v + 1 : v
                ),
              }
            : o
        ),
    },
    {
      name: 'a hole-only window painted as 0',
      law: 'window total',
      history: { constructed: 'only holes in the window' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'aggregateCell'
            ? { ...o, value: (o.value as Recorded).map((v, i) => (i === 0 ? 0 : v)) }
            : o
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 2: avg denominator
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cell-totals-avg-denominator',
  owns: [
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#aggregateCell',
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#compareCell',
  ],
  law: {
    statement:
      "For every cell, sublayer and window with data, avg is the window's sum divided by its non-zero frames when the cell carries nonZeroCounts, and by its frames with data when it does not; a window whose data are all 0 averages 0.",
    authority:
      'JSDoc of aggregateCellWindow ("Avg divides by the non-zero frames, like aggregateSublayerValues"), fourwings-heatmap.utils.ts:131; .claude/rules/deck-loaders/fourwings-dense-running-totals.md ("Avg = sum / non-zero frames, everywhere"). Decision by j8seangel (GitHub j8seangel), 2026-12-15: a cell without nonZeroCounts divides by its frames with data; "a window whose data are all 0 averages 0" replaces "the divisor being at least 1", which no history could tell apart from dividing by any other number.',
    limits: 'Same domain as the window total law.',
  },
  histories: {
    arbitrary: historyArbitrary({
      ops: ['avg'],
      sublayers: { minLength: 1, maxLength: 3 },
      missingSums: false,
      target: false,
    }),
    runs: 100,
    fixedSeeds: [20261215],
    states: [
      'avg over zeros and data with nonZeroCounts',
      'avg over zeros and data without nonZeroCounts',
    ],
    measured: ['window holds data'],
    constructed: [
      {
        name: 'zeros with nonZeroCounts',
        enters: ['avg over zeros and data with nonZeroCounts'],
        build: (b): History => ({ ...one(b, [2, 0, null, 4], 0, 0, 4), withNonZeroCounts: true }),
      },
      {
        name: 'zeros without nonZeroCounts',
        enters: ['avg over zeros and data without nonZeroCounts'],
        build: (b): History => ({ ...one(b, [2, 0, null, 4], 0, 0, 4), withNonZeroCounts: false }),
      },
    ],
  },
  reached: (h) => {
    const states: string[] = []
    for (const s of placed(h)) {
      const data = windowData(h, s)!
      if (data.length) states.push('window holds data')
      if (data.some((v) => v === 0) && data.some((v) => v !== 0))
        states.push(
          h.withNonZeroCounts
            ? 'avg over zeros and data with nonZeroCounts'
            : 'avg over zeros and data without nonZeroCounts'
        )
    }
    return [...new Set(states)]
  },
  model: (h) => modelWindow(h),
  driver: (h, observe) => driveAggregate(h, observe),
  check: (_h, trace, expected) =>
    errorOf(trace, 'avg denominator') ??
    checkList(
      'aggregateCell',
      'avg denominator',
      observed(trace, 'aggregateCell'),
      expected,
      () => true
    ),
  calibrations: [
    {
      name: 'divides by every frame with data despite nonZeroCounts',
      law: 'avg denominator',
      history: { constructed: 'zeros with nonZeroCounts' },
      // [2, 0, 4]: 6 / 2 = 3 is owed; 6 / 3 = 2 is the wrong denominator
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'aggregateCell'
            ? {
                ...o,
                value: (o.value as Recorded).map((v, i) =>
                  i === 0 && typeof v === 'number' ? (v * 2) / 3 : v
                ),
              }
            : o
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 3: comparison
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cell-totals-comparison',
  owns: [
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#aggregateCell',
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#compareCell',
  ],
  law: {
    statement:
      'For every cell, compareCell returns [compared − initial], the whole-series totals of sublayers 1 and 0 under the operation, a side without data counting as 0, a zero difference being 0 and never -0, and [] when neither side holds data.',
    authority:
      'fourwings-heatmap.utils.spec.ts "compareCell" cases: empty → [], missing compared → negative initial, missing initial → compared, both → the difference, a measured 0 is kept.',
    limits:
      'Sum and avg only (time compare is not offered for direction layers); offsets do not matter, the whole series is compared.',
  },
  histories: {
    arbitrary: historyArbitrary({
      ops: ['sum', 'avg'],
      sublayers: { minLength: 0, maxLength: 3 },
      missingSums: false,
      target: false,
    }),
    runs: 100,
    fixedSeeds: [20261215],
    states: [
      'both sides',
      'only initial',
      'only compared',
      'neither side',
      'only initial, a measured 0',
    ],
    constructed: [
      {
        name: 'both sides',
        enters: ['both sides'],
        build: (b): History => ({
          ...b,
          sublayers: [
            { values: [1, 2], startOffset: 0 },
            { values: [5], startOffset: 0 },
          ],
        }),
      },
      {
        name: 'only initial',
        enters: ['only initial'],
        build: (b): History => ({
          ...b,
          sublayers: [
            { values: [3], startOffset: 0 },
            { values: null, startOffset: 0 },
          ],
        }),
      },
      {
        name: 'only initial, a measured 0',
        enters: ['only initial', 'only initial, a measured 0'],
        build: (b): History => ({
          ...b,
          sublayers: [
            { values: [0], startOffset: 0 },
            { values: null, startOffset: 0 },
          ],
        }),
      },
      {
        name: 'only compared',
        enters: ['only compared'],
        build: (b): History => ({
          ...b,
          sublayers: [
            { values: [null], startOffset: 0 },
            { values: [0, 4], startOffset: 0 },
          ],
        }),
      },
      {
        name: 'neither side',
        enters: ['neither side'],
        build: (b): History => ({
          ...b,
          sublayers: [
            { values: [], startOffset: 0 },
            { values: [null], startOffset: 0 },
          ],
        }),
      },
    ],
  },
  reached: (h) => {
    const has = (i: number) => (h.sublayers[i]?.values ?? []).some((v) => v !== null)
    const initialZero =
      has(0) && !has(1) && (h.sublayers[0].values ?? []).every((v) => v === null || v === 0)
    return [
      ...(initialZero ? ['only initial, a measured 0'] : []),
      has(0) && has(1)
        ? 'both sides'
        : has(0)
          ? 'only initial'
          : has(1)
            ? 'only compared'
            : 'neither side',
    ]
  },
  model: (h) => modelCompare(h),
  driver: (h, observe) => {
    try {
      const result = compareCell({
        cell: buildCell(h),
        aggregationOperation: h.op as FourwingsAggregationOperation,
      })
      observe('compareCell', record(result))
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_h, trace, expected) => {
    const error = errorOf(trace, 'comparison')
    if (error) return error
    const actual = observed(trace, 'compareCell')
    // a tooltip formats -0 as "-0": a zero difference is owed as 0
    if (actual?.some((v) => Object.is(v, -0)))
      return violation('compareCell', 'returned -0 for a zero difference', 'comparison', {
        actual: actual.map((v) => (Object.is(v, -0) ? '-0' : v)),
        expected: 0,
      })
    return checkList('compareCell', 'comparison', actual, expected, () => true)
  },
  calibrations: [
    {
      name: 'initial minus compared',
      law: 'comparison',
      history: { constructed: 'both sides' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'compareCell'
            ? { ...o, value: (o.value as Recorded).map((v) => (typeof v === 'number' ? -v : v)) }
            : o
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 4: reused target
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cell-totals-reused-target',
  owns: [
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#aggregateCell',
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#compareCell',
  ],
  law: {
    statement:
      'For every cell, window and target array, aggregateCell returns that same target, its length set to the number of sublayers, every entry equal to what a call without a target returns.',
    authority:
      'AggregateCellParams.target ("array to overwrite instead of allocating one"), fourwings-heatmap.types.ts:80; spec "overwrites the target in place, stale values and extra entries included".',
    limits: 'Same domain as the window total law.',
  },
  histories: {
    arbitrary: historyArbitrary({
      ops: ['sum', 'avg', 'avgDegrees'],
      sublayers: { minLength: 1, maxLength: 3 },
      missingSums: false,
      target: true,
    }),
    runs: 100,
    fixedSeeds: [20261215],
    states: ['target longer than the sublayers', 'target shorter than the sublayers'],
    measured: ['no target'],
    constructed: [
      {
        name: 'stale longer target',
        enters: ['target longer than the sublayers'],
        build: (b): History => ({
          ...one(b, [1, 2], 0, 0, 2),
          sublayers: [{ values: [1, 2], startOffset: 0 }],
          target: [9, 9, 9],
        }),
      },
      {
        name: 'shorter target',
        enters: ['target shorter than the sublayers'],
        build: (b): History => ({
          ...one(b, [1, 2], 0, 0, 2),
          sublayers: [
            { values: [1, 2], startOffset: 0 },
            { values: [null], startOffset: 0 },
          ],
          target: [],
        }),
      },
    ],
  },
  reached: (h) =>
    h.target === null
      ? ['no target']
      : h.target.length > h.sublayers.length
        ? ['target longer than the sublayers']
        : h.target.length < h.sublayers.length
          ? ['target shorter than the sublayers']
          : [],
  model: (h) => ({ sameArray: h.target !== null, length: h.sublayers.length }),
  driver: (h, observe) => {
    try {
      const params = {
        startFrame: h.startFrame,
        endFrame: h.endFrame,
        aggregationOperation: h.op as FourwingsAggregationOperation,
      }
      const fresh = aggregateCell({ cell: buildCell(h), ...params })
      const target = h.target?.map((v) => v ?? undefined)
      const result = aggregateCell({ cell: buildCell(h), ...params, target })
      observe('sameArray', target !== undefined && result === target)
      observe('length', result.length)
      observe('entries', { reused: record(result), fresh: record(fresh) })
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_h, trace, expected) => {
    const value = (checkpoint: string) => trace.find((o) => o.checkpoint === checkpoint)?.value
    const entries = value('entries') as { reused: Recorded; fresh: Recorded } | undefined
    return (
      errorOf(trace, 'reused target') ??
      differs('sameArray', 'reused target', value('sameArray'), expected.sameArray) ??
      differs('length', 'reused target', value('length'), expected.length) ??
      differs('entries', 'reused target', entries?.reused, entries?.fresh) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'stale entries kept past the sublayers',
      law: 'reused target',
      history: { constructed: 'stale longer target' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'length' ? { ...o, value: (o.value as number) + 2 } : o
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 5: no throw on valid input
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cell-totals-no-throw',
  owns: [
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#aggregateCell',
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#compareCell',
  ],
  law: {
    statement:
      'For every valid cell and window, aggregateCell and compareCell return without throwing, aggregateCell with one entry per sublayer and compareCell with at most one; a cell whose sums are not built yet gives undefined for every sublayer and an empty comparison.',
    authority: 'Commit d7f7a79021 (2026-12-14), "avoid crash when sums doesn\'t exists yet".',
    limits: 'Same domain as the window total law.',
  },
  histories: {
    arbitrary: historyArbitrary({
      ops: ['sum', 'avg', 'avgDegrees'],
      sublayers: { minLength: 0, maxLength: 3 },
      missingSums: true,
      target: false,
    }),
    runs: 100,
    fixedSeeds: [20261215],
    states: ['cell without sums'],
    measured: ['cell with sums'],
    constructed: [
      {
        name: 'cell without sums',
        enters: ['cell without sums'],
        build: (b): History => ({ ...one(b, [1, 2, 3], 0, 0, 3), missingSums: true }),
      },
    ],
  },
  reached: (h) => [h.missingSums ? 'cell without sums' : 'cell with sums'],
  model: (h) => (h.missingSums ? h.sublayers.map(() => 'undefined' as const) : h.sublayers.length),
  driver: (h, observe) => {
    driveAggregate(h, observe)
    try {
      const result = compareCell({
        cell: buildCell(h),
        aggregationOperation: h.op as FourwingsAggregationOperation,
      })
      observe('compareCell', record(result))
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (h, trace, expected) => {
    const error = errorOf(trace, 'no throw')
    if (error) return error
    const result = observed(trace, 'aggregateCell')
    const compared = observed(trace, 'compareCell')
    const aggregated = Array.isArray(expected)
      ? differs('aggregateCell', 'no throw', result, expected)
      : differs('aggregateCell', 'no throw', result?.length, expected)
    if (aggregated) return aggregated
    if (!compared) return violation('compareCell', 'no result recorded', 'no throw')
    return h.missingSums
      ? (differs('compareCell', 'no throw', compared, []) ?? pass)
      : compared.length <= 1
        ? pass
        : violation('compareCell', `got ${compared.length} entries, owed at most 1`, 'no throw', {
            actual: compared.length,
            expected: 1,
          })
  },
  calibrations: [
    {
      name: 'a throw',
      law: 'no throw',
      history: { constructed: 'cell without sums' },
      corrupt: (trace) => [...trace, { checkpoint: 'error', value: 'TypeError: cannot read sums' }],
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 6: raw slice aggregate. A raw slice is what the vectors layer and every
// sliceCellValues caller hand over: plain numbers or Float32 values, with holes
// as NaN, undefined, or a non-finite number.
// ---------------------------------------------------------------------------

type RawHistory = { op: Op; kind: 'array' | 'float32'; values: (number | null)[] }

const rawValue = fc.oneof(
  { arbitrary: value, weight: 6 },
  { arbitrary: fc.constant(null), weight: 2 },
  { arbitrary: fc.constantFrom(Number.NaN, Infinity, -Infinity), weight: 1 }
)

/** The slice as the caller passes it: null is undefined in an array, NaN in a Float32Array */
const rawSlice = (h: RawHistory): ArrayLike<number | undefined> =>
  h.kind === 'float32'
    ? Float32Array.from(h.values, (v) => (v === null ? Number.NaN : v))
    : h.values.map((v) => v ?? undefined)

/** The finite values of the slice, as the caller's container stores them */
const rawData = (h: RawHistory) =>
  h.values
    .filter((v): v is number => v !== null && Number.isFinite(v))
    .map((v) => (h.kind === 'float32' ? Math.fround(v) : v))

const raw = (b: RawHistory, values: (number | null)[], op: Op = b.op): RawHistory => ({
  ...b,
  op,
  values,
})

oracleProperty({
  id: 'cell-totals-raw-slice',
  owns: [
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#aggregateCell',
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#compareCell',
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#aggregateSublayerValues',
  ],
  law: {
    statement:
      'For every slice of values, aggregateSublayerValues returns undefined when no value is finite; otherwise the sum of the finite values (sum), that sum over the non-zero finite values, or 0 when every finite value is 0 (avg), or their circular mean in [0, 360) (avgDegrees).',
    authority:
      'JSDoc of aggregateSublayerValues, fourwings-heatmap.utils.ts:49-51; fourwings-heatmap.utils.spec.ts "averages ignoring empty values", "avg of all-empty values does not divide by zero", "averages degrees across the 0/360 wraparound". Decision by j8seangel (GitHub j8seangel), 2026-12-15: this law joins the cell totals oracle.',
    limits:
      'Slices of up to 12 values, finite ones Float32 numbers within ±1e6. Directions whose unit vectors sum to less than 1e-6 per value are checked only to be in [0, 360).',
  },
  histories: {
    arbitrary: fc.record({
      op: fc.constantFrom<Op>('sum', 'avg', 'avgDegrees'),
      kind: fc.constantFrom<'array' | 'float32'>('array', 'float32'),
      values: fc.array(rawValue, { maxLength: 12 }),
    }),
    runs: 100,
    fixedSeeds: [20261215],
    states: ['empty slice', 'only holes', 'zeros among data', 'non-finite hole'],
    measured: ['finite data'],
    constructed: [
      { name: 'empty slice', enters: ['empty slice'], build: (b): RawHistory => raw(b, []) },
      {
        name: 'only holes',
        enters: ['only holes'],
        build: (b): RawHistory => raw(b, [null, Number.NaN]),
      },
      {
        name: 'avg over zeros and data',
        enters: ['zeros among data'],
        build: (b): RawHistory => raw(b, [2, null, 0, 4], 'avg'),
      },
      {
        name: 'sum around an infinite value',
        enters: ['non-finite hole'],
        build: (b): RawHistory => raw(b, [1, Infinity, 2], 'sum'),
      },
    ],
  },
  reached: (h) => {
    const data = rawData(h)
    const states: string[] = []
    if (!h.values.length) states.push('empty slice')
    else if (!data.length) states.push('only holes')
    if (data.length) states.push('finite data')
    if (data.some((v) => v === 0) && data.some((v) => v !== 0)) states.push('zeros among data')
    if (h.values.some((v) => v !== null && !Number.isNaN(v) && !Number.isFinite(v)))
      states.push('non-finite hole')
    return states
  },
  model: (h) => [plainAggregate(rawData(h), h.op, true)],
  driver: (h, observe) => {
    try {
      const result = aggregateSublayerValues(rawSlice(h), h.op as FourwingsAggregationOperation)
      observe('aggregateSublayerValues', record([result]))
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_h, trace, expected) =>
    errorOf(trace, 'raw slice aggregate') ??
    checkList(
      'aggregateSublayerValues',
      'raw slice aggregate',
      observed(trace, 'aggregateSublayerValues'),
      expected,
      () => true
    ),
  calibrations: [
    {
      name: 'avg over every finite value',
      law: 'raw slice aggregate',
      history: { constructed: 'avg over zeros and data' },
      // [2, 0, 4]: 6 / 2 = 3 is owed; 6 / 3 = 2 counts the zero
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'aggregateSublayerValues'
            ? {
                ...o,
                value: (o.value as Recorded).map((v) => (typeof v === 'number' ? (v * 2) / 3 : v)),
              }
            : o
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 7: frame range. The frames `sliceCellValues` hands to the vectors layer and
// the reports are exactly the sublayer's frames inside the window.
// ---------------------------------------------------------------------------

type RangeHistory = {
  kind: 'array' | 'float32'
  length: number
  startOffset: number
  startFrame: number
  endFrame: number
}

/** Frame `startOffset + i` holds `i + 1`, so every returned value names its frame */
const rangeValues = (h: RangeHistory) => {
  const values = Array.from({ length: h.length }, (_, i) => i + 1)
  return h.kind === 'float32' ? Float32Array.from(values) : values
}

const rangeModel = (h: RangeHistory) =>
  Array.from({ length: h.length }, (_, i) => i)
    .filter((i) => inWindow(h, h.startOffset + i))
    .map((i) => i + 1)

const range = (
  b: RangeHistory,
  length: number,
  startOffset: number,
  startFrame: number,
  endFrame: number
): RangeHistory => ({ ...b, length, startOffset, startFrame, endFrame })

oracleProperty({
  id: 'cell-totals-frame-range',
  owns: [
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#sliceCellValues',
    'src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts#getCellValuesFrameRange',
  ],
  law: {
    statement:
      'For every series, start offset and window, sliceCellValues returns the values of the frames that lie both in the series and in the window, in frame order, and nothing else.',
    authority:
      'The window definition shared with aggregateCell (frames [startFrame, endFrame), or startFrame alone when equal); its callers FourwingsVectorsLayer and the reports timeseries aggregate the slice as the window. Decision by j8seangel (GitHub j8seangel), 2026-12-15: frames outside the window are a bug.',
    limits: 'Same frame domain as the window total law; series of up to 40 frames.',
  },
  histories: {
    arbitrary: fc.record({
      kind: fc.constantFrom<'array' | 'float32'>('array', 'float32'),
      length: fc.integer({ min: 0, max: 40 }),
      startOffset: fc.integer({ min: 0, max: 20 }),
      startFrame: frame,
      endFrame: frame,
    }),
    runs: 100,
    fixedSeeds: [20261215],
    states: [
      'window ends before the series',
      'window ends at the first frame',
      'single frame before the series',
      'single frame after the series',
      'window starts after the series',
      'window inside the series',
    ],
    constructed: [
      {
        name: 'window ends before the series',
        enters: ['window ends before the series'],
        build: (b): RangeHistory => range(b, 3, 5, 0, 3),
      },
      {
        name: 'window ends at the first frame',
        enters: ['window ends at the first frame'],
        build: (b): RangeHistory => range(b, 3, 5, 0, 5),
      },
      {
        name: 'single frame before the series',
        enters: ['single frame before the series'],
        build: (b): RangeHistory => range(b, 3, 5, 2, 2),
      },
      {
        name: 'single frame after the series',
        enters: ['single frame after the series'],
        build: (b): RangeHistory => range(b, 3, 5, 8, 8),
      },
      {
        name: 'window starts after the series',
        enters: ['window starts after the series'],
        build: (b): RangeHistory => range(b, 3, 5, 9, 12),
      },
      {
        name: 'window inside the series',
        enters: ['window inside the series'],
        build: (b): RangeHistory => range(b, 6, 2, 3, 6),
      },
    ],
  },
  reached: (h) => {
    const last = h.startOffset + h.length
    const single = h.startFrame === h.endFrame
    const states: string[] = []
    if (!h.length) return states
    if (!single && h.startFrame < h.endFrame && h.endFrame < h.startOffset)
      states.push('window ends before the series')
    if (!single && h.startFrame < h.startOffset && h.endFrame === h.startOffset)
      states.push('window ends at the first frame')
    if (single && h.startFrame < h.startOffset) states.push('single frame before the series')
    if (single && h.startFrame >= last) states.push('single frame after the series')
    if (!single && h.startFrame >= last && h.endFrame > h.startFrame)
      states.push('window starts after the series')
    if (
      h.startFrame >= h.startOffset &&
      (single ? h.startFrame < last : h.endFrame <= last && h.endFrame > h.startFrame)
    )
      states.push('window inside the series')
    return states
  },
  model: (h) => rangeModel(h),
  driver: (h, observe) => {
    try {
      const result = sliceCellValues({
        values: rangeValues(h),
        startFrame: h.startFrame,
        endFrame: h.endFrame,
        startOffset: h.startOffset,
      })
      observe('sliceCellValues', Array.from(result))
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_h, trace, expected) => {
    const error = errorOf(trace, 'frame range')
    if (error) return error
    const actual = trace.find((o) => o.checkpoint === 'sliceCellValues')?.value as
      number[] | undefined
    if (!actual) return violation('sliceCellValues', 'no result recorded', 'frame range')
    return actual.length === expected.length && actual.every((v, i) => v === expected[i])
      ? pass
      : violation(
          'sliceCellValues',
          `got frames [${actual.join(', ')}], owed [${expected.join(', ')}] (value i + 1 is frame startOffset + i)`,
          'frame range',
          { actual, expected }
        )
  },
  calibrations: [
    {
      name: 'one frame past the window',
      law: 'frame range',
      history: { constructed: 'window inside the series' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'sliceCellValues'
            ? { ...o, value: [...(o.value as number[]), (o.value as number[]).at(-1)! + 1] }
            : o
        ),
    },
  ],
})

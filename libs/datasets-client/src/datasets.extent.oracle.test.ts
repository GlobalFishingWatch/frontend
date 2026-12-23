/*
This oracle owns the time extent `getDatasetsExtent(datasets, { format })` spans over a list of
datasets, checked on the `{ extentStart, extentEnd }` it returns. It owns
`src/datasets.utils.ts#getDatasetsExtent`.

```ts
getDatasetsExtent([{ startDate: '2020-01-01' }, { startDate: '2019-05-01T00:00:00Z', endDate: '2020-02-01T10:00:00Z' }])
// → { extentStart: '2019-05-01T00:00:00.000Z', extentEnd: '2020-02-02T10:00:00.000Z' }
getDatasetsExtent(datasets, { format: 'timestamp' }) // → the same instants in epoch ms
getDatasetsExtent(undefined) // → { extentStart: undefined, extentEnd: undefined }
```

Why is the end one day after the latest `endDate`? An `endDate` names the last day with data,
and the time bar's end is exclusive, so the extent closes when that day is over. The start and
the end are chosen independently: they can come from different datasets.

- dataset extent: for every list of datasets (or none), `extentStart` is the earliest
  `startDate` and `extentEnd` the latest `endDate` plus one day, as UTC ISO strings with
  milliseconds, or epoch milliseconds with `format: 'timestamp'`; each is `undefined` when no
  dataset has that date.

Authority: decision by Jose Angel (GitHub j8seangel), 2026-12-17: the extent spans the earliest
start to the latest end plus one day.

How the oracle knows: histories hold dates as epoch milliseconds and a shape (a full ISO string,
seconds with `Z`, or a date only at UTC midnight); `resolve` renders them. The model takes the
minimum and maximum of the milliseconds and renders them with `toISOString`. The driver records
both fields, with a local time zone that is not UTC; the check compares them exactly.

Limits: an invalid date string is not generated: whether it is skipped or makes the extent
`null` is not decided. Dates lie between 1970 and 2100, in UTC.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'
import { Settings } from 'luxon'

import type { Dataset } from '@globalfishingwatch/api-types'

import { getDatasetsExtent } from './datasets.utils'

const SEED = 20261215
const DAY = 86_400_000
const MAX_TIME = Date.UTC(2100, 0, 1)
const SHAPES = ['iso', 'seconds', 'date'] as const

type DateHistory = 'none' | 'empty' | { ms: number; shape: (typeof SHAPES)[number] }
type History = {
  listed: boolean
  datasets: { start: DateHistory; end: DateHistory }[]
  format: 'omit' | 'isoString' | 'timestamp'
}
type Plan = {
  datasets?: Dataset[]
  format?: 'isoString' | 'timestamp'
  /** model-only: the instants the rendered dates name */
  starts: number[]
  ends: number[]
}

const dateArb: fc.Arbitrary<DateHistory> = fc.oneof(
  fc.constantFrom<'none' | 'empty'>('none', 'empty'),
  fc.record({ ms: fc.integer({ min: 0, max: MAX_TIME }), shape: fc.constantFrom(...SHAPES) })
)
const historyArb: fc.Arbitrary<History> = fc.record({
  listed: fc.boolean(),
  datasets: fc.array(fc.record({ start: dateArb, end: dateArb }), { maxLength: 5 }),
  format: fc.constantFrom<History['format']>('omit', 'isoString', 'timestamp'),
})

/** The instant a date names: a date-only shape is that day's UTC midnight */
const instant = (d: { ms: number; shape: (typeof SHAPES)[number] }) =>
  d.shape === 'date' ? d.ms - (d.ms % DAY) : d.shape === 'seconds' ? d.ms - (d.ms % 1000) : d.ms
const render = (d: { ms: number; shape: (typeof SHAPES)[number] }) => {
  const iso = new Date(instant(d)).toISOString()
  return d.shape === 'date'
    ? iso.slice(0, 10)
    : d.shape === 'seconds'
      ? `${iso.slice(0, 19)}Z`
      : iso
}

function resolve(h: History): Plan {
  const field = (d: DateHistory) => (d === 'none' ? undefined : d === 'empty' ? '' : render(d))
  const times = (d: DateHistory) => (typeof d === 'object' ? [instant(d)] : [])
  return {
    ...(h.listed && {
      datasets: h.datasets.map(
        ({ start, end }, i) =>
          ({
            id: `d${i}`,
            ...(start !== 'none' && { startDate: field(start) }),
            ...(end !== 'none' && { endDate: field(end) }),
          }) as Dataset
      ),
    }),
    ...(h.format !== 'omit' && { format: h.format }),
    starts: h.listed ? h.datasets.flatMap((d) => times(d.start)) : [],
    ends: h.listed ? h.datasets.flatMap((d) => times(d.end)) : [],
  }
}

type Expected = { extentStart: string | number | null; extentEnd: string | number | null }

/** dataset extent: earliest start, latest end plus a day, in the asked format */
function model(plan: Plan): Expected {
  const out = (ms: number) => (plan.format === 'timestamp' ? ms : new Date(ms).toISOString())
  return {
    extentStart: plan.starts.length ? out(Math.min(...plan.starts)) : null,
    extentEnd: plan.ends.length ? out(Math.max(...plan.ends) + DAY) : null,
  }
}

/** The dataset the earliest start or the latest end comes from, -1 when none has one */
const ownerOf = (plan: Plan, key: 'startDate' | 'endDate') => {
  const times = (plan.datasets ?? []).map((d) => (d[key] ? Date.parse(d[key] as string) : NaN))
  const valid = times.filter((t) => !isNaN(t))
  if (!valid.length) return -1
  return times.indexOf(key === 'startDate' ? Math.min(...valid) : Math.max(...valid))
}

const check = (_plan: Plan, observations: readonly Observation[], expected: Expected): Verdict =>
  differs(
    'extent',
    'dataset extent',
    observations.find((o) => o.checkpoint === 'extent')?.value,
    expected
  ) ?? pass

oracleProperty({
  id: 'datasets-extent/dataset-extent',
  law: {
    statement:
      "For every list of datasets (or none), getDatasetsExtent gives extentStart the earliest startDate and extentEnd the latest endDate plus one day, as UTC ISO strings with milliseconds or epoch ms with format 'timestamp'; each is undefined when no dataset has that date.",
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-17: the extent spans the earliest start to the latest end plus one day.',
    limits:
      'Invalid date strings are not generated: whether they are skipped or give null is not decided. Dates lie between 1970 and 2100, in UTC.',
  },
  owns: ['src/datasets.utils.ts#getDatasetsExtent'],
  histories: {
    arbitrary: historyArb,
    runs: 100,
    fixedSeeds: [SEED],
    states: [
      'no list',
      'no dates',
      'timestamp format',
      'date-only shape',
      'ends from two datasets',
    ],
    constructed: [
      {
        name: 'no list',
        enters: ['no list', 'no dates'],
        build: (b): History => ({ ...b, listed: false }),
      },
      {
        name: 'timestamp format',
        enters: ['timestamp format', 'ends from two datasets'],
        build: (b): History => ({
          ...b,
          listed: true,
          format: 'timestamp',
          datasets: [
            { start: { ms: DAY, shape: 'iso' }, end: { ms: DAY, shape: 'iso' } },
            { start: { ms: 2 * DAY, shape: 'iso' }, end: { ms: 9 * DAY, shape: 'iso' } },
          ],
        }),
      },
      {
        name: 'date-only shape',
        enters: ['date-only shape', 'ends from two datasets'],
        build: (b): History => ({
          ...b,
          listed: true,
          format: 'isoString',
          datasets: [
            { start: { ms: 5 * DAY, shape: 'date' }, end: 'empty' },
            { start: 'none', end: { ms: 40 * DAY + 123, shape: 'seconds' } },
          ],
        }),
      },
    ],
  },
  resolve,
  model,
  reached: (plan) =>
    [
      plan.datasets === undefined && 'no list',
      !plan.starts.length && !plan.ends.length && 'no dates',
      plan.format === 'timestamp' && 'timestamp format',
      plan.datasets?.some((d) => d.startDate?.length === 10 || d.endDate?.length === 10) &&
        'date-only shape',
      ownerOf(plan, 'startDate') !== -1 &&
        ownerOf(plan, 'endDate') !== -1 &&
        ownerOf(plan, 'startDate') !== ownerOf(plan, 'endDate') &&
        'ends from two datasets',
    ].filter((s): s is string => typeof s === 'string'),
  driver: (plan, observe) => {
    // The local zone is never UTC, so a date read or written in it shows on a UTC machine (CI) too
    const zone = Settings.defaultZone
    Settings.defaultZone = 'America/New_York'
    try {
      const { extentStart, extentEnd } = getDatasetsExtent(
        plan.datasets,
        ...(plan.format ? [{ format: plan.format }] : [])
      )
      observe('extent', { extentStart: extentStart ?? null, extentEnd: extentEnd ?? null })
    } catch (error) {
      observe('extent', { thrown: error instanceof Error ? error.message : String(error) })
    } finally {
      Settings.defaultZone = zone
    }
  },
  check,
  calibrations: [
    {
      name: 'the end without its extra day',
      law: 'dataset extent',
      history: { constructed: 'timestamp format' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'extent' ? { ...o, value: { extentStart: DAY, extentEnd: 9 * DAY } } : o
        ),
    },
  ],
})

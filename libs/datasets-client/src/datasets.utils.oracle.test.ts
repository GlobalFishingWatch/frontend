/*
This oracle owns two answers about dataset ids and dates: the latest end date
`getDatasetsLatestEndDate(datasets, category)` finds, and whether
`getIsDatasetVersionDowngrade(deprecatedId, latestId)` calls a deprecation a downgrade. It owns
those functions in `src/datasets.utils.ts`.

```ts
getDatasetsLatestEndDate([{ endDate: '2028-01-01', category: 'detections' }], 'activity')
// → undefined: no activity dataset has an end date
getDatasetsLatestEndDate(datasets) // → the latest endDate of all datasets
getIsDatasetVersionDowngrade('x:v5.0', 'x:v4.0') // → true
getIsDatasetVersionDowngrade('x:v4', 'x:v4.0.0') // → false: missing parts are 0
getIsDatasetVersionDowngrade('x:v44', 'x:') // → false: '' is no version
```

Why does `[{ endDate: '2028-01-01', category: 'detections' }]` answer `'2028-01-01'` for
`'activity'`? A reduce that starts from the first dataset's end date has already counted that
dataset before the category filter sees it. And why is `'x:v44'` against `'x:'` no downgrade?
`Number('')` and `Number(' ')` are 0, and `Number('0x10')` is 16, so a version read with `Number`
finds numbers where the id has none.

The category filter picks the datasets a latest end date reads: all of them when no category
is asked, else those of that category. The version is the text after the id's `:`; it parses
only when it is `v?N(.N)*`, N a run of digits.

- latest end date: for every list of datasets and every category (or none), the result is the
  latest `endDate` among the datasets the category filter keeps that have one, or `undefined`
  when none does.
- version downgrade: for every pair of ids, the result is true only when both have the same
  text before `:`, both versions parse, and the first is greater, comparing the numbers part by
  part with a missing part as 0; every other pair is false.

Authority: decisions by Jose Angel (GitHub j8seangel), 2026-12-17: the latest end date respects
the category; a version is `v?N(.N)*` and anything else is unparseable. `src/datasets.utils.spec.ts`
(every `getIsDatasetVersionDowngrade` test); the platform caller
`getDatasetsLatestEndDate(...) || DEFAULT_TIME_RANGE.end` reads `undefined` as "none".

How the oracle knows: histories hold end dates as epoch milliseconds and versions as their
parts or as one of the near misses of a number (`''`, `' '`, `'0x10'`, `'1e3'`, `'1.'`, `'-1'`,
`'Infinity'`), and `resolve` renders them. The latest end date model compares the dates as
times; the downgrade model reads each version with the pattern and compares its parts as
integers. The drivers record each result, and the checks compare it exactly.

Limits: end dates are UTC ISO strings of one shape (`toISOString`), between 1970 and 2100: the
order of strings of mixed shapes is not stated. Ids hold at most one `:`. Version parts have at
most nine digits, so they compare exactly as numbers.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'

import type { Dataset } from '@globalfishingwatch/api-types'
import { DatasetCategory } from '@globalfishingwatch/api-types'

import { getDatasetsLatestEndDate, getIsDatasetVersionDowngrade } from './datasets.utils'

const SEED = 20261215

const exact =
  <P>(law: string) =>
  (_plan: P, observations: readonly Observation[], expected: unknown): Verdict =>
    differs('result', law, observations.find((o) => o.checkpoint === 'result')?.value, expected) ??
    pass

/** The value a driver saw: a result, or the message of what production threw */
const attempt = <T>(call: () => T): T | { thrown: string } => {
  try {
    return call()
  } catch (error) {
    return { thrown: error instanceof Error ? error.message : String(error) }
  }
}

const replaceResult =
  (wrong: unknown) =>
  (trace: readonly Observation[]): readonly Observation[] =>
    trace.map((o) => (o.checkpoint === 'result' ? { ...o, value: wrong } : o))

// ---------------------------------------------------------------------------
// latest end date
// ---------------------------------------------------------------------------

const CATEGORIES = Object.values(DatasetCategory)
const MAX_TIME = Date.UTC(2100, 0, 1)

type EndDateHistory = {
  /** end: epoch ms, or 'none' (no endDate) or 'empty' (endDate '') */
  datasets: { end: number | 'none' | 'empty'; category: 'none' | DatasetCategory }[]
  category: 'none' | DatasetCategory
}
type EndDatePlan = { datasets: Dataset[]; category?: DatasetCategory }

const endDateArb: fc.Arbitrary<EndDateHistory> = fc.record({
  datasets: fc.array(
    fc.record({
      end: fc.oneof(
        fc.constantFrom<'none' | 'empty'>('none', 'empty'),
        fc.integer({ min: 0, max: MAX_TIME })
      ),
      category: fc.constantFrom<'none' | DatasetCategory>('none', ...CATEGORIES),
    }),
    { maxLength: 6 }
  ),
  category: fc.constantFrom<'none' | DatasetCategory>('none', ...CATEGORIES),
})

function resolveEndDate(h: EndDateHistory): EndDatePlan {
  return {
    datasets: h.datasets.map(
      ({ end, category }, i) =>
        ({
          id: `d${i}`,
          ...(end !== 'none' && { endDate: end === 'empty' ? '' : new Date(end).toISOString() }),
          ...(category !== 'none' && { category }),
        }) as Dataset
    ),
    ...(h.category !== 'none' && { category: h.category }),
  }
}

/** latest end date: the latest time among the kept datasets with an end date, as its string */
function modelEndDate(plan: EndDatePlan): string | null {
  const kept = plan.datasets.filter(
    (d) => d.endDate && (plan.category === undefined || d.category === plan.category)
  )
  const times = kept.map((d) => Date.parse(d.endDate as string))
  return kept.length ? (kept[times.indexOf(Math.max(...times))].endDate as string) : null
}

const keptWithEnd = (plan: EndDatePlan) =>
  plan.datasets.filter(
    (d) => d.endDate && (plan.category === undefined || d.category === plan.category)
  )

oracleProperty({
  id: 'datasets-utils/latest-end-date',
  law: {
    statement:
      'For every list of datasets and every category (or none), getDatasetsLatestEndDate returns the latest endDate among the datasets of that category (all datasets when none is asked) that have one, or undefined when none does.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-17: the latest end date respects the category. Platform caller getDatasetsLatestEndDate(...) || DEFAULT_TIME_RANGE.end reads undefined as none.',
    limits:
      'End dates are UTC ISO strings of one shape (toISOString) between 1970 and 2100; the order of mixed shapes is not stated.',
  },
  owns: ['src/datasets.utils.ts#getDatasetsLatestEndDate'],
  histories: {
    arbitrary: endDateArb,
    runs: 100,
    fixedSeeds: [SEED],
    states: [
      'first dataset in another category',
      'no dataset in the category',
      'no category asked',
      'latest is not first',
      'empty end date',
      'no end dates',
    ],
    constructed: [
      {
        // The defect: the first dated dataset is of another category and the latest of all
        name: 'first dataset in another category',
        enters: ['first dataset in another category', 'no dataset in the category'],
        build: (): EndDateHistory => ({
          category: DatasetCategory.Activity,
          datasets: [{ end: MAX_TIME, category: DatasetCategory.Detections }],
        }),
      },
      {
        name: 'latest is not first',
        enters: ['latest is not first', 'no category asked'],
        build: (b): EndDateHistory => ({
          category: 'none',
          datasets: [
            { end: 0, category: 'none' },
            ...b.datasets.slice(0, 4),
            { end: MAX_TIME, category: 'none' },
          ],
        }),
      },
      {
        name: 'empty end date',
        enters: ['empty end date', 'no end dates'],
        build: (b): EndDateHistory => ({
          ...b,
          datasets: [
            { end: 'empty', category: b.category },
            { end: 'none', category: 'none' },
          ],
        }),
      },
    ],
  },
  resolve: resolveEndDate,
  model: modelEndDate,
  reached: (plan) => {
    const dated = plan.datasets.filter((d) => d.endDate)
    const kept = keptWithEnd(plan)
    const latest = modelEndDate(plan)
    return [
      plan.category !== undefined &&
        dated.length > 0 &&
        dated[0].category !== plan.category &&
        'first dataset in another category',
      plan.category !== undefined && kept.length === 0 && 'no dataset in the category',
      plan.category === undefined && 'no category asked',
      kept.length > 1 && kept[0].endDate !== latest && 'latest is not first',
      plan.datasets.some((d) => d.endDate === '') && 'empty end date',
      dated.length === 0 && 'no end dates',
    ].filter((s): s is string => typeof s === 'string')
  },
  driver: (plan, observe) => {
    observe(
      'result',
      attempt(() => getDatasetsLatestEndDate(plan.datasets, plan.category) ?? null)
    )
  },
  check: exact<EndDatePlan>('latest end date'),
  calibrations: [
    {
      name: 'a date from another category',
      law: 'latest end date',
      history: { constructed: 'first dataset in another category' },
      corrupt: replaceResult(new Date(MAX_TIME).toISOString()),
    },
    {
      name: 'the first date instead of the latest',
      law: 'latest end date',
      history: { constructed: 'latest is not first' },
      corrupt: replaceResult(new Date(0).toISOString()),
    },
  ],
})

// ---------------------------------------------------------------------------
// version downgrade
// ---------------------------------------------------------------------------

const BASES = ['a', 'public-global-fishing-effort', 'public-global-presence'] as const
// Near misses of a number: each reads as a number with Number(), or splits into one
const NEAR_MISSES = [
  '',
  ' ',
  'v',
  '0x10',
  '1e3',
  '1.',
  '.1',
  '1..2',
  '-1',
  '+1',
  ' 1',
  'Infinity',
  'latest',
  'v1.x',
  'vv1',
] as const

type Version =
  { k: 'parts'; v: boolean; parts: { n: number; zero: boolean }[] } | { k: 'miss'; i: number }
type IdHistory =
  { k: 'versioned'; base: number; version: Version } | { k: 'bare'; base: number } | { k: 'empty' }
type DowngradeHistory = { deprecated: IdHistory; latest: IdHistory; sameBase: boolean }
type DowngradePlan = { deprecatedId: string; latestId: string }

const versionArb: fc.Arbitrary<Version> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      k: fc.constant('parts' as const),
      v: fc.boolean(),
      parts: fc.array(fc.record({ n: fc.nat(999_999_999), zero: fc.boolean() }), {
        minLength: 1,
        maxLength: 3,
      }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ k: fc.constant('miss' as const), i: fc.nat(NEAR_MISSES.length - 1) }),
  }
)
const idArb: fc.Arbitrary<IdHistory> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      k: fc.constant('versioned' as const),
      base: fc.nat(BASES.length - 1),
      version: versionArb,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ k: fc.constant('bare' as const), base: fc.nat(BASES.length - 1) }),
  },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('empty' as const) }) }
)
const downgradeArb: fc.Arbitrary<DowngradeHistory> = fc.record({
  deprecated: idArb,
  latest: idArb,
  sameBase: fc.boolean(),
})

const renderVersion = (v: Version) =>
  v.k === 'miss'
    ? NEAR_MISSES[v.i]
    : `${v.v ? 'v' : ''}${v.parts.map((p) => `${p.zero ? '0' : ''}${p.n}`).join('.')}`

function resolveDowngrade(h: DowngradeHistory): DowngradePlan {
  const render = (id: IdHistory, base?: number) => {
    if (id.k === 'empty') return ''
    const name = BASES[base ?? id.base]
    return id.k === 'bare' ? name : `${name}:${renderVersion(id.version)}`
  }
  const deprecatedBase = h.deprecated.k === 'empty' ? 0 : h.deprecated.base
  return {
    deprecatedId: render(h.deprecated),
    // sameBase: the latest id keeps the deprecated id's dataset name
    latestId: render(h.latest, h.sameBase ? deprecatedBase : undefined),
  }
}

/** The version's numbers when it is v?N(.N)*, else null */
const parseVersion = (id: string): number[] | null => {
  const at = id.indexOf(':')
  const match = at === -1 ? null : /^v?(\d+(?:\.\d+)*)$/.exec(id.slice(at + 1))
  return match ? match[1].split('.').map((part) => parseInt(part, 10)) : null
}
const nameOf = (id: string) => id.split(':')[0]

/** version downgrade: same name, both parse, and the first is greater part by part */
function modelDowngrade(plan: DowngradePlan): boolean {
  const first = parseVersion(plan.deprecatedId)
  const second = parseVersion(plan.latestId)
  if (!first || !second || nameOf(plan.deprecatedId) !== nameOf(plan.latestId)) return false
  for (let i = 0; i < Math.max(first.length, second.length); i++) {
    const a = first[i] ?? 0
    const b = second[i] ?? 0
    if (a !== b) return a > b
  }
  return false
}

const versioned = (base: number, version: Version): IdHistory => ({ k: 'versioned', base, version })
const parts = (...ns: number[]): Version => ({
  k: 'parts',
  v: true,
  parts: ns.map((n) => ({ n, zero: false })),
})
const miss = (text: (typeof NEAR_MISSES)[number]): Version => ({
  k: 'miss',
  i: NEAR_MISSES.indexOf(text),
})

oracleProperty({
  id: 'datasets-utils/version-downgrade',
  law: {
    statement:
      'For every pair of ids, getIsDatasetVersionDowngrade(deprecatedId, latestId) is true only when both have the same text before ":", both versions are v?N(.N)* (N digits), and the first is greater, comparing the numbers part by part with a missing part as 0; every other pair is false.',
    authority:
      'src/datasets.utils.spec.ts (every getIsDatasetVersionDowngrade test). Decision by Jose Angel (GitHub j8seangel), 2026-12-17: a version is v?N(.N)*; anything else, including "", " ", "0x10" and "1e3", is unparseable.',
    limits: 'Ids hold at most one ":". Version parts have at most nine digits.',
  },
  owns: ['src/datasets.utils.ts#getIsDatasetVersionDowngrade'],
  histories: {
    arbitrary: downgradeArb,
    runs: 200,
    fixedSeeds: [SEED],
    states: [
      'downgrade',
      'upgrade',
      'equal with padding',
      'different names',
      'empty version',
      'number-like version',
      'no version',
      'empty id',
    ],
    constructed: [
      {
        name: 'downgrade',
        enters: ['downgrade'],
        build: (): DowngradeHistory => ({
          deprecated: versioned(1, parts(5, 0)),
          latest: versioned(1, parts(4, 0)),
          sameBase: true,
        }),
      },
      {
        name: 'upgrade',
        enters: ['upgrade'],
        build: (): DowngradeHistory => ({
          deprecated: versioned(1, parts(4, 0)),
          latest: versioned(1, parts(4, 1)),
          sameBase: true,
        }),
      },
      {
        name: 'equal with padding',
        enters: ['equal with padding'],
        build: (): DowngradeHistory => ({
          deprecated: versioned(0, parts(4)),
          latest: versioned(0, parts(4, 0, 0)),
          sameBase: true,
        }),
      },
      {
        name: 'different names',
        enters: ['different names'],
        build: (): DowngradeHistory => ({
          deprecated: versioned(1, parts(5, 0)),
          latest: versioned(2, parts(4, 0)),
          sameBase: false,
        }),
      },
      {
        // The defect: Number('') is 0, so 'a:v44' looked newer than 'a:'
        name: 'empty version',
        enters: ['empty version'],
        build: (): DowngradeHistory => ({
          deprecated: versioned(0, parts(44)),
          latest: versioned(0, miss('')),
          sameBase: true,
        }),
      },
      {
        name: 'number-like version',
        enters: ['number-like version'],
        build: (): DowngradeHistory => ({
          deprecated: versioned(0, miss('0x10')),
          latest: versioned(0, parts(4)),
          sameBase: true,
        }),
      },
      {
        name: 'no version',
        enters: ['no version'],
        build: (): DowngradeHistory => ({
          deprecated: versioned(0, parts(5)),
          latest: { k: 'bare', base: 0 },
          sameBase: true,
        }),
      },
      {
        name: 'empty id',
        enters: ['empty id'],
        build: (): DowngradeHistory => ({
          deprecated: { k: 'empty' },
          latest: versioned(0, parts(4)),
          sameBase: true,
        }),
      },
    ],
  },
  resolve: resolveDowngrade,
  model: modelDowngrade,
  reached: (plan) => {
    const first = parseVersion(plan.deprecatedId)
    const second = parseVersion(plan.latestId)
    const same = nameOf(plan.deprecatedId) === nameOf(plan.latestId)
    const versions = [plan.deprecatedId, plan.latestId].map((id) =>
      id.includes(':') ? id.slice(id.indexOf(':') + 1) : null
    )
    const reverse = modelDowngrade({ deprecatedId: plan.latestId, latestId: plan.deprecatedId })
    return [
      same && modelDowngrade(plan) && 'downgrade',
      same && reverse && 'upgrade',
      same &&
        first &&
        second &&
        first.length !== second.length &&
        !modelDowngrade(plan) &&
        !reverse &&
        'equal with padding',
      !same && 'different names',
      versions.includes('') && 'empty version',
      versions.some(
        (v) => v !== null && v !== '' && !/^v?\d+(\.\d+)*$/.test(v) && !isNaN(Number(v))
      ) && 'number-like version',
      [plan.deprecatedId, plan.latestId].some((id) => id !== '' && !id.includes(':')) &&
        'no version',
      [plan.deprecatedId, plan.latestId].includes('') && 'empty id',
    ].filter((s): s is string => typeof s === 'string')
  },
  driver: (plan, observe) => {
    observe(
      'result',
      attempt(() => getIsDatasetVersionDowngrade(plan.deprecatedId, plan.latestId))
    )
  },
  check: exact<DowngradePlan>('version downgrade'),
  calibrations: [
    {
      name: 'an empty version read as 0',
      law: 'version downgrade',
      history: { constructed: 'empty version' },
      corrupt: replaceResult(true),
    },
    {
      name: 'a downgrade missed',
      law: 'version downgrade',
      history: { constructed: 'downgrade' },
      corrupt: replaceResult(false),
    },
  ],
})

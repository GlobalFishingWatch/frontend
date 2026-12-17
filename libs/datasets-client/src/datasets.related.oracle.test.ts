/*
This oracle owns which related datasets a dataset offers for a type:
`getRelatedDatasetByType(dataset, type, { fullDatasetAllowed })` and
`getRelatedDatasetsByType(dataset, type, fullDatasetAllowed)`. It owns those functions in
`src/datasets.utils.ts`.

```ts
getRelatedDatasetByType(ds, 'tracks:v1') // → the first related dataset of that type
getRelatedDatasetByType(ds, 'tracks:v1', { fullDatasetAllowed: true }) // → its first 'full-' one, if any
getRelatedDatasetsByType(ds, 'tracks:v1', true) // → all its 'full-' ones, else all of the type
getRelatedDatasetByType(ds, 'tracks:v1', { fullDatasetAllowed: true }) // → never 'fullness-x': no 'full-'
```

Why is `fullness-tracks` not a full dataset? Dataset ids put the access level first and end it
with a hyphen (`public-`, `private-`, `full-`); a prefix test without the hyphen also takes any
id that merely starts with the letters `full`.

A full dataset is one whose id starts with `full-`. Being allowed full datasets only changes the
choice when the type has one.

- related datasets: for every dataset (or none), type (or none) and permission, the candidates
  are the related datasets of that type, in their order; when full datasets are allowed and a
  candidate is full, only the full candidates count. `getRelatedDatasetByType` returns the first
  of them (`undefined` when none), `getRelatedDatasetsByType` returns them all (`[]` when none),
  and both return `undefined` when there is no dataset or it lists no related datasets.

Authority: decision by Jose Angel (GitHub j8seangel), 2026-12-17: full datasets are the ids that
start with `full-`, preferred when allowed. The `DATASET_FULL_PREFIX` constant and the
`public-`/`private-` prefix convention of `isPrivateDatasetId`.

How the oracle knows: histories hold the related datasets as a prefix (`full-`, `fullness-`,
`public-`, `private-full-`), a type and a position; the model filters by type and by the
`full-` prefix; the driver records the returned ids; the check compares exactly.

Limits: related datasets always have a type. Only ids are observed: the functions return
entries of the list as they are.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'

import type { Dataset } from '@globalfishingwatch/api-types'
import { DatasetTypes } from '@globalfishingwatch/api-types'

import { getRelatedDatasetByType, getRelatedDatasetsByType } from './datasets.utils'

const SEED = 20261215
const PREFIXES = ['full-', 'fullness-', 'public-', 'private-full-'] as const
const TYPES = [DatasetTypes.Tracks, DatasetTypes.Vessels, DatasetTypes.Events] as const

type History = {
  fn: 'one' | 'all'
  dataset: 'none' | 'no related' | 'related'
  related: { prefix: number; type: number }[]
  type: 'none' | number
  allowed: 'omit' | boolean
}
type Plan = {
  fn: 'one' | 'all'
  dataset?: Dataset
  type?: DatasetTypes
  allowed?: boolean
}

const historyArb: fc.Arbitrary<History> = fc.record({
  fn: fc.constantFrom<History['fn']>('one', 'all'),
  dataset: fc.constantFrom<History['dataset']>('none', 'no related', 'related', 'related'),
  related: fc.array(
    fc.record({ prefix: fc.nat(PREFIXES.length - 1), type: fc.nat(TYPES.length - 1) }),
    { maxLength: 6 }
  ),
  type: fc.oneof(fc.constant<'none'>('none'), fc.nat(TYPES.length - 1)),
  allowed: fc.constantFrom<History['allowed']>('omit', false, true),
})

function resolve(h: History): Plan {
  const related = h.related.map(({ prefix, type }, i) => ({
    id: `${PREFIXES[prefix]}related-${i}:v1`,
    type: TYPES[type],
  }))
  return {
    fn: h.fn,
    ...(h.dataset !== 'none' && {
      dataset: {
        id: 'public-x:v1',
        ...(h.dataset === 'related' && { relatedDatasets: related }),
      } as unknown as Dataset,
    }),
    ...(h.type !== 'none' && { type: TYPES[h.type] }),
    ...(h.allowed !== 'omit' && { allowed: h.allowed }),
  }
}

/** related datasets: the candidates' ids, full ones only when allowed and present */
function candidates(plan: Plan): string[] | null {
  const list = plan.dataset?.relatedDatasets
  if (!list) return null
  const ofType = list.filter((d) => d.type === plan.type)
  const full = ofType.filter((d) => d.id.startsWith('full-'))
  return (plan.allowed && full.length ? full : ofType).map((d) => d.id)
}

function model(plan: Plan): string | string[] | null {
  const ids = candidates(plan)
  if (ids === null) return null
  return plan.fn === 'all' ? ids : (ids[0] ?? null)
}

const check = (_plan: Plan, observations: readonly Observation[], expected: unknown): Verdict =>
  differs(
    'related',
    'related datasets',
    observations.find((o) => o.checkpoint === 'related')?.value,
    expected
  ) ?? pass

const related = (h: History, entries: [number, number][]): History => ({
  ...h,
  dataset: 'related',
  type: 0,
  related: entries.map(([prefix, type]) => ({ prefix, type })),
})

oracleProperty({
  id: 'datasets-related/related-datasets',
  law: {
    statement:
      "For every dataset (or none), type (or none) and permission, the candidates are the related datasets of that type in order, and only the 'full-' ones when full datasets are allowed and one exists; getRelatedDatasetByType returns the first (undefined when none), getRelatedDatasetsByType all of them, and both return undefined without a dataset or its related datasets.",
    authority:
      "Decision by Jose Angel (GitHub j8seangel), 2026-12-17: full datasets are the ids starting with 'full-', preferred when allowed. DATASET_FULL_PREFIX and the prefix convention of isPrivateDatasetId.",
    limits: 'Related datasets always have a type. Only ids are observed.',
  },
  owns: [
    'src/datasets.utils.ts#getRelatedDatasetByType',
    'src/datasets.utils.ts#getRelatedDatasetsByType',
  ],
  histories: {
    arbitrary: historyArb,
    runs: 150,
    fixedSeeds: [SEED],
    states: [
      'full preferred',
      'full allowed but absent',
      'full not allowed',
      'prefix without hyphen',
      'no dataset',
      'no related datasets',
      'permission omitted',
    ],
    constructed: [
      {
        name: 'full preferred',
        enters: ['full preferred'],
        build: (b): History => ({
          ...related(b, [
            [2, 0],
            [0, 1],
            [0, 0],
            [0, 0],
          ]),
          allowed: true,
        }),
      },
      {
        // The defect: 'fullness-' read as a full dataset
        name: 'prefix without hyphen',
        enters: ['prefix without hyphen', 'full allowed but absent'],
        build: (b): History => ({
          ...related(b, [
            [2, 0],
            [1, 0],
          ]),
          allowed: true,
        }),
      },
      {
        name: 'full not allowed',
        enters: ['full not allowed'],
        build: (b): History => ({
          ...related(b, [
            [2, 0],
            [0, 0],
          ]),
          allowed: false,
        }),
      },
      {
        name: 'permission omitted',
        enters: ['full not allowed', 'permission omitted'],
        build: (b): History => ({
          ...related(b, [
            [2, 0],
            [0, 0],
          ]),
          allowed: 'omit',
        }),
      },
      {
        name: 'no dataset',
        enters: ['no dataset'],
        build: (b): History => ({ ...b, dataset: 'none' }),
      },
      {
        name: 'no related datasets',
        enters: ['no related datasets'],
        build: (b): History => ({ ...b, dataset: 'no related' }),
      },
    ],
  },
  resolve,
  model,
  reached: (plan) => {
    const list = plan.dataset?.relatedDatasets ?? []
    const ofType = list.filter((d) => d.type === plan.type)
    const full = ofType.some((d) => d.id.startsWith('full-'))
    return [
      plan.allowed && full && 'full preferred',
      plan.allowed && ofType.length > 0 && !full && 'full allowed but absent',
      !plan.allowed && full && 'full not allowed',
      ofType.some((d) => d.id.startsWith('fullness-')) && 'prefix without hyphen',
      plan.allowed === undefined && full && 'permission omitted',
      !plan.dataset && 'no dataset',
      plan.dataset && !plan.dataset.relatedDatasets && 'no related datasets',
    ].filter((s): s is string => typeof s === 'string')
  },
  driver: (plan, observe) => {
    try {
      if (plan.fn === 'one') {
        const found =
          plan.allowed === undefined
            ? getRelatedDatasetByType(plan.dataset, plan.type)
            : getRelatedDatasetByType(plan.dataset, plan.type, { fullDatasetAllowed: plan.allowed })
        observe('related', found ? found.id : null)
      } else {
        const found =
          plan.allowed === undefined
            ? getRelatedDatasetsByType(plan.dataset, plan.type)
            : getRelatedDatasetsByType(plan.dataset, plan.type, plan.allowed)
        observe('related', found ? found.map((d) => d.id) : null)
      }
    } catch (error) {
      observe('related', { thrown: error instanceof Error ? error.message : String(error) })
    }
  },
  check,
  calibrations: [
    {
      name: "a 'fullness-' id taken as full",
      law: 'related datasets',
      history: { constructed: 'prefix without hyphen' },
      corrupt: (trace, plan) =>
        trace.map((o) =>
          o.checkpoint === 'related'
            ? {
                ...o,
                value: plan.fn === 'one' ? 'fullness-related-1:v1' : ['fullness-related-1:v1'],
              }
            : o
        ),
    },
  ],
})

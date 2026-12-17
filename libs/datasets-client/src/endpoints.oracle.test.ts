/*
This oracle owns the coverage of the endpoint catalog: `ENDPOINTS_BY_TYPE` holds one endpoint
list for each `DatasetTypes` value and nothing else. It owns `src/endpoints.ts#ENDPOINTS_BY_TYPE`.

```ts
ENDPOINTS_BY_TYPE['user-4wings:v1'] // → an array: every DatasetTypes value has an entry
ENDPOINTS_BY_TYPE['bulk-download:v1'] // → [] still counts: a type with no endpoints is listed
Object.keys(ENDPOINTS_BY_TYPE) // → only DatasetTypes values
```

Why does a missing entry matter when `getEndpointsByDatasetType` answers `[]` for an unknown
type? Because then a type that lost its row looks exactly like a type with no endpoints:
`resolveEndpoint` returns `null` for every 4wings layer, and nothing fails until a map is empty.
The enum in `@globalfishingwatch/api-types` is the list the API defines, so the catalog follows
it.

- catalog coverage: for every `DatasetTypes` value, `ENDPOINTS_BY_TYPE` has an own entry that is
  an array; and it has no own key that is not a `DatasetTypes` value.

Authority: decision by Jose Angel (GitHub j8seangel), 2026-12-17: the catalog has one entry per
`DatasetTypes` value. The types already say so: `getEndpointsByDatasetType({ type })` and
`getEndpointByType` take any `DatasetTypes` and index the table with it.

How the oracle knows: one history per `DatasetTypes` value, plus one that lists the table's
keys. The model reads only the enum. The driver records whether the type is an own key holding
an array, and the keys outside the enum; the checks compare exactly.

Limits: which list a type maps to (`user-4wings:v1` sharing the 4wings endpoints) is data, not a
law: the `resolveEndpoint` oracle reads it as its input.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'

import { DatasetTypes } from '@globalfishingwatch/api-types'

import { ENDPOINTS_BY_TYPE } from './endpoints'

type Plan = { k: 'type'; type: string } | { k: 'extra keys' }

const TYPES: string[] = Object.values(DatasetTypes)
const histories: Plan[] = [...TYPES.map((type): Plan => ({ k: 'type', type })), { k: 'extra keys' }]

/** catalog coverage: each type is listed; no key outside the enum */
const model = (plan: Plan) => (plan.k === 'type' ? true : [])

const check = (_plan: Plan, observations: readonly Observation[], expected: unknown): Verdict =>
  differs(
    'catalog',
    'catalog coverage',
    observations.find((o) => o.checkpoint === 'catalog')?.value,
    expected
  ) ?? pass

oracleProperty({
  id: 'endpoints/catalog-coverage',
  law: {
    statement:
      'For every DatasetTypes value, ENDPOINTS_BY_TYPE has an own entry that is an array, and it has no own key that is not a DatasetTypes value.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-17: the catalog has one entry per DatasetTypes value. getEndpointsByDatasetType and getEndpointByType take any DatasetTypes.',
    limits: 'Which endpoint list a type maps to is data, not part of this law.',
  },
  owns: ['src/endpoints.ts#ENDPOINTS_BY_TYPE'],
  histories: { enumerated: histories, states: ['listed type', 'extra keys'] },
  label: (plan) => (plan.k === 'type' ? plan.type : 'extra keys'),
  model,
  reached: (plan) => [plan.k === 'type' ? 'listed type' : 'extra keys'],
  driver: (plan, observe) => {
    const table = ENDPOINTS_BY_TYPE as Record<string, unknown>
    observe(
      'catalog',
      plan.k === 'type'
        ? Object.prototype.hasOwnProperty.call(table, plan.type) && Array.isArray(table[plan.type])
        : Object.keys(table).filter((key) => !TYPES.includes(key))
    )
  },
  check,
  calibrations: [
    {
      name: 'a type with no entry',
      law: 'catalog coverage',
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'catalog' ? { ...o, value: false } : o)),
    },
    {
      name: 'a key outside the enum',
      law: 'catalog coverage',
      history: { enumerated: TYPES.length },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'catalog' ? { ...o, value: ['legacy:v0'] } : o)),
    },
  ],
})

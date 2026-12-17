/*
This oracle owns the endpoint lookups: what `getEndpoints`, `getEndpointsByDatasetType` and
`getEndpointByType` return for an API version, and what `getEndpointByType` throws for an
endpoint it cannot find. It owns those three functions in `src/endpoints.ts`.

```ts
getEndpointByType({ type: 'events:v1', endpoint: 'events', version: 'v4' })
// → the table's events endpoint with pathTemplate '/v4/events'
getEndpointByType({ type: 'events:v1', endpoint: 'events', version: '$&' }) // → '/$&/events'
getEndpointsByDatasetType({ type: 'tracks:v1' }) // → its endpoints, '{{apiVersion}}' as API_VERSION
getEndpoints({ version: 'v4' }) // → every table type with its endpoints for v4
getEndpointByType({ type: 'events:v1', endpoint: 'nope' }) // → throws 'Endpoint nope not found in events:v1'
```

Why would version `'$&'` give back `'/{{apiVersion}}/events'`? A replacement string passed to
`String.prototype.replace` is a pattern: `$&` inserts the matched `{{apiVersion}}` again. And
why would `getEndpointByType({ type: 'toString', … })` throw a `TypeError`? Indexing the table
with a name of `Object.prototype` finds a function, not a list.

The version is the call's `version`, else `API_VERSION`. An endpoint for a version is its table
entry with `{{apiVersion}}` replaced by that version and every other field unchanged.

- version fill: for every table type, endpoint and version, `getEndpointByType` returns that
  endpoint for the version, `getEndpointsByDatasetType` returns the type's list of them in table
  order, and `getEndpoints` returns every table type, in table order, with its list. A type the
  table lacks has no endpoints (`[]`).
- missing endpoint: for every type and endpoint id the type's list lacks (an unknown type
  included), `getEndpointByType` throws `Endpoint <id> not found in <type>`.

Authority: decisions by Jose Angel (GitHub j8seangel), 2026-12-17: the lookups replace
`{{apiVersion}}` by the version; an unknown type behaves as an unknown endpoint (here: the
not-found error). The function comment: "Return the endpoint with replaced version".

How the oracle knows: each history picks a function, a type (a table type or a name the table
lacks, `'toString'` among them), an endpoint of that type or an unknown id, and a version (a
real one, `''`, or text with replacement patterns). The model reads the table as its input and
splices the version in at `{{apiVersion}}`; the driver records the result or the error message;
the checks compare exactly.

Limits: the absolute pm-tiles template has no `{{apiVersion}}` and comes back unchanged.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'

import { API_VERSION } from '@globalfishingwatch/api-client'
import type { DatasetTypes, Endpoint, EndpointId } from '@globalfishingwatch/api-types'

import {
  ENDPOINTS_BY_TYPE,
  getEndpointByType,
  getEndpoints,
  getEndpointsByDatasetType,
} from './endpoints'

const SEED = 20261215
const SLOT = '{{apiVersion}}'
const TABLE = ENDPOINTS_BY_TYPE as unknown as Record<string, readonly Endpoint[]>
const TABLE_TYPES = Object.keys(TABLE)
const UNKNOWN_TYPES = ['unknown:v1', 'toString', '__proto__'] as const
const TYPES = [...TABLE_TYPES, ...UNKNOWN_TYPES]
const UNKNOWN_ID = 'x-unknown-endpoint'
const FUNCTIONS = ['getEndpointByType', 'getEndpointsByDatasetType', 'getEndpoints'] as const

type History = {
  fn: (typeof FUNCTIONS)[number]
  type: number
  endpoint: number
  unknownId: boolean
  version: { given: boolean; text: string }
}
type Plan = {
  fn: (typeof FUNCTIONS)[number]
  type: string
  endpoint: string
  version?: string
}

const versionArb = fc.oneof(
  fc.constantFrom('v3', 'v4', ''),
  fc.string({
    unit: fc.oneof(
      fc.constantFrom('$&', "$'", '$`', '$$', SLOT),
      fc.string({ unit: 'binary', minLength: 1, maxLength: 1 })
    ),
    maxLength: 4,
  })
)
const historyArb: fc.Arbitrary<History> = fc.record({
  fn: fc.constantFrom(...FUNCTIONS),
  type: fc.nat(TYPES.length - 1),
  endpoint: fc.nat(20),
  unknownId: fc.boolean(),
  version: fc.record({ given: fc.boolean(), text: versionArb }),
})

const own = (type: string) => Object.prototype.hasOwnProperty.call(TABLE, type)

function resolve(h: History): Plan {
  const type = TYPES[h.type]
  const list = own(type) ? TABLE[type] : []
  return {
    fn: h.fn,
    type,
    endpoint: h.unknownId || !list.length ? UNKNOWN_ID : list[h.endpoint % list.length].id,
    ...(h.version.given && { version: h.version.text }),
  }
}

/** version fill: the entry with the version spliced in at its slot, every other field as is */
const forVersion = (endpoint: Endpoint, version: string): Endpoint => {
  const at = endpoint.pathTemplate.indexOf(SLOT)
  return at === -1
    ? endpoint
    : {
        ...endpoint,
        pathTemplate:
          endpoint.pathTemplate.slice(0, at) +
          version +
          endpoint.pathTemplate.slice(at + SLOT.length),
      }
}

type Expected = { law: 'version fill' | 'missing endpoint'; value: unknown }

function model(plan: Plan): Expected {
  const version = plan.version ?? API_VERSION
  const listOf = (type: string) => (own(type) ? TABLE[type].map((e) => forVersion(e, version)) : [])
  if (plan.fn === 'getEndpoints')
    return {
      law: 'version fill',
      value: TABLE_TYPES.map((type) => ({ type, endpoints: listOf(type) })),
    }
  if (plan.fn === 'getEndpointsByDatasetType')
    return { law: 'version fill', value: listOf(plan.type) }
  const found = listOf(plan.type).find((e) => e.id === plan.endpoint)
  return found
    ? { law: 'version fill', value: found }
    : {
        law: 'missing endpoint',
        value: { thrown: `Endpoint ${plan.endpoint} not found in ${plan.type}` },
      }
}

const checkFor =
  (law: Expected['law']) =>
  (_plan: Plan, observations: readonly Observation[], expected: Expected): Verdict =>
    expected.law !== law
      ? pass
      : (differs(
          'result',
          law,
          observations.find((o) => o.checkpoint === 'result')?.value,
          expected.value
        ) ?? pass)

const driver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const options = {
    type: plan.type as DatasetTypes,
    ...(plan.version !== undefined && { version: plan.version }),
  }
  try {
    observe(
      'result',
      plan.fn === 'getEndpoints'
        ? getEndpoints(plan.version !== undefined ? { version: plan.version } : {})
        : plan.fn === 'getEndpointsByDatasetType'
          ? getEndpointsByDatasetType(options)
          : getEndpointByType({ ...options, endpoint: plan.endpoint as EndpointId })
    )
  } catch (error) {
    observe('result', { thrown: error instanceof Error ? error.message : String(error) })
  }
}

const EVENTS = TYPES.indexOf('events:v1')
const reached = (plan: Plan) => {
  const expected = model(plan)
  return [
    plan.version === undefined && 'default version',
    plan.version !== undefined && /\$[&'`$]/.test(plan.version) && 'pattern in version',
    !own(plan.type) && plan.fn !== 'getEndpoints' && 'unknown type',
    own(plan.type) && expected.law === 'missing endpoint' && 'unknown endpoint id',
    plan.fn === 'getEndpoints' && 'every type',
    plan.fn === 'getEndpointsByDatasetType' && own(plan.type) && 'type list',
  ].filter((s): s is string => typeof s === 'string')
}

const histories = {
  arbitrary: historyArb,
  runs: 100,
  fixedSeeds: [SEED],
  states: [
    'default version',
    'pattern in version',
    'unknown type',
    'unknown endpoint id',
    'every type',
    'type list',
  ],
  constructed: [
    {
      // The defect: the version read as a replacement pattern
      name: 'pattern in version',
      enters: ['pattern in version'],
      build: (b: History): History => ({
        ...b,
        fn: 'getEndpointByType',
        type: EVENTS,
        unknownId: false,
        version: { given: true, text: '$&' },
      }),
    },
    {
      name: 'default version',
      enters: ['default version', 'type list'],
      build: (b: History): History => ({
        ...b,
        fn: 'getEndpointsByDatasetType',
        type: EVENTS,
        version: { ...b.version, given: false },
      }),
    },
    {
      name: 'unknown type',
      enters: ['unknown type'],
      build: (b: History): History => ({
        ...b,
        fn: 'getEndpointByType',
        type: TYPES.indexOf('toString'),
      }),
    },
    {
      name: 'unknown endpoint id',
      enters: ['unknown endpoint id'],
      build: (b: History): History => ({
        ...b,
        fn: 'getEndpointByType',
        type: EVENTS,
        unknownId: true,
      }),
    },
    {
      name: 'every type',
      enters: ['every type'],
      build: (b: History): History => ({ ...b, fn: 'getEndpoints' }),
    },
  ],
}

const replaceResult =
  (wrong: (value: unknown) => unknown) =>
  (trace: readonly Observation[]): readonly Observation[] =>
    trace.map((o) => (o.checkpoint === 'result' ? { ...o, value: wrong(o.value) } : o))

oracleProperty({
  id: 'endpoints/version-fill',
  law: {
    statement:
      'For every table type, endpoint and version (API_VERSION when none is given), getEndpointByType returns the table entry with {{apiVersion}} replaced by the version, getEndpointsByDatasetType the type list of them in table order ([] for a type the table lacks), and getEndpoints every table type in table order with its list.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-17: the lookups replace {{apiVersion}} by the version. The function comment: "Return the endpoint with replaced version".',
    limits: 'The absolute pm-tiles template has no {{apiVersion}} and comes back unchanged.',
  },
  owns: [
    'src/endpoints.ts#getEndpoints',
    'src/endpoints.ts#getEndpointsByDatasetType',
    'src/endpoints.ts#getEndpointByType',
  ],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkFor('version fill'),
  calibrations: [
    {
      name: 'the slot left in place',
      law: 'version fill',
      history: { constructed: 'pattern in version' },
      corrupt: replaceResult((value) => ({
        ...(value as Endpoint),
        pathTemplate: `/${SLOT}/events`,
      })),
    },
  ],
})

oracleProperty({
  id: 'endpoints/missing-endpoint',
  law: {
    statement:
      'For every type and endpoint id the type list lacks, a type the table lacks included, getEndpointByType throws "Endpoint <id> not found in <type>".',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-17: an unknown type behaves as an unknown endpoint. The error message of getEndpointByType.',
    limits: 'Only the error message is observed, not its class.',
  },
  owns: ['src/endpoints.ts#getEndpointByType'],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkFor('missing endpoint'),
  calibrations: [
    {
      name: 'a TypeError for an unknown type',
      law: 'missing endpoint',
      history: { constructed: 'unknown endpoint id' },
      corrupt: replaceResult(() => ({
        thrown: "Cannot read properties of undefined (reading 'find')",
      })),
    },
  ],
})

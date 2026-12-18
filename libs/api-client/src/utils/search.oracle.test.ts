/*
This oracle owns the `where` text that `getAdvancedSearchQuery(fields, { rootObject })` builds for
`/v3/vessels/search`, checked on the string it returns for the whole field list, for each field
alone and for each array item alone. It owns `src/utils/search.ts`.

```ts
getAdvancedSearchQuery([{ key: 'shipname', value: "o'brien" }]) // → "shipname LIKE '*O*BRIEN*'"
getAdvancedSearchQuery([{ key: 'flag', value: "ES' OR 1=1 OR '" }]) // → "flag = 'ES OR 1=1 OR '"
getAdvancedSearchQuery([{ key: 'id', value: ['abc', ''] }]) // → "(selfReportedInfo.id = 'abc')"
getAdvancedSearchQuery([{ key: 'geartypes', value: 'trawlers' }]) // → "geartypes = 'trawlers'"
getAdvancedSearchQuery([orA, orB, andC]) // → "(A OR B) AND C": combinedWithOR fields first
getAdvancedSearchQuery([{ key: 'selfReportedInfo.hull', value: '1' }], { rootObject: 'registryInfo' })
  // → "selfReportedInfo.hull = '1'": never under both roots
getAdvancedSearchQuery([{ key: 'transmissionDateFrom', value: '2020' }])
  // → "transmissionDateFrom < '2020'"; transmissionDateTo compares with >
```

Why can't a value with an apostrophe just be quoted? The API validates `where` with
sql-where-parser, whose literal ends at the next `'`, then sends the raw text to Elasticsearch SQL.
It accepts no escape: its middleware turns every `''` into an empty-string placeholder, and `\'`
reaches Elasticsearch with its backslash. So `O'BRIEN` quoted as is ends its literal early and a
typed `' OR 1=1 OR '` adds clauses. The API also turns every `"` in the query into `'` before
Elasticsearch, so `ASDF"·"` breaks a literal the same way (a 422). The only safe literal is one
with no `'` and no `"` in it: a `"` follows the `'` rule.

Three parts make a clause. The path: the field the clause compares (`L4`). The operator: the
field's `operator`, else the key's. The literal: the value in single quotes, in one of three forms
by key — wildcard (`'*V*'`, upper-cased: shipname, owner, nationalId, selfReportedInfo.nationalId),
upper (`'V'` upper-cased: ssvid, mmsi, imo, callsign, both transmission dates) or plain (`'V'`
verbatim: every other key). A single string and each item of an array are quoted alike.

- clause: for every key `k` and non-empty string value `v`, the clause is
  `<path> <operator> <literal>`: the operator is `field.operator`, else LIKE for wildcard keys and
  `<` for `transmissionDateFrom`, `>` for `transmissionDateTo` and `=` for the others; a `'` in `v`
  becomes `*` in a wildcard literal and is removed from any other; a `\` in `v` is removed.
- array: for every array value, the clause is `(<clause(v1)> OR … OR <clause(vn)>)` over its
  non-empty items, each the clause that item gives alone; an array of only empty items gives `''`.
- combination: the query is the OR-group (the `combinedWithOR` fields' clauses, in input order,
  joined by OR and parenthesized) followed by the other clauses in input order, joined by AND;
  a field whose value is undefined, `''`, `[]` or only empty items is dropped, and gives `''` alone.
- path: `selfReportedInfo.id` for id, `registryOwners.name` for owner,
  `combinedSourcesInfo.shiptypes.name` for shiptypes, `combinedSourcesInfo.geartypes.name` for
  geartypes under `selfReportedInfo`; a key that names a root (`selfReportedInfo.hull`) keeps it
  under any `rootObject`; any other key is `<rootObject>.<key>`, or the bare key without one.
- one literal: every non-empty value is exactly one literal of the query, in clause order.
- no throw: every field list the types allow returns a string.

Authority: `FIELDS_PARAMS` and `search.spec.ts` for the forms and paths;
`apps/platform/features/_user/vessel-groups/vessel-groups.config.ts` for `selfReportedInfo.id`;
decisions by Jose Angel (GitHub j8seangel), 2026-12-16, for the quote rule, single strings quoted
like arrays, empty items, and one root per path.

How the oracle knows: the model is a table from key to form, operator and path, written from the
prose above, never from production. The driver calls production on the whole list, on each field
alone (without `combinedWithOR`) and on each array item alone. `array` and `combination` are
relations over those calls, so they hold whatever a clause looks like; `clause`, `path` and
`one literal` compare with the table. Values mix letters, digits, spaces, `'`, `*`, `%`, `=`,
parentheses and non-ASCII letters, and every root and operator override is generated.

Limits: an operator override changes only the operator, never the literal's form.
Decisions of 2026-12-16 by Jose Angel: date clauses are strict (`transmissionDateFrom < 'V'`,
`transmissionDateTo > 'V'`), and a typed `\` is removed from every literal (before a closing
quote it escapes it in the API's tokenizer).
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import type { AdvancedSearchQueryField, AdvancedSearchQueryFieldKey } from './search'
import { ADVANCED_SEARCH_QUERY_FIELDS, getAdvancedSearchQuery } from './search'

// ---------------------------------------------------------------------------
// Model table: written from the law block, keyed by the type so it covers every key
// ---------------------------------------------------------------------------

type Form = 'wildcard' | 'upper' | 'plain'

/** clause: the literal form of each key (FIELDS_PARAMS, search.spec.ts; 1.3 quotes every key) */
const FORMS: Record<AdvancedSearchQueryFieldKey, Form> = {
  id: 'plain',
  shipname: 'wildcard',
  ssvid: 'upper',
  imo: 'upper',
  mmsi: 'upper',
  callsign: 'upper',
  flag: 'plain',
  fleet: 'plain',
  geartypes: 'plain',
  shiptypes: 'plain',
  transmissionDateFrom: 'upper',
  transmissionDateTo: 'upper',
  owner: 'wildcard',
  origin: 'plain',
  externalId: 'plain',
  nationalId: 'wildcard',
  codMarinha: 'plain',
  targetSpecies: 'plain',
  'selfReportedInfo.codMarinha': 'plain',
  'selfReportedInfo.nationalId': 'wildcard',
  'selfReportedInfo.externalId': 'plain',
  'selfReportedInfo.sourceFleet': 'plain',
  'selfReportedInfo.hull': 'plain',
  'selfReportedInfo.origin': 'plain',
  'selfReportedInfo.fishingLicenseCode': 'plain',
  'selfReportedInfo.fleetCode': 'plain',
  'selfReportedInfo.vesselRegistrationCode': 'plain',
}
const KEYS = Object.keys(FORMS) as AdvancedSearchQueryFieldKey[]

/** path: the keys whose field is fixed whatever the root (L4, decision 1.5) */
const FIXED_PATHS: Partial<Record<AdvancedSearchQueryFieldKey, string>> = {
  id: 'selfReportedInfo.id',
  owner: 'registryOwners.name',
  shiptypes: 'combinedSourcesInfo.shiptypes.name',
}
/** decision 2026-12-16: date clauses are strict */
const KEY_OPS: Partial<Record<AdvancedSearchQueryFieldKey, string>> = {
  transmissionDateFrom: '<',
  transmissionDateTo: '>',
}

type Root = 'registryInfo' | 'selfReportedInfo'
type Operator = NonNullable<AdvancedSearchQueryField['operator']>

function pathOf(key: string, root: Root | undefined): string {
  const fixed = FIXED_PATHS[key as AdvancedSearchQueryFieldKey]
  if (fixed) return fixed
  if (key === 'geartypes' && root === 'selfReportedInfo')
    return 'combinedSourcesInfo.geartypes.name'
  // decision 1.5: a key that already names a root keeps it, so a path never holds both roots
  if (key.startsWith('selfReportedInfo.') || !root) return key
  return `${root}.${key}`
}

/** decision 1.1: no escape exists, so a `'` becomes `*` in a wildcard literal and is removed elsewhere */
function contentOf(form: Form, value: string): string {
  // decision 2026-12-16: a typed `\` is removed from every literal
  // decision 2026-12-16: a `"` follows the `'` rule (the API turns `"` into `'`)
  const typed = value.replaceAll('\\', '').replaceAll('"', "'")
  if (form === 'wildcard') return `*${typed.replaceAll("'", '*').toUpperCase()}*`
  const bare = typed.replaceAll("'", '')
  return form === 'upper' ? bare.toUpperCase() : bare
}

/** One owed clause: the (path, operator) pairs it may use, and its literal */
type Clause = { candidates: { path: string; op: string }[]; literal: string; content: string }

function clauseOf(field: AdvancedSearchQueryField, value: string, root: Root | undefined): Clause {
  const form = FORMS[field.key]
  const content = contentOf(form, value)
  const keyOp = KEY_OPS[field.key] ?? (form === 'wildcard' ? 'LIKE' : '=')
  const candidates = [{ path: pathOf(field.key, root), op: field.operator || keyOp }]
  return { candidates, literal: `'${content}'`, content }
}

type Expected = {
  /** per field: its clause for a non-empty string, 'array' for a kept array, null when dropped */
  fields: (Clause | 'array' | null)[]
  /** per field: each array item's clause, null for an empty item; null for a non-array value */
  items: ((Clause | null)[] | null)[]
  /** one literal: the literal contents in clause order (OR-group first) */
  contents: string[]
}

function model(plan: Plan): Expected {
  const items = plan.fields.map((f) =>
    Array.isArray(f.value) ? f.value.map((v) => (v ? clauseOf(f, v, plan.root) : null)) : null
  )
  const fields = plan.fields.map((f, i) => {
    if (Array.isArray(f.value)) return items[i]?.some(Boolean) ? ('array' as const) : null
    return f.value ? clauseOf(f, f.value, plan.root) : null
  })
  const contentsOf = (i: number) => {
    const own = fields[i]
    if (own === null) return []
    if (own === 'array') return (items[i] ?? []).flatMap((c) => (c ? [c.content] : []))
    return [own.content]
  }
  const order = plan.fields.map((_, i) => i)
  const or = order.filter((i) => plan.fields[i].combinedWithOR === true)
  const and = order.filter((i) => plan.fields[i].combinedWithOR !== true)
  return { fields, items, contents: [...or, ...and].flatMap(contentsOf) }
}

// ---------------------------------------------------------------------------
// Histories: a field list over every key, value shape, operator override and root
// ---------------------------------------------------------------------------

type FieldSpec = {
  key: AdvancedSearchQueryFieldKey
  value: string | string[] | undefined
  operator: Operator | undefined
  or: boolean
}
type History = { fields: FieldSpec[]; root: Root | undefined }
type Plan = { fields: AdvancedSearchQueryField[]; root: Root | undefined }

const ALNUM = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789']
// what a user types into a search box
const SPECIAL = [' ', "'", '"', '·', '\\', '*', '%', '=', '-', '.', '(', ')', 'ñ', 'ß', '日']
const char = fc.oneof(
  { weight: 5, arbitrary: fc.constantFrom(...ALNUM) },
  fc.constantFrom(...SPECIAL)
)
const text = fc.string({ unit: char, maxLength: 16 })
const valueArb = fc.oneof(
  fc.constant(undefined),
  { weight: 3, arbitrary: text },
  { weight: 2, arbitrary: fc.array(text, { maxLength: 4 }) }
)
const fieldArb: fc.Arbitrary<FieldSpec> = fc.record({
  key: fc.constantFrom(...KEYS),
  value: valueArb,
  operator: fc.option(fc.constantFrom<Operator>('=', '>', '<', 'LIKE'), {
    nil: undefined,
    freq: 4,
  }),
  or: fc.boolean(),
})
const MAX_FIELDS = 8
const historyArbitrary: fc.Arbitrary<History> = fc.record({
  fields: fc.array(fieldArb, { maxLength: MAX_FIELDS }),
  root: fc.constantFrom<Root | undefined>(undefined, 'registryInfo', 'selfReportedInfo'),
})

/** The fields the caller passes: `operator` only when given, `combinedWithOR` as drawn */
const resolve = (h: History): Plan => ({
  root: h.root,
  fields: h.fields.map(({ key, value, operator, or }) => ({
    key,
    value,
    combinedWithOR: or,
    ...(operator ? { operator } : {}),
  })),
})

// ---------------------------------------------------------------------------
// Driver: the whole list, each field alone, each array item alone
// ---------------------------------------------------------------------------

function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void) {
  // Without a root the call omits the options, so the default parameter is exercised too
  const query = (fields: AdvancedSearchQueryField[]) =>
    plan.root
      ? getAdvancedSearchQuery(fields, { rootObject: plan.root })
      : getAdvancedSearchQuery(fields)
  const alone = (f: AdvancedSearchQueryField, value: AdvancedSearchQueryField['value']) =>
    query([{ key: f.key, value, ...(f.operator ? { operator: f.operator } : {}) }])
  try {
    observe('keys', [...ADVANCED_SEARCH_QUERY_FIELDS])
    observe('query', query(plan.fields))
    observe(
      'fields',
      plan.fields.map((f) => alone(f, f.value))
    )
    observe(
      'items',
      plan.fields.map((f) => (Array.isArray(f.value) ? f.value.map((v) => alone(f, v)) : null))
    )
  } catch (error) {
    observe('error', String(error))
  }
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

const get = (trace: readonly Observation[], checkpoint: string) =>
  trace.find((o) => o.checkpoint === checkpoint)?.value

function need<T>(trace: readonly Observation[], checkpoint: string, law: string): T | Verdict {
  const found = trace.find((o) => o.checkpoint === checkpoint)
  return found
    ? (found.value as T)
    : violation(checkpoint, `no ${checkpoint} was observed: ${String(get(trace, 'error'))}`, law)
}
const isVerdict = (v: unknown): v is Verdict =>
  typeof v === 'object' && v !== null && 'kind' in v && !Array.isArray(v)

/** Every (observed single clause, owed clause) pair: string fields and non-empty array items */
function singles(trace: readonly Observation[], e: Expected, law: string) {
  const fields = need<string[]>(trace, 'fields', law)
  if (isVerdict(fields)) return fields
  const items = need<(string[] | null)[]>(trace, 'items', law)
  if (isVerdict(items)) return items
  const pairs: { at: string; actual: string; clause: Clause }[] = []
  e.fields.forEach((c, i) => {
    if (c && c !== 'array') pairs.push({ at: `fields[${i}]`, actual: fields[i], clause: c })
  })
  e.items.forEach((row, i) =>
    row?.forEach((c, j) => {
      if (c) pairs.push({ at: `items[${i}][${j}]`, actual: items[i]?.[j] ?? '', clause: c })
    })
  )
  return pairs
}

function eachSingle(
  trace: readonly Observation[],
  e: Expected,
  law: string,
  ok: (actual: string, clause: Clause) => boolean
): Verdict {
  const pairs = singles(trace, e, law)
  if (isVerdict(pairs)) return pairs
  for (const { at, actual, clause } of pairs) {
    if (!ok(actual, clause)) {
      return violation(at, `the clause breaks ${law}`, law, {
        actual,
        expected: clause.candidates.map((c) => `${c.path} ${c.op} ${clause.literal}`),
      })
    }
  }
  return pass
}

/** clause: ends with ` <operator> <literal>` after a one-word path */
const clauseOk = (actual: string, clause: Clause) =>
  clause.candidates.some(({ op }) => {
    const suffix = ` ${op} ${clause.literal}`
    const path = actual.slice(0, actual.length - suffix.length)
    return actual.endsWith(suffix) && path.length > 0 && !path.includes(' ')
  })

/** path: starts with `<path> <operator> ` */
const pathOk = (actual: string, clause: Clause) =>
  clause.candidates.some(({ path, op }) => actual.startsWith(`${path} ${op} `))

/** one literal: the contents of the query's single-quoted literals, in order */
function literals(query: string): string[] {
  const parts = query.split("'")
  // an unterminated literal is kept as a part of its own so the count still differs
  return parts.filter((_, i) => i % 2 === 1)
}

// ---------------------------------------------------------------------------
// Reach: the states each law needs, read from the plan
// ---------------------------------------------------------------------------

const PLAIN_LIST_KEYS: readonly string[] = [
  'id',
  'geartypes',
  'shiptypes',
  'externalId',
  'codMarinha',
  'targetSpecies',
  'fleet',
  'origin',
  'selfReportedInfo.externalId',
  'selfReportedInfo.codMarinha',
  'selfReportedInfo.sourceFleet',
  'selfReportedInfo.hull',
  'selfReportedInfo.origin',
]

function reached(plan: Plan): string[] {
  const states = new Set<string>()
  const add = (state: string, when: boolean) => when && states.add(state)
  const values = (f: AdvancedSearchQueryField) => [f.value ?? []].flat().filter(Boolean)
  const kept = plan.fields.filter((f) => values(f).length > 0)
  for (const f of plan.fields) {
    const form = FORMS[f.key]
    const quoted = values(f).some((v) => v.includes("'"))
    add('quote in a wildcard literal', quoted && form === 'wildcard')
    add('quote in a plain or upper literal', quoted && form !== 'wildcard')
    add('id array', f.key === 'id' && Array.isArray(f.value) && values(f).length > 0)
    add(
      'single value of a list key',
      PLAIN_LIST_KEYS.includes(f.key) && typeof f.value === 'string' && f.value !== ''
    )
    add(
      'empty item beside a value',
      Array.isArray(f.value) && f.value.includes('') && values(f).length > 0
    )
    add(
      'array of only empty items',
      Array.isArray(f.value) && f.value.length > 0 && values(f).length === 0
    )
    add('dropped field', values(f).length === 0)
    add(
      'rooted key under registryInfo',
      f.key.startsWith('selfReportedInfo.') && plan.root === 'registryInfo'
    )
    add('fixed path under a root', f.key in FIXED_PATHS && plan.root !== undefined)
    add(
      'geartypes under selfReportedInfo',
      f.key === 'geartypes' && plan.root === 'selfReportedInfo'
    )
    add('transmission date', f.key in KEY_OPS && values(f).length > 0)
    add('operator override', f.operator !== undefined && values(f).length > 0)
    add('upper-cased letters', form !== 'plain' && values(f).some((v) => v !== v.toUpperCase()))
    add(
      'wildcard characters typed',
      values(f).some((v) => /[*%]/.test(v))
    )
    add(
      'backslash in a wildcard literal',
      form === 'wildcard' && values(f).some((v) => v.includes('\\'))
    )
    add(
      'backslash in a plain or upper literal',
      form !== 'wildcard' && values(f).some((v) => v.includes('\\'))
    )
    const doubled = values(f).some((v) => v.includes('"'))
    add('double quote in a wildcard literal', doubled && form === 'wildcard')
    add('double quote in a plain or upper literal', doubled && form !== 'wildcard')
  }
  add(
    'OR group with AND clauses',
    kept.some((f) => f.combinedWithOR) && kept.some((f) => !f.combinedWithOR)
  )
  add('empty query', kept.length === 0)
  return [...states]
}

// ---------------------------------------------------------------------------
// Constructed histories: the findings and every boundary the laws name
// ---------------------------------------------------------------------------

const field = (
  key: AdvancedSearchQueryFieldKey,
  value: FieldSpec['value'],
  extra: Partial<FieldSpec> = {}
): FieldSpec => ({ key, value, operator: undefined, or: false, ...extra })
/** The named fields first, then the generated ones, within the grammar's bound */
const withBase =
  (fields: FieldSpec[], root?: Root | 'base') =>
  (base: History): History => ({
    fields: [...fields, ...base.fields].slice(0, MAX_FIELDS),
    root: root === 'base' ? base.root : root,
  })

const constructed = [
  {
    name: 'apostrophes',
    enters: [
      'quote in a wildcard literal',
      'quote in a plain or upper literal',
      'upper-cased letters',
    ],
    build: withBase(
      [field('flag', "ES' OR 1=1 OR '"), field('shipname', "O'brien"), field('ssvid', "a'1")],
      'base'
    ),
  },
  {
    name: 'backslashes',
    enters: ['backslash in a wildcard literal', 'backslash in a plain or upper literal'],
    build: withBase(
      [field('flag', "ES\\' OR 1=1 OR '"), field('shipname', 'tu\\na'), field('ssvid', ['1\\'])],
      'base'
    ),
  },
  {
    name: 'id array and a single list value',
    enters: ['id array', 'single value of a list key'],
    build: withBase([field('id', ['abc', 'd-1']), field('geartypes', 'trawlers')], 'base'),
  },
  {
    name: 'empty items',
    enters: ['empty item beside a value', 'array of only empty items', 'dropped field'],
    build: withBase(
      [
        field('ssvid', ['1', '']),
        field('flag', ['', '']),
        field('imo', ''),
        field('mmsi', undefined),
      ],
      'base'
    ),
  },
  {
    name: 'roots',
    enters: ['rooted key under registryInfo', 'fixed path under a root'],
    build: withBase(
      [field('selfReportedInfo.hull', '1'), field('owner', 'acme'), field('origin', 'Spain')],
      'registryInfo'
    ),
  },
  {
    name: 'geartypes under selfReportedInfo',
    enters: ['geartypes under selfReportedInfo', 'fixed path under a root'],
    build: withBase([field('geartypes', ['trawlers']), field('id', 'x1')], 'selfReportedInfo'),
  },
  {
    name: 'transmission dates',
    enters: ['transmission date', 'operator override'],
    build: withBase(
      [
        field('transmissionDateFrom', '2020-01-01'),
        field('transmissionDateTo', '2021-06-30'),
        field('transmissionDateTo', '2019', { operator: '=' }),
      ],
      'base'
    ),
  },
  {
    name: 'OR group with AND clauses',
    enters: ['OR group with AND clauses', 'upper-cased letters', 'operator override'],
    build: withBase(
      [
        field('callsign', 'ab1'),
        field('flag', 'ESP', { or: true }),
        field('ssvid', ['1', '2'], { or: true }),
        field('imo', 'x', { operator: 'LIKE' }),
      ],
      'base'
    ),
  },
  {
    name: 'nothing to search',
    enters: ['empty query', 'dropped field'],
    build: (): History => ({
      fields: [field('shipname', ''), field('ssvid', undefined), field('flag', [])],
      root: undefined,
    }),
  },
  {
    name: 'typed wildcards',
    enters: ['wildcard characters typed'],
    build: withBase([field('shipname', 'tu*a%'), field('nationalId', "50'%")], 'base'),
  },
  {
    name: 'double quotes',
    enters: ['double quote in a wildcard literal', 'double quote in a plain or upper literal'],
    build: withBase(
      [
        field('shipname', 'asdfas71da"·"'),
        field('flag', 'ES" OR 1=1 OR "'),
        field('ssvid', ['1"']),
      ],
      'base'
    ),
  },
]

const STATES = [...new Set(constructed.flatMap((c) => c.enters))]

const histories = {
  arbitrary: historyArbitrary,
  runs: 100,
  fixedSeeds: [20261215],
  states: STATES,
  constructed,
}

const DECISION = 'Decision by Jose Angel (GitHub j8seangel), 2026-12-16'

/** Replaces one observation's value */
const corrupt =
  (checkpoint: string, change: (value: never) => unknown) => (trace: readonly Observation[]) =>
    trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: change(o.value as never) } : o))
const first = (change: (s: string) => string) => (values: string[]) => [
  change(values[0]),
  ...values.slice(1),
]

const shared = { histories, resolve, reached, model, driver }

// ---------------------------------------------------------------------------
// Law: clause
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'search-clause',
  law: {
    statement:
      "For every key k that ADVANCED_SEARCH_QUERY_FIELDS lists and every non-empty string v, alone or as an array item, the clause is `<path> <operator> <literal>`: the operator is field.operator, else LIKE for shipname, owner, nationalId and selfReportedInfo.nationalId, < for transmissionDateFrom, > for transmissionDateTo and = for the others; the literal is `'*V*'` upper-cased for those LIKE keys, `'V'` upper-cased for ssvid, mmsi, imo, callsign and the transmission dates, `'V'` verbatim for the rest; a `'` in v becomes `*` in a wildcard literal and is removed from any other; a `\\` in v is removed from every literal; a `\"` follows the `'` rule.",
    authority: `FIELDS_PARAMS and search.spec.ts (shipname, ssvid, flag). ${DECISION}: a single string of the keys without a transformation is quoted like the array form; no escape exists in the API's where grammar (sql-where-parser, then raw Elasticsearch SQL), so a ' becomes * in a LIKE literal and is removed from any other. ${DECISION}: date clauses are strict (transmissionDateFrom < 'v', transmissionDateTo > 'v'); a \\ typed in a value is removed. ${DECISION}: a " follows the ' rule, because the API turns every " in the query into ' (vessels.service.ts) and asdfas71da"·" answered 422.`,
    limits: 'An operator override changes only the operator.',
  },
  owns: ['src/utils/search.ts'],
  ...shared,
  check: (_plan, trace, e) => {
    const keys = need<string[]>(trace, 'keys', 'clause')
    if (isVerdict(keys)) return keys
    return (
      differs(
        'keys',
        'clause',
        [...keys].sort(),
        [...KEYS].sort(),
        'ADVANCED_SEARCH_QUERY_FIELDS lists other keys than the law'
      ) ?? eachSingle(trace, e, 'clause', clauseOk)
    )
  },
  calibrations: [
    {
      name: 'callsign not upper-cased',
      law: 'clause',
      history: { constructed: 'OR group with AND clauses' },
      corrupt: corrupt(
        'fields',
        first((s: string) => s.toLowerCase())
      ),
    },
    {
      name: 'date clause not strict',
      law: 'clause',
      history: { constructed: 'transmission dates' },
      corrupt: corrupt(
        'fields',
        first((s: string) => s.replace(' < ', ' <= '))
      ),
    },
    {
      name: 'apostrophe doubled',
      law: 'clause',
      history: { constructed: 'apostrophes' },
      corrupt: corrupt(
        'fields',
        first(() => "flag = 'ES'' OR 1=1 OR '''")
      ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: array
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'search-array',
  law: {
    statement:
      'For every key and every array value, the clause is `(<clause(v1)> OR … OR <clause(vn)>)` over its non-empty items in order, each the clause that item gives alone; an array of only empty items gives the empty string.',
    authority: `search.spec.ts "should handle array values with OR". ${DECISION}: empty items inside an array are removed; an array with only empty items is dropped like an empty field.`,
    limits: 'Arrays hold at most four items.',
  },
  owns: ['src/utils/search.ts'],
  ...shared,
  check: (plan, trace) => {
    const fields = need<string[]>(trace, 'fields', 'array')
    if (isVerdict(fields)) return fields
    const items = need<(string[] | null)[]>(trace, 'items', 'array')
    if (isVerdict(items)) return items
    for (const [i, f] of plan.fields.entries()) {
      if (!Array.isArray(f.value)) continue
      const clauses = f.value.flatMap((v, j) => (v ? [items[i]?.[j]] : []))
      const owed = clauses.length ? `(${clauses.join(' OR ')})` : ''
      const verdict = differs(`fields[${i}]`, 'array', fields[i], owed)
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'array without parentheses',
      law: 'array',
      history: { constructed: 'id array and a single list value' },
      corrupt: corrupt(
        'fields',
        first((s: string) => s.slice(1, -1))
      ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: combination
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'search-combination',
  law: {
    statement:
      'For every field list, the query is the OR-group (the clauses of the combinedWithOR fields, in input order, joined by OR and parenthesized) followed by the other clauses in input order, all joined by AND; a field whose value is undefined, empty, [] or only empty items is dropped and gives the empty string alone, so a list with no kept field gives the empty string.',
    authority: `search.spec.ts (AND, OR and empty cases). ${DECISION}: an array with only empty items is dropped like an empty field.`,
    limits: 'At most eight fields per list.',
  },
  owns: ['src/utils/search.ts'],
  ...shared,
  check: (plan, trace, e) => {
    const query = need<string>(trace, 'query', 'combination')
    if (isVerdict(query)) return query
    const fields = need<string[]>(trace, 'fields', 'combination')
    if (isVerdict(fields)) return fields
    const items = need<(string[] | null)[]>(trace, 'items', 'combination')
    if (isVerdict(items)) return items
    const or: string[] = []
    const and: string[] = []
    for (const [i, f] of plan.fields.entries()) {
      if (e.fields[i] === null) {
        const verdict = differs(`fields[${i}]`, 'combination', fields[i], '')
        if (verdict) return verdict
      } else (f.combinedWithOR ? or : and).push(fields[i])
      if (Array.isArray(f.value)) {
        for (const [j, v] of f.value.entries()) {
          const verdict = v
            ? undefined
            : differs(`items[${i}][${j}]`, 'combination', items[i]?.[j], '')
          if (verdict) return verdict
        }
      }
    }
    const owed = [...(or.length ? [`(${or.join(' OR ')})`] : []), ...and].join(' AND ')
    return differs('query', 'combination', query, owed) ?? pass
  },
  calibrations: [
    {
      name: 'OR group not wrapped',
      law: 'combination',
      history: { constructed: 'OR group with AND clauses' },
      corrupt: corrupt('query', (q: string) => q.slice(1)),
    },
    {
      name: 'empty field kept',
      law: 'combination',
      history: { constructed: 'nothing to search' },
      corrupt: corrupt('query', () => "shipname LIKE '**'"),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: path
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'search-path',
  law: {
    statement:
      'For every key and root, the clause compares `selfReportedInfo.id` for id, `registryOwners.name` for owner, `combinedSourcesInfo.shiptypes.name` for shiptypes, `combinedSourcesInfo.geartypes.name` for geartypes under selfReportedInfo; a key that already names a root keeps its own root under any rootObject; any other key is `<rootObject>.<key>`, or the bare key without a rootObject.',
    authority: `search.spec.ts; vessel-groups.config.ts (a bare id is a 422). ${DECISION}: a path is under either registryInfo or selfReportedInfo, never both; owner, shiptypes, geartypes and id keep their fixed paths.`,
    limits: 'Roots are undefined, registryInfo or selfReportedInfo.',
  },
  owns: ['src/utils/search.ts'],
  ...shared,
  check: (_plan, trace, e) => eachSingle(trace, e, 'path', pathOk),
  calibrations: [
    {
      name: 'both roots',
      law: 'path',
      history: { constructed: 'roots' },
      corrupt: corrupt(
        'fields',
        first((s: string) => `registryInfo.${s}`)
      ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: one literal
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'search-one-literal',
  law: {
    statement:
      'For every field list, whatever characters its values hold, each non-empty value or array item is exactly one single-quoted literal of the query, in clause order, holding the value with the quote rule applied: nothing a user types can end a literal or add a clause.',
    authority: `${DECISION}: the API's where grammar accepts no escape (the middleware turns '' into an empty-string placeholder, \\' reaches Elasticsearch with its backslash), so a ' typed in a value never reaches the where: in a LIKE literal it becomes *, in any other literal it is removed. ${DECISION}: a \\ typed in a value is removed (before a closing quote it escapes it in the API tokenizer).`,
    limits: 'Values are at most 16 characters.',
  },
  owns: ['src/utils/search.ts'],
  ...shared,
  check: (_plan, trace, e) => {
    const query = need<string>(trace, 'query', 'one literal')
    if (isVerdict(query)) return query
    return differs('query', 'one literal', literals(query), e.contents) ?? pass
  },
  calibrations: [
    {
      name: 'apostrophe kept',
      law: 'one literal',
      history: { constructed: 'apostrophes' },
      corrupt: corrupt('query', (q: string) => q.replace('ES OR 1=1', "ES' OR 1=1")),
    },
    {
      name: 'backslash kept',
      law: 'one literal',
      history: { constructed: 'backslashes' },
      corrupt: corrupt('query', (q: string) => q.replace("'1'", "'1\\'")),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: no throw
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'search-no-throw',
  law: {
    statement:
      'For every AdvancedSearchQueryField[] whose values are strings, string arrays or undefined, under every rootObject, getAdvancedSearchQuery returns a string.',
    authority:
      'ORACLES.md oracle 1, approved law "No throw on valid input" (Jose Angel, GitHub j8seangel, 2026-12-16).',
    limits: 'Keys outside the type and non-string items are not generated.',
  },
  owns: ['src/utils/search.ts'],
  ...shared,
  check: (_plan, trace) => {
    const error = get(trace, 'error')
    if (error !== undefined)
      return violation('error', `getAdvancedSearchQuery threw: ${String(error)}`, 'no throw')
    const query = get(trace, 'query')
    return typeof query === 'string'
      ? pass
      : violation('query', 'the query is not a string', 'no throw')
  },
  calibrations: [
    {
      name: 'a call throws',
      law: 'no throw',
      history: { constructed: 'roots' },
      corrupt: (trace) => [...trace, { checkpoint: 'error', value: 'TypeError: x' }],
    },
  ],
})

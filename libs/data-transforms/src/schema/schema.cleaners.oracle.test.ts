/*
This oracle owns the ids an upload gives its property names, checked on what
`getFilterIdClean`, `normalizePropertiesKeys`, `getDatasetFiltersClean`,
`getDatasetConfigurationClean` and `dedupeFeaturesPropertiesKeys` return. It owns those five
functions in `src/schema/schema.ts`.

```ts
getFilterIdClean('Vessel Name')                     // → 'vessel_name'
getFilterIdClean('CO₂')                             // → 'co_₂': numbers and symbols are words
getFilterIdClean('%')                               // → '%': a name of punctuation keeps it
getDatasetConfigurationClean({ frontend: { latitude: 'Lat Deg' } }) // → latitude 'lat_deg'
dedupeFeaturesPropertiesKeys(fc({ 'Vessel Name': 1, vesselName: 2 }))
  // → keys clean to 'vessel_name' and 'vessel_name_1': both values kept
```

Why do `'Vessel Name'` and `vesselName` lose data? Each cleaner sees one name at a time, so two
names with one id overwrite each other in `normalizePropertiesKeys`, and the filter list and the
configuration then name a single column. CSV uploads never hit this, because papaparse renames a
duplicate header after `transformHeader`; GeoJSON, KML and shapefile uploads did.

Three parts decide an id. The words: runs of letters split at case changes (`fooBar`, `HTTPRequest`),
runs of digits, each emoji, and runs of other numbers and symbols (`₂`, `$`, `°`); whitespace and
punctuation separate words and are dropped. The fallback: a name with no word keeps its
characters, whitespace removed. The suffix: within one upload, a later name whose id is taken
gets `_1`, `_2`… , the smallest one no other name's id uses, which is the rule papaparse applies
to CSV headers.

- id rule: for every name, its id is its words lowercased and joined by `_`; a name with no word
  keeps its characters without whitespace, so a non-blank name never gets `''`.
- same name: for every name, the key `normalizePropertiesKeys` gives it, the id
  `getDatasetFiltersClean` gives its filter, and every configuration reference to it
  (`startTime`, `endTime`, `timestamp`, `pointName`, `pointSize`, `polygonColor`, `lineId`,
  `segmentId`, `latitude`, `longitude`, `valueProperties`, a string or each element of an array)
  are its id.
- clean twice: cleaning an id again gives the same id, so an id from any cleaner, the suffixed
  ones included, passes through every cleaner unchanged.
- coordinateProperties: `coordinateProperties` comes out unchanged from every cleaner.
- everything else kept: filter fields other than `id` are kept and `label` becomes
  `label || id before cleaning`; configuration keys and values the cleaners do not reference are
  kept, numbers and `null` included; property values are kept; `undefined` and `[]` give `[]`
  (filters) or `{}` (configuration), `null` properties give `{}`; no input is mutated.
- distinct ids: for every FeatureCollection, after `dedupeFeaturesPropertiesKeys` and then
  `normalizePropertiesKeys` on each feature, distinct names have distinct keys and every value is
  kept; in first-seen order the first name keeps its id and each later one gets the suffix.
- no throw: every call returns.

Authority: decisions by José Ángel (GitHub j8seangel), 2026-12-15: names colliding on one id are
a bug, fixed by renaming at parse with a `_n` suffix; a name of symbols must not become `''`, and
symbols are kept; `latitude`, `longitude` and `valueProperties` are cleaned like the other
references. The upload flow (`datasets-upload.utils.ts`, `datasets-parse.utils.ts`) joins
properties, filters and configuration by these ids.

How the oracle knows: a history describes each name by its words and the separators between
them, and `resolve` renders the raw name, so the model never splits a string. Separators that
would merge two words (two lowercase words with nothing between) are rendered as a space. The
driver calls every cleaner on the same names, feeds the ids back in, and records each result.

Limits: combining marks and caseless letters glued to cased ones are not generated. Two names
whose fallback ids are equal (`'%'` and `' %'`, or two blank names) are not generated: a suffix
there would add a digit, which makes the name a word and changes its id on a second cleaning.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import {
  dedupeFeaturesPropertiesKeys,
  getDatasetConfigurationClean,
  getDatasetFiltersClean,
  getFilterIdClean,
  normalizePropertiesKeys,
} from './schema'

// ---------------------------------------------------------------------------
// Histories: a name is its words and the separators between them
// ---------------------------------------------------------------------------

const POOLS = {
  lower: ['vessel', 'name', 'speed', 'año', 'größe', 'α'],
  cap: ['Vessel', 'Name', 'Depth', 'Año', 'Ñandú'],
  upper: ['ID', 'MMSI', 'CO', 'ÑU'],
  digits: ['1', '07', '2024'],
  symbol: ['$', '°', '+', '€', '±'],
  othernum: ['₂', '²', '½'],
  caseless: ['日本', '漁船'],
  emoji: ['🐟', '🚢'],
} as const
type TokenKind = keyof typeof POOLS
const TOKEN_KINDS = Object.keys(POOLS) as TokenKind[]
const SEPS = [' ', '_', '-', '.', ' (', ') ', '/', ', ', '?', ''] as const
const EDGES = ['', ' ', '_', '(', ')', '?', '.'] as const
const PUNCT = ['%', '#', '?!', '*', '@', '&', '% #', '_'] as const
const BLANKS = ['', ' '] as const
const COORDINATES = 'coordinateProperties'
const CLEANED_KEYS = [
  'startTime',
  'endTime',
  'timestamp',
  'pointName',
  'pointSize',
  'polygonColor',
  'lineId',
  'segmentId',
  'latitude',
  'longitude',
  'valueProperties',
] as const

type Token = { kind: TokenKind; i: number }
type NameSpec =
  | { k: 'words'; head: Token; rest: { sep: number; token: Token }[]; lead: number; trail: number }
  | { k: 'punct'; i: number }
  | { k: 'blank'; i: number }
  | { k: 'coord' }
type Ref =
  | { k: 'name'; i: number }
  | { k: 'names'; i: number; j: number }
  | { k: 'num'; v: number }
  | { k: 'null' }
type History = {
  names: NameSpec[]
  features: boolean[][]
  nullFeature: boolean
  labels: number[]
  config: { key: number; ref: Ref }[]
}

const token = fc.record({
  kind: fc.constantFrom(...TOKEN_KINDS),
  i: fc.nat(5),
})
const nameSpec: fc.Arbitrary<NameSpec> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      k: fc.constant('words' as const),
      head: token,
      rest: fc.array(fc.record({ sep: fc.nat(SEPS.length - 1), token }), { maxLength: 3 }),
      lead: fc.nat(EDGES.length - 1),
      trail: fc.nat(EDGES.length - 1),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ k: fc.constant('punct' as const), i: fc.nat(PUNCT.length - 1) }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ k: fc.constant('blank' as const), i: fc.nat(BLANKS.length - 1) }),
  },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('coord' as const) }) }
)
const ref: fc.Arbitrary<Ref> = fc.oneof(
  fc.record({ k: fc.constant('name' as const), i: fc.nat(5) }),
  fc.record({ k: fc.constant('names' as const), i: fc.nat(5), j: fc.nat(5) }),
  fc.record({ k: fc.constant('num' as const), v: fc.integer({ min: -5, max: 5 }) }),
  fc.record({ k: fc.constant('null' as const) })
)
const historyArbitrary: fc.Arbitrary<History> = fc.record({
  names: fc.array(nameSpec, { minLength: 1, maxLength: 6 }),
  features: fc.array(fc.array(fc.boolean(), { maxLength: 6 }), { minLength: 1, maxLength: 4 }),
  nullFeature: fc.boolean(),
  labels: fc.array(fc.nat(2), { maxLength: 6 }),
  config: fc.array(fc.record({ key: fc.nat(CLEANED_KEYS.length - 1), ref }), { maxLength: 6 }),
})

// ---------------------------------------------------------------------------
// Resolve: render each name and the inputs every cleaner gets
// ---------------------------------------------------------------------------

const LETTERS: ReadonlySet<TokenKind> = new Set(['lower', 'cap', 'upper', 'caseless'])

/** Whether two words written with nothing between them still read as two words */
function glues(prev: TokenKind, next: TokenKind): boolean {
  const letters = [prev, next].filter((k) => LETTERS.has(k)).length
  if (letters === 0) return false // `$1`, `₂€`: one run of numbers and symbols
  if (letters === 1) return true // `CO₂`, `1st`, `x🐟`
  if (prev === 'caseless' || next === 'caseless') return false
  return next === 'cap' || (next === 'upper' && prev !== 'upper') // `fooBar`, `IDDepth`, `fooID`
}

type PlanName =
  | { raw: string; k: 'words'; words: string[]; glued: [TokenKind, TokenKind][]; edged: boolean }
  | { raw: string; k: 'fallback' }
  | { raw: string; k: 'coord' }
type Filter = { id: string; label?: string; type: string; enabled: boolean; enum: string[] }
type Plan = {
  names: PlanName[]
  features: (Record<string, number> | null)[]
  filters: Filter[]
  labels: number[]
  refs: { key: (typeof CLEANED_KEYS)[number]; ref: Ref }[]
  config: Record<string, unknown>
}

const text = (t: Token) => {
  const pool = POOLS[t.kind]
  return pool[t.i % pool.length]
}

function renderName(spec: NameSpec): PlanName {
  switch (spec.k) {
    case 'coord':
      return { raw: COORDINATES, k: 'coord' }
    case 'punct':
      return { raw: PUNCT[spec.i], k: 'fallback' }
    case 'blank':
      return { raw: BLANKS[spec.i], k: 'fallback' }
    case 'words': {
      const words = [text(spec.head)]
      const glued: [TokenKind, TokenKind][] = []
      let raw = EDGES[spec.lead] + words[0]
      let prev = spec.head.kind
      for (const { sep, token: t } of spec.rest) {
        let s: string = SEPS[sep]
        if (s === '') {
          if (glues(prev, t.kind)) glued.push([prev, t.kind])
          else s = ' '
        }
        raw += s + text(t)
        words.push(text(t))
        prev = t.kind
      }
      raw += EDGES[spec.trail]
      return { raw, k: 'words', words, glued, edged: spec.lead + spec.trail > 0 }
    }
  }
}

const fallbackId = (raw: string) => raw.replace(/\s/g, '')

function resolve(h: History): Plan {
  const names: PlanName[] = []
  for (const spec of h.names) {
    const n = renderName(spec)
    const same = (m: PlanName) =>
      m.raw === n.raw ||
      (m.k === 'fallback' && n.k === 'fallback' && fallbackId(m.raw) === fallbackId(n.raw))
    if (!names.some(same)) names.push(n)
  }
  const features: (Record<string, number> | null)[] = h.features.map((has, f) => {
    const props: Record<string, number> = {}
    names.forEach((n, j) => {
      if (has[j] || (f === 0 && !h.features.some((other) => other[j]))) props[n.raw] = 100 * f + j
    })
    return props
  })
  if (h.nullFeature) features.push(null)
  const filters = names.map((n, j): Filter => {
    const label = h.labels[j] ?? 0
    return {
      id: n.raw,
      ...(label === 1 && { label: '' }),
      ...(label === 2 && { label: 'Shown name' }),
      type: 'string',
      enabled: j % 2 === 0,
      enum: ['a'],
    }
  })
  const refs = h.config.map((c) => ({ key: CLEANED_KEYS[c.key], ref: c.ref }))
  const rawOf = (i: number) => names[i % names.length].raw
  const frontend: Record<string, unknown> = {
    sourceFormat: 'CSV',
    timeFilterType: 'date',
    translate: true,
    max: 5,
  }
  for (const { key, ref: r } of refs) {
    frontend[key] =
      r.k === 'name'
        ? rawOf(r.i)
        : r.k === 'names'
          ? [rawOf(r.i), rawOf(r.j)]
          : r.k === 'num'
            ? r.v
            : null
  }
  return {
    names,
    features,
    filters,
    labels: h.labels,
    refs,
    config: { frontend, apiSupportedVersions: ['v3'] },
  }
}

// ---------------------------------------------------------------------------
// Model: the id of a name, the suffix in an upload, and every cleaner's output
// ---------------------------------------------------------------------------

/** id rule and coordinateProperties: the words lowercased and joined, or the fallback */
const idOf = (n: PlanName): string =>
  n.k === 'coord'
    ? COORDINATES
    : n.k === 'fallback'
      ? fallbackId(n.raw)
      : n.words.map((w) => w.toLowerCase()).join('_')

type Expected = {
  ids: string[]
  features: Record<string, number>[]
  filters: Filter[]
  config: Record<string, unknown>
  suffixes: number[]
}

/** distinct ids: first-seen order across features; a taken id gets the smallest free `_n` */
function uniqueIds(plan: Plan): Map<string, { id: string; n: number }> {
  const order: PlanName[] = []
  for (const props of plan.features) {
    for (const key of Object.keys(props ?? {})) {
      const n = plan.names.find((m) => m.raw === key)!
      if (!order.includes(n)) order.push(n)
    }
  }
  const reserved = new Set(order.map(idOf))
  const used = new Set<string>()
  const result = new Map<string, { id: string; n: number }>()
  for (const n of order) {
    const base = idOf(n)
    let id = base
    let k = 0
    while (used.has(id) || (k > 0 && reserved.has(id))) id = `${base}_${++k}`
    used.add(id)
    result.set(n.raw, { id, n: k })
  }
  return result
}

function model(plan: Plan): Expected {
  const ids = plan.names.map(idOf)
  const idOfRaw = (raw: string) => ids[plan.names.findIndex((n) => n.raw === raw)]
  const unique = uniqueIds(plan)
  const frontend = { ...(plan.config.frontend as Record<string, unknown>) }
  // the last reference to a key wins, as in the rendered object: convert each key once
  for (const key of new Set(plan.refs.map((r) => r.key))) {
    const v = frontend[key]
    if (typeof v === 'string') frontend[key] = idOfRaw(v)
    else if (Array.isArray(v)) frontend[key] = v.map((r: string) => idOfRaw(r))
  }
  return {
    ids,
    features: plan.features.map((props) =>
      Object.fromEntries(Object.entries(props ?? {}).map(([k, v]) => [unique.get(k)!.id, v]))
    ),
    filters: plan.filters.map((f, j) => ({ ...f, id: ids[j], label: f.label || f.id })),
    config: { ...plan.config, frontend },
    suffixes: [...unique.values()].map((u) => u.n),
  }
}

// ---------------------------------------------------------------------------
// Driver: every cleaner on the same names, then the ids fed back in
// ---------------------------------------------------------------------------

const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as unknown

function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void) {
  const run = (checkpoint: string, call: () => unknown) => {
    try {
      observe(checkpoint, json(call()))
    } catch (e) {
      observe(`${checkpoint} error`, String(e))
    }
  }
  const raws = plan.names.map((n) => n.raw)
  run('clean', () => raws.map((r) => getFilterIdClean(r)))
  run('clean twice', () => raws.map((r) => getFilterIdClean(getFilterIdClean(r))))
  run('property keys', () => raws.map((r) => Object.keys(normalizePropertiesKeys({ [r]: 1 }))))

  const filters = structuredClone(plan.filters)
  run('filters', () => getDatasetFiltersClean(filters as never))
  const config = structuredClone(plan.config)
  run('config', () => getDatasetConfigurationClean(config as never))

  const geojson = {
    type: 'FeatureCollection' as const,
    features: plan.features.map((properties) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [0, 0] },
      properties: properties && { ...properties },
    })),
  }
  const before = JSON.stringify(geojson)
  let keys: string[] = []
  run('features', () => {
    const deduped = dedupeFeaturesPropertiesKeys(geojson)
    const out = deduped.features.map((f) => normalizePropertiesKeys(f.properties))
    keys = [...new Set(out.flatMap((p) => Object.keys(p)))]
    return out
  })
  run('ids cleaned again', () =>
    keys.map((k) => [
      getFilterIdClean(k),
      ...Object.keys(normalizePropertiesKeys({ [k]: 1 })),
      getDatasetFiltersClean([{ id: k, label: k, type: 'string', enabled: false } as never])[0].id,
      (
        getDatasetConfigurationClean({ frontend: { pointName: k } } as never).frontend as {
          pointName: string
        }
      ).pointName,
    ])
  )
  run('ids', () => keys)
  run('empty inputs', () => ({
    filtersUndefined: getDatasetFiltersClean(undefined),
    filtersEmpty: getDatasetFiltersClean([]),
    configUndefined: getDatasetConfigurationClean(undefined),
    nullProperties: normalizePropertiesKeys(null),
  }))
  observe('inputs changed', {
    filters: JSON.stringify(filters) !== JSON.stringify(plan.filters),
    config: JSON.stringify(config) !== JSON.stringify(plan.config),
    features: JSON.stringify(geojson) !== before,
  })
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

const get = (trace: readonly Observation[], checkpoint: string) =>
  trace.find((o) => o.checkpoint === checkpoint)?.value

/** Each law first needs its observations: a missing one is a violation of that law */
function need<T>(trace: readonly Observation[], checkpoint: string, law: string): T | Verdict {
  const v = get(trace, checkpoint)
  return v === undefined
    ? violation(checkpoint, `no observation (see "${checkpoint} error")`, law)
    : (v as T)
}
const isVerdict = (v: unknown): v is Verdict =>
  typeof v === 'object' && v !== null && 'law' in v && 'message' in v

/** Object keys sorted, so a check never depends on key order */
const canon = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canon)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, canon(x)])
        )
      : v

function firstVerdict(...verdicts: (Verdict | undefined)[]): Verdict {
  return verdicts.find((v) => v !== undefined) ?? pass
}

const isCoord = (n: PlanName) => n.k === 'coord'

function eachName(
  plan: Plan,
  trace: readonly Observation[],
  law: string,
  checkpoints: string[],
  pick: (n: PlanName) => boolean,
  expectedOf: (checkpoint: string, j: number) => unknown,
  actualOf: (value: unknown, j: number) => unknown
): Verdict {
  for (const cp of checkpoints) {
    const value = need<unknown>(trace, cp, law)
    if (isVerdict(value)) return value
    for (let j = 0; j < plan.names.length; j++) {
      if (!pick(plan.names[j])) continue
      const verdict = differs(
        `${cp} ${JSON.stringify(plan.names[j].raw)}`,
        law,
        actualOf(value, j),
        expectedOf(cp, j),
        `id of ${JSON.stringify(plan.names[j].raw)}`
      )
      if (verdict) return verdict
    }
  }
  return pass
}

/** The configuration references that name plan.names[j], as [key, actual, expected] */
function configRefs(
  plan: Plan,
  actual: Record<string, unknown>,
  expected: Record<string, unknown>
) {
  return [
    ...new Set(
      plan.refs.flatMap((r) => (r.ref.k === 'name' || r.ref.k === 'names' ? [r.key] : []))
    ),
  ].map((key) => [key, actual[key], expected[key]] as const)
}

// ---------------------------------------------------------------------------
// Reach
// ---------------------------------------------------------------------------

function reached(plan: Plan, _trace: readonly Observation[], expected: Expected): string[] {
  const states: string[] = []
  for (const n of plan.names) {
    if (n.k === 'coord') states.push('coordinateProperties')
    else if (n.k === 'fallback') states.push(idOf(n) === '' ? 'blank name' : 'punctuation only')
    else {
      for (const [a, b] of n.glued) {
        if (LETTERS.has(a) && LETTERS.has(b))
          states.push(a === 'upper' ? 'acronym before word' : 'camelCase split')
        else if (a === 'digits' || b === 'digits') states.push('digits beside letters')
      }
      if (n.edged) states.push('edge punctuation')
    }
    if (n.k === 'words') {
      const kinds = n.words.map((w) =>
        TOKEN_KINDS.find((k) => (POOLS[k] as readonly string[]).includes(w))!
      )
      if (kinds.includes('symbol')) states.push('symbols kept')
      if (kinds.includes('othernum')) states.push('other numbers kept')
      if (kinds.includes('caseless')) states.push('caseless letters')
      if (kinds.includes('emoji')) states.push('emoji')
    }
  }
  if (expected.suffixes.some((k) => k >= 1)) states.push('two names one id')
  if (expected.suffixes.some((k) => k >= 2)) states.push('suffix skips a taken id')
  if (plan.features.some((p) => p && Object.keys(p).length < plan.names.length))
    states.push('name absent from a feature')
  if (plan.features.includes(null)) states.push('feature with null properties')
  const kinds = plan.refs.map((r) => r.ref.k)
  if (kinds.includes('names')) states.push('array config value')
  if (kinds.includes('num') || kinds.includes('null')) states.push('non-name config value')
  if (plan.labels.slice(0, plan.names.length).includes(1)) states.push('filter with empty label')
  if (plan.names.some((_, j) => (plan.labels[j] ?? 0) === 0)) states.push('filter without label')
  return [...new Set(states)]
}

// ---------------------------------------------------------------------------
// Constructed histories: one per state the laws depend on
// ---------------------------------------------------------------------------

const tk = (kind: TokenKind, word: string): Token => ({
  kind,
  i: (POOLS[kind] as readonly string[]).indexOf(word),
})
const sepOf = (s: (typeof SEPS)[number]) => SEPS.indexOf(s)
const words = (
  head: Token,
  ...rest: [(typeof SEPS)[number], Token][]
): Extract<NameSpec, { k: 'words' }> => ({
  k: 'words',
  head,
  rest: rest.map(([s, t]) => ({ sep: sepOf(s), token: t })),
  lead: 0,
  trail: 0,
})
const history = (names: NameSpec[], extra: Partial<History> = {}): History => ({
  names,
  features: [names.map(() => true)],
  nullFeature: false,
  labels: names.map(() => 2),
  config: [],
  ...extra,
})

const vesselName = words(tk('cap', 'Vessel'), [' ', tk('cap', 'Name')])
const vesselNameCamel = words(tk('lower', 'vessel'), ['', tk('cap', 'Name')])

const constructed = [
  {
    name: 'two names one id',
    enters: ['two names one id', 'camelCase split'],
    build: () => history([vesselName, vesselNameCamel]),
  },
  {
    name: 'suffix skips a taken id',
    enters: ['two names one id', 'suffix skips a taken id'],
    build: () =>
      history([
        vesselName,
        vesselNameCamel,
        words(tk('lower', 'vessel'), ['_', tk('lower', 'name')], ['_', tk('digits', '1')]),
      ]),
  },
  {
    // `_1` is taken by the second name's suffix, not by a name of the collection
    name: 'three names one id',
    enters: ['two names one id', 'suffix skips a taken id'],
    build: () =>
      history([
        vesselName,
        vesselNameCamel,
        words(tk('lower', 'vessel'), ['_', tk('lower', 'name')]),
      ]),
  },
  {
    name: 'symbols and other numbers',
    enters: ['symbols kept', 'other numbers kept', 'digits beside letters'],
    build: () =>
      history([
        words(tk('upper', 'CO'), ['', tk('othernum', '₂')]),
        words(tk('lower', 'speed'), [' (', tk('symbol', '°')]),
        words(tk('digits', '1'), ['', tk('lower', 'name')]),
      ]),
  },
  {
    name: 'acronym, caseless and emoji',
    enters: ['acronym before word', 'caseless letters', 'emoji', 'edge punctuation'],
    build: () =>
      history([
        words(tk('upper', 'MMSI'), ['', tk('cap', 'Depth')]),
        { ...words(tk('caseless', '日本'), [' ', tk('emoji', '🐟')]), lead: 2, trail: 5 },
      ]),
  },
  {
    name: 'punctuation and blank names',
    enters: ['punctuation only', 'blank name'],
    build: () =>
      history([
        { k: 'punct', i: 0 },
        { k: 'punct', i: 1 },
        { k: 'blank', i: 1 },
      ]),
  },
  {
    name: 'coordinateProperties',
    enters: ['coordinateProperties', 'array config value'],
    build: () =>
      history([{ k: 'coord' }, vesselName], {
        config: [{ key: CLEANED_KEYS.indexOf('lineId'), ref: { k: 'names', i: 0, j: 1 } }],
      }),
  },
  {
    name: 'configuration references',
    enters: ['array config value', 'non-name config value'],
    build: () =>
      history([vesselName, words(tk('cap', 'Depth'))], {
        config: [
          { key: CLEANED_KEYS.indexOf('latitude'), ref: { k: 'name', i: 0 } },
          { key: CLEANED_KEYS.indexOf('valueProperties'), ref: { k: 'names', i: 0, j: 1 } },
          { key: CLEANED_KEYS.indexOf('segmentId'), ref: { k: 'num', v: 3 } },
          { key: CLEANED_KEYS.indexOf('endTime'), ref: { k: 'null' } },
        ],
      }),
  },
  {
    name: 'filter labels and sparse features',
    enters: [
      'filter with empty label',
      'filter without label',
      'name absent from a feature',
      'feature with null properties',
    ],
    build: () =>
      history([vesselName, words(tk('cap', 'Depth'))], {
        labels: [0, 1],
        features: [
          [true, false],
          [false, true],
        ],
        nullFeature: true,
      }),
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

const AUTHORITY_DECISION = 'Decision by José Ángel (GitHub j8seangel), 2026-12-15'

/** Replaces one observation's value */
const corrupt =
  (checkpoint: string, change: (value: never) => unknown) => (trace: readonly Observation[]) =>
    trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: change(o.value as never) } : o))

const shared = { histories, resolve, reached, model, driver }

// ---------------------------------------------------------------------------
// Law: id rule
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cleaners-id-rule',
  owns: [
    'src/schema/schema.ts#getFilterIdClean',
    'src/schema/schema.ts#normalizePropertiesKeys',
    'src/schema/schema.ts#getDatasetFiltersClean',
    'src/schema/schema.ts#getDatasetConfigurationClean',
    'src/schema/schema.ts#dedupeFeaturesPropertiesKeys',
  ],
  law: {
    statement:
      'For every name, its id is its words (letter runs split at case changes, digit runs, each emoji, runs of other numbers and symbols) lowercased and joined by `_`; a name with no word keeps its characters without whitespace, so a non-blank name never gets an empty id.',
    authority: `${AUTHORITY_DECISION}: a name of symbols must not become '' and symbols are kept. The word split of es-toolkit snakeCase, which earlier uploads used.`,
    limits: 'Combining marks and caseless letters glued to cased ones are not generated.',
  },
  ...shared,
  check: (plan, trace, e) =>
    eachName(
      plan,
      trace,
      'id rule',
      ['clean'],
      (n) => !isCoord(n),
      (_cp, j) => e.ids[j],
      (v, j) => (v as string[])[j]
    ),
  calibrations: [
    {
      name: 'symbols dropped',
      law: 'id rule',
      history: { constructed: 'symbols and other numbers' },
      corrupt: corrupt('clean', (ids: string[]) => ['co', ...ids.slice(1)]),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: same name
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cleaners-same-name',
  owns: [
    'src/schema/schema.ts#getFilterIdClean',
    'src/schema/schema.ts#normalizePropertiesKeys',
    'src/schema/schema.ts#getDatasetFiltersClean',
    'src/schema/schema.ts#getDatasetConfigurationClean',
    'src/schema/schema.ts#dedupeFeaturesPropertiesKeys',
  ],
  law: {
    statement:
      'For every name, the key normalizePropertiesKeys gives it, the id getDatasetFiltersClean gives its filter, and every configuration reference to it (startTime, endTime, timestamp, pointName, pointSize, polygonColor, lineId, segmentId, latitude, longitude, valueProperties; a string or each array element) are its id.',
    authority: `${AUTHORITY_DECISION}: latitude, longitude and valueProperties are cleaned like the other references. The upload flow joins properties, filters and configuration by id (datasets-upload.utils.ts).`,
    limits: 'Configuration references are drawn from the names of the same history.',
  },
  ...shared,
  check: (plan, trace, e) => {
    const keys = eachName(
      plan,
      trace,
      'same name',
      ['property keys'],
      (n) => !isCoord(n),
      (_cp, j) => [e.ids[j]],
      (v, j) => (v as string[][])[j]
    )
    if (keys !== pass) return keys
    const filters = eachName(
      plan,
      trace,
      'same name',
      ['filters'],
      (n) => !isCoord(n),
      (_cp, j) => e.ids[j],
      (v, j) => (v as Filter[])[j]?.id
    )
    if (filters !== pass) return filters
    const config = need<{ frontend: Record<string, unknown> }>(trace, 'config', 'same name')
    if (isVerdict(config)) return config
    const expected = e.config.frontend as Record<string, unknown>
    for (const [key, actual, want] of configRefs(plan, config.frontend, expected)) {
      const verdict = differs(`config ${key}`, 'same name', actual, want, `configuration ${key}`)
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'latitude left raw',
      law: 'same name',
      history: { constructed: 'configuration references' },
      corrupt: corrupt('config', (c: { frontend: object }) => ({
        ...c,
        frontend: { ...c.frontend, latitude: 'Vessel Name' },
      })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: clean twice
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cleaners-clean-twice',
  owns: [
    'src/schema/schema.ts#getFilterIdClean',
    'src/schema/schema.ts#normalizePropertiesKeys',
    'src/schema/schema.ts#getDatasetFiltersClean',
    'src/schema/schema.ts#getDatasetConfigurationClean',
    'src/schema/schema.ts#dedupeFeaturesPropertiesKeys',
  ],
  law: {
    statement:
      'For every name, cleaning its id again gives the same id, and every id an upload ends with, suffixed ones included, passes through getFilterIdClean, normalizePropertiesKeys, getDatasetFiltersClean and getDatasetConfigurationClean unchanged.',
    authority: `${AUTHORITY_DECISION}: names are cleaned once at parse. CSV headers are cleaned in transformHeader (datasets-parse.utils.ts) and cleaned again by the filter and configuration cleaners (datasets-upload.utils.ts).`,
    limits: 'Duplicate fallback names are not generated (see the law block).',
  },
  ...shared,
  check: (plan, trace, e) => {
    const twice = eachName(
      plan,
      trace,
      'clean twice',
      ['clean twice'],
      () => true,
      (_cp, j) => e.ids[j],
      (v, j) => (v as string[])[j]
    )
    if (twice !== pass) return twice
    const ids = need<string[]>(trace, 'ids', 'clean twice')
    if (isVerdict(ids)) return ids
    const again = need<string[][]>(trace, 'ids cleaned again', 'clean twice')
    if (isVerdict(again)) return again
    for (let i = 0; i < ids.length; i++) {
      const verdict = differs(
        `ids cleaned again ${JSON.stringify(ids[i])}`,
        'clean twice',
        again[i],
        [ids[i], ids[i], ids[i], ids[i]],
        'the id from each cleaner'
      )
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'suffix lost on a second cleaning',
      law: 'clean twice',
      history: { constructed: 'two names one id' },
      corrupt: corrupt('ids cleaned again', (rows: string[][]) =>
        rows.map((r) => r.map((id) => id.replace(/_1$/, '')))
      ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: coordinateProperties
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cleaners-coordinate-properties',
  owns: [
    'src/schema/schema.ts#getFilterIdClean',
    'src/schema/schema.ts#normalizePropertiesKeys',
    'src/schema/schema.ts#getDatasetFiltersClean',
    'src/schema/schema.ts#getDatasetConfigurationClean',
    'src/schema/schema.ts#dedupeFeaturesPropertiesKeys',
  ],
  law: {
    statement: 'For every cleaner, the name coordinateProperties comes out unchanged.',
    authority:
      'schema.ts getFilterIdClean keeps COORDINATES_PROPERTIES_ID; list-to-track-segments.ts stores per-point properties under it.',
    limits: 'None beyond the shared grammar.',
  },
  ...shared,
  check: (plan, trace, e) => {
    const plain = eachName(
      plan,
      trace,
      'coordinateProperties',
      ['clean', 'clean twice'],
      isCoord,
      () => COORDINATES,
      (v, j) => (v as string[])[j]
    )
    if (plain !== pass) return plain
    const keys = eachName(
      plan,
      trace,
      'coordinateProperties',
      ['property keys'],
      isCoord,
      () => [COORDINATES],
      (v, j) => (v as string[][])[j]
    )
    if (keys !== pass) return keys
    const filters = eachName(
      plan,
      trace,
      'coordinateProperties',
      ['filters'],
      isCoord,
      () => COORDINATES,
      (v, j) => (v as Filter[])[j]?.id
    )
    if (filters !== pass) return filters
    const config = need<{ frontend: Record<string, unknown> }>(
      trace,
      'config',
      'coordinateProperties'
    )
    if (isVerdict(config)) return config
    for (const [key, actual, want] of configRefs(
      plan,
      config.frontend,
      e.config.frontend as Record<string, unknown>
    )) {
      const mentions = JSON.stringify(want).includes(COORDINATES)
      const verdict =
        mentions &&
        differs(`config ${key}`, 'coordinateProperties', actual, want, `configuration ${key}`)
      if (verdict) return verdict
    }
    return pass
  },
  calibrations: [
    {
      name: 'coordinateProperties snake-cased',
      law: 'coordinateProperties',
      history: { constructed: 'coordinateProperties' },
      corrupt: corrupt('clean', (ids: string[]) => ['coordinate_properties', ...ids.slice(1)]),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: everything else kept
// ---------------------------------------------------------------------------

const withoutIds = (filters: Filter[]) => filters.map(({ id: _id, ...rest }) => rest)

function withoutRefs(plan: Plan, config: Record<string, unknown>) {
  const frontend = { ...(config.frontend as Record<string, unknown>) }
  for (const r of plan.refs) if (r.ref.k === 'name' || r.ref.k === 'names') delete frontend[r.key]
  return canon({ ...config, frontend })
}

oracleProperty({
  id: 'cleaners-everything-else-kept',
  owns: [
    'src/schema/schema.ts#getFilterIdClean',
    'src/schema/schema.ts#normalizePropertiesKeys',
    'src/schema/schema.ts#getDatasetFiltersClean',
    'src/schema/schema.ts#getDatasetConfigurationClean',
    'src/schema/schema.ts#dedupeFeaturesPropertiesKeys',
  ],
  law: {
    statement:
      'For every input, filter fields other than id are kept and label becomes label || the id before cleaning; configuration keys and values no reference names are kept, numbers and null included; undefined and [] give [] (filters) or {} (configuration); null properties give {}; no input is mutated.',
    authority: `${AUTHORITY_DECISION}: approved law C4 for the configuration cleaners. schema.ts getDatasetFiltersClean "label: filter.label || filter.id".`,
    limits: 'A configuration without frontend is not generated.',
  },
  ...shared,
  check: (plan, trace, e) => {
    const law = 'everything else kept'
    const filters = need<Filter[]>(trace, 'filters', law)
    if (isVerdict(filters)) return filters
    const config = need<Record<string, unknown>>(trace, 'config', law)
    if (isVerdict(config)) return config
    const empty = need<unknown>(trace, 'empty inputs', law)
    if (isVerdict(empty)) return empty
    return firstVerdict(
      differs(
        'filters',
        law,
        canon(withoutIds(filters)),
        canon(withoutIds(e.filters)),
        'filter fields'
      ),
      differs(
        'config',
        law,
        withoutRefs(plan, config),
        withoutRefs(plan, e.config),
        'configuration'
      ),
      differs(
        'empty inputs',
        law,
        canon(empty),
        canon({ filtersUndefined: [], filtersEmpty: [], configUndefined: {}, nullProperties: {} }),
        'empty inputs'
      ),
      differs(
        'inputs changed',
        law,
        get(trace, 'inputs changed'),
        { filters: false, config: false, features: false },
        'inputs mutated'
      )
    )
  },
  calibrations: [
    {
      name: 'empty label kept',
      law: 'everything else kept',
      history: { constructed: 'filter labels and sparse features' },
      corrupt: corrupt('filters', (fs: Filter[]) => fs.map((f) => ({ ...f, label: '' }))),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: distinct ids
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cleaners-distinct-ids',
  owns: [
    'src/schema/schema.ts#getFilterIdClean',
    'src/schema/schema.ts#normalizePropertiesKeys',
    'src/schema/schema.ts#getDatasetFiltersClean',
    'src/schema/schema.ts#getDatasetConfigurationClean',
    'src/schema/schema.ts#dedupeFeaturesPropertiesKeys',
  ],
  law: {
    statement:
      'For every FeatureCollection, after dedupeFeaturesPropertiesKeys and then normalizePropertiesKeys on each feature, distinct names have distinct keys and every value is kept: in first-seen order the first name keeps its id and each later name with a taken id gets the smallest `_n` (n ≥ 1) that no name of the upload has as its id.',
    authority: `${AUTHORITY_DECISION}: names colliding on one id are a bug, fixed at parse with a _n suffix; papaparse applies the same rule to CSV headers (renamedHeaders).`,
    limits: 'Duplicate fallback names are not generated (see the law block).',
  },
  ...shared,
  check: (_plan, trace, e) => {
    const features = need<Record<string, number>[]>(trace, 'features', 'distinct ids')
    if (isVerdict(features)) return features
    return (
      differs(
        'features',
        'distinct ids',
        canon(features),
        canon(e.features),
        'cleaned properties'
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'later name overwrites the first',
      law: 'distinct ids',
      history: { constructed: 'two names one id' },
      corrupt: corrupt('features', () => [{ vessel_name: 1 }]),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: no throw
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'cleaners-no-throw',
  owns: [
    'src/schema/schema.ts#getFilterIdClean',
    'src/schema/schema.ts#normalizePropertiesKeys',
    'src/schema/schema.ts#getDatasetFiltersClean',
    'src/schema/schema.ts#getDatasetConfigurationClean',
    'src/schema/schema.ts#dedupeFeaturesPropertiesKeys',
  ],
  law: {
    statement: 'For every input the types allow, every cleaner returns.',
    authority: `${AUTHORITY_DECISION}: approved law C5.`,
    limits: 'Inputs outside the shared grammar are not generated.',
  },
  ...shared,
  check: (_plan, trace) => {
    const error = trace.find((o) => o.checkpoint.endsWith(' error'))
    return error ? violation(error.checkpoint, `threw: ${String(error.value)}`, 'no throw') : pass
  },
  calibrations: [
    {
      name: 'a cleaner throws',
      law: 'no throw',
      history: { constructed: 'configuration references' },
      corrupt: (trace) => [
        ...trace,
        { checkpoint: 'config error', value: 'TypeError' } as Observation,
      ],
    },
  ],
})

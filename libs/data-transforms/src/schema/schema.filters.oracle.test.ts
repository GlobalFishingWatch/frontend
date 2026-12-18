/*
This oracle owns the filters that `getDatasetFilters` infers for an uploaded dataset, checked on
the `DatasetFilter[]` it returns for a list of rows and for the same rows as a GeoJSON
FeatureCollection. It owns `src/schema/schema.ts#getDatasetFilters` and its call tree.

```ts
getDatasetFilters([{ c: 0 }, { c: 5 }, { c: 10 }], o)        // → range, enum [0, 10]
getDatasetFilters(geojson(['2024-03-01', '2024-01-01']), o)   // → timestamp, enum [Jan 1, Mar 1]
getDatasetFilters([{ c: 'Ocean 1' }, { c: 'Ocean 2' }], o)    // → string, enum ['Ocean 1', 'Ocean 2']
getDatasetFilters([{ c: '10' }, { c: '9' }], o)               // → range, enum [9, 10]
getDatasetFilters([{ c: false }, { c: false }], o)            // → a boolean filter
```

`Date.parse` looks like the natural test for "is this a date", and it is the wrong one: V8 reads
`'Ocean 1'`, `'A-1'` and `'10'` as dates in 2001, so a column of vessel names or of integer
strings would become a time filter. A falsy check is the other trap: `0` and `false` are values.

Two parts decide every filter: the column's kind and its distinct values. A column is the
non-empty values one field takes across the rows; `null`, `undefined`, `''` and a missing key are
empty cells, never values. Distinct means distinct under SameValueZero, the rule `uniq` follows.

- range type: for every column whose values are all numbers or integer/decimal strings, the type
  is `range`, or `coordinate` when the field name is in the lat/lon list of `guess-columns.ts`;
  every boolean column is `boolean`; every column of full dates (a `Date`, or a string in ISO
  8601, SQL, RFC 2822, `dd/MM/yyyy` or `dd-MM-yyyy`, the formats the lib's own date parser reads)
  is `timestamp`; anything else is `string`.
- range enum: for every range or coordinate column with two or more distinct values, `enum` is
  `[min, max]` of its numbers, `0` and negatives included, `NaN` left out.
- timestamp enum: for every timestamp column with two or more distinct values, `enum` is
  `[earliest, latest]` in epoch ms, with a time that carries no zone read as UTC.
- boolean enum: every boolean column has a filter, an all-`false` one too, with
  `enum: [true, false]` when both values appear.
- string enum: for every string column with two or more distinct values, `enum` is those values
  as strings in first-seen order, fewer than 100 of them; `['maximum values exceeded']` above 100.
- untyped fields: a field with no values, or whose values hold no string and are neither all
  booleans, all numbers nor all full dates (objects, booleans beside numbers), has no filter.
- same rows, same filters: the list and the GeoJSON form of the same rows give the same filters,
  one per typed field in first-seen order, `id` the field in snake_case, `label` the field name,
  `enabled: false`.
- no throw: for every list or FeatureCollection, the empty ones and features with `null`
  properties included, the call returns.

Authority: decisions by José Ángel (GitHub j8seangel), 2026-12-15: `0` and `false` are values;
a timestamp enum runs earliest to latest; only full dates make a timestamp column; integer
strings make a range; an all-`false` column still has a filter; `''` is an empty cell; at exactly
100 distinct strings either enum is accepted; a field with no inferable type has no filter. The README's "Date Handling (ISO, SQL, RFC2822)",
`MAX_FILTERS_ENUM_VALUES` and the upload UI, which offers a range only for a two-entry enum
(`datasets-upload.hooks.tsx`).

How the oracle knows: the histories describe each cell by what it means (a number, a time in
seconds, a format) and `resolve` renders it, so the model never parses a date or a number string
and never reads production. The driver calls `getDatasetFilters` with `{ includeEnum: true }` on
both forms and records the filters, or the error; each law checks both forms.

Limits: `includeEnum: false` and `maxFilterEnumValues` are not varied. Columns that mix booleans
or objects with text, or `Date` objects with text or numbers, are not generated; array values are
not generated (the collection flattens them into the column). The `coordinateProperties` field is not generated: the cleaners oracle
(`schema.cleaners.oracle.test.ts`) owns its id. Two `Date` objects with the same time count as two values.
Number strings in exponent form (`'1e3'`) and padded ones (`' 5'`) are not generated.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import { getDatasetFilters } from './schema'

// ---------------------------------------------------------------------------
// Histories: each cell is described by its meaning, and rendered by `resolve`
// ---------------------------------------------------------------------------

const FORMATS = ['iso-date', 'iso', 'iso-no-zone', 'sql', 'rfc', 'slash', 'dash', 'Date'] as const
type Format = (typeof FORMATS)[number]

type Cell =
  | { k: 'empty'; form: 'null' | 'undefined' | 'blank' | 'absent' }
  | { k: 'num'; v: number; cents: boolean }
  | { k: 'numstr'; v: number; cents: boolean }
  | { k: 'nan' }
  | { k: 'date'; s: number; fmt: Format }
  | { k: 'bool'; v: boolean }
  | { k: 'text'; word: string; sep: string; n: number | null }
  | { k: 'object'; v: number }

type Kind = 'number' | 'numeric' | 'date' | 'bool' | 'text' | 'empty' | 'object' | 'boolnum'
type Name = {
  coord: string | null
  words: string[]
  style: 'camel' | 'space' | 'kebab' | 'snake' | 'upper'
}
type Column = { kind: Kind; name: Name; lead: number; head: Cell; rest: Cell[] }
type History = { columns: Column[]; nullProps: boolean }

const WORDS = ['speed', 'knots', 'depth', 'catch', 'flag', 'name', 'vessel', 'gear', 'zone', 'ok']
/** Names from the lat/lon list in guess-columns.ts, each with its snake_case id */
const COORDINATE_NAMES: Record<string, string> = {
  lat: 'lat',
  Latitude: 'latitude',
  LON: 'lon',
  lng: 'lng',
  longitude: 'longitude',
  x: 'x',
  y: 'y',
  'location-lon': 'location_lon',
}
const TEXT_WORDS = ['Ocean', 'Vessel', 'vessel', 'A', 'N', 'ES', 'FR', 'Sea Star', 'Zone']
const MIN_SECONDS = Date.UTC(1990, 0, 1) / 1000
const MAX_SECONDS = Date.UTC(2035, 0, 1) / 1000

const empty = fc.record({
  k: fc.constant('empty' as const),
  form: fc.constantFrom('null' as const, 'undefined' as const, 'blank' as const, 'absent' as const),
})
const amount = fc.oneof(fc.constant(0), fc.integer({ min: -1000, max: 1000 }))
const num = fc.record({ k: fc.constant('num' as const), v: amount, cents: fc.boolean() })
const numstr = fc.record({ k: fc.constant('numstr' as const), v: amount, cents: fc.boolean() })
const nan = fc.record({ k: fc.constant('nan' as const) })
const date = (formats: readonly Format[]) =>
  fc.record({
    k: fc.constant('date' as const),
    s: fc.integer({ min: MIN_SECONDS, max: MAX_SECONDS }),
    fmt: fc.constantFrom(...formats),
  })
const bool = fc.record({ k: fc.constant('bool' as const), v: fc.boolean() })
const object = fc.record({ k: fc.constant('object' as const), v: fc.nat(99) })
/** An empty cell that still writes the key, so the field exists with no values */
const presentEmpty = fc.record({
  k: fc.constant('empty' as const),
  form: fc.constantFrom('null' as const, 'undefined' as const, 'blank' as const),
})
const text = fc.record({
  k: fc.constant('text' as const),
  word: fc.constantFrom(...TEXT_WORDS),
  sep: fc.constantFrom(' ', '-', ''),
  n: fc.option(fc.nat(999)),
})

const name = fc.record({
  coord: fc.option(fc.constantFrom(...Object.keys(COORDINATE_NAMES)), { freq: 4 }),
  words: fc.array(fc.constantFrom(...WORDS), { minLength: 1, maxLength: 2 }),
  style: fc.constantFrom(
    'camel' as const,
    'space' as const,
    'kebab' as const,
    'snake' as const,
    'upper' as const
  ),
})

const MAX_REST = 110
const column = (kind: Kind, head: fc.Arbitrary<Cell>, rest: fc.Arbitrary<Cell>) =>
  fc.record({
    kind: fc.constant(kind),
    name,
    lead: fc.nat(2),
    head,
    rest: fc.array(rest, { maxLength: MAX_REST }),
  })

const STRING_DATES = FORMATS.filter((f) => f !== 'Date')
const columnArbitrary: fc.Arbitrary<Column> = fc.oneof(
  column('number', num, fc.oneof(num, nan, empty)),
  column('numeric', numstr, fc.oneof(num, numstr, nan, empty)),
  column('date', date(FORMATS), fc.oneof(date(FORMATS), empty)),
  column('bool', bool, fc.oneof(bool, empty)),
  column('text', text, fc.oneof(text, num, numstr, date(STRING_DATES), empty)),
  column('empty', presentEmpty, empty),
  column('object', object, fc.oneof(object, num, bool, empty)),
  column('boolnum', bool, fc.oneof(bool, num, nan, empty))
)

const rawName = (n: Name): string => {
  if (n.coord !== null) return n.coord
  const cap = (w: string) => w[0].toUpperCase() + w.slice(1)
  switch (n.style) {
    case 'camel':
      return n.words.map((w, i) => (i === 0 ? w : cap(w))).join('')
    case 'space':
      return n.words.map(cap).join(' ')
    case 'kebab':
      return n.words.join('-')
    case 'snake':
      return n.words.join('_')
    case 'upper':
      return n.words.join('_').toUpperCase()
  }
}
const idOf = (n: Name): string => (n.coord !== null ? COORDINATE_NAMES[n.coord] : n.words.join('_'))

const historyArbitrary: fc.Arbitrary<History> = fc.record({
  columns: fc.uniqueArray(columnArbitrary, { maxLength: 4, selector: (c) => idOf(c.name) }),
  nullProps: fc.boolean(),
})

// ---------------------------------------------------------------------------
// Plan: the rendered rows, and what each cell means
// ---------------------------------------------------------------------------

type Meaning =
  | { k: 'number'; n: number }
  | { k: 'nan' }
  | { k: 'date'; ms: number }
  | { k: 'bool'; v: boolean }
  | { k: 'text' }
  | { k: 'object' }
type Value = { raw: unknown; meaning: Meaning }
type PlanColumn = { raw: string; id: string; coord: boolean; cells: (Value | 'empty' | 'absent')[] }
type Plan = {
  columns: PlanColumn[]
  rows: Record<string, unknown>[]
  geojson: { type: 'FeatureCollection'; features: unknown[] }
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A time rendered in one format, and the epoch ms the format promises (UTC when it has no zone) */
function renderDate(s: number, fmt: Format): { raw: unknown; ms: number } {
  const d = new Date(s * 1000)
  const Y = pad(d.getUTCFullYear(), 4)
  const M = pad(d.getUTCMonth() + 1)
  const D = pad(d.getUTCDate())
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  switch (fmt) {
    case 'iso-date':
      return { raw: `${Y}-${M}-${D}`, ms: midnight }
    case 'iso':
      return { raw: `${Y}-${M}-${D}T${time}Z`, ms: s * 1000 }
    case 'iso-no-zone':
      return { raw: `${Y}-${M}-${D}T${time}`, ms: s * 1000 }
    case 'sql':
      return { raw: `${Y}-${M}-${D} ${time}`, ms: s * 1000 }
    case 'rfc':
      return {
        raw: `${DAYS[d.getUTCDay()]}, ${D} ${MONTHS[d.getUTCMonth()]} ${Y} ${time} +0000`,
        ms: s * 1000,
      }
    case 'slash':
      return { raw: `${D}/${M}/${Y}`, ms: midnight }
    case 'dash':
      return { raw: `${D}-${M}-${Y}`, ms: midnight }
    case 'Date':
      return { raw: new Date(s * 1000), ms: s * 1000 }
  }
}

function render(cell: Cell): Value | 'empty' | 'absent' {
  switch (cell.k) {
    case 'empty':
      return cell.form === 'absent' ? 'absent' : 'empty'
    case 'num': {
      const n = cell.cents ? cell.v / 100 : cell.v
      return { raw: n, meaning: { k: 'number', n } }
    }
    case 'numstr': {
      const n = cell.cents ? cell.v / 100 : cell.v
      return { raw: String(n), meaning: { k: 'number', n } }
    }
    case 'nan':
      return { raw: NaN, meaning: { k: 'nan' } }
    case 'date': {
      const { raw, ms } = renderDate(cell.s, cell.fmt)
      return { raw, meaning: { k: 'date', ms } }
    }
    case 'bool':
      return { raw: cell.v, meaning: { k: 'bool', v: cell.v } }
    case 'text':
      return {
        raw: cell.n === null ? cell.word : `${cell.word}${cell.sep}${cell.n}`,
        meaning: { k: 'text' },
      }
    case 'object':
      return { raw: { v: cell.v }, meaning: { k: 'object' } }
  }
}

const EMPTY_FORMS = { null: null, undefined: undefined, blank: '' } as const

function resolve(h: History): Plan {
  const columns: PlanColumn[] = h.columns.map((c) => ({
    raw: rawName(c.name),
    id: idOf(c.name),
    coord: c.name.coord !== null,
    cells: [...Array<Cell>(c.lead).fill({ k: 'empty', form: 'absent' }), c.head, ...c.rest].map(
      render
    ),
  }))
  const cellsOf = h.columns.map((c) => [
    ...Array<Cell>(c.lead).fill({ k: 'empty', form: 'absent' }),
    c.head,
    ...c.rest,
  ])
  const length = Math.max(0, ...columns.map((c) => c.cells.length))
  const rows: Record<string, unknown>[] = []
  for (let i = 0; i < length; i++) {
    const row: Record<string, unknown> = {}
    columns.forEach((c, j) => {
      const value = c.cells[i]
      if (value === undefined || value === 'absent') return
      if (value === 'empty') {
        const cell = cellsOf[j][i] as { form: keyof typeof EMPTY_FORMS }
        row[c.raw] = EMPTY_FORMS[cell.form]
      } else {
        row[c.raw] = value.raw
      }
    })
    rows.push(row)
  }
  const features = rows.map((row) => ({
    type: 'Feature',
    geometry: null,
    properties: h.nullProps && Object.keys(row).length === 0 ? null : { ...row },
  }))
  return { columns, rows, geojson: { type: 'FeatureCollection', features } }
}

// ---------------------------------------------------------------------------
// Model: the filter each column is owed
// ---------------------------------------------------------------------------

const EXCEEDED = 'maximum values exceeded'
type Expected = {
  label: string
  id: string
  /** 'none': a field with no inferable type, owed no filter */
  type: 'range' | 'coordinate' | 'boolean' | 'timestamp' | 'string' | 'none'
  /** undefined: no enum owed; 'either': both string enums accepted at exactly 100 values */
  enum: unknown[] | undefined
  either?: unknown[][]
}

/** The column's distinct values, under SameValueZero as `uniq` counts them */
const distinct = (values: Value[]): Value[] => {
  const seen = new Set<unknown>()
  return values.filter((v) => (seen.has(v.raw) ? false : (seen.add(v.raw), true)))
}

function expectColumn(c: PlanColumn): Expected {
  const values = distinct(c.cells.filter((v): v is Value => typeof v === 'object'))
  const kinds = new Set(values.map((v) => v.meaning.k))
  const only = (...ks: Meaning['k'][]) => [...kinds].every((k) => ks.includes(k))
  // range type: a column's kind decides its type; the field name matters only for numbers
  const type: Expected['type'] = only('bool')
    ? 'boolean'
    : only('number', 'nan')
      ? c.coord
        ? 'coordinate'
        : 'range'
      : only('date')
        ? 'timestamp'
        : 'string'
  // untyped fields: no values, or no string among values of more than one kind
  const untyped =
    !values.length || (type === 'string' && !values.some((v) => typeof v.raw === 'string'))
  const base = { label: c.raw, id: c.id, type: untyped ? ('none' as const) : type }
  if (untyped || values.length < 2) return { ...base, enum: undefined }
  switch (type) {
    case 'range':
    case 'coordinate': {
      // range enum: [min, max] of the numbers, NaN left out
      const ns = values.flatMap((v) => (v.meaning.k === 'number' ? [v.meaning.n] : []))
      return { ...base, enum: [Math.min(...ns), Math.max(...ns)] }
    }
    case 'timestamp': {
      // timestamp enum: [earliest, latest]
      const ms = values.map((v) => (v.meaning as { ms: number }).ms)
      return { ...base, enum: [Math.min(...ms), Math.max(...ms)] }
    }
    case 'boolean':
      return { ...base, enum: [true, false] }
    default: {
      // string enum: the values as strings, or the marker above the cap
      const all = values.map((v) => String(v.raw))
      if (values.length < 100) return { ...base, enum: all }
      if (values.length > 100) return { ...base, enum: [EXCEEDED] }
      return { ...base, enum: undefined, either: [all, [EXCEEDED]] }
    }
  }
}

/** Every field, in the order it first appears across the rows; untyped ones are owed no filter */
function model(plan: Plan): Expected[] {
  const first = (c: PlanColumn) => c.cells.findIndex((v) => v !== 'absent')
  return plan.columns
    .map((c, i) => ({ c, i, at: first(c) }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map(({ c }) => expectColumn(c))
}

// ---------------------------------------------------------------------------
// Driver: both forms, through the public entry point
// ---------------------------------------------------------------------------

const PATHS = ['list', 'geojson'] as const
type Path = (typeof PATHS)[number]
type Filter = { id: string; label: string; type: string; enabled: boolean; enum?: unknown[] }

function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void) {
  for (const path of PATHS) {
    try {
      const input = path === 'list' ? plan.rows : plan.geojson
      const filters = getDatasetFilters(input as never, { includeEnum: true })
      observe(path, JSON.parse(JSON.stringify(filters)))
    } catch (e) {
      observe(`${path} error`, String(e))
    }
  }
}

// ---------------------------------------------------------------------------
// Check helpers
// ---------------------------------------------------------------------------

const filtersOf = (trace: readonly Observation[], path: Path) =>
  trace.find((o) => o.checkpoint === path)?.value as Filter[] | undefined

const errorOf = (trace: readonly Observation[], law: string): Verdict | undefined => {
  const error = trace.find((o) => o.checkpoint.endsWith(' error'))
  return error
    ? violation(error.checkpoint, `production threw: ${String(error.value)}`, law)
    : undefined
}

/** Runs `compare` on every owed column that `applies`, in both forms */
function eachColumn(
  trace: readonly Observation[],
  expected: Expected[],
  law: string,
  applies: (e: Expected) => boolean,
  compare: (path: Path, actual: Filter, e: Expected) => Verdict | undefined
): Verdict {
  const thrown = errorOf(trace, law)
  if (thrown) return thrown
  for (const path of PATHS) {
    const filters = filtersOf(trace, path) ?? []
    for (const e of expected.filter(applies)) {
      const actual = filters.find((f) => f.label === e.label)
      if (!actual) return violation(path, `no filter for field ${e.label}`, law)
      const verdict = compare(path, actual, e)
      if (verdict) return verdict
    }
  }
  return pass
}

const isNumeric = (e: Expected) => e.type === 'range' || e.type === 'coordinate'
const hasEnum = (e: Expected) => e.enum !== undefined || e.either !== undefined
const enumOf = (path: Path, actual: Filter, e: Expected, law: string) =>
  differs(`${path} ${e.label}`, law, actual.enum, e.enum, `enum of ${e.label}`)

// ---------------------------------------------------------------------------
// Reach: predicates over the plan
// ---------------------------------------------------------------------------

function reached(plan: Plan, _trace: readonly Observation[], expected: Expected[]): string[] {
  const states: string[] = []
  const values = (c: PlanColumn) => c.cells.filter((v): v is Value => typeof v === 'object')
  for (const c of plan.columns) {
    const e = expected.find((x) => x.label === c.raw)!
    const vs = values(c)
    if (e.type === 'none') {
      if (!vs.length) states.push('field with no values')
      else if (vs.some((v) => v.meaning.k === 'object')) states.push('object values')
      else states.push('booleans beside numbers')
      continue
    }
    const nums = vs.flatMap((v) => (v.meaning.k === 'number' ? [v.meaning.n] : []))
    if (isNumeric(e) && nums.includes(0) && hasEnum(e)) states.push('zero in a range')
    if (isNumeric(e) && nums.some((n) => n < 0) && hasEnum(e)) states.push('negative in a range')
    if (isNumeric(e) && vs.some((v) => typeof v.raw === 'string')) states.push('number strings')
    if (isNumeric(e) && vs.some((v) => v.meaning.k === 'nan')) states.push('NaN in a range')
    if (e.type === 'coordinate') states.push('coordinate column')
    if (e.type === 'timestamp' && hasEnum(e)) {
      const ms = vs.map((v) => (v.meaning as { ms: number }).ms)
      if (ms.some((m, i) => i > 0 && m < ms[i - 1])) states.push('dates out of order')
      for (const v of vs) {
        if (v.raw instanceof Date) states.push('Date objects')
        else if (/^\d{2}\/\d{2}\/\d{4}$/.test(String(v.raw))) states.push('dd/MM/yyyy dates')
        else if (/^\d{4}-\d{2}-\d{2} /.test(String(v.raw))) states.push('SQL dates')
        else if (/^[A-Z][a-z]{2}, /.test(String(v.raw))) states.push('RFC 2822 dates')
      }
    }
    if (e.type === 'boolean' && vs.every((v) => v.raw === false)) states.push('only false')
    if (e.type === 'boolean' && hasEnum(e)) states.push('true and false')
    if (e.type === 'string' && vs.every((v) => v.meaning.k === 'text') && hasEnum(e))
      states.push('names with numbers')
    if (e.type === 'string' && vs.some((v) => v.meaning.k !== 'text'))
      states.push('text mixed with numbers or dates')
    if (e.type === 'string' && e.either) states.push('exactly 100 strings')
    if (e.type === 'string' && e.enum?.[0] === EXCEEDED) states.push('over 100 strings')
    if (c.cells.includes('empty')) states.push('empty cells')
    if (c.cells[0] === 'absent') states.push('field missing from the first row')
    if (c.raw !== c.id) states.push('name changed by snake_case')
    if (!hasEnum(e)) states.push('one distinct value')
  }
  if (plan.rows.length === 0) states.push('no rows')
  if (plan.geojson.features.some((f) => (f as { properties: unknown }).properties === null))
    states.push('feature with null properties')
  return [...new Set(states)]
}

// ---------------------------------------------------------------------------
// Shared histories: one constructed history per state the laws depend on
// ---------------------------------------------------------------------------

const plain = (word: string): Name => ({ coord: null, words: [word], style: 'snake' })
const n = (v: number): Cell => ({ k: 'num', v, cents: false })
const s = (v: number): Cell => ({ k: 'numstr', v, cents: false })
const t = (word: string, num: number | null = null): Cell => ({ k: 'text', word, sep: ' ', n: num })
const d = (iso: string, fmt: Format): Cell => ({ k: 'date', s: Date.parse(iso) / 1000, fmt })
const b = (v: boolean): Cell => ({ k: 'bool', v })
const blank: Cell = { k: 'empty', form: 'blank' }
const col = (kind: Kind, nm: Name, cells: Cell[], lead = 0): Column => ({
  kind,
  name: nm,
  lead,
  head: cells[0],
  rest: cells.slice(1),
})
const only =
  (...columns: Column[]) =>
  (): History => ({ columns, nullProps: false })

const constructed = [
  {
    name: 'zero and negatives in a range',
    enters: ['zero in a range', 'negative in a range'],
    build: only(col('number', plain('depth'), [n(-3), n(0)])),
  },
  {
    name: 'zero is the minimum',
    enters: ['zero in a range'],
    build: only(col('number', plain('speed'), [n(0), n(5), n(10)])),
  },
  {
    name: 'integer strings',
    enters: ['number strings'],
    build: only(col('numeric', plain('catch'), [s(10), s(9), s(100)])),
  },
  {
    name: 'NaN beside numbers',
    enters: ['NaN in a range'],
    build: only(col('number', plain('gear'), [n(7), { k: 'nan' }, n(3)])),
  },
  {
    name: 'coordinate strings',
    enters: ['coordinate column', 'number strings'],
    build: only(col('numeric', { coord: 'lat', words: ['speed'], style: 'snake' }, [s(10), s(9)])),
  },
  {
    name: 'ISO dates out of order',
    enters: ['dates out of order'],
    build: only(
      col('date', plain('zone'), [d('2024-03-01', 'iso-date'), d('2024-01-01', 'iso-date')])
    ),
  },
  {
    name: 'Date objects',
    enters: ['Date objects'],
    build: only(col('date', plain('zone'), [d('2024-01-01', 'Date'), d('2024-02-01', 'Date')])),
  },
  {
    name: 'dd/MM/yyyy dates',
    enters: ['dd/MM/yyyy dates'],
    build: only(col('date', plain('zone'), [d('2024-12-25', 'slash'), d('2024-01-05', 'slash')])),
  },
  {
    name: 'SQL dates',
    enters: ['SQL dates'],
    build: only(
      col('date', plain('zone'), [
        d('2024-01-01T10:00:00Z', 'sql'),
        d('2024-01-02T23:30:00Z', 'sql'),
      ])
    ),
  },
  {
    name: 'RFC 2822 dates',
    enters: ['RFC 2822 dates'],
    build: only(
      col('date', plain('zone'), [
        d('2024-01-01T10:00:00Z', 'rfc'),
        d('2023-06-02T00:00:00Z', 'rfc'),
      ])
    ),
  },
  {
    name: 'only false',
    enters: ['only false'],
    build: only(col('bool', plain('ok'), [b(false), b(false)])),
  },
  {
    name: 'true and false',
    enters: ['true and false'],
    build: only(col('bool', plain('ok'), [b(true), b(false)])),
  },
  {
    name: 'vessel names',
    enters: ['names with numbers'],
    build: only(col('text', plain('vessel'), [t('Ocean', 1), t('Ocean', 2)])),
  },
  {
    name: 'text beside numbers and dates',
    enters: ['text mixed with numbers or dates'],
    build: only(col('text', plain('name'), [t('ES'), n(0), d('2024-01-01', 'iso-date')])),
  },
  {
    name: 'exactly 100 strings',
    enters: ['exactly 100 strings'],
    build: only(
      col(
        'text',
        plain('name'),
        Array.from({ length: 100 }, (_, i) => t('Vessel', i))
      )
    ),
  },
  {
    name: '101 strings',
    enters: ['over 100 strings'],
    build: only(
      col(
        'text',
        plain('name'),
        Array.from({ length: 101 }, (_, i) => t('Vessel', i))
      )
    ),
  },
  {
    name: 'empty strings and nulls',
    enters: ['empty cells'],
    build: only(
      col('number', plain('depth'), [n(5), blank, { k: 'empty', form: 'null' }, n(0)]),
      col('text', plain('flag'), [t('ES'), blank, t('FR')])
    ),
  },
  {
    name: 'field only in later rows',
    enters: ['field missing from the first row'],
    build: only(
      col('number', plain('depth'), [n(1)]),
      col('text', plain('flag'), [t('ES'), t('FR')], 2)
    ),
  },
  {
    name: 'names that snake_case changes',
    enters: ['name changed by snake_case'],
    build: only(
      col('number', { coord: null, words: ['speed', 'knots'], style: 'space' }, [n(1), n(2)]),
      col('bool', { coord: null, words: ['vessel', 'flag'], style: 'camel' }, [b(true), b(false)])
    ),
  },
  {
    name: 'one value',
    enters: ['one distinct value'],
    build: only(col('number', plain('depth'), [n(4), n(4)])),
  },
  {
    name: 'no rows',
    enters: ['no rows'],
    build: (): History => ({ columns: [], nullProps: false }),
  },
  {
    name: 'a field with only empty cells',
    enters: ['field with no values'],
    build: only(
      col('number', plain('depth'), [n(1), n(2)]),
      col('empty', plain('flag'), [blank, { k: 'empty', form: 'null' }])
    ),
  },
  {
    name: 'object values',
    enters: ['object values'],
    build: only(col('object', plain('gear'), [{ k: 'object', v: 1 }, n(0), b(false)])),
  },
  {
    name: 'booleans beside numbers',
    enters: ['booleans beside numbers'],
    build: only(col('boolnum', plain('ok'), [b(true), n(0), n(4)])),
  },
  {
    name: 'feature with null properties',
    enters: ['feature with null properties', 'field missing from the first row'],
    build: (): History => ({
      columns: [col('text', plain('flag'), [t('ES'), t('FR')], 1)],
      nullProps: true,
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

/** Replaces the filter for `label` in one form's observation */
const corruptFilter =
  (path: Path, label: string, change: (f: Filter) => Filter | undefined) =>
  (trace: readonly Observation[]) =>
    trace.map((o) =>
      o.checkpoint === path
        ? {
            ...o,
            value: (o.value as Filter[]).flatMap((f) =>
              f.label === label ? (change(f) ?? []) : [f]
            ),
          }
        : o
    )

const AUTHORITY_DECISION = 'Decision by José Ángel (GitHub j8seangel), 2026-12-15'

// ---------------------------------------------------------------------------
// Law 1: column type
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'dataset-filters-column-type',
  owns: ['src/schema/schema.ts#getDatasetFilters'],
  law: {
    statement:
      'For every column, the filter type is range (coordinate when the field is in the lat/lon list) when every value is a number or an integer/decimal string, boolean when every value is a boolean, timestamp when every value is a full date (a Date, or an ISO 8601, SQL, RFC 2822, dd/MM/yyyy or dd-MM-yyyy string), and string otherwise.',
    authority: `${AUTHORITY_DECISION}: only full dates make a timestamp column; integer strings make a range. README "Date Handling (ISO, SQL, RFC2822)"; schema.ts comment "As soon as we find a string, there are no compatibility with others"; the lat/lon list in guess-columns.ts.`,
    limits:
      'Columns mixing booleans with other values, or Date objects with text, are not generated; number strings in exponent or padded form are not generated.',
  },
  histories,
  resolve,
  reached,
  model,
  driver,
  check: (_plan, trace, expected) =>
    eachColumn(
      trace,
      expected,
      'column type',
      (e) => e.type !== 'none',
      (path, actual, e) =>
        differs(`${path} ${e.label}`, 'column type', actual.type, e.type, `type of ${e.label}`)
    ),
  calibrations: [
    {
      name: 'integer strings read as dates',
      law: 'column type',
      history: { constructed: 'integer strings' },
      corrupt: corruptFilter('list', 'catch', (f) => ({ ...f, type: 'timestamp' })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 2: range enum
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'dataset-filters-range-enum',
  owns: ['src/schema/schema.ts#getDatasetFilters'],
  law: {
    statement:
      'For every range or coordinate column with two or more distinct values, enum is [min, max] of its numbers, 0 and negatives included, NaN left out.',
    authority: `${AUTHORITY_DECISION}: 0 and false are values. schema.ts builds the range as [min, max]; the upload UI offers a range only for a two-entry enum (datasets-upload.hooks.tsx).`,
    limits: 'Numbers are whole or in hundredths within ±1000.',
  },
  histories,
  resolve,
  reached,
  model,
  driver,
  check: (_plan, trace, expected) =>
    eachColumn(
      trace,
      expected,
      'range enum',
      (e) => isNumeric(e) && hasEnum(e),
      (path, actual, e) => enumOf(path, actual, e, 'range enum')
    ),
  calibrations: [
    {
      name: 'zero left out of the range',
      law: 'range enum',
      history: { constructed: 'zero is the minimum' },
      corrupt: corruptFilter('geojson', 'speed', (f) => ({ ...f, enum: [5, 10] })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 3: timestamp enum
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'dataset-filters-timestamp-enum',
  owns: ['src/schema/schema.ts#getDatasetFilters'],
  law: {
    statement:
      'For every timestamp column with two or more distinct values, enum is [earliest, latest] in epoch ms, with a time that carries no zone read as UTC.',
    authority: `${AUTHORITY_DECISION}: a timestamp enum runs earliest to latest. UTC as the lib's getUTCDate reads dates.`,
    limits:
      'Times between 1990 and 2035, whole seconds. Two Date objects with the same time count as two values.',
  },
  histories,
  resolve,
  reached,
  model,
  driver,
  check: (_plan, trace, expected) =>
    eachColumn(
      trace,
      expected,
      'timestamp enum',
      (e) => e.type === 'timestamp' && hasEnum(e),
      (path, actual, e) => enumOf(path, actual, e, 'timestamp enum')
    ),
  calibrations: [
    {
      name: 'dates in file order',
      law: 'timestamp enum',
      history: { constructed: 'ISO dates out of order' },
      corrupt: corruptFilter('list', 'zone', (f) => ({
        ...f,
        enum: [...(f.enum ?? [])].reverse(),
      })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 4: boolean enum
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'dataset-filters-boolean-enum',
  owns: ['src/schema/schema.ts#getDatasetFilters'],
  law: {
    statement:
      'Every boolean column has a filter, an all-false one too, with enum [true, false] when both values appear.',
    authority: `${AUTHORITY_DECISION}: an all-false column still has a filter. schema.ts sets [true, false] for boolean columns.`,
    limits: 'Booleans mixed with other values are not generated.',
  },
  histories,
  resolve,
  reached,
  model,
  driver,
  check: (_plan, trace, expected) =>
    eachColumn(
      trace,
      expected,
      'boolean enum',
      (e) => e.type === 'boolean',
      (path, actual, e) => enumOf(path, actual, e, 'boolean enum')
    ),
  calibrations: [
    {
      name: 'an all-false column dropped',
      law: 'boolean enum',
      history: { constructed: 'only false' },
      corrupt: corruptFilter('list', 'ok', () => undefined),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 5: string enum
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'dataset-filters-string-enum',
  owns: ['src/schema/schema.ts#getDatasetFilters'],
  law: {
    statement:
      "For every string column with two or more distinct values, enum is those values as strings in first-seen order when there are fewer than 100, and ['maximum values exceeded'] when there are more than 100; at exactly 100 either is accepted.",
    authority: `${AUTHORITY_DECISION}: either enum is accepted at exactly 100 values; '' is an empty cell. MAX_FILTERS_ENUM_VALUES and the tooltip "too many unique values ({{max}}+)".`,
    limits: 'maxFilterEnumValues is not varied.',
  },
  histories,
  resolve,
  reached,
  model,
  driver,
  check: (_plan, trace, expected) =>
    eachColumn(
      trace,
      expected,
      'string enum',
      (e) => e.type === 'string' && hasEnum(e),
      (path, actual, e) => {
        if (!e.either) return enumOf(path, actual, e, 'string enum')
        const ok = e.either.some(
          (allowed) => differs(path, 'string enum', actual.enum, allowed) === undefined
        )
        return ok
          ? undefined
          : violation(
              `${path} ${e.label}`,
              `enum of ${e.label} is neither allowed answer`,
              'string enum',
              { actual: actual.enum, expected: e.either }
            )
      }
    ),
  calibrations: [
    {
      name: 'a name left out',
      law: 'string enum',
      history: { constructed: 'vessel names' },
      corrupt: corruptFilter('geojson', 'vessel', (f) => ({ ...f, enum: f.enum?.slice(1) })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 6: same rows, same filters
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'dataset-filters-same-rows',
  owns: ['src/schema/schema.ts#getDatasetFilters'],
  law: {
    statement:
      'For every set of rows, the list form and the GeoJSON form give the same filters: one per typed field in first-seen order, id the field in snake_case, label the field name, enabled false.',
    authority:
      'getDatasetFilters takes both forms for the same upload flow (datasets-upload.utils.ts, getBaseDatasetMetadata); approved by José Ángel (GitHub j8seangel), 2026-12-15.',
    limits:
      'The coordinateProperties field, whose id differs between the forms until the API standardizes names, is not generated.',
  },
  histories,
  resolve,
  reached,
  model,
  driver,
  check: (_plan, trace, expected) => {
    const law = 'same rows'
    const thrown = errorOf(trace, law)
    if (thrown) return thrown
    const owed = expected
      .filter((e) => e.type !== 'none')
      .map((e) => ({ id: e.id, label: e.label, enabled: false }))
    for (const path of PATHS) {
      const actual = (filtersOf(trace, path) ?? []).map((f) => ({
        id: f.id,
        label: f.label,
        enabled: f.enabled,
      }))
      const verdict = differs(path, law, actual, owed, 'fields, ids, labels or order')
      if (verdict) return verdict
    }
    return (
      differs(
        'geojson',
        law,
        filtersOf(trace, 'geojson'),
        filtersOf(trace, 'list'),
        'the two forms differ'
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'a GeoJSON id left unsnaked',
      law: 'same rows',
      history: { constructed: 'names that snake_case changes' },
      corrupt: corruptFilter('geojson', 'Speed Knots', (f) => ({ ...f, id: 'Speed Knots' })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 8: untyped fields
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'dataset-filters-untyped-fields',
  owns: ['src/schema/schema.ts#getDatasetFilters'],
  law: {
    statement:
      'For every field with no values, or whose values hold no string and are neither all booleans, all numbers nor all full dates (objects, booleans beside numbers), there is no filter in either form.',
    authority: `${AUTHORITY_DECISION}: a field with no inferable type has no filter.`,
    limits: 'Array values are not generated: the collection flattens them into the column.',
  },
  histories,
  resolve,
  reached,
  model,
  driver,
  check: (_plan, trace, expected) => {
    const law = 'untyped fields'
    const thrown = errorOf(trace, law)
    if (thrown) return thrown
    for (const path of PATHS) {
      const filters = filtersOf(trace, path) ?? []
      for (const e of expected.filter((x) => x.type === 'none')) {
        const actual = filters.find((f) => f.label === e.label)
        if (actual) {
          return violation(
            `${path} ${e.label}`,
            `field ${e.label} has a ${actual.type} filter`,
            law,
            {
              actual,
              expected: 'no filter',
            }
          )
        }
      }
    }
    return pass
  },
  calibrations: [
    {
      name: 'object values shown as text',
      law: 'untyped fields',
      history: { constructed: 'object values' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'list'
            ? {
                ...o,
                value: [
                  ...(o.value as Filter[]),
                  { id: 'gear', label: 'gear', type: 'string', enabled: false },
                ],
              }
            : o
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 7: no throw
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'dataset-filters-no-throw',
  owns: ['src/schema/schema.ts#getDatasetFilters'],
  law: {
    statement:
      'For every list or FeatureCollection, the empty ones and features with null properties included, getDatasetFilters returns.',
    authority:
      'Approved by José Ángel (GitHub j8seangel), 2026-12-15: the call returns filters for valid input.',
    limits: 'List rows are objects; a null row is not valid input.',
  },
  histories,
  resolve,
  reached,
  model,
  driver,
  check: (_plan, trace) => errorOf(trace, 'no throw') ?? pass,
  calibrations: [
    {
      name: 'a throw on no rows',
      law: 'no throw',
      history: { constructed: 'no rows' },
      corrupt: (trace) => [...trace, { checkpoint: 'list error', value: 'TypeError' }],
    },
  ],
})

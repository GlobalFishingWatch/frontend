/*
This oracle owns the SQL `filters` query that `getDataviewSqlFiltersResolved(dataview)` builds from
a dataview's selected filters and its datasets' filter schemas, checked on the string it returns.
It owns `src/resolve-dataviews.ts#getDataviewSqlFiltersResolved`.

```ts
getDataviewSqlFiltersResolved({ config: { filters: { flag: ['ESP', 'FRA'] } } }) // → flag IN ('ESP', 'FRA')
getDataviewSqlFiltersResolved({ …flag: ['ESP'], filterOperators: { flag: 'exclude' } }) // → (flag IS NULL OR flag NOT IN ('ESP'))
getDataviewSqlFiltersResolved({ …speed: ['2', '8'] }) // → speed >= 2 AND speed <= 8, when its schema is range [0, 10]
getDataviewSqlFiltersResolved({ …n: ['5', '7'] }) // → n > 5, when its schema is a number with operation gt
getDataviewSqlFiltersResolved({ datasets: [events with duration range [2, 48]] }) // → duration >= 2
```

What does `flag: ["Côte d'Ivoire"]` send? Wrapping each value in quotes gives
`flag IN ('Côte d'Ivoire')`: the API reads the value `Côte d` and then garbage. A value is promised
back as one literal equal to it, so a quote inside it is doubled, as standard SQL writes it, and a
backslash stays an ordinary character.

Three parts make the query. The selection: `datasetsConfig` filters merged with `config.filters`,
where `config` wins; `vessel-groups`, a missing value and an empty list select nothing. The schema:
the dataset filter with the same id decides the clause: a range gives bounds, a number with an
operation gives one comparison, anything else gives a membership list. The floor: an events dataset
whose `duration` schema is a range always sends its minimum.

- membership: for every selected filter, other than `vessel-groups`, that is not a range and not
  an operation, the output has one clause, and each selected value appears as exactly one literal
  equal to it. Include gives `IN`; exclude gives `(col IS NULL OR col NOT IN (…))`. Values are bare
  numbers only when all are numeric (a plain decimal: optional `-`, digits, an optional fraction)
  and the schema type is not `string`. In a user dataset a column name with `_` is double-quoted.
- range: for every range filter, a bound equal to the schema's extreme is left out, the full range
  gives no clause, and a user dataset quotes the values.
- operation: for every number filter whose schema has an operation and whose values are all
  numeric, the output is `col op firstValue`, with `>`, `<`, `>=`, `<=` for gt, lt, gte, lte.
- duration floor: for every dataview with an events dataset whose `duration` schema is a range,
  `duration >= enum[0]` is added.

Authority: `FILTER_OPERATOR_SQL`; the code comments on BigQuery nulls, on user-context quoting, on
"Full range selected, nothing to filter" and on the duration floor; `resolve-dataviews.spec.ts`;
decisions by Jose Angel (GitHub j8seangel), 2026-12-17: literals use standard SQL escaping; an
empty selection gives no clause; `config.filters` wins over `datasetsConfig` filters.

How the oracle knows: the check reads the SQL back with its own tokenizer into clauses of
(column, operator, literals), so a quoting bug shows up as a value that changed or as text that
does not parse. Each law compares the clauses on its own columns, as multisets: clause order and
literal order are free. Membership also rejects a clause on a column nothing selected. Histories
draw schemas, values (text with quotes, backslashes, `"`, `AND`, brackets, non-ASCII, and numeric
strings), operators, user or not, and where each filter is placed, over seven column names.

Limits: each filter id is declared by at most one dataset, and there is one events dataset at most;
range filters are a pair of numbers inside the enum's span (an enum may be missing or empty: then
it has no extremes, so both bounds are sent, and an events duration range sends no floor); filter values are strings, as the URL
reads them; column names are the pool's (letters, `_`, `-`); only one `datasetsConfig` entry
carries filters.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import { DatasetTypes, DataviewCategory } from '@globalfishingwatch/api-types'

import { getDataviewSqlFiltersResolved } from './resolve-dataviews'
import type { UrlDataviewInstance } from './types'

const SEED = 20261215

const KEYS = [
  'flag',
  'gear_type',
  'speed',
  'fishing_hours',
  'duration',
  'zz',
  'vessel-groups',
] as const
type Key = (typeof KEYS)[number]
const OPERATIONS = ['gt', 'lt', 'gte', 'lte'] as const
type Operation = (typeof OPERATIONS)[number]
const KINDS = ['none', 'string', 'number', 'op', 'range'] as const

type SchemaHistory = {
  kind: (typeof KINDS)[number]
  op: Operation
  enumLo: number
  enumSpan: number
  enumMid: boolean
  enumShape: 'given' | 'missing' | 'empty'
}
type EntryHistory = {
  schema: SchemaHistory
  inEvents: boolean
  selected: boolean
  values: string[]
  scalar: boolean
  lo: number
  hi: number
  decimals: boolean
  operator: 'default' | 'include' | 'exclude'
  place: 'config' | 'datasetsConfig' | 'both'
}
type History = {
  datasets: boolean
  user: boolean
  events: boolean
  eventsFirst: boolean
  entries: Record<Key, EntryHistory>
}

type Schema = { type: 'string' | 'number' | 'range'; operation?: Operation; enum?: number[] }
type FilterPlan = {
  key: Key
  schema?: Schema
  inEvents: boolean
  selection?: string | string[]
  place: EntryHistory['place']
  operator?: 'include' | 'exclude'
}
type Plan = {
  datasets: boolean
  user: boolean
  events: boolean
  eventsFirst: boolean
  filters: FilterPlan[]
}

// ─── Histories ───────────────────────────────────────────────────────────────

const integerString = fc.integer({ min: -99, max: 99 }).map(String, (s) => {
  if (typeof s === 'string' && String(Number(s)) === s && Number.isInteger(Number(s)))
    return Number(s)
  throw new Error('not an integer string')
})
const valueArb = fc.oneof(
  integerString,
  fc.constantFrom('-0', '.5', '2.25', '5.', '+1', '1e3', '0x10'),
  fc.string({ unit: 'grapheme', maxLength: 8 }),
  fc.constantFrom("Côte d'Ivoire", "it''s", 'a\\', "a\\'", 'x"y', ' AND ', '(1, 2)', "O'Brien")
)
const entryArb: fc.Arbitrary<EntryHistory> = fc.record({
  schema: fc.record({
    kind: fc.constantFrom(...KINDS),
    op: fc.constantFrom(...OPERATIONS),
    enumLo: fc.integer({ min: -5, max: 5 }),
    enumSpan: fc.integer({ min: 1, max: 20 }),
    enumMid: fc.boolean(),
    enumShape: fc.oneof(
      { weight: 4, arbitrary: fc.constant('given' as const) },
      fc.constantFrom('missing' as const, 'empty' as const)
    ),
  }),
  inEvents: fc.boolean(),
  selected: fc.boolean(),
  values: fc.array(valueArb, { maxLength: 3 }),
  scalar: fc.boolean(),
  lo: fc.integer({ min: 0, max: 4 }),
  hi: fc.integer({ min: 0, max: 4 }),
  decimals: fc.boolean(),
  operator: fc.constantFrom('default', 'include', 'exclude'),
  place: fc.constantFrom('config', 'datasetsConfig', 'both'),
})
const historyArb: fc.Arbitrary<History> = fc.record({
  datasets: fc.oneof({ weight: 4, arbitrary: fc.constant(true) }, fc.constant(false)),
  user: fc.boolean(),
  events: fc.boolean(),
  eventsFirst: fc.boolean(),
  entries: fc.record(
    Object.fromEntries(KEYS.map((key) => [key, entryArb])) as Record<
      Key,
      fc.Arbitrary<EntryHistory>
    >
  ),
})

const enumOf = ({ enumLo, enumSpan, enumMid, enumShape }: SchemaHistory) =>
  enumShape === 'missing'
    ? undefined
    : enumShape === 'empty'
      ? []
      : enumMid
        ? [enumLo, enumLo + enumSpan / 2, enumLo + enumSpan]
        : [enumLo, enumLo + enumSpan]

const schemaOf = (s: SchemaHistory): Schema | undefined =>
  s.kind === 'none'
    ? undefined
    : s.kind === 'string'
      ? { type: 'string' }
      : s.kind === 'number'
        ? { type: 'number' }
        : s.kind === 'op'
          ? { type: 'number', operation: s.op }
          : { type: 'range', ...(s.enumShape !== 'missing' && { enum: enumOf(s) }) }

/** A range pick i of 0..4 is a point of the enum's span; 0 is its min and 4 its max exactly. */
const rangePick = (s: SchemaHistory, i: number, decimals: boolean) => {
  const value = i === 4 ? s.enumLo + s.enumSpan : s.enumLo + (s.enumSpan * i) / 4
  return decimals ? value.toFixed(2) : String(value)
}

// Legality: vessel-groups has no schema, and nothing has one without datasets; a range selection
// is a pair inside the enum's span, low first
const resolve = (history: History): Plan => ({
  datasets: history.datasets,
  user: history.user,
  events: history.datasets && history.events,
  eventsFirst: history.eventsFirst,
  filters: KEYS.map((key) => {
    const e = history.entries[key]
    const schema = key === 'vessel-groups' || !history.datasets ? undefined : schemaOf(e.schema)
    const selection = !e.selected
      ? undefined
      : schema?.type === 'range'
        ? [
            rangePick(e.schema, Math.min(e.lo, e.hi), e.decimals),
            rangePick(e.schema, Math.max(e.lo, e.hi), e.decimals),
          ]
        : e.scalar
          ? (e.values[0] ?? '')
          : e.values
    return {
      key,
      schema,
      inEvents: history.datasets && history.events && e.inEvents,
      selection,
      place: e.place,
      operator: e.operator === 'default' ? undefined : e.operator,
    }
  }),
})

// ─── Model ───────────────────────────────────────────────────────────────────

/** A plain decimal: optional `-`, digits, an optional fraction (membership law) */
const NUMERIC = /^-?\d*\.?\d+$/
const SQL_OPERATION: Record<Operation, string> = { gt: '>', lt: '<', gte: '>=', lte: '<=' }

type Lit = { quoted: boolean; text: string }
type Atom = {
  col: string
  colQuoted: boolean
  kind: 'in' | 'notin' | 'cmp'
  op?: string
  lits: Lit[]
}
type KeyedAtom = { col: string; key: string }
type Expected = {
  atoms: KeyedAtom[]
  columns: { membership: string[]; range: string[]; operation: string[]; floor: string[] }
}

/** Literals compare by meaning: text for a quoted literal, the number for a bare one */
const memberLit = ({ quoted, text }: Lit) =>
  quoted ? `s:${text}` : NUMERIC.test(text) ? `n:${Number(text)}` : `w:${text}`
const cmpLit = ({ quoted, text }: Lit) => `${quoted ? 'q' : 'b'}:${Number(text)}`

const atomKey = (a: Atom): KeyedAtom => ({
  col: a.col,
  key: JSON.stringify([
    a.kind,
    a.col,
    a.colQuoted,
    a.op ?? '',
    a.lits.map(a.kind === 'cmp' ? cmpLit : memberLit).sort(),
  ]),
})

const valuesOf = (selection: FilterPlan['selection']): string[] =>
  Array.isArray(selection) ? selection : selection ? [selection] : []

const model = (plan: Plan): Expected => {
  const expected: Expected = {
    atoms: [],
    columns: { membership: [], range: [], operation: [], floor: [] },
  }
  for (const f of plan.filters) {
    if (f.key === 'vessel-groups') continue
    // f.selection is what config holds; datasetsConfig only holds a decoy when both are set
    // (config wins, decision 2026-12-17)
    const values = valuesOf(f.selection)
    // empty selection gives no clause (decision 2026-12-17)
    if (!values.length) continue
    const col = { col: f.key, colQuoted: plan.user && f.key.includes('_') }
    const numeric = values.every((v) => NUMERIC.test(v))
    if (f.schema?.type === 'range') {
      expected.columns.range.push(f.key)
      const enumValues = f.schema.enum ?? []
      const [low, high] = [values[0], values[values.length - 1]]
      const lit = (text: string): Lit => ({ quoted: plan.user, text })
      if (Number(low) !== enumValues[0])
        expected.atoms.push(atomKey({ ...col, kind: 'cmp', op: '>=', lits: [lit(low)] }))
      if (Number(high) !== enumValues[enumValues.length - 1])
        expected.atoms.push(atomKey({ ...col, kind: 'cmp', op: '<=', lits: [lit(high)] }))
    } else if (f.schema?.type === 'number' && f.schema.operation && numeric) {
      expected.columns.operation.push(f.key)
      const op = SQL_OPERATION[f.schema.operation]
      expected.atoms.push(
        atomKey({ ...col, kind: 'cmp', op, lits: [{ quoted: false, text: values[0] }] })
      )
    } else {
      expected.columns.membership.push(f.key)
      const bare = numeric && f.schema?.type !== 'string'
      expected.atoms.push(
        atomKey({
          ...col,
          kind: f.operator === 'exclude' ? 'notin' : 'in',
          lits: values.map((text) => ({ quoted: !bare, text })),
        })
      )
    }
  }
  const duration = plan.filters.find((f) => f.key === 'duration')
  if (duration?.inEvents && duration.schema?.type === 'range' && duration.schema.enum?.length) {
    expected.columns.floor.push('duration')
    expected.atoms.push(
      atomKey({
        col: 'duration',
        colQuoted: false,
        kind: 'cmp',
        op: '>=',
        lits: [{ quoted: false, text: String(duration.schema.enum[0]) }],
      })
    )
  }
  return expected
}

// ─── Reader: the SQL back into clauses, standard SQL quoting ───────────────────

type Token = { t: 'str' | 'id' | 'word' | 'p'; v: string }

const tokenize = (sql: string): Token[] | string => {
  const tokens: Token[] = []
  let i = 0
  while (i < sql.length) {
    const c = sql[i]
    if (/\s/.test(c)) {
      i++
    } else if (c === "'" || c === '"') {
      let text = ''
      i++
      for (;;) {
        if (i >= sql.length) return `unterminated ${c} literal`
        if (sql[i] === c && sql[i + 1] === c) {
          text += c
          i += 2
        } else if (sql[i] === c) {
          i++
          break
        } else text += sql[i++]
      }
      tokens.push({ t: c === "'" ? 'str' : 'id', v: text })
    } else if ('(),'.includes(c)) {
      tokens.push({ t: 'p', v: c })
      i++
    } else if (c === '>' || c === '<') {
      const op = sql[i + 1] === '=' ? `${c}=` : c
      tokens.push({ t: 'p', v: op })
      i += op.length
    } else {
      const word = /^[A-Za-z0-9_.-]+/.exec(sql.slice(i))?.[0]
      if (!word) return `unexpected character ${JSON.stringify(c)} at ${i}`
      tokens.push({ t: 'word', v: word })
      i += word.length
    }
  }
  return tokens
}

const KEYWORDS = new Set(['AND', 'OR', 'IN', 'NOT', 'IS', 'NULL'])

const parseSql = (sql: string): { atoms: Atom[] } | { error: string } => {
  const tokens = tokenize(sql)
  if (typeof tokens === 'string') return { error: tokens }
  let i = 0
  const fail = (what: string) => {
    throw new Error(`expected ${what} at token ${i} (${JSON.stringify(tokens[i]?.v ?? 'end')})`)
  }
  const isWord = (v: string) => tokens[i]?.t === 'word' && tokens[i].v === v
  const word = (v: string) => (isWord(v) ? i++ : fail(v))
  const punct = (v: string) => (tokens[i]?.t === 'p' && tokens[i].v === v ? i++ : fail(v))
  const column = () => {
    const tok = tokens[i]
    if (tok?.t === 'id') return (i++, { col: tok.v, colQuoted: true })
    if (tok?.t === 'word' && !KEYWORDS.has(tok.v)) return (i++, { col: tok.v, colQuoted: false })
    return fail('a column')
  }
  const literal = (): Lit => {
    const tok = tokens[i]
    if (tok?.t === 'str') return (i++, { quoted: true, text: tok.v })
    if (tok?.t === 'word' && !KEYWORDS.has(tok.v)) return (i++, { quoted: false, text: tok.v })
    return fail('a literal')
  }
  const list = () => {
    punct('(')
    const lits = [literal()]
    while (tokens[i]?.t === 'p' && tokens[i].v === ',') {
      i++
      lits.push(literal())
    }
    punct(')')
    return lits
  }
  const atom = (): Atom => {
    if (tokens[i]?.t === 'p' && tokens[i].v === '(') {
      i++
      const col = column()
      word('IS')
      word('NULL')
      word('OR')
      const again = column()
      if (again.col !== col.col || again.colQuoted !== col.colQuoted) fail(`column ${col.col}`)
      word('NOT')
      word('IN')
      const lits = list()
      punct(')')
      return { ...col, kind: 'notin', lits }
    }
    const col = column()
    if (isWord('IN')) {
      i++
      return { ...col, kind: 'in', lits: list() }
    }
    const tok = tokens[i]
    if (tok?.t === 'p' && ['>', '<', '>=', '<='].includes(tok.v)) {
      i++
      return { ...col, kind: 'cmp', op: tok.v, lits: [literal()] }
    }
    return fail('IN or a comparison')
  }
  try {
    const atoms: Atom[] = []
    if (!tokens.length) return { atoms }
    atoms.push(atom())
    while (i < tokens.length) {
      word('AND')
      atoms.push(atom())
    }
    return { atoms }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

// ─── Driver ──────────────────────────────────────────────────────────────────

const schemaEntry = (f: FilterPlan) => ({ id: f.key, label: f.key, ...f.schema })

const dataviewOf = (plan: Plan): UrlDataviewInstance => {
  const declared = plan.filters.filter((f) => f.schema)
  const fourwings = {
    id: 'fourwings-dataset',
    type: DatasetTypes.Fourwings,
    filters: { fourwings: declared.filter((f) => !f.inEvents).map(schemaEntry) },
  }
  const events = {
    id: 'events-dataset',
    type: DatasetTypes.Events,
    filters: { events: declared.filter((f) => f.inEvents).map(schemaEntry) },
  }
  const datasets = !plan.events
    ? [fourwings]
    : plan.eventsFirst
      ? [events, fourwings]
      : [fourwings, events]
  const selected = plan.filters.filter((f) => f.selection !== undefined)
  const configFilters = Object.fromEntries(
    selected.filter((f) => f.place !== 'datasetsConfig').map((f) => [f.key, f.selection])
  )
  // 'both' puts a decoy in datasetsConfig that config must override
  const datasetsConfigFilters = Object.fromEntries(
    selected
      .filter((f) => f.place !== 'config')
      .map((f) => [f.key, f.place === 'both' ? ['DECOY'] : f.selection])
  )
  const filterOperators = Object.fromEntries(
    plan.filters.filter((f) => f.operator).map((f) => [f.key, f.operator])
  )
  const config = {
    ...(Object.keys(configFilters).length && { filters: configFilters }),
    ...(Object.keys(filterOperators).length && { filterOperators }),
  }
  return {
    id: 'dataview',
    category: plan.user ? DataviewCategory.User : DataviewCategory.Activity,
    ...(plan.datasets && { datasets }),
    ...(Object.keys(datasetsConfigFilters).length && {
      datasetsConfig: [
        { datasetId: 'other-dataset', params: [], endpoint: 'x' },
        {
          datasetId: 'fourwings-dataset',
          params: [],
          endpoint: 'x',
          filters: datasetsConfigFilters,
        },
      ],
    }),
    ...(Object.keys(config).length && { config }),
  } as unknown as UrlDataviewInstance
}

const driver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  try {
    observe('sql', getDataviewSqlFiltersResolved(dataviewOf(plan)))
  } catch (error) {
    observe('sql', { thrown: error instanceof Error ? error.message : String(error) })
  }
}

// ─── Check ───────────────────────────────────────────────────────────────────

type LawColumns = keyof Expected['columns']

/**
 * Each law reads the whole SQL back and compares the clauses on its own columns with the model,
 * as multisets. Membership owns the rest of the output: a throw, text that does not read back as
 * clauses, and a clause on a column that no law expects. The other laws judge only what reads back.
 */
const checkLaw =
  (law: string, columns: LawColumns, ownsTheRest = false) =>
  (_plan: Plan, observations: readonly Observation[], expected: Expected): Verdict => {
    const sql = observations.find((o) => o.checkpoint === 'sql')?.value
    if (typeof sql !== 'string')
      return ownsTheRest ? violation('sql', `got ${JSON.stringify(sql)}`, law) : pass
    const parsed = parseSql(sql)
    if ('error' in parsed)
      return ownsTheRest ? violation('sql', `${parsed.error} in ${JSON.stringify(sql)}`, law) : pass
    const actual = parsed.atoms.map(atomKey)
    const own = new Set(expected.columns[columns])
    const pick = (atoms: KeyedAtom[]) =>
      atoms
        .filter((a) => own.has(a.col))
        .map((a) => a.key)
        .sort()
    const diff = differs('sql', law, pick(actual), pick(expected.atoms))
    if (diff) return diff
    if (ownsTheRest) {
      const known = new Set(Object.values(expected.columns).flat())
      const stray = actual.find((a) => !known.has(a.col))
      if (stray) return violation('sql', `clause on unselected column: ${stray.key}`, law)
    }
    return pass
  }

// ─── Reach ───────────────────────────────────────────────────────────────────

const STATES = [
  'include',
  'exclude',
  'bare numbers',
  'numbers quoted under a string schema',
  'quote in a value',
  'backslash in a value',
  'user column quoted',
  'config wins',
  'datasetsConfig only',
  'scalar value',
  'empty selection',
  'vessel-groups',
  'range both bounds',
  'range low only',
  'range high only',
  'range full',
  'user range',
  'operation gt',
  'operation lt',
  'operation gte',
  'operation lte',
  'operation with text values',
  'floor',
  'floor with a duration range',
  'range without extremes',
  'duration range without enum',
  'no datasets',
  'no config',
] as const

const reached = (plan: Plan): string[] => {
  const states = new Set<string>()
  if (!plan.datasets) states.add('no datasets')
  if (
    plan.filters.every(
      (f) => (f.selection === undefined || f.place === 'datasetsConfig') && !f.operator
    )
  )
    states.add('no config')
  for (const f of plan.filters) {
    const values = valuesOf(f.selection)
    if (f.selection === undefined) continue
    if (!values.length) states.add('empty selection')
    if (!values.length) continue
    if (f.key === 'vessel-groups') {
      states.add('vessel-groups')
      continue
    }
    if (f.place === 'both') states.add('config wins')
    if (f.place === 'datasetsConfig') states.add('datasetsConfig only')
    if (!Array.isArray(f.selection)) states.add('scalar value')
    if (plan.user && f.key.includes('_')) states.add('user column quoted')
    const numeric = values.every((v) => NUMERIC.test(v))
    if (f.schema?.type === 'range') {
      const e = f.schema.enum ?? []
      if (!e.length) states.add('range without extremes')
      const low = Number(values[0]) !== e[0]
      const high = Number(values[1]) !== e[e.length - 1]
      states.add(
        low && high
          ? 'range both bounds'
          : low
            ? 'range low only'
            : high
              ? 'range high only'
              : 'range full'
      )
      if (plan.user && (low || high)) states.add('user range')
    } else if (f.schema?.type === 'number' && f.schema.operation) {
      states.add(numeric ? `operation ${f.schema.operation}` : 'operation with text values')
    } else {
      states.add(f.operator === 'exclude' ? 'exclude' : 'include')
      if (numeric && f.schema?.type !== 'string') states.add('bare numbers')
      if (numeric && f.schema?.type === 'string') states.add('numbers quoted under a string schema')
      if (values.some((v) => v.includes("'"))) states.add('quote in a value')
      if (values.some((v) => v.includes('\\'))) states.add('backslash in a value')
    }
  }
  const duration = plan.filters.find((f) => f.key === 'duration')
  if (duration?.inEvents && duration.schema?.type === 'range' && !duration.schema.enum?.length)
    states.add('duration range without enum')
  if (duration?.inEvents && duration.schema?.type === 'range' && duration.schema.enum?.length) {
    states.add('floor')
    if (valuesOf(duration.selection).length) states.add('floor with a duration range')
  }
  return [...states]
}

// ─── Constructed histories ───────────────────────────────────────────────────

const NONE: SchemaHistory = {
  kind: 'none',
  op: 'gt',
  enumLo: 0,
  enumSpan: 10,
  enumMid: false,
  enumShape: 'given',
}
const entry = (e: Partial<EntryHistory> = {}): EntryHistory => ({
  schema: NONE,
  inEvents: false,
  selected: false,
  values: [],
  scalar: false,
  lo: 0,
  hi: 4,
  decimals: false,
  operator: 'default',
  place: 'config',
  ...e,
})
const history = (
  entries: Partial<Record<Key, Partial<EntryHistory>>>,
  h: Partial<Omit<History, 'entries'>> = {}
): History => ({
  datasets: true,
  user: false,
  events: false,
  eventsFirst: false,
  ...h,
  entries: Object.fromEntries(KEYS.map((k) => [k, entry(entries[k])])) as Record<Key, EntryHistory>,
})
const STRING: SchemaHistory = { ...NONE, kind: 'string' }
const RANGE: SchemaHistory = { ...NONE, kind: 'range' }
const op = (o: Operation): SchemaHistory => ({ ...NONE, kind: 'op', op: o })

const constructed: { name: string; enters: string[]; build: () => History }[] = [
  {
    name: 'include',
    enters: ['include'],
    build: () => history({ flag: { schema: STRING, selected: true, values: ['ESP', 'FRA'] } }),
  },
  {
    name: 'exclude',
    enters: ['exclude'],
    build: () =>
      history({ flag: { schema: STRING, selected: true, values: ['ESP'], operator: 'exclude' } }),
  },
  {
    name: 'bare numbers',
    enters: ['bare numbers'],
    build: () => history({ zz: { selected: true, values: ['1', '-0', '.5'] } }),
  },
  {
    name: 'numbers quoted under a string schema',
    enters: ['numbers quoted under a string schema'],
    build: () => history({ flag: { schema: STRING, selected: true, values: ['1', '2'] } }),
  },
  {
    // The defect: the quote ended the literal
    name: 'quote in a value',
    enters: ['quote in a value', 'scalar value'],
    build: () =>
      history({
        flag: { schema: STRING, selected: true, scalar: true, values: ["Côte d'Ivoire"] },
      }),
  },
  {
    name: 'backslash in a value',
    enters: ['backslash in a value', 'quote in a value'],
    build: () => history({ flag: { selected: true, values: ['a\\', "a\\'"] } }),
  },
  {
    name: 'user column quoted',
    enters: ['user column quoted', 'user range'],
    build: () =>
      history(
        {
          gear_type: { schema: STRING, selected: true, values: ['trawlers'] },
          fishing_hours: { schema: RANGE, selected: true, lo: 1, hi: 3 },
        },
        { user: true }
      ),
  },
  {
    name: 'config wins',
    enters: ['config wins', 'datasetsConfig only'],
    build: () =>
      history({
        flag: { schema: STRING, selected: true, values: ['ESP'], place: 'both' },
        gear_type: {
          schema: STRING,
          selected: true,
          values: ['trawlers'],
          place: 'datasetsConfig',
        },
      }),
  },
  {
    name: 'empty selection',
    enters: ['empty selection', 'vessel-groups'],
    build: () =>
      history({
        flag: { schema: STRING, selected: true, values: [] },
        zz: { selected: true, scalar: true, values: [] },
        'vessel-groups': { selected: true, values: ['group-1'] },
      }),
  },
  {
    name: 'range',
    enters: ['range both bounds', 'range low only', 'range high only', 'range full'],
    build: () =>
      history({
        speed: { schema: RANGE, selected: true, lo: 1, hi: 3 },
        fishing_hours: { schema: { ...RANGE, enumMid: true }, selected: true, lo: 2, hi: 4 },
        flag: { schema: RANGE, selected: true, lo: 0, hi: 3, decimals: true },
        zz: { schema: RANGE, selected: true, lo: 0, hi: 4 },
      }),
  },
  {
    name: 'operations',
    enters: ['operation gt', 'operation lt', 'operation gte', 'operation lte'],
    build: () =>
      history({
        speed: { schema: op('gt'), selected: true, values: ['5', '7'] },
        flag: { schema: op('lt'), selected: true, values: ['-3'], operator: 'exclude' },
        fishing_hours: { schema: op('gte'), selected: true, scalar: true, values: ['2.25'] },
        zz: { schema: op('lte'), selected: true, values: ['0'] },
      }),
  },
  {
    name: 'operation with text values',
    enters: ['operation with text values'],
    build: () => history({ speed: { schema: op('gt'), selected: true, values: ['5', 'abc'] } }),
  },
  {
    name: 'floor',
    enters: ['floor'],
    build: () =>
      history(
        {
          duration: { schema: { ...RANGE, enumLo: 2, enumSpan: 20 }, inEvents: true },
          flag: { schema: STRING, selected: true, values: ['ESP'] },
        },
        { events: true }
      ),
  },
  {
    name: 'floor with a duration range',
    enters: ['floor', 'floor with a duration range'],
    build: () =>
      history(
        {
          duration: {
            schema: { ...RANGE, enumLo: 2, enumSpan: 20 },
            inEvents: true,
            selected: true,
            lo: 1,
            hi: 3,
          },
        },
        { events: true, eventsFirst: true }
      ),
  },
  {
    // No enum, no extremes: both bounds are sent
    name: 'range without extremes',
    enters: ['range without extremes'],
    build: () =>
      history({
        speed: { schema: { ...RANGE, enumShape: 'missing' }, selected: true, lo: 0, hi: 4 },
        flag: { schema: { ...RANGE, enumShape: 'empty' }, selected: true, lo: 1, hi: 4 },
      }),
  },
  {
    name: 'duration range without enum',
    enters: ['duration range without enum'],
    build: () =>
      history(
        { duration: { schema: { ...RANGE, enumShape: 'missing' }, inEvents: true } },
        { events: true }
      ),
  },
  {
    name: 'no datasets',
    enters: ['no datasets', 'bare numbers'],
    build: () =>
      history(
        {
          zz: { selected: true, values: ['1', '2'] },
          flag: { schema: STRING, selected: true, values: ['ESP'] },
        },
        { datasets: false, events: true }
      ),
  },
  {
    name: 'no config',
    enters: ['no config', 'datasetsConfig only'],
    build: () =>
      history({
        flag: { schema: STRING, selected: true, values: ['ESP'], place: 'datasetsConfig' },
      }),
  },
]

const histories = {
  arbitrary: historyArb,
  runs: 100,
  fixedSeeds: [SEED],
  states: [...STATES],
  constructed,
}

const replaceSql =
  (wrong: (sql: string) => string) =>
  (trace: readonly Observation[]): readonly Observation[] =>
    trace.map((o) => (o.checkpoint === 'sql' ? { ...o, value: wrong(o.value as string) } : o))

// ─── Laws ────────────────────────────────────────────────────────────────────

oracleProperty({
  id: 'sql-filters/membership',
  law: {
    statement:
      'For every selected non-empty filter, other than vessel-groups, that is not a range and not an operation, the output has one clause, and each selected value appears as exactly one literal equal to it: include gives IN, exclude gives (col IS NULL OR col NOT IN (…)); values are bare numbers only when all are plain decimals and the schema type is not string; in a user dataset a column name with _ is double-quoted; config.filters wins over datasetsConfig filters; nothing selected gives no clause.',
    authority:
      'FILTER_OPERATOR_SQL; the code comments on BigQuery nulls and on user context quoting. Decisions by Jose Angel (GitHub j8seangel), 2026-12-17: literals use standard SQL escaping (a quote is doubled); an empty selection gives no clause; config.filters wins over datasetsConfig filters.',
    limits:
      'Filter values are strings. Each filter id is declared by at most one dataset. Only one datasetsConfig entry carries filters. Column names are letters, _ and -.',
  },
  owns: ['src/resolve-dataviews.ts#getDataviewSqlFiltersResolved'],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw('membership', 'membership', true),
  calibrations: [
    {
      name: 'a value dropped',
      law: 'membership',
      history: { constructed: 'include' },
      corrupt: replaceSql((sql) => sql.replace(", 'FRA'", '')),
    },
    {
      name: 'numbers bare under a string schema',
      law: 'membership',
      history: { constructed: 'numbers quoted under a string schema' },
      corrupt: replaceSql((sql) => sql.replaceAll("'", '')),
    },
    {
      name: 'a quote left unescaped',
      law: 'membership',
      history: { constructed: 'quote in a value' },
      corrupt: replaceSql((sql) => sql.replaceAll("''", "'")),
    },
    {
      name: 'exclude without nulls',
      law: 'membership',
      history: { constructed: 'exclude' },
      corrupt: () => [{ checkpoint: 'sql', value: "flag NOT IN ('ESP')" }],
    },
  ],
})

oracleProperty({
  id: 'sql-filters/range',
  law: {
    statement:
      "For every range filter, a bound equal to the schema's extreme is left out, the full range gives no clause, and a user dataset quotes the values.",
    authority:
      'The code comment "Full range selected, nothing to filter" and the user context quoting comment.',
    limits:
      'Range filters are a pair of numbers inside the enum span. A missing or empty enum has no extremes, so both bounds are sent.',
  },
  owns: ['src/resolve-dataviews.ts#getDataviewSqlFiltersResolved'],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw('range', 'range'),
  calibrations: [
    {
      name: 'the full range sent',
      law: 'range',
      history: { constructed: 'range' },
      corrupt: replaceSql((sql) => `${sql} AND zz >= 0 AND zz <= 10`),
    },
    {
      name: 'user range values bare',
      law: 'range',
      history: { constructed: 'user column quoted' },
      corrupt: replaceSql((sql) => sql.replace(/'(-?[\d.]+)'/g, '$1')),
    },
  ],
})

oracleProperty({
  id: 'sql-filters/operation',
  law: {
    statement:
      'For every number filter whose schema has an operation and whose values are all plain decimals, the output is col op firstValue, with >, <, >=, <= for gt, lt, gte, lte.',
    authority: 'getOperationOperator and the dataset schema operation; the duration spec.',
    limits: 'Values that are not all numeric fall under membership.',
  },
  owns: ['src/resolve-dataviews.ts#getDataviewSqlFiltersResolved'],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw('operation', 'operation'),
  calibrations: [
    {
      name: 'the last value compared',
      law: 'operation',
      history: { constructed: 'operations' },
      corrupt: replaceSql((sql) => sql.replace('speed > 5', 'speed > 7')),
    },
    {
      name: 'gte sent as gt',
      law: 'operation',
      history: { constructed: 'operations' },
      corrupt: replaceSql((sql) => sql.replace('>=', '>')),
    },
  ],
})

oracleProperty({
  id: 'sql-filters/duration-floor',
  law: {
    statement:
      'For every dataview with an events dataset whose duration schema is a range, duration >= enum[0] is added.',
    authority:
      'The code comment on the duration floor ("that floor is sent even when no duration filter is selected") and resolve-dataviews.spec.ts.',
    limits:
      'At most one events dataset. A duration range with a missing or empty enum has no enum[0] and sends no floor.',
  },
  owns: ['src/resolve-dataviews.ts#getDataviewSqlFiltersResolved'],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkLaw('duration floor', 'floor'),
  calibrations: [
    {
      name: 'the floor dropped',
      law: 'duration floor',
      history: { constructed: 'floor' },
      corrupt: replaceSql((sql) => sql.replace(' AND duration >= 2', '')),
    },
  ],
})

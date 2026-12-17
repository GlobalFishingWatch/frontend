/*
This oracle owns the URL `resolveEndpoint(dataset, datasetConfig)` builds from a dataset's endpoint
template: the path it fills from the path parameters and the dataset id, and the query it encodes.
It owns `src/resolve-endpoint.ts#resolveEndpoint`.

```ts
resolveEndpoint(vessels, { endpoint: 'search-vessels', query: [{ id: 'where', value: "imo = '50%25'" }] })
// → a query that decodes to where = "imo = '50%25'", datasets[0] = the dataset id
resolveEndpoint(tracks, { endpoint: 'tracks', datasetId: 'd', params: [{ id: 'vesselId', value: "$'" }] })
// → '/v3/vessels/$\'/tracks?dataset=d': the value itself, never a replacement pattern
resolveEndpoint(tracks, { endpoint: 'tracks', params: [{ id: 'vesselId', value: '' }] })
// → the vesselId of dataset.configuration.tracksV1 in its place
resolveEndpoint(fourwings, { endpoint: '4wings-tiles', params: [{ id: 'type', value: 'heatmap' }] })
// → '/v3/4wings/tile/heatmap/{z}/{x}/{y}?…': tile coordinates left for the tile loader
resolveEndpoint({ type: 'toString' }, config) // → null, and one console.error: unknown type
```

Why does `where = "imo = '50%25'"` reach the API as `imo = '50%'`? A URL that is encoded once and
then passed through `decodeURI` loses one level of escaping: `%2525` comes back as `%25`, and the
API, which decodes the query strictly, reads `%`, or throws "URI malformed" on a raw `%`. And why
does a vessel id `$'` turn `/vessels/{{vesselId}}/tracks` into `/vessels//tracks/tracks`? A string
passed as the replacement of `String.prototype.replace` is a pattern, so `$&`, `$'` and `` $` ``
insert pieces of the template instead of the value.

Two parts fill a URL. The template is the endpoint's `pathTemplate` for the dataset's type and
the config's `endpoint` id; each `{{id}}` in it is a slot. The query is every config query entry,
encoded once. The dataset id fills whichever of `dataset` or `datasets` the endpoint declares,
unless the config already gives one.

- query round trip: for every query value (any well-formed string, including `%`, `'`, `"`, `&`,
  `+`, `#` and astral characters, numbers, booleans, and arrays, which become `id[i]`), decoding
  the returned URL's query strictly, as the API does (`+` is a space, then
  `decodeURIComponent`), gives back exactly that value under that name, and nothing else but the
  dataset id the endpoint asks for. A URL with no query values has no `?`.
- template fill: for every endpoint, the path is its template with `{{apiVersion}}` as the API
  version, each slot given a non-empty config param as exactly that value, a slot given an empty
  value (`''`, `null` or `undefined`) as the dataset configuration's value for it
  (`configuration[<type>V1][camelCase(id)]`),
  the `dataset`/`datasets` slot as the config's `datasetId` when the config gives neither, and an
  ungiven tile coordinate `{{z}}`, `{{x}}` or `{{y}}` as `{z}`, `{x}`, `{y}`. The dataset id goes in
  the query, as `datasets[0]` when that parameter is an array, when the endpoint declares it there.
  A relative template gets the API base URL in front when `absolute` is set.
- unresolvable endpoint: for every dataset type the endpoint table lacks (`'toString'` included),
  endpoint id the type lacks, or empty slot the configuration has no value for, the result is
  `null` and `console.error` is called once; every other config gives a URL.

Authority: decision by Jose Angel (GitHub j8seangel), 2026-12-16: query values round-trip through
the API's strict decoding exactly, arrays as `id[i]`; the dataset id and the path parameters fill
the template. Decisions by Jose Angel (GitHub j8seangel), 2026-12-17: an unknown endpoint gives
`null` and a `console.error`; an unknown dataset type and an empty slot with no configuration value
behave the same; `null` and `undefined` params are empty. `src/resolve-endpoint.spec.ts` "keeps the where value intact"; the function's own
comment, "interpolating a dataset endpoint template with a dataview datasetConfig".

How the oracle knows: each history picks one endpoint from the endpoint table, which is the
template data the law is stated over, and gives every slot and query parameter of it a value
from the history. The model rebuilds the path by splitting the template at its slots, never by
the sequential replace production uses, and lists the expected decoded query pairs. The driver
calls `resolveEndpoint` and records the URL and how many times it called `console.error`. The checks split it at the first `?`: the template
check compares the path exactly, the round-trip check decodes every pair strictly and compares
them, as a set, with the model's pairs. Query order is free: the API reads parameters by name.
`generateUrl` has its own oracle in api-client; here only its effect on these URLs is read.

Limits: path values never contain `/`, `?`, `#`, `%`, `{` or `}`: whether a path value is
encoded (a pm-tiles `file_path` holds `/` on purpose) is not decided. Every non-coordinate slot
gets a config param: an ungiven slot stays `{{id}}`. A config never repeats a query id, and never
names `dataset` in the query of an endpoint whose slot is `dataset`. Lone surrogates are not
generated: `URLSearchParams` writes them as U+FFFD.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'
import { vi } from 'vitest'

import { API_GATEWAY, API_VERSION } from '@globalfishingwatch/api-client'
import type { Dataset, DatasetTypes, DataviewDatasetConfig } from '@globalfishingwatch/api-types'
import { DATASET_TYPE_TO_CONFIG_TYPE } from '@globalfishingwatch/api-types'

import { ENDPOINTS_BY_TYPE } from './endpoints'
import { resolveEndpoint } from './resolve-endpoint'

const SEED = 20261215

// The endpoint table is the law's input, not its answer: each entry is a template and the names
// of its slots and query parameters. 'apiVersion' is filled from API_VERSION, not from a param.
type EndpointRow = {
  type: DatasetTypes
  id: string
  pathTemplate: string
  params: string[]
  query: { id: string; array: boolean }[]
}
const ENDPOINTS: EndpointRow[] = Object.entries(ENDPOINTS_BY_TYPE).flatMap(([type, endpoints]) =>
  (
    endpoints as readonly {
      id: string
      pathTemplate: string
      params: readonly { id: string }[]
      query: readonly { id: string; array?: boolean }[]
    }[]
  ).map((e) => ({
    type: type as DatasetTypes,
    id: e.id,
    pathTemplate: e.pathTemplate,
    params: e.params.map((p) => p.id),
    query: e.query.map((q) => ({ id: q.id, array: q.array === true })),
  }))
)
const MAX_PARAMS = Math.max(...ENDPOINTS.map((e) => e.params.length))
const MAX_QUERY = Math.max(...ENDPOINTS.map((e) => e.query.length))
const COORDS = ['z', 'x', 'y']
const DATASET_IDS = ['dataset', 'datasets']
// No endpoint declares it: written as a scalar unless its value is an array
const EXTRA_QUERY = 'x-extra'
// A dataset type the table lacks, including names of Object.prototype members
const UNKNOWN_TYPES = ['unknown:v1', 'toString', '__proto__', 'constructor'] as const
const UNKNOWN_ENDPOINT = 'x-unknown-endpoint'
// The empty values of a param: each falls back to the dataset configuration
const EMPTY_VALUES = ['', null, undefined] as const
const isEmpty = (value: unknown) => value === '' || value === null || value === undefined
const endpointAt = (type: string, id: string) =>
  ENDPOINTS.findIndex((e) => e.type === type && e.id === id)

// Query text: the characters a query must escape, the escapes a second decoding would eat,
// or any code point but a lone surrogate.
const QUERY_RESERVED = [
  '%',
  '%25',
  '%E0%A4%A',
  '&',
  '=',
  '+',
  '#',
  '?',
  "'",
  '"',
  ' ',
  '[0]',
] as const
const queryText = fc.string({
  unit: fc.oneof(
    fc.constantFrom(...QUERY_RESERVED),
    fc.string({ unit: 'binary', minLength: 1, maxLength: 1 })
  ),
  maxLength: 8,
})
// Path text: the replacement patterns of String.prototype.replace, or any code point that is not
// a path delimiter, a percent sign or a brace (see limits).
const PATH_PATTERNS = ['$&', "$'", '$`', '$$', '$1', '$<n>', ':', '.'] as const
const pathText = fc.string({
  unit: fc.oneof(
    fc.constantFrom(...PATH_PATTERNS),
    fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }).filter((c) => !'/?#%{}'.includes(c))
  ),
  minLength: 1,
  maxLength: 6,
})

const FORMS = ['string', 'number', 'boolean', 'array'] as const
type QueryChoice = {
  include: boolean
  form: (typeof FORMS)[number]
  text: string
  num: number
  bool: boolean
  items: string[]
}
type History = {
  endpoint: number
  /** The config's endpoint is in the table, its id is not, or the dataset's type is not */
  lookup: 'known' | 'unknown id' | 'unknown type'
  unknownType: number
  datasetId: string
  absolute: 'omit' | boolean
  /** The config names the dataset itself, so nothing is injected */
  explicitDataset: boolean
  /** Where the config names it: the endpoint's own place, or always as a path param */
  explicitInParams: boolean
  /** The dataset has a configuration; without one every slot is given a value */
  hasConfiguration: boolean
  /** A query entry the endpoint does not declare */
  extra: QueryChoice
  explicitText: string
  /**
   * given: a non-empty value; else an empty one (EMPTY_VALUES[empty]) for a slot, which falls back
   * to the configuration, or omitted for a coordinate. inConfig: the configuration has a value for it
   */
  params: { given: boolean; text: string; empty: number; inConfig: boolean }[]
  query: QueryChoice[]
  configText: string
}

const historyArb: fc.Arbitrary<History> = fc.record({
  endpoint: fc.nat(ENDPOINTS.length - 1),
  lookup: fc.constantFrom<History['lookup']>(
    'known',
    'known',
    'known',
    'unknown id',
    'unknown type'
  ),
  unknownType: fc.nat(UNKNOWN_TYPES.length - 1),
  datasetId: fc.oneof(fc.constant(''), pathText),
  absolute: fc.constantFrom<'omit' | boolean>('omit', false, true),
  explicitDataset: fc.boolean(),
  explicitText: pathText,
  explicitInParams: fc.boolean(),
  hasConfiguration: fc.boolean(),
  extra: fc.record({
    include: fc.boolean(),
    form: fc.constantFrom(...FORMS),
    text: queryText,
    num: fc.double(),
    bool: fc.boolean(),
    items: fc.array(queryText, { maxLength: 3 }),
  }),
  params: fc.array(
    fc.record({
      given: fc.boolean(),
      text: pathText,
      empty: fc.nat(EMPTY_VALUES.length - 1),
      inConfig: fc.boolean(),
    }),
    {
      minLength: MAX_PARAMS,
      maxLength: MAX_PARAMS,
    }
  ),
  query: fc.array(
    fc.record({
      include: fc.boolean(),
      form: fc.constantFrom(...FORMS),
      text: queryText,
      num: fc.double(),
      bool: fc.boolean(),
      items: fc.array(queryText, { maxLength: 3 }),
    }),
    { minLength: MAX_QUERY, maxLength: MAX_QUERY }
  ),
  configText: pathText,
})

type Plan = {
  /** model-only: the table row the history was built from; the model looks the endpoint up itself */
  endpoint: EndpointRow
  dataset: Dataset
  config: DataviewDatasetConfig
  options: { absolute?: boolean }
}

const camel = (id: string) => id.replace(/[_-](\w)/g, (_, c: string) => c.toUpperCase())

const valueOf = (q: QueryChoice) =>
  ({ string: q.text, number: q.num, boolean: q.bool, array: q.items })[q.form]

function resolve(h: History): Plan {
  const endpoint = ENDPOINTS[h.endpoint]
  const configType =
    DATASET_TYPE_TO_CONFIG_TYPE[endpoint.type as keyof typeof DATASET_TYPE_TO_CONFIG_TYPE]
  const datasetSlot = endpoint.params.find((id) => DATASET_IDS.includes(id))
  const datasetQuery = endpoint.query.find((q) => DATASET_IDS.includes(q.id))?.id
  // Legality: an empty datasetId cannot fill a dataset slot, so the config names the dataset
  // itself; and a dataset slot is only ever named as a param (see limits).
  const explicit = h.explicitDataset || (h.datasetId === '' && datasetSlot !== undefined)
  const explicitInParams = datasetSlot !== undefined || h.explicitInParams
  const params: DataviewDatasetConfig['params'] = []
  const query: DataviewDatasetConfig['params'] = []
  if (explicit) {
    const id = datasetSlot ?? datasetQuery ?? 'dataset'
    ;(explicitInParams ? params : query).push({ id, value: h.explicitText })
  }
  endpoint.params.forEach((id, i) => {
    if (DATASET_IDS.includes(id)) return
    if (COORDS.includes(id)) {
      if (h.params[i].given) params.push({ id, value: h.params[i].text })
    } else {
      const { given, text, empty } = h.params[i]
      // null and undefined are outside the param type, and the law treats them as ''
      params.push({ id, value: given ? text : (EMPTY_VALUES[empty] as unknown as string) })
    }
  })
  endpoint.query.forEach(({ id }, i) => {
    if (!DATASET_IDS.includes(id) && h.query[i].include)
      query.push({ id, value: valueOf(h.query[i]) })
  })
  if (h.extra.include) query.push({ id: EXTRA_QUERY, value: valueOf(h.extra) })
  // A slot the history keeps in the configuration has a value of its own there
  const configuration = Object.fromEntries(
    endpoint.params.flatMap((id, i) =>
      h.params[i].inConfig ? [[camel(id), `${h.configText}.${id}`]] : []
    )
  )
  return {
    endpoint,
    dataset: {
      id: h.datasetId,
      type: h.lookup === 'unknown type' ? UNKNOWN_TYPES[h.unknownType] : endpoint.type,
      ...(h.hasConfiguration && { configuration: { [configType]: configuration } }),
    } as unknown as Dataset,
    config: {
      endpoint: h.lookup === 'unknown id' ? UNKNOWN_ENDPOINT : endpoint.id,
      datasetId: h.datasetId,
      params,
      query,
    },
    options: h.absolute === 'omit' ? {} : { absolute: h.absolute },
  }
}

/** The URL's parts, or null when the endpoint cannot be resolved */
type Expected = { path: string; pairs: [string, string][] } | null

/** The config names `dataset`/`datasets` itself (as a param or a query entry) */
const namesDataset = (config: DataviewDatasetConfig) =>
  [...config.params, ...(config.query ?? [])].some((p) => DATASET_IDS.includes(p.id))

function model(plan: Plan): Expected {
  const { dataset, config } = plan
  // unresolvable endpoint: the dataset's type and the config's endpoint id name no table row
  const endpoint = ENDPOINTS.find((e) => e.type === dataset.type && e.id === config.endpoint)
  if (!endpoint) return null
  const injects = !namesDataset(config) && config.datasetId !== ''
  const given = new Map(config.params.map((p) => [p.id, p.value]))
  const configType =
    DATASET_TYPE_TO_CONFIG_TYPE[endpoint.type as keyof typeof DATASET_TYPE_TO_CONFIG_TYPE]
  const configuration = (
    dataset.configuration as unknown as Record<string, Record<string, string>> | undefined
  )?.[configType]
  // template fill: split at the slots, so a value is never read as a pattern or a slot
  const parts = endpoint.pathTemplate.split(/(\{\{\w+\}\})/).map((part) => {
    const slot = /^\{\{(\w+)\}\}$/.exec(part)?.[1]
    if (slot === undefined) return part
    if (slot === 'apiVersion') return API_VERSION
    if (!given.has(slot) && DATASET_IDS.includes(slot) && injects) return config.datasetId
    if (!given.has(slot) && COORDS.includes(slot)) return `{${slot}}`
    const value = given.get(slot)
    return isEmpty(value) ? configuration?.[camel(slot)] : String(value)
  })
  // unresolvable endpoint: an empty slot the configuration has no value for
  if (parts.some((part) => part === undefined)) return null
  const filled = parts.join('')
  const relative = !/^https?:\/\//.test(filled)
  const path = plan.options.absolute && relative ? `${API_GATEWAY}${filled}` : filled
  // query round trip: every query entry, plus the dataset id the endpoint asks for in its query
  const datasetQuery = endpoint.query.find((q) => DATASET_IDS.includes(q.id))
  const datasetParam = endpoint.params.some((id) => DATASET_IDS.includes(id))
  const entries = [...(config.query ?? [])]
  if (injects && datasetQuery && !datasetParam)
    entries.push({ id: datasetQuery.id, value: config.datasetId })
  const pairs = entries.flatMap(({ id, value }): [string, string][] => {
    const declaredArray = endpoint.query.find((q) => q.id === id)?.array === true
    if (Array.isArray(value) || declaredArray) {
      const items = Array.isArray(value) ? value : [value]
      return items.map((item, i) => [`${id}[${i}]`, String(item)])
    }
    return [[id, String(value)]]
  })
  return { path, pairs }
}

const urlOf = (observations: readonly Observation[]) =>
  observations.find((o) => o.checkpoint === 'url')?.value

/** The query as the API reads it: '+' is a space, then decodeURIComponent, which throws on a bad escape */
function decodeStrictly(query: string): [string, string][] | { malformed: string } {
  const pairs: [string, string][] = []
  for (const part of query.split('&')) {
    const at = part.indexOf('=')
    const [name, value] = at === -1 ? [part, ''] : [part.slice(0, at), part.slice(at + 1)]
    try {
      pairs.push([
        decodeURIComponent(name.replaceAll('+', ' ')),
        decodeURIComponent(value.replaceAll('+', ' ')),
      ])
    } catch {
      return { malformed: part }
    }
  }
  return pairs
}

const sortPairs = (pairs: [string, string][]) =>
  [...pairs].sort((a, b) => (a[0] + '\0' + a[1] < b[0] + '\0' + b[1] ? -1 : 1))

const checkQuery = (
  _plan: Plan,
  observations: readonly Observation[],
  expected: Expected
): Verdict => {
  // An unresolvable endpoint has no URL: the unresolvable endpoint law judges it
  if (expected === null) return pass
  const url = urlOf(observations)
  if (typeof url !== 'string')
    return violation('url', `expected a URL, got ${JSON.stringify(url)}`, 'query round trip')
  const at = url.indexOf('?')
  if (expected.pairs.length === 0)
    return at === -1 ? pass : violation('url', `a query with no values: ${url}`, 'query round trip')
  if (at === -1) return violation('url', `no query in ${url}`, 'query round trip')
  const decoded = decodeStrictly(url.slice(at + 1))
  if (!Array.isArray(decoded))
    return violation('url', `the API cannot decode ${decoded.malformed}`, 'query round trip')
  return differs('url', 'query round trip', sortPairs(decoded), sortPairs(expected.pairs)) ?? pass
}

const checkPath = (
  _plan: Plan,
  observations: readonly Observation[],
  expected: Expected
): Verdict => {
  if (expected === null) return pass
  const url = urlOf(observations)
  if (typeof url !== 'string')
    return violation('url', `expected a URL, got ${JSON.stringify(url)}`, 'template fill')
  const at = url.indexOf('?')
  return differs('url', 'template fill', at === -1 ? url : url.slice(0, at), expected.path) ?? pass
}

const checkUnresolvable = (
  _plan: Plan,
  observations: readonly Observation[],
  expected: Expected
): Verdict => {
  const url = urlOf(observations)
  const errors = observations.find((o) => o.checkpoint === 'errors')?.value
  if (expected !== null)
    return typeof url === 'string'
      ? pass
      : violation('url', `expected a URL, got ${JSON.stringify(url)}`, 'unresolvable endpoint')
  return (
    differs('url', 'unresolvable endpoint', url, null) ??
    differs('errors', 'unresolvable endpoint', errors, 1) ??
    pass
  )
}

// The URL, or what production threw, and how many times it called console.error.
const driver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  try {
    observe(
      'url',
      plan.options.absolute === undefined
        ? resolveEndpoint(plan.dataset, plan.config)
        : resolveEndpoint(plan.dataset, plan.config, { absolute: plan.options.absolute })
    )
  } catch (error) {
    observe('url', { thrown: error instanceof Error ? error.message : String(error) })
  } finally {
    observe('errors', errorLog.mock.calls.length)
    errorLog.mockRestore()
  }
}

const replaceUrl =
  (wrong: (url: string) => string) =>
  (trace: readonly Observation[]): readonly Observation[] =>
    trace.map((o) => (o.checkpoint === 'url' ? { ...o, value: wrong(String(o.value)) } : o))

const hasQuery = (plan: Plan, test: (value: string) => boolean) =>
  (plan.config.query ?? []).some(({ value }) =>
    (Array.isArray(value) ? value : [value]).some((v) => test(String(v)))
  )

const reached = (plan: Plan) => {
  const { endpoint, config } = plan
  const expected = model(plan)
  const slotOf = (id: string) => endpoint.pathTemplate.includes(`{{${id}}}`)
  const injects = !namesDataset(config) && config.datasetId !== ''
  const datasetSlot = endpoint.params.some((id) => DATASET_IDS.includes(id))
  return [
    hasQuery(plan, (v) => v.includes('%')) && 'percent in query',
    hasQuery(plan, (v) => /[&=+#'"]/.test(v)) && 'reserved in query',
    hasQuery(plan, (v) => /[\u{10000}-\u{10FFFF}]/u.test(v)) && 'astral in query',
    (config.query ?? []).some((q) => Array.isArray(q.value) && q.value.length > 1) && 'array query',
    (config.query ?? []).some((q) => Array.isArray(q.value) && q.value.length === 0) &&
      'empty array query',
    expected?.pairs.length === 0 && 'no query',
    injects && endpoint.params.some((id) => DATASET_IDS.includes(id)) && 'dataset in path',
    injects &&
      !endpoint.params.some((id) => DATASET_IDS.includes(id)) &&
      endpoint.query.some((q) => DATASET_IDS.includes(q.id) && q.array) &&
      'dataset in array query',
    injects &&
      !endpoint.params.some((id) => DATASET_IDS.includes(id)) &&
      endpoint.query.some((q) => DATASET_IDS.includes(q.id) && !q.array) &&
      'dataset in scalar query',
    namesDataset(config) && 'explicit dataset',
    namesDataset(config) &&
      !datasetSlot &&
      config.params.some((p) => DATASET_IDS.includes(p.id)) &&
      'explicit dataset in params',
    config.datasetId === '' && 'empty dataset id',
    !ENDPOINTS.some((e) => e.type === plan.dataset.type) && 'unknown dataset type',
    ENDPOINTS.some((e) => e.type === plan.dataset.type) &&
      !ENDPOINTS.some((e) => e.type === plan.dataset.type && e.id === config.endpoint) &&
      'unknown endpoint id',
    expected === null &&
      config.endpoint === endpoint.id &&
      plan.dataset.type === endpoint.type &&
      'missing configuration value',
    config.params.some((p) => p.value === null) && 'null param value',
    config.params.some((p) => p.id !== undefined && p.value === undefined) &&
      'undefined param value',
    !plan.dataset.configuration && 'no configuration',
    (config.query ?? []).some((q) => q.id === EXTRA_QUERY) && 'undeclared query',
    expected !== null && config.params.some((p) => isEmpty(p.value)) && 'value from configuration',
    config.params.some((p) => /\$/.test(String(p.value))) && 'pattern in path value',
    COORDS.some((c) => slotOf(c) && !config.params.some((p) => p.id === c)) && 'tile coordinates',
    plan.options.absolute === true && 'absolute',
    /^https?:/.test(endpoint.pathTemplate) && 'absolute template',
  ].filter((s): s is string => typeof s === 'string')
}

// Constructed histories pick the endpoint that has the slot or parameter a state needs.
const SEARCH = endpointAt('vessels:v1', 'search-vessels')
const WHERE = ENDPOINTS[SEARCH].query.findIndex((q) => q.id === 'where')
const QUERY_ID = ENDPOINTS[SEARCH].query.findIndex((q) => q.id === 'query')
const INCLUDES = ENDPOINTS[SEARCH].query.findIndex((q) => q.id === 'includes')
const TRACKS = endpointAt('tracks:v1', 'tracks')
const CONTEXT_TILES = endpointAt('context-layer:v1', 'context-tiles')
const TILES = endpointAt('4wings:v1', '4wings-tiles')
const PM_TILES = endpointAt('pm-tiles:v1', 'pm-tiles')
const USER_TRACKS = endpointAt('user-tracks:v1', 'user-tracks-data')

/** The dataset id is injected: the config does not name it, and it is not empty */
const injecting = (b: History) => ({
  explicitDataset: false,
  datasetId: b.datasetId === '' ? 'd' : b.datasetId,
})
const onlyQuery = (b: History, at: number, choice: Partial<QueryChoice>): History['query'] =>
  b.query.map((q, i) => (i === at ? { ...q, include: true, ...choice } : { ...q, include: false }))
const withParam = (
  b: History,
  at: number,
  choice: { given: boolean; text?: string; empty?: number; inConfig?: boolean }
) => b.params.map((p, i) => (i === at ? { ...p, ...choice } : p))

const states = [
  'percent in query',
  'reserved in query',
  'astral in query',
  'array query',
  'empty array query',
  'no query',
  'dataset in path',
  'dataset in array query',
  'dataset in scalar query',
  'explicit dataset',
  'value from configuration',
  'pattern in path value',
  'tile coordinates',
  'absolute',
  'absolute template',
  'explicit dataset in params',
  'empty dataset id',
  'no configuration',
  'undeclared query',
  'unknown dataset type',
  'unknown endpoint id',
  'missing configuration value',
  'null param value',
  'undefined param value',
]

const constructed = [
  {
    name: 'percent in query',
    enters: ['percent in query', 'dataset in array query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: SEARCH,
      ...injecting(b),
      query: onlyQuery(b, WHERE, { form: 'string', text: "'50%25'" }),
    }),
  },
  {
    name: 'reserved in query',
    enters: ['reserved in query', 'dataset in array query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: SEARCH,
      ...injecting(b),
      query: onlyQuery(b, QUERY_ID, { form: 'string', text: `'a&b=+#"` }),
    }),
  },
  {
    name: 'astral in query',
    enters: ['astral in query', 'dataset in array query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: SEARCH,
      ...injecting(b),
      query: onlyQuery(b, WHERE, { form: 'string', text: 'ñ 😀' }),
    }),
  },
  {
    name: 'array query',
    enters: ['array query', 'dataset in array query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: SEARCH,
      ...injecting(b),
      query: onlyQuery(b, INCLUDES, {
        form: 'array',
        items: ['a%', '', ...b.query[INCLUDES].items.slice(0, 1)],
      }),
    }),
  },
  {
    name: 'empty array query',
    enters: ['empty array query', 'dataset in array query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: SEARCH,
      ...injecting(b),
      query: onlyQuery(b, INCLUDES, { form: 'array', items: [] }),
    }),
  },
  {
    name: 'no query',
    enters: ['no query', 'dataset in path', 'tile coordinates'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: CONTEXT_TILES,
      ...injecting(b),
      extra: { ...b.extra, include: false },
      params: b.params.map((p) => ({ ...p, given: false })),
    }),
  },
  {
    name: 'dataset in path',
    enters: ['dataset in path'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: CONTEXT_TILES,
      ...injecting(b),
    }),
  },
  {
    name: 'dataset in scalar query',
    enters: ['dataset in scalar query'],
    build: (b: History): History => ({ ...b, lookup: 'known', endpoint: TRACKS, ...injecting(b) }),
  },
  {
    name: 'explicit dataset',
    enters: ['explicit dataset'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: SEARCH,
      explicitDataset: true,
    }),
  },
  {
    name: 'value from configuration',
    enters: ['value from configuration', 'dataset in scalar query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: TRACKS,
      ...injecting(b),
      hasConfiguration: true,
      params: withParam(b, 0, { given: false, empty: 0, inConfig: true }),
    }),
  },
  {
    name: 'pattern in path value',
    enters: ['pattern in path value', 'dataset in scalar query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: TRACKS,
      ...injecting(b),
      params: withParam(b, 0, { given: true, text: "$'$&" }),
    }),
  },
  {
    name: 'pattern in configuration value',
    enters: ['value from configuration'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: USER_TRACKS,
      hasConfiguration: true,
      configText: '$`',
      params: withParam(b, 0, { given: false, empty: 0, inConfig: true }),
    }),
  },
  {
    name: 'explicit dataset in params',
    enters: ['explicit dataset', 'explicit dataset in params'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: TRACKS,
      explicitDataset: true,
      explicitInParams: true,
    }),
  },
  {
    name: 'empty dataset id',
    enters: ['empty dataset id'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: SEARCH,
      explicitDataset: false,
      datasetId: '',
    }),
  },
  {
    name: 'no configuration',
    enters: ['no configuration', 'dataset in scalar query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: TRACKS,
      ...injecting(b),
      hasConfiguration: false,
      params: withParam(b, 0, { given: true }),
    }),
  },
  {
    name: 'undeclared query',
    enters: ['undeclared query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      extra: { ...b.extra, include: true },
    }),
  },
  {
    name: 'unknown endpoint id',
    enters: ['unknown endpoint id'],
    build: (b: History): History => ({ ...b, lookup: 'unknown id' }),
  },
  {
    name: 'unknown dataset type',
    enters: ['unknown dataset type'],
    build: (b: History): History => ({ ...b, lookup: 'unknown type', unknownType: 1 }),
  },
  {
    name: 'missing configuration value',
    enters: ['missing configuration value'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: TRACKS,
      params: withParam(b, 0, { given: false, empty: 0, inConfig: false }),
    }),
  },
  {
    name: 'null param value',
    enters: ['null param value', 'value from configuration'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: TRACKS,
      hasConfiguration: true,
      params: withParam(b, 0, { given: false, empty: 1, inConfig: true }),
    }),
  },
  {
    name: 'undefined param value',
    enters: ['undefined param value', 'value from configuration'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: TRACKS,
      hasConfiguration: true,
      params: withParam(b, 0, { given: false, empty: 2, inConfig: true }),
    }),
  },
  {
    name: 'tile coordinates',
    enters: ['tile coordinates', 'dataset in array query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: TILES,
      ...injecting(b),
      params: b.params.map((p, i) => (i === 0 ? p : { ...p, given: false })),
    }),
  },
  {
    name: 'absolute',
    enters: ['absolute', 'dataset in array query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: SEARCH,
      ...injecting(b),
      absolute: true,
    }),
  },
  {
    name: 'absolute template',
    enters: ['absolute template', 'absolute', 'no query'],
    build: (b: History): History => ({
      ...b,
      lookup: 'known',
      endpoint: PM_TILES,
      explicitDataset: false,
      absolute: true,
      params: withParam(b, 0, { given: true }),
      extra: { ...b.extra, include: false },
    }),
  },
]

const histories = {
  arbitrary: historyArb,
  runs: 100,
  fixedSeeds: [SEED],
  states,
  constructed,
}

oracleProperty({
  id: 'resolve-endpoint/query-round-trip',
  law: {
    statement:
      'For every query value (any well-formed string, number, boolean, or array as id[i]), decoding the query of the URL resolveEndpoint returns strictly, as the API does (+ is a space, then decodeURIComponent), gives back exactly that value under that name, plus the dataset id when the endpoint asks for it in its query and the config does not name it; with no values the URL has no ?.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-16: query values round-trip through the API strict decoding exactly, arrays as id[i]. src/resolve-endpoint.spec.ts "keeps the where value intact".',
    limits:
      'Lone surrogates are not generated (URLSearchParams writes U+FFFD). A config never repeats a query id. Query order is free.',
  },
  owns: ['src/resolve-endpoint.ts#resolveEndpoint'],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkQuery,
  calibrations: [
    {
      // The original defect: the encoded URL decoded once more with decodeURI
      name: 'a URL passed through decodeURI',
      law: 'query round trip',
      history: { constructed: 'percent in query' },
      corrupt: replaceUrl((url) => decodeURI(url)),
    },
    {
      name: 'an array value written without its index',
      law: 'query round trip',
      history: { constructed: 'array query' },
      corrupt: replaceUrl((url) => url.replace(/%5B\d+%5D/g, '%5B%5D')),
    },
  ],
})

oracleProperty({
  id: 'resolve-endpoint/template-fill',
  law: {
    statement:
      "For every endpoint, the path resolveEndpoint returns is its template with {{apiVersion}} as the API version, each slot given a non-empty config param as exactly that value, a slot given an empty value ('', null or undefined) as the dataset configuration value for it, the dataset/datasets slot as datasetId when the config names neither, and an ungiven tile coordinate {{z}}/{{x}}/{{y}} as {z}/{x}/{y}; a relative template gets the API base URL in front when absolute is set.",
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-16: the dataset id and the path parameters fill the endpoint template. The function comment: "interpolating a dataset endpoint template with a dataview datasetConfig".',
    limits:
      "Path values never contain /, ?, #, %, { or }: whether a path value is encoded is not decided. Every non-coordinate slot gets a config param, and a config never names 'dataset' in the query of an endpoint whose slot is 'dataset'.",
  },
  owns: ['src/resolve-endpoint.ts#resolveEndpoint'],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkPath,
  calibrations: [
    {
      name: 'a value read as a replacement pattern',
      law: 'template fill',
      history: { constructed: 'pattern in path value' },
      corrupt: replaceUrl((url) => url.replace("$'$&", '')),
    },
    {
      name: 'tile coordinates left as slots',
      law: 'template fill',
      history: { constructed: 'tile coordinates' },
      corrupt: replaceUrl((url) => url.replace('{z}', '{{z}}')),
    },
  ],
})

oracleProperty({
  id: 'resolve-endpoint/unresolvable-endpoint',
  law: {
    statement:
      "For every dataset type the endpoint table lacks, endpoint id the type lacks, or slot given an empty value ('', null or undefined) that the dataset configuration has no value for, resolveEndpoint returns null and calls console.error once; every other config gives a URL.",
    authority:
      'Decisions by Jose Angel (GitHub j8seangel), 2026-12-17: an unknown endpoint returns null and logs console.error; an unknown dataset type and an empty slot with no configuration value behave as an unknown endpoint; null and undefined param values are empty.',
    limits:
      'console.error calls are counted only when the endpoint is unresolvable. The message text is not part of the law.',
  },
  owns: ['src/resolve-endpoint.ts#resolveEndpoint'],
  histories,
  resolve,
  model,
  reached,
  driver,
  check: checkUnresolvable,
  calibrations: [
    {
      name: 'an unknown endpoint id answered with a URL',
      law: 'unresolvable endpoint',
      history: { constructed: 'unknown endpoint id' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'url' ? { ...o, value: '/v3/undefined' } : o)),
    },
    {
      name: 'a missing configuration value returned silently',
      law: 'unresolvable endpoint',
      history: { constructed: 'missing configuration value' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'errors' ? { ...o, value: 0 } : o)),
    },
  ],
})

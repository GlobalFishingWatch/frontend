/*
This oracle owns the promise that a workspace written to the URL reads back as the same workspace,
checked on what `parseWorkspace` returns for the URL that `stringifyWorkspace` writes, through the
same `URLSearchParams` sort the router applies (`apps/platform/router.tsx`). It owns
`src/url-workspace/url-workspace.ts#parseWorkspace` and `#stringifyWorkspace`.

```ts
parseWorkspace(sorted(stringifyWorkspace(w))) // → w, for every workspace the app writes
stringifyWorkspace({ mapAnnotations: [{ label: 'Buoy ~0' }], …a repeated dataset id }) // → label reads back 'Buoy ~0'
parseWorkspace('kmode=undefined') // → { kmode: undefined }: removes a value the instance already had
stringifyWorkspace(parseWorkspace(url)) // → url, for every url the app wrote
parseWorkspace('zoom=abc&dvIn=foo') // → { dataviewInstances: [], urlIssues: [zoom not-a-number, dataviewInstances not-a-list] }
```

Why can a reader not just replace every `~N` it finds? To keep URLs short, the writer moves a
long string that occurs more than once to `tk[]` and writes `~N` (or `vessel-~N` for a `vessel-` id
that repeats another value) in its place. A reader that replaced every `~N` would turn a label typed
as `Buoy ~0` into `Buoy public-global-fishing-effort:v3.0`, and one that read every `true`, `false`
or `null` as a keyword would turn the label `true` into a boolean. So the writer escapes user text
that looks like either, and the reader takes back only what the writer produced.

Four parts carry the promise. The keys: every key is abbreviated on write and expanded on read, at
any depth, and the abbreviation table is the format of every link already shared. The tokens:
repeated strings move to `tk`, numbered in sorted order so the URL does not follow key order. The
escapes: user text starting with `~` or equal to a keyword gets one more `~`; null is written as
`null` so the router's sort cannot turn it into `''`. The typed fields: the reader turns the fields
that hold numbers back into numbers (map position, pages, bounds, dataview `breaks`, `thickness`,
visible values, ruler ids and coordinates, annotation ids and coordinates,
`reportTimeComparison.duration`), and leaves every other value a string, a boolean or null.

- round trip: for every workspace the app writes (known and free keys; strings of any characters,
  including `~N`, `%` escapes and the words `true`, `false`, `null`; booleans; null; arrays; nested
  objects; numbers in the typed fields), reading back the sorted URL gives the same workspace, with
  no `tk` and no `urlIssues`. A value that is `undefined` is not written; the string `undefined`
  reads back as `undefined`.
- unwritable values: for every workspace value a URL cannot hold (a `Map`, a `Set`, a function, a
  class instance), at the top level or nested, the value is left out with a warning; a `Date` is
  written as its ISO string.
- stable url: for every such workspace, writing back what was read, then reading and writing again,
  gives the same URL; with no `undefined` string it is the URL first written.
- short urls: for every such workspace, each string of at least 20 characters that occurs more than
  once outside `start` and `end` is written once in `tk`, in sorted order, and a `vessel-` id whose
  rest is a `tk` value is written `vessel-~N`; `start` and `end` stay readable.
- url issues: for every URL, a numeric field whose text is not a decimal number is left out (absent,
  not `undefined`) and named in `urlIssues` as `not-a-number`; a numeric array is left out whole,
  naming each bad item, where a `null` item is bad and an `undefined` item removes that item;
  `dataviewInstances`, `mapRulers` and `mapAnnotations` that are not lists read as `[]` with
  `not-a-list`, and `dataviewInstances` given as an object (an index over 1000, a named key) reads
  as the list of its values; an item that is not an object, or an instance with no usable id, is
  dropped with `invalid-item`; a kept instance's `id` and `dataviewId` read as strings. `null` and
  `undefined` values are kept (`undefined` present, so it removes a value) and are not issues; a
  bare key reads as `null`; hand-written text the writer never produces (`~abc`, `vessel-~abc`, a bad
  `%` escape) reads as it is. A URL with nothing to repair has no `urlIssues` key.
- old links: for every key in the abbreviation table, reading its abbreviation gives the key and
  writing the key uses it; legacy dataset ids, `carriers-` endpoints and `user-context-tiles` read as
  their current ids, through `parseWorkspace` and through `parseLegacyDataviewInstanceConfig` called
  on an instance, with or without a config.
- no throw: for every query string, `parseWorkspace` returns, every instance it returns has a
  non-empty string id, and `urlIssues`, when present, is a list of `{ param, reason }`.

Authority: the README (“Modify and serialize back”), the spec “should round-trip parse and stringify
correctly”, the router's use of the pair as `parseSearch`/`stringifySearch`, the comments on
FRONTEND-10F and the SSR 500 from `URIError`, the `RulerData`, `MapAnnotation` and
`ReportActivityTimeComparison` types, and decisions by Jose Angel (GitHub j8seangel), 2026-12-17:
user text that looks like a token or a keyword (true, false, null) round-trips; `key=undefined`
removes a value; `tk` is not part of the workspace; repairs are reported in `urlIssues` instead of
thrown; links already shared stay readable. Decisions by Jose Angel (GitHub j8seangel),
2026-12-18: a `null` item makes a numeric array bad and an `undefined` item removes that item; a
`dataviewId` reads as a string; `dataviewInstances` as an object reads as its values; values a URL
cannot hold are dropped and a `Date` is written as ISO; `vessel-~N` is promised; hand-written text
and bare keys read as described.

How the oracle knows: the model of the round trip is the workspace itself, with `undefined` values
left out and the string `undefined` read as `undefined`. The driver writes the workspace, sorts the
URL as the router does, reads it with the `?` the router passes, and writes and reads again; it
records an `undefined` value as a marker, so a removal (`undefined`, present) and a value left out
(absent) differ. Strings mix letters, digits, `~`,
`%`, `+`, `&`, `=`, `#`, brackets and non-ASCII letters, plus a pool of long values that repeat so
tokens are written. The issue law builds its URL from pieces whose issue the model knows. The
old-links law runs every abbreviation and every legacy id against a frozen copy of the link format
and the datasets-client legacy tables.

Limits: free keys never equal an abbreviation, `tk` or `urlIssues`; dataset ids and
endpoints are never legacy ids (`migrations.ts` rewrites those); numbers outside the typed fields
read back as strings; arrays hold no null or `undefined` items and at most 24 items (qs caps
indexes at 1000); objects are never empty. A null `datasetsConfig` item is only checked not to
throw.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import { EndpointId } from '@globalfishingwatch/api-types'
import {
  ALL_LEGACY_V2_EVENTS_DATASETS_DICT,
  ALL_LEGACY_V2_VESSELS_DATASETS_DICT,
  DETECTIONS_LEGACY_V2_DATASETS_DICT,
  FULL_VMS_VESSELS_DATASETS,
  PUBLIC_VMS_TRACK_DATASETS,
} from '@globalfishingwatch/datasets-client'

import {
  parseLegacyDataviewInstanceConfig,
  parseWorkspace,
  stringifyWorkspace,
} from './url-workspace'

type Data = Record<string, unknown>

const DECISION = 'Decision by Jose Angel (GitHub j8seangel), 2026-12-17'

/** The app path: apps/platform/router.tsx sorts the search string the way TanStack Router does */
const writeUrl = (workspace: Data): string => {
  const params = new URLSearchParams(stringifyWorkspace(workspace as never))
  params.sort()
  return params.toString()
}
/** TanStack Router hands parseSearch the search string with its leading `?` */
const readUrl = (url: string): Data => parseWorkspace(`?${url}`) as Data

/** A value that is present and undefined: what `key=undefined` reads as, unlike an absent key */
const UNDEFINED = '<undefined>'
function mark(value: unknown): unknown {
  if (value === undefined) return UNDEFINED
  if (Array.isArray(value)) return value.map(mark)
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mark(v)]))
  return value
}
const readMarked = (url: string): Data => mark(readUrl(url)) as Data

// ---------------------------------------------------------------------------
// Histories for round trip and stable url: workspaces the app can write
// ---------------------------------------------------------------------------

const LETTERS = [...'abcdefghiklmnoprstuvwxyBV']
const SYMBOLS = [...'~ %+&=#-:.[]ñ日', ...'0123456789']
const char = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...LETTERS) },
  { weight: 3, arbitrary: fc.constantFrom(...SYMBOLS) }
)
const text = fc.string({ unit: char, maxLength: 10 })
const KEYWORDS = ['true', 'false', 'null']
const TOKEN_LIKE = ['~0', '~1', '~12', 'vessel-~0', '~~0', '~true', 'Buoy ~0', 'see vessel-~0 here']
/** Exactly MIN_TOKEN_LENGTH characters: the shortest value the writer moves to `tk` */
const TWENTY = 'abcdefghij0123456789'
/** Values that repeat: the long ones are written once in `tk`, the short ones never are */
const REPEATED = [
  'public-global-fishing-effort:v3.0',
  'vessel-public-global-fishing-effort:v3.0',
  'public-global-presence:v3.0',
  'abcdefgh',
  'vessel-abcdefgh',
  'abc-abcdefgh',
  'abc-vessel-abcdefgh',
  TWENTY,
]
const userText = fc.oneof(
  { weight: 4, arbitrary: text },
  { weight: 1, arbitrary: fc.constantFrom(...KEYWORDS, ...TOKEN_LIKE) },
  { weight: 3, arbitrary: fc.constantFrom(...REPEATED) }
)
/** decision 2026-12-17: the string `undefined` is how a URL removes a value */
const valueText = fc.oneof({ weight: 6, arbitrary: userText }, fc.constant('undefined'))

const plainId = fc
  .string({ unit: fc.constantFrom(...'abcdefxyz0123456789-'), minLength: 1, maxLength: 8 })
  .map(
    (s) => `i${s}`,
    (v) => {
      if (typeof v !== 'string' || !v.startsWith('i')) throw new Error('not a plain id')
      return v.slice(1)
    }
  )
const idText = fc.oneof(
  { weight: 3, arbitrary: plainId },
  fc.constantFrom('fishing-1', 'vessel-abcdefgh', 'vessel-public-global-fishing-effort:v3.0')
)

/** A finite number, never -0: a URL writes -0 as `0` */
const finite = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true }).map(
    (x) => x + 0,
    (v) => {
      if (typeof v !== 'number') throw new Error('not a number')
      return v
    }
  )
const coord = fc.record({ latitude: finite(-90, 90), longitude: finite(-180, 180) })

const configArb = fc.record(
  {
    visible: fc.boolean(),
    color: userText,
    datasets: fc.array(userText, { maxLength: 3 }),
    breaks: fc.oneof(
      { weight: 4, arbitrary: fc.array(finite(-1e6, 1e6), { maxLength: 4 }) },
      fc.constant('undefined')
    ),
    // decision 2026-12-17: `undefined` removes a value, typed fields included
    thickness: fc.oneof({ weight: 4, arbitrary: fc.nat(20) }, fc.constant('undefined')),
    maxVisibleValue: finite(-1e6, 1e6),
    minVisibleValue: finite(-1e6, 1e6),
    gapSegmentThreshold: finite(0, 1e4),
    filters: fc.record(
      {
        kflag: fc.array(userText, { maxLength: 3 }),
        kgear: userText,
        // decision 2026-12-17: vessel groups read as written (no legacy first-item rule)
        'vessel-groups': fc.array(idText, { maxLength: 2 }),
      },
      { requiredKeys: ['kflag'] }
    ),
    kmode: valueText,
  },
  { requiredKeys: ['visible'] }
)

const instanceArb = fc.record(
  {
    id: idText,
    dataviewId: idText,
    config: configArb,
    datasetsConfig: fc.array(
      fc.record(
        {
          datasetId: userText,
          endpoint: idText,
          params: fc.array(fc.record({ id: idText, value: userText }), { maxLength: 2 }),
        },
        { requiredKeys: ['datasetId', 'endpoint'] }
      ),
      { maxLength: 2 }
    ),
    deleted: fc.boolean(),
  },
  { requiredKeys: ['id', 'config'] }
)

const leaf = fc.oneof(valueText, fc.boolean(), fc.constant(null))
const valueTree = fc.oneof(
  { weight: 3, arbitrary: leaf },
  fc.array(fc.oneof(userText, fc.boolean()), { maxLength: 3 }),
  fc.record({ ka: leaf, kb: fc.array(userText, { maxLength: 2 }) }, { requiredKeys: ['ka'] })
)

const workspaceArb: fc.Arbitrary<Data> = fc.record(
  {
    latitude: finite(-90, 90),
    longitude: finite(-180, 180),
    zoom: finite(0, 22),
    start: userText,
    end: userText,
    reportVesselPage: fc.nat(500),
    reportResultsPerPage: fc.nat(500),
    vGRVesselPage: fc.nat(500),
    vesselIdentityIndex: fc.nat(500),
    reportAreaBounds: fc.array(finite(-180, 180), { minLength: 4, maxLength: 4 }),
    clickedCoordinates: fc.array(finite(-180, 180), { minLength: 2, maxLength: 2 }),
    reportTimeComparison: fc.record({
      start: userText,
      compareStart: userText,
      duration: fc.oneof({ weight: 4, arbitrary: fc.nat(100) }, fc.constant('undefined')),
      durationType: fc.constantFrom('days', 'months'),
    }),
    // decision 2026-12-17: no legacy `true` alias, mapDrawing reads as written
    mapDrawing: fc.constantFrom<string | boolean>('polygons', 'points', true, false),
    // decision 2026-12-17: the legacy analysis param is a param like any other
    analysis: valueTree,
    mapRulers: fc.array(
      fc.record({ id: fc.nat(1e6), start: coord, end: coord }, { requiredKeys: ['id'] }),
      { maxLength: 2 }
    ),
    mapAnnotations: fc.array(
      fc.record(
        {
          id: fc.nat(1e6),
          lon: finite(-180, 180),
          lat: finite(-90, 90),
          label: userText,
          color: userText,
        },
        { requiredKeys: ['id', 'lon', 'lat', 'label'] }
      ),
      { maxLength: 2 }
    ),
    dataviewInstances: fc.array(instanceArb, { maxLength: 3 }),
    dataviewInstancesOrder: fc.array(idText, { maxLength: 3 }),
    sidebarOpen: fc.boolean(),
    kfree: valueTree,
    kother: valueTree,
    kgone: fc.constant(undefined),
    // qs reads an array over 20 items as an object unless arrayLimit allows it
    klong: fc.array(fc.constantFrom('a', 'b'), { maxLength: 24 }),
  },
  { requiredKeys: [] }
)

// ---------------------------------------------------------------------------
// Model: the workspace itself
// ---------------------------------------------------------------------------

/** round trip: an `undefined` value is not written, the string `undefined` reads as undefined */
function readBack(value: unknown): unknown {
  if (value === 'undefined') return UNDEFINED
  if (Array.isArray(value)) return value.map(readBack)
  if (value !== null && typeof value === 'object') {
    const out: Data = {}
    for (const [key, v] of Object.entries(value)) {
      if (v !== undefined) out[key] = readBack(v)
    }
    return out
  }
  return value
}

type RoundTrip = { read: Data; removes: boolean }

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(strings)
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

const roundTripModel = (w: Data): RoundTrip => ({
  read: readBack(w) as Data,
  removes: strings(w).includes('undefined'),
})

// ---------------------------------------------------------------------------
// Driver: write, sort, read, write again, read and write again
// ---------------------------------------------------------------------------

function roundTripDriver(w: Data, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const url = writeUrl(w)
    observe('url', url)
    const read = readUrl(url)
    observe('read', mark(read))
    const url2 = writeUrl(read)
    observe('url2', url2)
    observe('url3', writeUrl(readUrl(url2)))
  } catch (error) {
    observe('error', String(error))
  }
}

// ---------------------------------------------------------------------------
// Check helpers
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

const corrupt =
  (checkpoint: string, change: (value: never) => unknown) => (trace: readonly Observation[]) =>
    trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: change(o.value as never) } : o))

// ---------------------------------------------------------------------------
// Reach for round trip and stable url
// ---------------------------------------------------------------------------

function roundTripReached(w: Data): string[] {
  const all = strings(w)
  const counts = new Map<string, number>()
  for (const s of all) counts.set(s, (counts.get(s) ?? 0) + 1)
  const repeated = [...counts].some(([s, n]) => n > 1 && s.length > 5)
  const states = new Set<string>()
  const add = (state: string, when: boolean) => when && states.add(state)
  add('repeated value', repeated)
  add('token-like text beside tokens', repeated && all.some((s) => /~\d/.test(s)))
  add(
    'vessel- prefix of a repeated value',
    all.some((s) => s.includes('vessel-') && (counts.get(s.replace('vessel-', '')) ?? 0) > 1)
  )
  add(
    'keyword text',
    all.some((s) => KEYWORDS.includes(s))
  )
  add('undefined text', all.includes('undefined'))
  add(
    'percent text in a decoded field',
    [
      w.start,
      w.end,
      ...((w.dataviewInstances as Data[] | undefined) ?? []).flatMap((d) => {
        const c = d.config as Data
        return [c.color, ...((c.datasets as string[] | undefined) ?? [])]
      }),
    ].some((s) => typeof s === 'string' && /%[0-9a-fA-F]{2}/.test(s))
  )
  add(
    'typed numbers in rulers and annotations',
    ((w.mapRulers as unknown[] | undefined)?.length ?? 0) > 0 ||
      ((w.mapAnnotations as unknown[] | undefined)?.length ?? 0) > 0
  )
  add(
    'empty list',
    Object.values(w).some((v) => Array.isArray(v) && v.length === 0)
  )
  add('list over 20 items', ((w.klong as unknown[] | undefined)?.length ?? 0) > 20)
  add(
    'ruler without ends',
    ((w.mapRulers as Data[] | undefined) ?? []).some((r) => !('start' in r) || !('end' in r))
  )
  add(
    'removed typed list',
    ((w.dataviewInstances as Data[] | undefined) ?? []).some(
      (d) => (d.config as Data).breaks === 'undefined'
    )
  )
  return [...states]
}

// ---------------------------------------------------------------------------
// Constructed histories: the findings and every boundary the laws name
// ---------------------------------------------------------------------------

const layer = (id: string, config: Data): Data => ({ id, config: { visible: true, ...config } })
const twoLayersSharing = (dataset: string) => [
  layer('fishing-1', { datasets: [dataset] }),
  layer('iab2', { datasets: [dataset] }),
]

const roundTripConstructed = [
  {
    name: 'label with a token',
    enters: [
      'repeated value',
      'token-like text beside tokens',
      'typed numbers in rulers and annotations',
    ],
    build: (base: Data): Data => ({
      ...base,
      dataviewInstances: twoLayersSharing(REPEATED[0]),
      mapAnnotations: [{ id: 1, lon: 1, lat: 2, label: 'Buoy ~0' }],
      kfree: 'see vessel-~0 here',
    }),
  },
  {
    name: 'keywords',
    enters: ['keyword text'],
    build: (base: Data): Data => ({
      ...base,
      kfree: 'true',
      kother: { ka: 'null', kb: ['false'] },
    }),
  },
  {
    name: 'removal',
    enters: ['undefined text'],
    build: (base: Data): Data => ({
      ...base,
      kfree: 'undefined',
      reportTimeComparison: {
        start: 'abcdefgh',
        compareStart: 'abcdefgh',
        duration: 'undefined',
        durationType: 'days',
      },
      dataviewInstances: [layer('iab3', { kmode: 'undefined', thickness: 'undefined' })],
    }),
  },
  {
    name: 'vessel prefix',
    enters: ['repeated value', 'vessel- prefix of a repeated value'],
    build: (base: Data): Data => ({
      ...base,
      dataviewInstances: [
        layer('vessel-abcdefgh', { datasets: ['abcdefgh', 'abc-abcdefgh'] }),
        layer('fishing-1', { datasets: ['abcdefgh', 'abc-abcdefgh'] }),
      ],
      kfree: 'abc-vessel-abcdefgh',
    }),
  },
  {
    name: 'percent text',
    enters: ['percent text in a decoded field'],
    build: (base: Data): Data => ({
      ...base,
      start: '%25',
      end: 'a%2b',
      dataviewInstances: [layer('iab4', { color: '#ff%23', datasets: ['a%25b'] })],
    }),
  },
  {
    name: 'rulers and annotations',
    enters: ['typed numbers in rulers and annotations'],
    build: (base: Data): Data => ({
      ...base,
      mapRulers: [
        { id: 3, start: { latitude: 1.5, longitude: -2 }, end: { latitude: 10, longitude: 20.25 } },
      ],
      mapAnnotations: [{ id: 7, lon: -3.5, lat: 40, label: 'port', color: '#ff0000' }],
    }),
  },
  {
    name: 'empty lists',
    enters: ['empty list'],
    build: (): Data => ({ dataviewInstances: [], mapRulers: [], zoom: 3, kfree: [] }),
  },
  {
    name: 'long list',
    enters: ['list over 20 items'],
    build: (base: Data): Data => ({
      ...base,
      klong: Array.from({ length: 22 }, (_, i) => (i % 3 ? 'a' : 'b')),
    }),
  },
  {
    name: 'ruler without ends',
    enters: ['ruler without ends', 'typed numbers in rulers and annotations'],
    build: (base: Data): Data => ({
      ...base,
      mapRulers: [{ id: 4 }, { id: 5, start: { latitude: 1, longitude: 2 } }],
    }),
  },
  {
    name: 'breaks removed',
    enters: ['removed typed list', 'undefined text'],
    build: (base: Data): Data => ({
      ...base,
      dataviewInstances: [layer('iab5', { breaks: 'undefined' })],
    }),
  },
]

const roundTripHistories = {
  arbitrary: workspaceArb,
  runs: 100,
  fixedSeeds: [20261217],
  states: [...new Set(roundTripConstructed.flatMap((c) => c.enters))],
  constructed: roundTripConstructed,
}

const roundTripShared = {
  histories: roundTripHistories,
  model: roundTripModel,
  driver: roundTripDriver,
  reached: roundTripReached,
}

// ---------------------------------------------------------------------------
// Law: round trip
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'url-workspace-round-trip',
  law: {
    statement:
      'For every workspace the app writes (known and free keys; strings of any characters, including ~N, % escapes and the words true, false and null; booleans; null; arrays; nested objects; numbers in the typed fields), parseWorkspace of the sorted stringifyWorkspace URL deep-equals the workspace, with no tk and no urlIssues key; an undefined value is not written, the string undefined reads back as undefined.',
    authority: `README "Modify and serialize back"; url-workspace.spec.ts "should round-trip parse and stringify correctly"; apps/platform/router.tsx uses the pair as parseSearch/stringifySearch; RulerData, MapAnnotation and ReportActivityTimeComparison type the numbers. ${DECISION}: user text that looks like a token or a keyword (true, false, null) round-trips; key=undefined removes a value; tk is not part of the workspace.`,
    limits:
      'Free keys never equal an abbreviation, tk or urlIssues; no legacy dataset ids or endpoints; numbers outside the typed fields read back as strings; arrays hold no null or undefined items; objects are never empty.',
  },
  owns: [
    'src/url-workspace/url-workspace.ts#parseWorkspace',
    'src/url-workspace/url-workspace.ts#stringifyWorkspace',
  ],
  ...roundTripShared,
  check: (_w, trace, e) => {
    const read = need<Data>(trace, 'read', 'round trip')
    if (isVerdict(read)) return read
    return differs('read', 'round trip', read, e.read) ?? pass
  },
  calibrations: [
    {
      name: 'a list lost',
      law: 'round trip',
      history: { constructed: 'empty lists' },
      corrupt: corrupt('read', (r: Data) => ({ ...r, mapRulers: undefined })),
    },
    {
      name: 'tk leaked',
      law: 'round trip',
      history: { constructed: 'empty lists' },
      corrupt: corrupt('read', (r: Data) => ({ ...r, tk: ['abcdefgh'] })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: stable url
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'url-workspace-stable-url',
  law: {
    statement:
      'For every workspace the app writes, writing back the workspace read from its sorted URL, then reading and writing again, gives the same URL; when the workspace holds no string undefined, that URL is the one first written.',
    authority:
      'apps/platform/router.tsx normalizeSearchString ("needed to match how TanStack Router normalizes the search string for SSR requests"); url-workspace.spec.ts "should round-trip empty arrays, also when normalized by URLSearchParams".',
    limits: 'The same workspaces as the round trip law.',
  },
  owns: [
    'src/url-workspace/url-workspace.ts#parseWorkspace',
    'src/url-workspace/url-workspace.ts#stringifyWorkspace',
  ],
  ...roundTripShared,
  check: (_w, trace, e) => {
    const url = need<string>(trace, 'url', 'stable url')
    if (isVerdict(url)) return url
    const url2 = need<string>(trace, 'url2', 'stable url')
    if (isVerdict(url2)) return url2
    const url3 = need<string>(trace, 'url3', 'stable url')
    if (isVerdict(url3)) return url3
    return (
      differs('url3', 'stable url', url3, url2) ??
      (e.removes ? undefined : differs('url2', 'stable url', url2, url)) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'url drifts',
      law: 'stable url',
      history: { constructed: 'empty lists' },
      corrupt: corrupt('url3', (u: string) => `${u}&zoom=4`),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: short urls
// ---------------------------------------------------------------------------

/** decision 2026-12-17: only values as long as a dataset id are worth a `tk` entry */
const MIN_TOKEN_LENGTH = 20

/** Every written string, except under keys named start or end, which stay readable */
function tokenCandidates(value: unknown, key = ''): string[] {
  if (key === 'start' || key === 'end') return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap((v) => tokenCandidates(v))
  if (value !== null && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => tokenCandidates(v, k))
  return []
}

/** short urls: the strings written once in `tk`, in sorted order */
function expectedTokens(w: Data): string[] {
  const counts = new Map<string, number>()
  for (const s of tokenCandidates(w)) counts.set(s, (counts.get(s) ?? 0) + 1)
  return [...counts]
    .filter(([s, n]) => n > 1 && s.length >= MIN_TOKEN_LENGTH && s !== 'undefined')
    .map(([s]) => s)
    .sort()
}

/** The `tk[i]` values of a URL, by index */
const urlTokens = (url: string) =>
  [...new URLSearchParams(url)]
    .flatMap(([key, value]): [number, string][] => {
      const index = key.match(/^tk\[(\d+)\]$/)
      return index ? [[Number(index[1]), value]] : []
    })
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value)

function tokenReached(w: Data): string[] {
  const counts = new Map<string, number>()
  for (const s of tokenCandidates(w)) counts.set(s, (counts.get(s) ?? 0) + 1)
  const repeated = [...counts].filter(([, n]) => n > 1).map(([s]) => s)
  const states = new Set<string>()
  if (repeated.some((s) => s.length >= MIN_TOKEN_LENGTH)) states.add('long repeated value')
  if (repeated.some((s) => s.length > 5 && s.length < MIN_TOKEN_LENGTH))
    states.add('short repeated value')
  if (
    tokenCandidates(w).some(
      (s) => s.startsWith('vessel-') && expectedTokens(w).includes(s.slice('vessel-'.length))
    )
  )
    states.add('vessel- prefix of a long repeated value')
  if (repeated.some((s) => s.length === MIN_TOKEN_LENGTH)) states.add('repeat of exactly 20')
  if ([w.start, w.end].some((s) => typeof s === 'string' && expectedTokens(w).includes(s)))
    states.add('start holds a tk value')
  return [...states]
}

const tokenConstructed = [
  {
    name: 'long and short repeats',
    enters: ['long repeated value', 'short repeated value'],
    build: (base: Data): Data => ({
      ...base,
      dataviewInstances: twoLayersSharing(REPEATED[0]),
      kfree: 'abc-vessel-abcdefgh',
      kother: ['abc-vessel-abcdefgh', 'abcdefgh', 'abcdefgh'],
    }),
  },
  {
    name: 'twenty characters',
    enters: ['long repeated value', 'repeat of exactly 20'],
    build: (base: Data): Data => ({ ...base, kfree: [TWENTY, TWENTY] }),
  },
  {
    name: 'start holds a repeat',
    enters: ['long repeated value', 'start holds a tk value'],
    build: (base: Data): Data => ({
      ...base,
      start: REPEATED[0],
      end: REPEATED[0],
      dataviewInstances: twoLayersSharing(REPEATED[0]),
    }),
  },
  {
    name: 'vessel prefix of a long repeat',
    enters: ['long repeated value', 'vessel- prefix of a long repeated value'],
    build: (base: Data): Data => ({
      ...base,
      dataviewInstances: [
        layer('vessel-public-global-fishing-effort:v3.0', { datasets: [REPEATED[0]] }),
        layer('fishing-1', { datasets: [REPEATED[0]] }),
      ],
    }),
  },
]

oracleProperty({
  id: 'url-workspace-short-urls',
  law: {
    statement:
      'For every workspace the app writes, each string of at least 20 characters that occurs more than once (outside keys named start or end, and never the string undefined) is written once, as a tk entry, with tk in sorted order; no shorter string is ever written to tk; no other param holds a tk value, and a vessel- id whose rest is a tk value is written vessel-~N; start and end params hold their own text, never a token.',
    authority: `url-workspace.ts "Replace repeated values"; url-workspace.spec.ts "should tokenize repeated values", "should not tokenize short values". ${DECISION}: only values as long as a dataset id are tokenized (a tk entry costs about 11 characters, so a shorter value used twice makes the URL longer). Decision by Jose Angel (GitHub j8seangel), 2026-12-18: vessel-~N is promised.`,
    limits: 'The same workspaces as the round trip law.',
  },
  owns: [
    'src/url-workspace/url-workspace.ts#parseWorkspace',
    'src/url-workspace/url-workspace.ts#stringifyWorkspace',
  ],
  histories: {
    arbitrary: workspaceArb,
    runs: 100,
    fixedSeeds: [20261217],
    states: [...new Set(tokenConstructed.flatMap((c) => c.enters))],
    constructed: tokenConstructed,
  },
  model: expectedTokens,
  driver: roundTripDriver,
  reached: tokenReached,
  check: (_w, trace, tokens) => {
    const url = need<string>(trace, 'url', 'short urls')
    if (isVerdict(url)) return url
    const verdict = differs('url', 'short urls', urlTokens(url), tokens)
    if (verdict) return verdict
    const isStartOrEnd = (key: string) => /(^|\[)(start|end)\]?$/.test(key)
    const startToken = [...new URLSearchParams(url)].find(
      ([key, value]) => isStartOrEnd(key) && /^(vessel-)?~\d+$/.test(value)
    )
    if (startToken)
      return violation('url', `${startToken[0]} holds a token`, 'short urls', {
        actual: startToken[1],
        expected: 'its own text',
      })
    const repeatedParam = [...new URLSearchParams(url)].find(
      ([key, value]) =>
        !key.startsWith('tk[') &&
        !isStartOrEnd(key) &&
        tokens.some((t) => value === t || value === `vessel-${t}`)
    )
    return repeatedParam
      ? violation('url', `${repeatedParam[0]} holds a tk value`, 'short urls', {
          actual: repeatedParam[1],
          expected: 'a ~N token',
        })
      : pass
  },
  calibrations: [
    {
      name: 'short value tokenized',
      law: 'short urls',
      history: { constructed: 'long and short repeats' },
      corrupt: corrupt('url', (u: string) => `${u}&tk%5B9%5D=abcdefgh`),
    },
  ],
})

// ---------------------------------------------------------------------------
// Histories for url issues: URLs built from pieces whose repair the model knows
// ---------------------------------------------------------------------------

const NUM_OK = ['0', '1', '2', '3', '4', '12', '-3.5', '1e-7', '1e+21', '2.5', '7']
const NUM_BAD = ['abc', '', '1e999', '3abc', 'NaN', 'Infinity', '0x10', ' 1', 'true', '1,2']
/** null and undefined are kept: they are not numbers to repair */
const NUM_KEPT = ['null', 'undefined']
const numText = fc.constantFrom(...NUM_OK, ...NUM_BAD, ...NUM_KEPT)
/** decision 2026-12-18: in a numeric array a null item is bad and an undefined item is removed */
const itemNumText = numText
const numberList = (minLength: number, maxLength: number) =>
  fc.oneof(
    { weight: 4, arbitrary: fc.array(itemNumText, { minLength, maxLength }) },
    fc.constant('scalar' as const)
  )

/** Hand-written text the writer never produces, and what it reads as (decision 2026-12-18) */
const FREE: Record<string, unknown> = {
  '~abc': '~abc',
  'vessel-~abc': 'vessel-~abc',
  '~5': '~5',
  xtrue: 'xtrue',
  'vessel-~true': 'vessel-~true',
  bare: null,
  'bad escape': '%E0%A4%A',
  plain: 'plain',
}

/** url issues: a decimal number, as String(n) writes a finite number */
const isNumberText = (t: string) =>
  /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(t) && Number.isFinite(Number(t))
/** url issues: an integer field takes digits only (decision 2026-12-17: no truncation) */
const isIntegerText = (t: string) => /^-?\d+$/.test(t)

/** Top-level integer params, as the app writes them */
const INT_PARAMS = {
  reportVesselPage: 'rVP',
  reportResultsPerPage: 'reportResultsPerPage',
  reportEventsPortsPage: 'reportEventsPortsPage',
  vGRVesselPage: 'vGRVesselPage',
  vGRVesselsResultsPerPage: 'vGRVesselsResultsPerPage',
  vGREventsVesselPage: 'vGREventsVesselPage',
  vGREventsResultsPerPage: 'vGREventsResultsPerPage',
  vesselIdentityIndex: 'vesselIdentityIndex',
} as const
type IntParam = keyof typeof INT_PARAMS
const INT_KEYS = Object.keys(INT_PARAMS) as IntParam[]

const ID_SHAPES = [
  'ok',
  'numeric',
  'boolean',
  'empty',
  'nested',
  'null',
  'missing',
  'scalar',
] as const
type IdShape = (typeof ID_SHAPES)[number]
type NumberList = 'scalar' | string[]
type InstanceSpec = {
  id: IdShape
  dataviewId?: 'text' | 'boolean' | 'null'
  thickness?: string
  breaks?: NumberList | 'null'
}
type RulerSpec = { shape: 'ok' | 'scalar' | 'null' | 'list'; id: string; latitude?: string }
type AnnotationSpec = 'scalar' | { id: string }
type IssueHistory = {
  latitude?: string
  zoom?: string
  ints?: Partial<Record<IntParam, string>>
  reportAreaBounds?: NumberList
  clickedCoordinates?: NumberList
  duration?: string
  instances?: 'scalar' | InstanceSpec[]
  instancesAsObject?: boolean
  rulers?: 'scalar' | 'null' | 'undefined' | RulerSpec[]
  annotations?: 'scalar' | AnnotationSpec[]
  free?: string
}

const issueArb: fc.Arbitrary<IssueHistory> = fc.record(
  {
    latitude: numText,
    zoom: numText,
    ints: fc.record(Object.fromEntries(INT_KEYS.map((k) => [k, numText])), {
      requiredKeys: [],
    }) as fc.Arbitrary<Partial<Record<IntParam, string>>>,
    reportAreaBounds: numberList(1, 4),
    clickedCoordinates: numberList(1, 2),
    duration: numText,
    instances: fc.oneof(
      fc.constant('scalar' as const),
      fc.array(
        fc.record(
          {
            id: fc.constantFrom(...ID_SHAPES),
            dataviewId: fc.constantFrom('text' as const, 'boolean' as const, 'null' as const),
            thickness: numText,
            breaks: fc.oneof(
              { weight: 4, arbitrary: numberList(1, 3) },
              fc.constant('null' as const)
            ),
          },
          { requiredKeys: ['id'] }
        ),
        { minLength: 1, maxLength: 5 }
      )
    ),
    instancesAsObject: fc.boolean(),
    rulers: fc.oneof(
      fc.constantFrom('scalar' as const, 'null' as const, 'undefined' as const),
      fc.array(
        fc.record(
          {
            shape: fc.constantFrom(
              'ok' as const,
              'scalar' as const,
              'null' as const,
              'list' as const
            ),
            id: numText,
            latitude: numText,
          },
          { requiredKeys: ['shape', 'id'] }
        ),
        { minLength: 1, maxLength: 3 }
      )
    ),
    annotations: fc.oneof(
      fc.constant('scalar' as const),
      fc.array(fc.oneof(fc.constant('scalar' as const), fc.record({ id: numText })), {
        minLength: 1,
        maxLength: 3,
      })
    ),
    free: fc.constantFrom(...Object.keys(FREE)),
  },
  { requiredKeys: [] }
)

type Issue = { param: string; reason: 'not-a-number' | 'not-a-list' | 'invalid-item' }
type IssuePlan = { history: IssueHistory; query: string }
type IssueExpected = {
  issues: Issue[]
  /** paths that must be absent from the read workspace */
  leftOut: string[][]
  /** the ids of the instances that are kept, in order */
  keptIds: string[]
  /** each number field that is kept, with the value it reads as */
  kept: { path: string[]; value: unknown }[]
}

const enc = encodeURIComponent

/** The query the pieces write, with abbreviated keys as the app writes them */
function buildQuery(h: IssueHistory): string {
  const parts: string[] = []
  const put = (key: string, value: string) => parts.push(`${key}=${enc(value)}`)
  if (h.latitude !== undefined) put('latitude', h.latitude)
  if (h.zoom !== undefined) put('zoom', h.zoom)
  INT_KEYS.forEach((k) => {
    const text = h.ints?.[k]
    if (text !== undefined) put(INT_PARAMS[k], text)
  })
  const numberList = (key: string, list: NumberList | undefined) => {
    if (list === 'scalar') put(key, 'abc')
    else list?.forEach((t, i) => put(`${key}[${i}]`, t))
  }
  numberList('rAB', h.reportAreaBounds)
  numberList('cCo', h.clickedCoordinates)
  if (h.duration !== undefined) {
    put('rTC[duration]', h.duration)
    put('rTC[start]', '2024-01-01')
  }
  if (h.instances === 'scalar') put('dvIn', 'foo')
  else
    h.instances?.forEach((spec, k) => {
      // an index over qs's arrayLimit makes dvIn an object
      const at = `dvIn[${h.instancesAsObject ? 1001 + k : k}]`
      if (spec.id === 'scalar') {
        put(at, 'x')
        return
      }
      if (spec.id === 'ok') put(`${at}[id]`, `layer-${k}`)
      if (spec.id === 'numeric') put(`${at}[id]`, '12')
      if (spec.id === 'boolean') put(`${at}[id]`, 'true')
      if (spec.id === 'empty') put(`${at}[id]`, '')
      if (spec.id === 'nested') put(`${at}[id][x]`, '1')
      if (spec.id === 'null') parts.push(`${at}[id]`)
      if (spec.dataviewId === 'text') put(`${at}[dvId]`, `dv-${k}`)
      if (spec.dataviewId === 'boolean') put(`${at}[dvId]`, 'true')
      if (spec.dataviewId === 'null') parts.push(`${at}[dvId]`)
      put(`${at}[cfg][vis]`, 'true')
      if (spec.thickness !== undefined) put(`${at}[cfg][thickness]`, spec.thickness)
      if (spec.breaks === 'null') put(`${at}[cfg][breaks]`, 'null')
      else numberList(`${at}[cfg][breaks]`, spec.breaks)
    })
  if (h.rulers === 'scalar') put('mR', '5')
  else if (h.rulers === 'null' || h.rulers === 'undefined') put('mR', h.rulers)
  else
    h.rulers?.forEach((r, k) => {
      if (r.shape === 'scalar') put(`mR[${k}]`, 'x')
      else if (r.shape === 'null') parts.push(`mR[${k}]`)
      else if (r.shape === 'list') put(`mR[${k}][0]`, 'x')
      else {
        put(`mR[${k}][id]`, r.id)
        if (r.latitude !== undefined) {
          put(`mR[${k}][start][latitude]`, r.latitude)
          put(`mR[${k}][start][longitude]`, '1')
        }
      }
    })
  if (h.annotations === 'scalar') put('mA', 'x')
  else
    h.annotations?.forEach((a, k) => {
      if (a === 'scalar') {
        put(`mA[${k}]`, 'x')
      } else {
        put(`mA[${k}][id]`, a.id)
        put(`mA[${k}][label]`, 'port')
      }
    })
  if (h.free === 'bare') parts.push('kfree')
  else if (h.free === 'bad escape') parts.push('kfree=%E0%A4%A')
  else if (h.free !== undefined) put('kfree', h.free)
  return parts.join('&')
}

const notNumber = (t: string | undefined) =>
  t !== undefined && !NUM_KEPT.includes(t) && !isNumberText(t)
const notInteger = (t: string | undefined) =>
  t !== undefined && !NUM_KEPT.includes(t) && !isIntegerText(t)
/** url issues: what a kept number text reads as; undefined stays, present */
const numberValue = (t: string) => (t === 'null' ? null : t === 'undefined' ? UNDEFINED : Number(t))

function issueModel(plan: IssuePlan): IssueExpected {
  const h = plan.history
  const issues: Issue[] = []
  const leftOut: string[][] = []
  const kept: IssueExpected['kept'] = []
  const nan = (param: string, path: string[]) => {
    issues.push({ param, reason: 'not-a-number' })
    leftOut.push(path)
  }
  /** One number field: left out and reported, or kept with its value */
  const field = (text: string | undefined, integer: boolean, param: string, path: string[]) => {
    if (text === undefined) return
    if (integer ? notInteger(text) : notNumber(text)) nan(param, path)
    else kept.push({ path, value: numberValue(text) })
  }
  /**
   * A number list: left out whole, naming each bad item, or kept with its values. An undefined
   * item is removed, so the items after it move up; a null item is bad.
   */
  const list = (texts: NumberList | undefined, param: string, path: string[]) => {
    if (!texts) return
    if (texts === 'scalar') return nan(param, path)
    const items = texts.filter((t) => t !== 'undefined')
    const bad = items.flatMap((t, i) => (t === 'null' || notNumber(t) ? [i] : []))
    bad.forEach((i) => issues.push({ param: `${param}[${i}]`, reason: 'not-a-number' }))
    if (bad.length) leftOut.push(path)
    else kept.push({ path, value: items.map(Number) })
  }
  const notAList = (param: string) => {
    issues.push({ param, reason: 'not-a-list' })
    kept.push({ path: [param], value: [] })
  }
  field(h.latitude, false, 'latitude', ['latitude'])
  field(h.zoom, false, 'zoom', ['zoom'])
  INT_KEYS.forEach((k) => field(h.ints?.[k], true, k, [k]))
  list(h.reportAreaBounds, 'reportAreaBounds', ['reportAreaBounds'])
  list(h.clickedCoordinates, 'clickedCoordinates', ['clickedCoordinates'])
  if (h.free !== undefined) kept.push({ path: ['kfree'], value: FREE[h.free] })
  field(h.duration, true, 'reportTimeComparison.duration', ['reportTimeComparison', 'duration'])
  const keptIds: string[] = []
  if (h.instances === 'scalar') notAList('dataviewInstances')
  else
    h.instances?.forEach((spec, k) => {
      if (['empty', 'nested', 'null', 'missing', 'scalar'].includes(spec.id)) {
        issues.push({ param: `dataviewInstances[${k}]`, reason: 'invalid-item' })
        return
      }
      const j = keptIds.length
      keptIds.push(spec.id === 'ok' ? `layer-${k}` : spec.id === 'numeric' ? '12' : 'true')
      const instance = ['dataviewInstances', String(j)]
      const config = [...instance, 'config']
      if (spec.dataviewId !== undefined)
        kept.push({
          path: [...instance, 'dataviewId'],
          value: { text: `dv-${k}`, boolean: 'true', null: null }[spec.dataviewId],
        })
      field(spec.thickness, true, `dataviewInstances[${k}].config.thickness`, [
        ...config,
        'thickness',
      ])
      if (spec.breaks === 'null') kept.push({ path: [...config, 'breaks'], value: null })
      else list(spec.breaks, `dataviewInstances[${k}].config.breaks`, [...config, 'breaks'])
    })
  if (h.rulers === 'scalar') notAList('mapRulers')
  else if (h.rulers === 'null' || h.rulers === 'undefined')
    kept.push({ path: ['mapRulers'], value: numberValue(h.rulers) })
  else {
    let j = 0
    h.rulers?.forEach((r, k) => {
      if (r.shape !== 'ok') {
        issues.push({ param: `mapRulers[${k}]`, reason: 'invalid-item' })
        return
      }
      const ruler = ['mapRulers', String(j)]
      field(r.id, true, `mapRulers[${k}].id`, [...ruler, 'id'])
      field(r.latitude, false, `mapRulers[${k}].start.latitude`, [...ruler, 'start', 'latitude'])
      j++
    })
  }
  if (h.annotations === 'scalar') notAList('mapAnnotations')
  else {
    let j = 0
    h.annotations?.forEach((a, k) => {
      if (a === 'scalar') {
        issues.push({ param: `mapAnnotations[${k}]`, reason: 'invalid-item' })
        return
      }
      field(a.id, true, `mapAnnotations[${k}].id`, ['mapAnnotations', String(j), 'id'])
      j++
    })
  }
  return { issues, leftOut, keptIds, kept }
}

function issueDriver(plan: IssuePlan, observe: (checkpoint: string, value: unknown) => void) {
  try {
    observe('read', readMarked(plan.query))
  } catch (error) {
    observe('error', String(error))
  }
}

const issueKey = (i: Issue) => `${i.param} ${i.reason}`
const sortedIssues = (issues: readonly Issue[]) => issues.map(issueKey).sort()

function at(value: unknown, path: readonly string[]): { has: boolean; value: unknown } {
  let current: unknown = value
  for (const key of path) {
    if (current === null || typeof current !== 'object' || !(key in current))
      return { has: false, value: undefined }
    current = (current as Data)[key]
  }
  return { has: true, value: current }
}

function issueReached(plan: IssuePlan, _trace: readonly Observation[], e: IssueExpected) {
  const states = new Set<string>()
  const add = (state: string, when: boolean) => when && states.add(state)
  const h = plan.history
  const ints = [...Object.values(h.ints ?? {}), h.duration]
  const numbers = [h.latitude, h.zoom, ...ints]
  add(
    'not a number',
    e.issues.some((i) => i.reason === 'not-a-number')
  )
  add(
    'kept null or undefined',
    numbers.some((t) => t !== undefined && NUM_KEPT.includes(t))
  )
  add(
    'bad array item',
    e.issues.some((i) => /\[\d+\]$/.test(i.param) && i.reason === 'not-a-number')
  )
  add(
    'dropped item',
    e.issues.some((i) => i.reason === 'invalid-item')
  )
  add(
    'not a list',
    e.issues.some((i) => i.reason === 'not-a-list')
  )
  add(
    'non-string id',
    Array.isArray(h.instances) && h.instances.some((s) => s.id === 'numeric' || s.id === 'boolean')
  )
  add(
    'decimal in an integer field',
    ints.some((t) => t !== undefined && isNumberText(t) && !isIntegerText(t))
  )
  add('clean url', e.issues.length === 0 && plan.query !== '')
  const lists = [h.reportAreaBounds, h.clickedCoordinates]
  const instances = Array.isArray(h.instances) ? h.instances : []
  for (const spec of instances) lists.push(spec.breaks === 'null' ? undefined : spec.breaks)
  add(
    'null item',
    lists.some((l) => Array.isArray(l) && l.includes('null'))
  )
  add(
    'undefined item',
    lists.some((l) => Array.isArray(l) && l.includes('undefined'))
  )
  add('scalar number list', lists.includes('scalar'))
  add(
    'ruler coordinates',
    Array.isArray(h.rulers) && h.rulers.some((r) => r.shape === 'ok' && r.latitude !== undefined)
  )
  add(
    'ruler item that is a list',
    Array.isArray(h.rulers) && h.rulers.some((r) => r.shape === 'list')
  )
  add('null or undefined list', h.rulers === 'null' || h.rulers === 'undefined')
  add('instances as an object', !!h.instancesAsObject && instances.length > 0)
  add(
    'non-string dataviewId',
    instances.some((s) => s.dataviewId === 'boolean')
  )
  add('hand-written text', h.free !== undefined && h.free !== 'plain')
  return [...states]
}

const issueConstructed = [
  {
    name: 'bad numbers',
    enters: ['not a number'],
    build: (): IssueHistory => ({
      latitude: 'abc',
      zoom: '',
      ints: { reportVesselPage: '3abc', vesselIdentityIndex: '1e999' },
      duration: 'NaN',
    }),
  },
  {
    name: 'kept null and undefined',
    enters: ['kept null or undefined', 'clean url'],
    build: (): IssueHistory => ({
      latitude: 'null',
      zoom: 'undefined',
      ints: { reportVesselPage: '2' },
    }),
  },
  {
    name: 'bad bounds',
    enters: ['bad array item', 'not a number'],
    build: (): IssueHistory => ({ reportAreaBounds: ['1', 'abc', '2', '3'] }),
  },
  {
    name: 'dropped layers',
    enters: ['dropped item', 'bad array item', 'not a number'],
    build: (): IssueHistory => ({
      instances: [
        { id: 'empty' },
        { id: 'ok', thickness: 'abc', breaks: ['1', 'abc'] },
        { id: 'scalar' },
        { id: 'nested' },
        { id: 'null' },
      ],
    }),
  },
  {
    name: 'missing id',
    enters: ['dropped item', 'non-string id'],
    build: (): IssueHistory => ({
      instances: [{ id: 'missing' }, { id: 'numeric' }, { id: 'boolean' }],
    }),
  },
  {
    name: 'not lists',
    enters: ['not a list'],
    build: (): IssueHistory => ({ instances: 'scalar', rulers: 'scalar', annotations: 'scalar' }),
  },
  {
    name: 'bad rulers and annotations',
    enters: ['dropped item', 'not a number'],
    build: (): IssueHistory => ({
      rulers: [
        { shape: 'ok', id: 'abc' },
        { shape: 'scalar', id: '1' },
        { shape: 'null', id: '1' },
      ],
      annotations: ['scalar', { id: '1' }],
    }),
  },
  {
    name: 'decimals in integer fields',
    enters: ['decimal in an integer field', 'not a number'],
    build: (): IssueHistory => ({
      ints: { reportVesselPage: '2.5', vGREventsVesselPage: '1e+21', vesselIdentityIndex: '1e-7' },
      duration: '-3.5',
      instances: [{ id: 'ok', thickness: '2.5' }],
      rulers: [{ shape: 'ok', id: '1e+21' }],
      annotations: [{ id: '2.5' }],
    }),
  },
  {
    name: 'null and undefined items',
    enters: ['null item', 'undefined item', 'bad array item', 'not a number'],
    build: (): IssueHistory => ({
      reportAreaBounds: ['1', 'null', '2'],
      clickedCoordinates: ['undefined', '3'],
      instances: [{ id: 'ok', breaks: ['undefined', 'abc'] }],
    }),
  },
  {
    name: 'scalar lists',
    enters: ['scalar number list', 'not a number'],
    build: (): IssueHistory => ({
      reportAreaBounds: 'scalar',
      instances: [
        { id: 'ok', breaks: 'scalar' },
        { id: 'ok', breaks: 'null' },
      ],
    }),
  },
  {
    name: 'rulers in depth',
    enters: ['ruler coordinates', 'ruler item that is a list', 'dropped item', 'not a number'],
    build: (): IssueHistory => ({
      rulers: [
        { shape: 'list', id: '1' },
        { shape: 'ok', id: '2', latitude: 'abc' },
        { shape: 'ok', id: '3', latitude: '2.5' },
      ],
    }),
  },
  {
    name: 'null list',
    enters: ['null or undefined list', 'clean url'],
    build: (): IssueHistory => ({ rulers: 'null', zoom: '3' }),
  },
  {
    name: 'undefined list',
    enters: ['null or undefined list', 'clean url'],
    build: (): IssueHistory => ({ rulers: 'undefined', zoom: '3' }),
  },
  {
    name: 'instances as an object',
    enters: ['instances as an object', 'non-string dataviewId', 'dropped item'],
    build: (): IssueHistory => ({
      instancesAsObject: true,
      instances: [
        { id: 'ok', dataviewId: 'boolean' },
        { id: 'scalar' },
        { id: 'boolean', dataviewId: 'null' },
        { id: 'ok', dataviewId: 'text' },
      ],
    }),
  },
  {
    name: 'tilde text',
    enters: ['hand-written text', 'clean url'],
    build: (): IssueHistory => ({ free: '~abc', zoom: '1' }),
  },
  {
    name: 'keyword-like text',
    enters: ['hand-written text', 'clean url'],
    build: (): IssueHistory => ({ free: 'xtrue', zoom: '1' }),
  },
  {
    name: 'bare key',
    enters: ['hand-written text', 'clean url'],
    build: (): IssueHistory => ({ free: 'bare', zoom: '1' }),
  },
  {
    name: 'bad escape',
    enters: ['hand-written text', 'clean url'],
    build: (): IssueHistory => ({ free: 'bad escape', zoom: '1' }),
  },
  {
    name: 'clean',
    enters: ['clean url'],
    build: (): IssueHistory => ({
      latitude: '-3.5',
      zoom: '7',
      reportAreaBounds: ['1', '2', '3', '4'],
      instances: [{ id: 'ok', thickness: '2', breaks: ['0', '2.5'] }],
      rulers: [{ shape: 'ok', id: '12' }],
      annotations: [{ id: '3' }],
      ints: { reportResultsPerPage: '12', vGRVesselPage: '0' },
    }),
  },
]

// ---------------------------------------------------------------------------
// Law: url issues
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'url-workspace-url-issues',
  law: {
    statement:
      'For every URL, a numeric field whose text is not a decimal number (for an integer field: page fields, vesselIdentityIndex, duration, thickness and ruler or annotation ids, not an integer) is left out (absent) and named in urlIssues as not-a-number; a numeric array is left out whole, naming each bad item, where a null item is bad and an undefined item removes that item; dataviewInstances, mapRulers and mapAnnotations that are not lists read as [] with not-a-list, and dataviewInstances given as an object reads as the list of its values; an item that is not an object, or an instance with no usable id, is dropped with invalid-item; a kept instance id and dataviewId read as strings; null and undefined values are kept (undefined present) and are not issues; a bare key reads as null; hand-written text the writer never produces (~abc, vessel-~abc, a bad % escape) reads as it is; a URL with nothing to repair has no urlIssues key; every kept number reads as the number its text writes.',
    authority: `${DECISION}: parseWorkspace never throws (it runs in the router's parseSearch, so a throw is an SSR 500) and reports the repairs it makes for numbers and for dropped layers or items in a reserved urlIssues key, so the app can show an invalid-link notice. Decisions by Jose Angel (GitHub j8seangel), 2026-12-18: a null item makes a numeric array bad and an undefined item removes it; dataviewId reads as a string; dataviewInstances as an object reads as its values; hand-written text and bare keys read as described.`,
    limits:
      'Params are named by their full key and the index of the item in the list qs reads (an undefined item moves the later ones up); the order of urlIssues is not part of the promise. A bad % escape and qs limits are not issues.',
  },
  owns: ['src/url-workspace/url-workspace.ts#parseWorkspace'],
  histories: {
    arbitrary: issueArb,
    runs: 100,
    fixedSeeds: [20261217],
    states: [...new Set(issueConstructed.flatMap((c) => c.enters))],
    constructed: issueConstructed,
  },
  resolve: (history: IssueHistory): IssuePlan => ({ history, query: buildQuery(history) }),
  model: issueModel,
  driver: issueDriver,
  reached: issueReached,
  check: (_plan, trace, e) => {
    const read = need<Data>(trace, 'read', 'url issues')
    if (isVerdict(read)) return read
    if (e.issues.length === 0 && 'urlIssues' in read)
      return violation('read', 'a URL with nothing to repair has a urlIssues key', 'url issues', {
        actual: read.urlIssues,
        expected: undefined,
      })
    const issues = Array.isArray(read.urlIssues) ? (read.urlIssues as Issue[]) : []
    const verdict = differs('read', 'url issues', sortedIssues(issues), sortedIssues(e.issues))
    if (verdict) return verdict
    // left out means absent: a present undefined would remove the value the app already had
    for (const path of e.leftOut) {
      const found = at(read, path)
      if (found.has)
        return violation('read', `${path.join('.')} is not left out`, 'url issues', {
          actual: found.value,
          expected: 'absent',
        })
    }
    for (const { path, value } of e.kept) {
      const verdict = differs('read', 'url issues', at(read, path).value, value, path.join('.'))
      if (verdict) return verdict
    }
    const instances = Array.isArray(read.dataviewInstances)
      ? (read.dataviewInstances as Data[])
      : []
    return (
      differs(
        'read',
        'url issues',
        instances.map((d) => d.id),
        e.keptIds,
        'the kept instances differ from the URL instances with a usable id'
      ) ?? pass
    )
  },
  calibrations: [
    {
      name: 'issue reported on a clean url',
      law: 'url issues',
      history: { constructed: 'clean' },
      corrupt: corrupt('read', (r: Data) => ({
        ...r,
        urlIssues: [{ param: 'zoom', reason: 'not-a-number' }],
      })),
    },
    {
      name: 'kept instance dropped',
      law: 'url issues',
      history: { constructed: 'clean' },
      corrupt: corrupt('read', (r: Data) => ({ ...r, dataviewInstances: [] })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: no throw, on any query string
// ---------------------------------------------------------------------------

const FRAGMENTS = [
  'zoom=',
  'abc',
  'dvIn',
  '[0]',
  '[1]',
  '[id]',
  '[cfg]',
  '[dsC]',
  '[x]',
  '=',
  '&',
  '%',
  '%E0%A4%A',
  '~0',
  'tk[0]=',
  'mR',
  'mA',
  'rTC[duration]=',
  'x',
  '1',
  '[',
  ']',
  'true',
  'null',
  'undefined',
  'analysis=1',
  'urlIssues',
]
type Fragments = string[]
const fragmentsArb: fc.Arbitrary<Fragments> = fc.array(fc.constantFrom(...FRAGMENTS), {
  maxLength: 14,
})

const REASONS = ['not-a-number', 'not-a-list', 'invalid-item']
const isIssue = (i: unknown) =>
  i !== null &&
  typeof i === 'object' &&
  typeof (i as Data).param === 'string' &&
  REASONS.includes((i as Data).reason as string)

oracleProperty({
  id: 'url-workspace-no-throw',
  law: {
    statement:
      'For every query string, parseWorkspace returns, every dataviewInstances item it returns is an object with a non-empty string id, and urlIssues, when present, is a list of { param, reason } with a known reason.',
    authority: `url-workspace.ts comments on FRONTEND-10F (every instance needs a string id) and on URIError (an unguarded throw in parseSearch is an SSR 500); url-workspace.spec.ts "should not throw on a malformed percent escape", "should keep dataviewInstances ids as strings". ${DECISION}: repairs are reported, never thrown.`,
    limits: 'Query strings are joined from a fixed set of fragments, at most 14.',
  },
  owns: ['src/url-workspace/url-workspace.ts#parseWorkspace'],
  histories: {
    arbitrary: fragmentsArb,
    runs: 200,
    fixedSeeds: [20261217],
    fixed: [
      { name: 'bad escape', history: ['zoom=', '%E0%A4%A'] },
      { name: 'id object', history: ['dvIn', '[0]', '[id]', '[x]', '=', '1'] },
      {
        name: 'null datasetsConfig item',
        history: ['dvIn', '[0]', '[id]', '=', 'x', '&', 'dvIn', '[0]', '[dsC]', '[0]'],
      },
    ],
  },
  resolve: (fragments: Fragments) => fragments.join(''),
  model: () => null,
  driver: (query: string, observe) => {
    try {
      observe('read', readUrl(query))
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_query, trace) => {
    const error = get(trace, 'error')
    if (error !== undefined)
      return violation('error', `parseWorkspace threw: ${String(error)}`, 'no throw')
    const read = need<Data>(trace, 'read', 'no throw')
    if (isVerdict(read)) return read
    const instances = read.dataviewInstances
    // null and undefined are kept as they are, like every other param (url issues law)
    if (instances !== undefined && instances !== null) {
      if (!Array.isArray(instances))
        return violation('read', 'dataviewInstances is not a list', 'no throw')
      const bad = instances.find(
        (d) => d === null || typeof d !== 'object' || typeof d.id !== 'string' || d.id === ''
      )
      if (bad !== undefined)
        return violation('read', 'an instance has no non-empty string id', 'no throw', {
          actual: bad,
          expected: 'an object with a non-empty string id',
        })
    }
    const issues = read.urlIssues
    if (issues !== undefined && !(Array.isArray(issues) && issues.every(isIssue)))
      return violation('read', 'urlIssues is not a list of { param, reason }', 'no throw', {
        actual: issues,
        expected: '{ param, reason }[]',
      })
    return pass
  },
  calibrations: [
    {
      name: 'a parse throws',
      law: 'no throw',
      history: { fixed: 'bad escape' },
      corrupt: (trace) => [...trace, { checkpoint: 'error', value: 'URIError: URI malformed' }],
    },
    {
      name: 'an id that is not a string',
      law: 'no throw',
      history: { fixed: 'id object' },
      corrupt: corrupt('read', (r: Data) => ({ ...r, dataviewInstances: [{ id: { x: '1' } }] })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: unwritable values
// ---------------------------------------------------------------------------

class Point {
  constructor(readonly x: number) {}
}
const ODD_DATE = new Date(Date.UTC(2024, 0, 2, 3, 4, 5))
const ODD_VALUES = {
  map: () => new Map([['a', 1]]),
  set: () => new Set(['a']),
  function: () => () => 1,
  'class instance': () => new Point(1),
  date: () => ODD_DATE,
}
type OddKind = keyof typeof ODD_VALUES
type Unwritable = { kind: OddKind; nested: boolean }
const UNWRITABLE: Unwritable[] = (Object.keys(ODD_VALUES) as OddKind[]).flatMap((kind) => [
  { kind, nested: false },
  { kind, nested: true },
])
/** the workspace with value in place of the odd one; absent when value is undefined */
const unwritableWorkspace = ({ nested }: Unwritable, value: unknown): Data => {
  const at = value === undefined ? {} : { kodd: value }
  return nested ? { kfree: { ka: 'x', ...at } } : { ka: 'x', ...at }
}

oracleProperty({
  id: 'url-workspace-unwritable-values',
  law: {
    statement:
      'For every workspace value a URL cannot hold (a Map, a Set, a function, a class instance), at the top level or nested, stringifyWorkspace leaves the value out and warns once; a Date is written as its ISO string, with no warning.',
    authority: `url-workspace.ts deepReplaceKeys warns "dropped non-serializable value"; qs writes a Date as toISOString. ${DECISION}.`,
    limits: 'One odd value per workspace, next to one plain string.',
  },
  owns: ['src/url-workspace/url-workspace.ts#stringifyWorkspace'],
  histories: { enumerated: UNWRITABLE },
  label: (u) => `${u.kind}${u.nested ? ' nested' : ''}`,
  model: (u) => ({
    // the URL the same workspace writes with the value already left out (or already a string)
    written: writeUrl(
      unwritableWorkspace(u, u.kind === 'date' ? ODD_DATE.toISOString() : undefined)
    ),
    warnings: u.kind === 'date' ? 0 : 1,
  }),
  driver: (u, observe) => {
    const warn = console.warn
    let warnings = 0
    console.warn = () => {
      warnings++
    }
    try {
      observe('written', writeUrl(unwritableWorkspace(u, ODD_VALUES[u.kind]())))
    } catch (error) {
      observe('error', String(error))
    } finally {
      console.warn = warn
    }
    observe('warnings', warnings)
  },
  check: (_u, trace, e) => {
    const written = need<string>(trace, 'written', 'unwritable values')
    if (isVerdict(written)) return written
    return (
      differs('written', 'unwritable values', written, e.written) ??
      differs('warnings', 'unwritable values', get(trace, 'warnings'), e.warnings) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'map written',
      law: 'unwritable values',
      history: { enumerated: 0 },
      corrupt: corrupt('written', (w: string) => `${w}&kodd=%5Bobject%20Map%5D`),
    },
    {
      name: 'no warning',
      law: 'unwritable values',
      history: { enumerated: 1 },
      corrupt: corrupt('warnings', () => 0),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law: old links
// ---------------------------------------------------------------------------

/**
 * The link format: every abbreviation a shared link may hold. A frozen copy on purpose: an
 * entry changed or dropped in production makes every link that uses it unreadable.
 */
const LINK_ABBREVIATIONS: Record<string, string> = {
  activityVisualizationMode: 'aVM',
  bivariateDataviews: 'bDV',
  clickedCoordinates: 'cCo',
  color: 'clr',
  config: 'cfg',
  collapsedSections: 'cS',
  datasetId: 'dsId',
  datasets: 'dss',
  datasetsConfig: 'dsC',
  dataviewId: 'dvId',
  dataviewInstances: 'dvIn',
  dataviewInstancesOrder: 'dvInOr',
  deleted: 'dT',
  detectionsVisualizationMode: 'dVM',
  endpoint: 'ept',
  environmentVisualizationMode: 'eVM',
  featureFlag: 'fF',
  firstTransmissionDate: 'fTD',
  highlightedSceneId: 'hSI',
  lastTransmissionDate: 'lTD',
  mapAnnotations: 'mA',
  mapAnnotationsVisible: 'mAV',
  mapRulers: 'mR',
  mapRulersVisible: 'mRV',
  params: 'pms',
  query: 'qry',
  searchOption: 'sO',
  sidebarOpen: 'sbO',
  timebarGraph: 'tG',
  timebarSelectedEnvId: 'tSEI',
  timebarVisualisation: 'tV',
  value: 'val',
  visible: 'vis',
  visibleEvents: 'vE',
  relatedVesselIds: 'rVIs',
  vesselDatasetId: 'vDi',
  vesselRegistryId: 'vRi',
  vesselSelfReportedId: 'vSRi',
  vesselSection: 'vS',
  vesselArea: 'vA',
  vesselRelated: 'vR',
  vesselIdentitySource: 'vIs',
  vesselActivityMode: 'vAm',
  viewOnlyVessel: 'vVO',
  'vessel-groups': 'vGs',
  vGRActivitySubsection: 'vGRAS',
  vGREventsResultsPerPage: 'vGRERPP',
  vGREventsSubsection: 'vGRES',
  vGREventsVesselFilter: 'vGREVF',
  vGREventsVesselPage: 'vGREVP',
  vGREventsVesselsProperty: 'vGREVProp',
  vGRSection: 'vGRS',
  vGRVesselFilter: 'vGRVF',
  vGRVesselPage: 'vGRVP',
  vGRVesselsOrderDirection: 'vGRVOD',
  vGRVesselsOrderProperty: 'vGRVOP',
  vGRVesselsResultsPerPage: 'vGRRPP',
  vGRVesselsSubsection: 'vGRSS',
  viewOnlyVesselGroup: 'vOVG',
  reportActivityGraph: 'rAG',
  reportAreaBounds: 'rAB',
  reportBufferOperation: 'rBO',
  reportBufferUnit: 'rBU',
  reportBufferValue: 'rBV',
  reportCategory: 'rC',
  reportResultsPerPage: 'rRPP',
  reportTimeComparison: 'rTC',
  reportVesselFilter: 'rVF',
  reportVesselGraph: 'rVG',
  reportVesselPage: 'rVP',
  reportLoadVessels: 'rLV',
  selfReportedInfo: 'sRI',
  skipColorDomainSampling: 'sCDS',
}

/** old links: the legacy dataset rule, read from the datasets-client tables */
function currentDatasetId(id: string): string {
  let current = id
  if (PUBLIC_VMS_TRACK_DATASETS.some((name) => current.includes(name)))
    current = current.replace('public-', 'full-')
  if (FULL_VMS_VESSELS_DATASETS.some((name) => current.includes(name)))
    current = current.replace('full-', 'public-')
  current = ALL_LEGACY_V2_VESSELS_DATASETS_DICT[current] ?? current
  return (DETECTIONS_LEGACY_V2_DATASETS_DICT as Record<string, string>)[current] ?? current
}

type DatasetField = 'datasets' | 'info' | 'datasetId'
type OldLink =
  | { kind: 'abbreviation'; key: string }
  | { kind: 'legacy dataset'; field: DatasetField; id: string }
  | { kind: 'legacy event'; id: string }
  | { kind: 'legacy endpoint'; endpoint: string }
  | { kind: 'no config'; id: string }

const LEGACY_DATASET_IDS = [
  ...Object.keys(ALL_LEGACY_V2_VESSELS_DATASETS_DICT),
  ...Object.keys(DETECTIONS_LEGACY_V2_DATASETS_DICT),
  ...PUBLIC_VMS_TRACK_DATASETS.map((name) => `${name}:v20211126`),
  ...FULL_VMS_VESSELS_DATASETS.map((name) => `${name}:v20211126`),
]
const OLD_LINKS: OldLink[] = [
  ...Object.keys(LINK_ABBREVIATIONS).map((key): OldLink => ({ kind: 'abbreviation', key })),
  ...(['datasets', 'info', 'datasetId'] as const).flatMap((field) =>
    LEGACY_DATASET_IDS.map((id): OldLink => ({ kind: 'legacy dataset', field, id }))
  ),
  ...Object.keys(ALL_LEGACY_V2_EVENTS_DATASETS_DICT).map((id): OldLink => ({
    kind: 'legacy event',
    id,
  })),
  { kind: 'legacy endpoint', endpoint: 'carriers-tracks' },
  { kind: 'legacy endpoint', endpoint: 'user-context-tiles' },
  { kind: 'no config', id: LEGACY_DATASET_IDS[0] },
]

const oldLinkLabel = (link: OldLink) =>
  link.kind === 'abbreviation'
    ? `abbreviation ${link.key}`
    : link.kind === 'legacy dataset'
      ? `legacy ${link.field} ${link.id}`
      : link.kind === 'legacy event'
        ? `legacy event ${link.id}`
        : link.kind === 'no config'
          ? `no config ${link.id}`
          : `legacy endpoint ${link.endpoint}`

type OldLinkExpected = { query: string; read: Data; written?: string; migrated?: Data }

const VALUE = 'abcdefg'
/** old links: the query a link of each kind holds, and what reading it owes */
function oldLinkModel(link: OldLink): OldLinkExpected {
  switch (link.kind) {
    case 'abbreviation': {
      // nested under a free key, where no field is parsed, so only the key is at stake
      const abbr = LINK_ABBREVIATIONS[link.key]
      return {
        query: `kfree[${abbr}]=${VALUE}`,
        read: { kfree: { [link.key]: VALUE } },
        written: `kfree%5B${encodeURIComponent(abbr)}%5D=${VALUE}`,
      }
    }
    case 'legacy dataset': {
      const at =
        link.field === 'datasetId'
          ? `dvIn[0][dsC][0][dsId]=${encodeURIComponent(link.id)}&dvIn[0][dsC][0][ept]=tracks`
          : link.field === 'info'
            ? `dvIn[0][cfg][info]=${encodeURIComponent(link.id)}`
            : `dvIn[0][cfg][dss][0]=${encodeURIComponent(link.id)}`
      const current = currentDatasetId(link.id)
      const config: Data = { visible: true }
      if (link.field === 'datasets') config.datasets = [current]
      if (link.field === 'info') config.info = current
      return {
        query: `dvIn[0][id]=ia&dvIn[0][cfg][vis]=true&${at}`,
        read: {
          dataviewInstances: [
            {
              id: 'ia',
              config,
              ...(link.field === 'datasetId' && {
                datasetsConfig: [{ datasetId: current, endpoint: 'tracks' }],
              }),
            },
          ],
        },
      }
    }
    case 'legacy event':
      return {
        query: `dvIn[0][id]=ia&dvIn[0][cfg][events][0]=${encodeURIComponent(link.id)}`,
        read: {
          dataviewInstances: [
            { id: 'ia', config: { events: [ALL_LEGACY_V2_EVENTS_DATASETS_DICT[link.id]] } },
          ],
        },
      }
    case 'no config': {
      // an instance with only datasetsConfig still migrates it, and reads with an empty config;
      // the app also migrates API workspace instances directly, where config may be missing
      const instance = {
        id: 'ia',
        config: {},
        datasetsConfig: [{ datasetId: currentDatasetId(link.id), endpoint: 'tracks' }],
      }
      return {
        query: `dvIn[0][id]=ia&dvIn[0][dsC][0][dsId]=${encodeURIComponent(link.id)}&dvIn[0][dsC][0][ept]=carriers-tracks`,
        read: { dataviewInstances: [instance] },
        migrated: instance,
      }
    }
    case 'legacy endpoint':
      return {
        query: `dvIn[0][id]=ia&dvIn[0][cfg][vis]=true&dvIn[0][dsC][0][dsId]=d1&dvIn[0][dsC][0][ept]=${link.endpoint}`,
        read: {
          dataviewInstances: [
            {
              id: 'ia',
              config: { visible: true },
              datasetsConfig: [
                {
                  datasetId: 'd1',
                  endpoint:
                    link.endpoint === 'user-context-tiles'
                      ? EndpointId.ContextTiles
                      : link.endpoint.replace('carriers-', ''),
                },
              ],
            },
          ],
        },
      }
  }
}

oracleProperty({
  id: 'url-workspace-old-links',
  law: {
    statement:
      'For every key the abbreviation table lists, at any depth, reading its abbreviation gives the key and writing the key uses its abbreviation; for every legacy dataset id in the datasets-client legacy tables, an instance that names it in config.datasets, config.info or datasetsConfig[].datasetId reads back the current id, and a legacy event dataset in config.events reads back its current id; an endpoint with the carriers- prefix reads without it and user-context-tiles reads as context-tiles; parseLegacyDataviewInstanceConfig, which the app runs on API workspace instances, migrates an instance with no config the same way and gives it an empty config.',
    authority: `Shared links stay readable: the abbreviation table is the link format, and migrations.ts with the datasets-client legacy tables (datasets.migrations-v2.ts, "v2 datasets are not compatible with v3 format responses") move old ids forward. ${DECISION}: old links are part of the promise.`,
    limits:
      'One value per link; VMS ids carry one version suffix. The abbreviation table is checked against this frozen copy, so a new abbreviation needs a new entry here.',
  },
  owns: [
    'src/url-workspace/url-workspace.ts#parseWorkspace',
    'src/url-workspace/url-workspace.ts#stringifyWorkspace',
    'src/url-workspace/url-workspace.ts#parseLegacyDataviewInstanceConfig',
  ],
  histories: { enumerated: OLD_LINKS },
  label: oldLinkLabel,
  model: oldLinkModel,
  driver: (link, observe) => {
    try {
      const { query } = oldLinkModel(link)
      observe('read', readUrl(query))
      if (link.kind === 'abbreviation')
        observe('written', writeUrl({ kfree: { [link.key]: VALUE } }))
      if (link.kind === 'no config')
        observe(
          'migrated',
          parseLegacyDataviewInstanceConfig({
            id: 'ia',
            datasetsConfig: [{ datasetId: link.id, endpoint: 'carriers-tracks' }],
          } as never)
        )
    } catch (error) {
      observe('error', String(error))
    }
  },
  check: (_link, trace, e) => {
    const read = need<Data>(trace, 'read', 'old links')
    if (isVerdict(read)) return read
    return (
      differs('read', 'old links', read, e.read) ??
      (e.written === undefined
        ? undefined
        : differs('written', 'old links', get(trace, 'written'), e.written)) ??
      (e.migrated === undefined
        ? undefined
        : differs('migrated', 'old links', get(trace, 'migrated'), e.migrated)) ??
      pass
    )
  },
  calibrations: [
    {
      name: 'abbreviation dropped',
      law: 'old links',
      history: { enumerated: 0 },
      corrupt: corrupt('read', () => ({ kfree: { aVM: VALUE } })),
    },
  ],
})

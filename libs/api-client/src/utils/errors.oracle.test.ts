/*
This oracle owns what a caller learns from a failed API request: the value `processStatus`
settles with, the `ParsedAPIError` that `parseAPIError` and its three part readers return, and
the answers of the error classifiers. It owns `src/utils/parse.ts` and `src/utils/errors.ts`.

```ts
processStatus(response) // → resolves response when 200 ≤ status < 400, rejects { status, message } otherwise
processStatus(response, 'default') // → rejects the response itself when status is an error
parseAPIError({ status: 400, message: 'fallback', messages: [{}] }) // → { status: 400, message: 'fallback', metadata: {} }
parseAPIError(null) // → { status: null, message: '', metadata: {} }: never throws
getIsTimeoutError({ message: 'TypeError: Failed to fetch' }) // → true; { message: 'Failed' } → false
isSessionError({ status: 401, message: 'invalid captcha' }) // → false; { status: 500, message: 'Invalid refresh token' } → true
getConcurrentReport({ status: 429, metadata: { currentReportUrl: '/v3/4wings/report?…' } }) // → { url: '/v3/4wings/report?…' }; a gateway 429 → null
```

Why is a 401 whose message is `Failed` not a network failure, when `Failed to fetch` is? The
classifier asks whether the message contains a browser's network message, and `Failed` contains
none: it is only a piece of one. Read the other way round, a dead session with a short message
keeps its tokens, and a wrapped `TypeError: Failed to fetch` is not retried.

Three sources give the message. The body: a v2 body's first `messages` entry has a `detail`, a
v1 body has `message`, the gateway answers `{ error }`. The status text, when the body gives
nothing. The rejection value itself, when `fetch` rejects (a `TypeError`, an abort reason, any
value). The classifiers then read two fields only: `status` and `message`.

- message: for every error response, the parsed `message` is the first non-empty of
  `messages[0].detail`, `message`, `error`, `statusText`, else `''`; `processStatus` already
  rejects with the first non-empty of the last three. For any other rejection value it is the
  first non-empty of its `messages[0].detail` and `message`. A v2 entry without `detail` falls
  back to the next source.
- shape: `processStatus` resolves 2xx and 3xx with the response, rejects others with
  `{ status, message }`, or with the response itself in `'default'` mode. The parsed error has
  exactly `status` (the value's `status`, else its `code`, whichever first is an integer in
  100–599, else `null`: an abort reason's `code` 20 and an opaque response's 0 are no status),
  `message`, `metadata` (the first entry's metadata object, else `{}`) and `refreshError: true`
  when the value carries a truthy `refreshError`.
- no throw: `parseAPIError` and its readers return for every rejection value.
- network failure: `getIsTimeoutError` is true iff the message contains `Failed to fetch`
  (Chromium) or `Load failed` (Safari).
- partition: a captcha error (message contains `invalid captcha` or `captcha verification
  unavailable`) is never a session error; otherwise a 401, 402 or 403, or a message containing
  a no-session message, is one; a transient error is not a session error and has no status, a
  network failure or a status ≥ 500.
- status classifiers: `getIsUnauthorizedError` is 401 or 402, `isUnauthorized` 401,
  `isForbidden` 403, `isAuthError` 401 or 403, `getIsRateLimitExceeded` 429.
- concurrent report: `getConcurrentReport` gives `{ url, origin }` (origin only when it is a
  non-empty string) iff the parsed status is 429 and the metadata's `currentReportUrl` is a
  non-empty string, else null; `getIsConcurrentReportError` is whether it gives one. The metadata
  is a ParsedAPIError's own, or the raw rejection's first message's.

Authority: comments in `parse.ts` and `errors.ts`, the `ParsedAPIError` type, `captcha.spec.ts`,
and decisions by Jose Angel (GitHub j8seangel), 2026-12-16: a message is a network failure iff it
contains a known browser network message, because Cloudflare and browsers wrap it; a v2 error
without detail falls back and `metadata` is always an object; `parseAPIError` accepts any
rejection value and never throws; 401 and 402 are both unauthorized on purpose; the parsed status
is the status or code only when it is an integer in 100–599, else null; only the tiler's 429 that
names the running report (`metadata.currentReportUrl`) is a concurrent report error.

How the oracle knows: one history holds an error response, a rejection value and a classifier
input. The model reads the body the history wrote, never parsed text, and states each rule as
the law above. The driver hands `processStatus` a response whose `text()` resolves the body (or
fails, as a used body does), records how it settled after one macrotask, then calls every reader
and classifier and records each result or the message it threw.

Limits: no end-to-end run through `client.fetch` (oracle 2 owns retries and refresh). Body fields
are strings, `messages` an array of entries and `metadata` an object or `null`; a 1xx status, a
message in another letter case and a rejection object with throwing getters are not generated.
The tracks limit 429 is generated as a v2 body whose metadata has a `reason`, its shape assumed; a
ParsedAPIError-like value carries no `messages`, and only the first message's metadata is read.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import {
  getConcurrentReport,
  getIsConcurrentReportError,
  getIsRateLimitExceeded,
  getIsTimeoutError,
  getIsUnauthorizedError,
  isAuthError,
  isCaptchaError,
  isForbidden,
  isSessionError,
  isTransientError,
  isUnauthorized,
  parseAPIError,
  parseAPIErrorMessage,
  parseAPIErrorMetadata,
  parseAPIErrorStatus,
} from './errors'
import { processStatus } from './parse'

// ---------------------------------------------------------------------------
// The messages the laws name, from the comments and the API, never from production
// ---------------------------------------------------------------------------

const NETWORK_MESSAGES = ['Failed to fetch', 'Load failed'] // Chromium, Safari
const CAPTCHA_MESSAGES = ['invalid captcha', 'captcha verification unavailable']
const NO_SESSION_MESSAGES = [
  'No refresh token',
  'No login token provided',
  'Invalid refresh token',
  'Invalid access token',
]

// ---------------------------------------------------------------------------
// Histories: an error response, a rejection value and a classifier input
// ---------------------------------------------------------------------------

// 0 is an opaque response; 399/400 and 499/500 sit on the boundaries the laws name
const STATUSES = [
  0, 200, 204, 301, 304, 399, 400, 401, 402, 403, 404, 422, 429, 499, 500, 502, 503, 524,
] as const
const STATUS_TEXTS = ['', 'Bad Request', 'Service Unavailable'] as const
const MODES = ['none', 'json', 'default'] as const
const TEXTS = [
  '',
  'fallback',
  'Not found',
  'invalid captcha',
  'Invalid refresh token',
  'Failed to fetch',
] as const
// Bodies that are not a JSON object with error fields: html, empty, and JSON of other types
const RAW = ['', '<html>proxy error</html>', 'null', '"text"', '42', '[]'] as const
const META = [{}, { field: 'name', max: 3 }] as const
const CORES = [
  'Failed to fetch',
  'Load failed',
  'Failed',
  'd',
  ' to fetch',
  'Load',
  'failed',
  'Failed to fetc',
  'oad failed',
  'invalid captcha',
  'captcha verification unavailable',
  ...NO_SESSION_MESSAGES,
  'Not found',
  '',
] as const
const AFFIXES = ['', 'TypeError: ', ' (gateway)', 'x'] as const
// Around the HTTP range 100–599, a fraction and a Node error code: only integers in range count
const REJECTION_STATUSES = [0, 99, 100, 401, 401.5, 599, 600] as const
const CODES = [0, 20, 99, 100, 503, 503.5, 599, 600, 'ECONNRESET'] as const

type Item = { detail?: string; title?: string; metadata?: number | null }
type Body =
  | { k: 'object'; message?: string; error?: string; messages?: Item[] }
  | { k: 'raw'; text: number }
  | { k: 'unreadable' }
type ResponseSpec = {
  status: (typeof STATUSES)[number]
  statusText: (typeof STATUS_TEXTS)[number]
  mode: (typeof MODES)[number]
  body: Body
}
type RejectionSpec =
  | { k: 'null' | 'undefined' | 'abort' | 'number' }
  | { k: 'string'; s: string }
  | { k: 'network'; message: string }
  | {
      k: 'object'
      status?: (typeof REJECTION_STATUSES)[number]
      code?: (typeof CODES)[number]
      message?: string
      messages?: Item[]
      refreshError?: boolean
    }
type MessageSpec = { prefix: number; cores: number[]; suffix: number } | string
type ClassifiedSpec =
  | { k: 'undefined' | 'null' }
  | { k: 'error'; status?: (typeof STATUSES)[number] | null; message?: MessageSpec }
// The tiler's concurrent report 429, from the API (/v3/4wings/report)
const REPORT_URLS = [
  '/v3/4wings/report?region-id=1&datasets%5B0%5D=public-global-presence%3Av5.0&format=JSON',
  '',
  42,
  null,
] as const
const REPORT_ORIGINS = [
  'https://globalfishingwatch.org/platform/map/fishing-activity/default-public/report/x/1',
  '',
  7,
] as const
const CONCURRENT_DETAIL =
  'Your application token is not currently enabled to perform more than one concurrent report.'
const GATEWAY_ERRORS = ['Too Many Requests', 'Blocked user'] as const
const TRACKS_REASONS = ['captcha-required', 'limit-reached'] as const
type Meta = 'missing' | 'null' | 'string' | { url?: number; origin?: number }
type ReportSpec = {
  status: 429 | 400 | 403 | 500 | 503
  body:
    | { k: 'tiler'; meta: Meta }
    | { k: 'gateway'; error: number }
    | { k: 'tracks'; reason: number }
    | { k: 'html' }
  other:
    | { k: 'null' | 'undefined' | 'string' | 'number' | 'abort' | 'network' }
    | { k: 'object'; status?: 429 | 500 | '429'; code?: 429 | 20; meta: Meta }
}
type History = {
  response: ResponseSpec
  rejection: RejectionSpec
  classified: ClassifiedSpec
  report: ReportSpec
}

const text = fc.oneof(fc.constantFrom(...TEXTS), fc.string({ maxLength: 6 }))
const item = fc.record(
  {
    detail: text,
    title: fc.constant('Error'),
    metadata: fc.oneof(fc.constant(null), fc.nat(META.length - 1)),
  },
  { requiredKeys: [] }
)
const items = fc.array(item, { maxLength: 2 })
const body: fc.Arbitrary<Body> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record(
      { k: fc.constant('object' as const), message: text, error: text, messages: items },
      { requiredKeys: ['k'] }
    ),
  },
  {
    weight: 1,
    arbitrary: fc.record({ k: fc.constant('raw' as const), text: fc.nat(RAW.length - 1) }),
  },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('unreadable' as const) }) }
)
const response: fc.Arbitrary<ResponseSpec> = fc.record({
  status: fc.constantFrom(...STATUSES),
  statusText: fc.constantFrom(...STATUS_TEXTS),
  mode: fc.constantFrom(...MODES),
  body,
})
const message: fc.Arbitrary<MessageSpec> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      prefix: fc.nat(AFFIXES.length - 1),
      cores: fc.array(fc.nat(CORES.length - 1), { minLength: 1, maxLength: 2 }),
      suffix: fc.nat(AFFIXES.length - 1),
    }),
  },
  { weight: 1, arbitrary: fc.string({ maxLength: 8 }) }
)
const rejection: fc.Arbitrary<RejectionSpec> = fc.oneof(
  {
    weight: 2,
    arbitrary: fc.record({ k: fc.constantFrom('null', 'undefined', 'abort', 'number') }),
  },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('string' as const), s: text }) },
  {
    weight: 1,
    arbitrary: fc.record({
      k: fc.constant('network' as const),
      message: fc.oneof(fc.constantFrom(...NETWORK_MESSAGES), text),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record(
      {
        k: fc.constant('object' as const),
        status: fc.constantFrom(...REJECTION_STATUSES),
        code: fc.constantFrom(...CODES),
        message: text,
        messages: items,
        refreshError: fc.boolean(),
      },
      { requiredKeys: ['k'] }
    ),
  }
)
const classified: fc.Arbitrary<ClassifiedSpec> = fc.oneof(
  { weight: 1, arbitrary: fc.record({ k: fc.constantFrom('undefined', 'null') }) },
  {
    weight: 6,
    arbitrary: fc.record(
      {
        k: fc.constant('error' as const),
        status: fc.constantFrom(null, ...STATUSES),
        message,
      },
      { requiredKeys: ['k'] }
    ),
  }
)
const meta: fc.Arbitrary<Meta> = fc.oneof(
  { weight: 1, arbitrary: fc.constantFrom('missing' as const, 'null' as const, 'string' as const) },
  {
    weight: 4,
    arbitrary: fc.record(
      { url: fc.nat(REPORT_URLS.length - 1), origin: fc.nat(REPORT_ORIGINS.length - 1) },
      { requiredKeys: [] }
    ),
  }
)
const report: fc.Arbitrary<ReportSpec> = fc.record({
  status: fc.oneof(
    { weight: 3, arbitrary: fc.constant(429 as const) },
    {
      weight: 2,
      arbitrary: fc.constantFrom(400 as const, 403 as const, 500 as const, 503 as const),
    }
  ),
  body: fc.oneof(
    { weight: 4, arbitrary: fc.record({ k: fc.constant('tiler' as const), meta }) },
    {
      weight: 1,
      arbitrary: fc.record({
        k: fc.constant('gateway' as const),
        error: fc.nat(GATEWAY_ERRORS.length - 1),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        k: fc.constant('tracks' as const),
        reason: fc.nat(TRACKS_REASONS.length - 1),
      }),
    },
    { weight: 1, arbitrary: fc.record({ k: fc.constant('html' as const) }) }
  ),
  other: fc.oneof(
    {
      weight: 1,
      arbitrary: fc.record({
        k: fc.constantFrom(
          'null' as const,
          'undefined' as const,
          'string' as const,
          'number' as const,
          'abort' as const,
          'network' as const
        ),
      }),
    },
    {
      weight: 3,
      arbitrary: fc.record(
        {
          k: fc.constant('object' as const),
          status: fc.constantFrom(429 as const, 500 as const, '429' as const),
          code: fc.constantFrom(429 as const, 20 as const),
          meta,
        },
        { requiredKeys: ['k', 'meta'] }
      ),
    }
  ),
})
const historyArbitrary: fc.Arbitrary<History> = fc.record({
  response,
  rejection,
  classified,
  report,
})

// ---------------------------------------------------------------------------
// Resolve: the body text, the rejection value and the classifier input
// ---------------------------------------------------------------------------

type Plan = {
  response: {
    status: number
    statusText: string
    mode: 'json' | 'default' | undefined
    /** The body the server wrote, when it is a JSON object */
    fields?: { message?: string; error?: string; messages?: Record<string, unknown>[] }
    /** What `text()` resolves, or null when reading the body fails */
    text: string | null
    kind: Body['k']
  }
  rejection: { k: RejectionSpec['k']; value: unknown }
  classified: {
    k: ClassifiedSpec['k']
    value: { status?: number | null; message?: string } | null | undefined
  }
  report: {
    status: number
    body: ReportSpec['body']['k']
    /** The first message's metadata the body wrote, undefined when it wrote none */
    metadata: unknown
    text: string
    other: { k: ReportSpec['other']['k']; value: unknown }
  }
}

const entry = (i: Item): Record<string, unknown> => ({
  ...(i.detail !== undefined && { detail: i.detail }),
  ...(i.title !== undefined && { title: i.title }),
  ...(i.metadata !== undefined && {
    metadata: i.metadata === null ? null : structuredClone(META[i.metadata]),
  }),
})

function resolveBody(spec: ResponseSpec): Plan['response'] {
  const head = {
    status: spec.status,
    statusText: spec.statusText,
    mode: spec.mode === 'none' ? undefined : spec.mode,
    kind: spec.body.k,
  }
  // An opaque response (status 0) has an empty body whatever the history says
  if (spec.status === 0) return { ...head, kind: 'raw', text: '' }
  const b = spec.body
  if (b.k === 'unreadable') return { ...head, text: null }
  if (b.k === 'raw') return { ...head, text: RAW[b.text] }
  const fields = {
    ...(b.message !== undefined && { message: b.message }),
    ...(b.error !== undefined && { error: b.error }),
    ...(b.messages !== undefined && { messages: b.messages.map(entry) }),
  }
  return { ...head, fields, text: JSON.stringify(fields) }
}

function resolveRejection(spec: RejectionSpec): unknown {
  switch (spec.k) {
    case 'null':
      return null
    case 'undefined':
      return undefined
    case 'number':
      return 42
    case 'abort': {
      const controller = new AbortController()
      controller.abort()
      return controller.signal.reason
    }
    case 'string':
      return spec.s
    case 'network':
      return new TypeError(spec.message)
    case 'object':
      return {
        ...(spec.status !== undefined && { status: spec.status }),
        ...(spec.code !== undefined && { code: spec.code }),
        ...(spec.message !== undefined && { message: spec.message }),
        ...(spec.messages !== undefined && { messages: spec.messages.map(entry) }),
        ...(spec.refreshError !== undefined && { refreshError: spec.refreshError }),
      }
  }
}

const renderMessage = (m: MessageSpec) =>
  typeof m === 'string'
    ? m
    : AFFIXES[m.prefix] + m.cores.map((c) => CORES[c]).join('') + AFFIXES[m.suffix]

function resolveClassified(c: ClassifiedSpec): Plan['classified']['value'] {
  if (c.k !== 'error') return c.k === 'null' ? null : undefined
  return {
    ...(c.status !== undefined && { status: c.status }),
    ...(c.message !== undefined && { message: renderMessage(c.message) }),
  }
}

const metaOf = (m: Meta): unknown =>
  m === 'missing'
    ? undefined
    : m === 'null'
      ? null
      : m === 'string'
        ? 'x'
        : {
            ...(m.url !== undefined && { currentReportUrl: REPORT_URLS[m.url] }),
            ...(m.origin !== undefined && { currentReportOrigin: REPORT_ORIGINS[m.origin] }),
          }

function resolveReport(r: ReportSpec): Plan['report'] {
  const b = r.body
  const metadata =
    b.k === 'tiler'
      ? metaOf(b.meta)
      : b.k === 'tracks'
        ? { reason: TRACKS_REASONS[b.reason] }
        : undefined
  const error = b.k === 'gateway' ? GATEWAY_ERRORS[b.error] : 'Too Many Requests'
  const entry = {
    title: 'Too Many Requests',
    detail: b.k === 'tiler' ? CONCURRENT_DETAIL : 'limit',
    ...(metadata !== undefined && { metadata }),
  }
  const text =
    b.k === 'html'
      ? '<html>Too Many Requests</html>'
      : JSON.stringify({
          statusCode: r.status,
          error,
          ...(b.k !== 'gateway' && { messages: [entry] }),
        })
  const o = r.other
  const value =
    o.k === 'object'
      ? {
          ...(o.status !== undefined && { status: o.status }),
          ...(o.code !== undefined && { code: o.code }),
          message: 'Too Many Requests',
          ...(o.meta !== 'missing' && { metadata: metaOf(o.meta) }),
        }
      : o.k === 'string'
        ? 'Too Many Requests'
        : resolveRejection({ k: o.k, message: 'Failed to fetch' } as RejectionSpec)
  return { status: r.status, body: b.k, metadata, text, other: { k: o.k, value } }
}

function resolve(h: History): Plan {
  return {
    response: resolveBody(h.response),
    rejection: { k: h.rejection.k, value: resolveRejection(h.rejection) },
    classified: { k: h.classified.k, value: resolveClassified(h.classified) },
    report: resolveReport(h.report),
  }
}

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

type Parsed = {
  status: number | null
  message: string
  metadata: Record<string, unknown>
  refreshError?: true
}
type Expected = {
  settled: { kind: 'resolved' | 'rejected'; same: boolean }
  /** The `{ status, message }` processStatus rejects with, when it is not the response */
  rejection?: { status: number; message: string }
  parsed?: Parsed
  direct: Parsed
  classify: Record<ClassifierName, boolean>
  /** What getConcurrentReport owes for the raw rejection, its parsed error and the other value */
  concurrent: { raw: Concurrent; parsed: Concurrent; other: Concurrent }
}
type Concurrent = { url: string; origin?: string } | null

/** A field of any value, as a caller reading `value?.field` sees it */
const read = (value: unknown, key: string): unknown =>
  value === null || value === undefined ? undefined : (value as Record<string, unknown>)[key]

/** message: the first source that is a non-empty string, else '' */
const firstNonEmpty = (...sources: unknown[]) =>
  sources.find((s): s is string => typeof s === 'string' && s !== '') ?? ''

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** message, shape: what parseAPIError owes for any rejection value */
function parsedOf(value: unknown): Parsed {
  const messages = read(value, 'messages')
  const first: unknown = Array.isArray(messages) ? messages[0] : undefined
  const metadata = read(first, 'metadata')
  // shape: the first of status and code that is an HTTP status (an integer in 100–599), else null
  const status =
    [read(value, 'status'), read(value, 'code')].find(
      (s): s is number => Number.isInteger(s) && (s as number) >= 100 && (s as number) <= 599
    ) ?? null
  return {
    status,
    message: firstNonEmpty(read(first, 'detail'), read(value, 'message')),
    metadata: isObject(metadata) ? metadata : {},
    ...(read(value, 'refreshError') ? { refreshError: true as const } : {}),
  }
}

const CLASSIFIERS = {
  getIsTimeoutError,
  isCaptchaError,
  isSessionError,
  isTransientError,
  getIsUnauthorizedError,
  isUnauthorized,
  isForbidden,
  isAuthError,
  getIsRateLimitExceeded,
} as const
type ClassifierName = keyof typeof CLASSIFIERS
const CLASSIFIER_NAMES = Object.keys(CLASSIFIERS) as ClassifierName[]

function classify(value: Plan['classified']['value']): Record<ClassifierName, boolean> {
  const status = value?.status
  const message = value?.message ?? ''
  const has = (list: string[]) => list.some((m) => message.includes(m))
  // network failure: contains a browser's message; a piece of one is not
  const network = has(NETWORK_MESSAGES)
  const captcha = has(CAPTCHA_MESSAGES)
  // partition: captcha first, then the session statuses (402 on purpose) or messages
  const session =
    !!value &&
    !captcha &&
    (status === 401 || status === 402 || status === 403 || has(NO_SESSION_MESSAGES))
  const noStatus = status === undefined || status === null || status === 0
  return {
    getIsTimeoutError: network,
    isCaptchaError: captcha,
    isSessionError: session,
    isTransientError: !session && (network || noStatus || (status ?? 0) >= 500),
    getIsUnauthorizedError: status === 401 || status === 402,
    isUnauthorized: status === 401,
    isForbidden: status === 403,
    isAuthError: status === 401 || status === 403,
    getIsRateLimitExceeded: status === 429,
  }
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v !== ''

/** concurrent report: a 429 whose metadata names the running report */
function concurrentOf(status: unknown, metadata: unknown): Concurrent {
  const url = read(metadata, 'currentReportUrl')
  const origin = read(metadata, 'currentReportOrigin')
  if (status !== 429 || !nonEmpty(url)) return null
  return nonEmpty(origin) ? { url, origin } : { url }
}

function concurrentModel(r: Plan['report']): Expected['concurrent'] {
  // The raw rejection carries the body's first message; parseAPIError keeps its metadata
  const raw = concurrentOf(r.status, r.metadata)
  const o = r.other.value
  return {
    raw,
    parsed: raw,
    // A ParsedAPIError-like value: its own status (or code) and metadata
    other: concurrentOf(parsedOf(o).status, read(o, 'metadata')),
  }
}

function model(plan: Plan): Expected {
  const r = plan.response
  const base = {
    direct: parsedOf(plan.rejection.value),
    classify: classify(plan.classified.value),
    concurrent: concurrentModel(plan.report),
  }
  // shape: 2xx and 3xx resolve with the response
  if (r.status >= 200 && r.status < 400)
    return { ...base, settled: { kind: 'resolved', same: true } }
  // shape: 'default' callers get the response itself
  if (r.mode === 'default') return { ...base, settled: { kind: 'rejected', same: true } }
  // message: the body's message, the gateway's error, the status text
  const rejection = {
    status: r.status,
    message: firstNonEmpty(r.fields?.message, r.fields?.error, r.statusText),
  }
  return {
    ...base,
    settled: { kind: 'rejected', same: false },
    rejection,
    parsed: parsedOf({ ...rejection, messages: r.fields?.messages }),
  }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

type Observe = (checkpoint: string, value: unknown) => void

/** Records a call's result, or the message it threw at `<checkpoint> threw` */
function run(observe: Observe, checkpoint: string, call: () => unknown) {
  try {
    observe(checkpoint, call())
  } catch (e) {
    observe(`${checkpoint} threw`, String(e))
  }
}

const PARSERS = {
  parseAPIError,
  parseAPIErrorStatus,
  parseAPIErrorMessage,
  parseAPIErrorMetadata,
} as const

async function driver(plan: Plan, observe: Observe) {
  const r = plan.response
  // processStatus reads status, statusText and text(); text() fails like a used body
  const fake = {
    status: r.status,
    statusText: r.statusText,
    text: () =>
      r.text === null ? Promise.reject(new TypeError('Body is unusable')) : Promise.resolve(r.text),
  } as unknown as Response
  let outcome: { kind: 'resolved' | 'rejected' | 'unsettled'; value?: unknown } = {
    kind: 'unsettled',
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // The body is already in memory, so processStatus settles before the next macrotask
    await Promise.race([
      processStatus(fake, r.mode).then(
        (value) => (outcome = { kind: 'resolved', value }),
        (value: unknown) => (outcome = { kind: 'rejected', value })
      ),
      new Promise((done) => (timer = setTimeout(done, 0))),
    ])
  } catch (e) {
    observe('processStatus threw', String(e))
  } finally {
    clearTimeout(timer)
  }
  observe('settled', { kind: outcome.kind, same: outcome.value === fake })
  if (outcome.kind === 'rejected' && outcome.value !== fake) {
    const value = outcome.value
    observe('rejection', { status: read(value, 'status'), message: read(value, 'message') })
    run(observe, 'parsed', () => parseAPIError(value as never))
  }

  const value = plan.rejection.value
  for (const [name, parse] of Object.entries(PARSERS)) {
    run(observe, `direct ${name}`, () => parse(value as never))
  }
  for (const name of CLASSIFIER_NAMES) {
    const classifier = CLASSIFIERS[name] as (e: unknown) => unknown
    run(observe, `classify ${name}`, () => classifier(plan.classified.value))
  }

  // concurrent report: the raw rejection of the 429 response, its parsed error, another value
  const rep = plan.report
  let raw: unknown
  try {
    await processStatus({
      status: rep.status,
      statusText: 'Too Many Requests',
      text: () => Promise.resolve(rep.text),
    } as unknown as Response)
  } catch (e) {
    raw = e
  }
  const values = { raw, parsed: parseAPIError(raw), other: rep.other.value }
  for (const [name, value] of Object.entries(values)) {
    run(observe, `concurrent ${name}`, () => ({
      is: getIsConcurrentReportError(value),
      report: getConcurrentReport(value),
    }))
  }
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

const MISSING = Symbol('missing')
const get = (trace: readonly Observation[], checkpoint: string): unknown =>
  trace.some((o) => o.checkpoint === checkpoint)
    ? trace.find((o) => o.checkpoint === checkpoint)!.value
    : MISSING

/** A missing observation is a violation of the law that needs it */
function compare(
  trace: readonly Observation[],
  law: string,
  checkpoint: string,
  pick: (value: unknown) => unknown,
  expected: unknown
): Verdict | undefined {
  const value = get(trace, checkpoint)
  if (value === MISSING) {
    const threw = get(trace, `${checkpoint} threw`)
    return violation(
      checkpoint,
      threw === MISSING ? 'no observation' : `threw ${String(threw)}`,
      law
    )
  }
  return differs(checkpoint, law, pick(value), expected)
}

const same = (v: unknown) => v

function checkMessage(_plan: Plan, trace: readonly Observation[], e: Expected): Verdict {
  const law = 'message'
  return (
    (e.rejection &&
      compare(trace, law, 'rejection', (v) => read(v, 'message'), e.rejection.message)) ??
    (e.parsed && compare(trace, law, 'parsed', (v) => read(v, 'message'), e.parsed.message)) ??
    compare(trace, law, 'direct parseAPIError', (v) => read(v, 'message'), e.direct.message) ??
    compare(trace, law, 'direct parseAPIErrorMessage', same, e.direct.message) ??
    pass
  )
}

/** shape: every key and value but the message, whose type is all this law says */
const shapeOf = (v: unknown) =>
  isObject(v) ? { ...v, message: typeof v.message } : { notAnObject: String(v) }

function checkShape(_plan: Plan, trace: readonly Observation[], e: Expected): Verdict {
  const law = 'shape'
  return (
    compare(trace, law, 'settled', same, e.settled) ??
    (e.rejection &&
      compare(trace, law, 'rejection', (v) => read(v, 'status'), e.rejection.status)) ??
    (e.parsed && compare(trace, law, 'parsed', shapeOf, shapeOf(e.parsed))) ??
    compare(trace, law, 'direct parseAPIError', shapeOf, shapeOf(e.direct)) ??
    compare(trace, law, 'direct parseAPIErrorStatus', same, e.direct.status) ??
    compare(trace, law, 'direct parseAPIErrorMetadata', same, e.direct.metadata) ??
    pass
  )
}

/** no throw: every parser call returned; a crash in processStatus counts too */
function checkNoThrow(_plan: Plan, trace: readonly Observation[], e: Expected): Verdict {
  const owed = [...(e.parsed ? ['parsed'] : []), ...Object.keys(PARSERS).map((n) => `direct ${n}`)]
  for (const checkpoint of ['processStatus', ...owed]) {
    const threw = get(trace, `${checkpoint} threw`)
    if (threw !== MISSING) return violation(checkpoint, `threw ${String(threw)}`, 'no throw')
  }
  for (const checkpoint of owed) {
    if (get(trace, checkpoint) === MISSING)
      return violation(checkpoint, 'no observation', 'no throw')
  }
  return pass
}

function checkClassifiers(law: string, names: ClassifierName[]) {
  return (_plan: Plan, trace: readonly Observation[], e: Expected): Verdict => {
    for (const name of names) {
      const verdict = compare(trace, law, `classify ${name}`, same, e.classify[name])
      if (verdict) return verdict
    }
    return pass
  }
}

function checkConcurrent(_plan: Plan, trace: readonly Observation[], e: Expected): Verdict {
  const law = 'concurrent report'
  for (const name of ['raw', 'parsed', 'other'] as const) {
    const expected = e.concurrent[name]
    const verdict = compare(trace, law, `concurrent ${name}`, same, {
      is: expected !== null,
      report: expected,
    })
    if (verdict) return verdict
  }
  return pass
}

// ---------------------------------------------------------------------------
// Reach
// ---------------------------------------------------------------------------

function reached(plan: Plan, _trace: readonly Observation[], e: Expected): string[] {
  const states: string[] = []
  const r = plan.response
  const f = r.fields
  const first = f?.messages?.[0]
  if (e.settled.kind === 'resolved') states.push('success resolves')
  else if (e.settled.same) states.push('default mode rejects the response')
  else {
    if (r.status === 0) states.push('opaque response')
    if (r.kind === 'unreadable') states.push('unreadable body')
    if (r.kind === 'raw' && r.status !== 0) states.push('body not JSON')
    if (firstNonEmpty(read(first, 'detail'))) states.push('v2 detail')
    else if (first && e.parsed?.message) states.push('v2 without detail falls back')
    if (isObject(read(first, 'metadata'))) states.push('v2 metadata')
    if (!firstNonEmpty(f?.message) && firstNonEmpty(f?.error)) {
      states.push('gateway error')
      if (f?.message === '') states.push('empty message falls back to error')
    }
    if (!firstNonEmpty(f?.message, f?.error) && r.statusText) states.push('statusText fallback')
  }
  const k = plan.rejection.k
  const v = plan.rejection.value
  if (k !== 'object') states.push(`${k} rejection`)
  else {
    if (!read(v, 'status') && read(v, 'code')) states.push('code without status')
    if (read(v, 'refreshError')) states.push('refreshError')
    if (
      [read(v, 'status'), read(v, 'code')].some(
        (x) => x !== undefined && x !== 0 && e.direct.status !== x
      )
    )
      states.push('status or code out of range')
  }
  const c = plan.classified.value
  const message = c?.message ?? ''
  const status = c?.status
  if (!c) states.push('no error')
  else {
    if (NETWORK_MESSAGES.some((m) => message.includes(m) && message !== m))
      states.push('wrapped network message')
    if (
      !e.classify.getIsTimeoutError &&
      message &&
      NETWORK_MESSAGES.some((m) => m.includes(message))
    )
      states.push('piece of a network message')
    if (e.classify.isCaptchaError && status === 401) states.push('captcha 401')
    if (
      !e.classify.isCaptchaError &&
      (status ?? 0) >= 500 &&
      NO_SESSION_MESSAGES.some((m) => message.includes(m))
    )
      states.push('no-session message with 5xx')
    if (e.classify.isTransientError && e.classify.getIsTimeoutError && status)
      states.push('transient network failure with a status')
    if (e.classify.isTransientError && (status ?? 0) >= 500) states.push('transient 5xx')
    if (status === 402) states.push('status 402')
    if (status === 403) states.push('status 403')
    if (status === 429) states.push('status 429')
  }
  const rep = plan.report
  const { raw, other } = e.concurrent
  const url = read(rep.metadata, 'currentReportUrl')
  if (rep.body === 'tiler') {
    if (raw) states.push(raw.origin ? 'tiler concurrent report' : 'tiler report without origin')
    else if (nonEmpty(url)) states.push('tiler body with another status')
    else if (rep.status === 429) {
      if (rep.metadata === undefined) states.push('tiler 429 without metadata')
      else if (rep.metadata === null) states.push('tiler 429 with null metadata')
      else if (!isObject(rep.metadata)) states.push('tiler 429 with metadata not an object')
      else if (url === '') states.push('tiler 429 with empty url')
      else if (url === undefined) states.push('tiler 429 without url')
      else states.push('tiler 429 with url not a string')
    }
  }
  if (rep.status === 429 && rep.body !== 'tiler') states.push(`${rep.body} 429`)
  const o = rep.other.value
  if (rep.other.k !== 'object') {
    if (rep.other.k === 'abort') states.push('abort value')
  } else {
    if (other)
      states.push(other.origin ? 'parsed concurrent report' : 'parsed report without origin')
    if (other && read(o, 'status') === undefined) states.push('parsed report by code')
    if (
      !other &&
      read(o, 'status') === '429' &&
      nonEmpty(read(read(o, 'metadata'), 'currentReportUrl'))
    )
      states.push('parsed report with status not a number')
  }
  return [...new Set(states)]
}

// ---------------------------------------------------------------------------
// Constructed histories: each enters the states its name lists
// ---------------------------------------------------------------------------

const core = (s: (typeof CORES)[number]) => CORES.indexOf(s)
const affix = (s: (typeof AFFIXES)[number]) => AFFIXES.indexOf(s)
const err = (
  status: ResponseSpec['status'] | null | undefined,
  cores: (typeof CORES)[number][],
  prefix: (typeof AFFIXES)[number] = '',
  suffix: (typeof AFFIXES)[number] = ''
): ClassifiedSpec => ({
  k: 'error',
  ...(status !== undefined && { status }),
  message: { prefix: affix(prefix), cores: cores.map(core), suffix: affix(suffix) },
})
const json = (
  status: ResponseSpec['status'],
  fields: Omit<Extract<Body, { k: 'object' }>, 'k'>,
  statusText: ResponseSpec['statusText'] = 'Bad Request'
): ResponseSpec => ({ status, statusText, mode: 'json', body: { k: 'object', ...fields } })

const tiler = (m: Meta): ReportSpec['body'] => ({ k: 'tiler', meta: m })
const withReport = (
  base: History,
  status: ReportSpec['status'],
  body: ReportSpec['body'],
  other?: Omit<Extract<ReportSpec['other'], { k: 'object' }>, 'k'>
): History => ({
  ...base,
  report: { status, body, other: other ? { k: 'object', ...other } : { k: 'null' } },
})

const constructed = [
  {
    name: 'v2 detail with metadata, null rejection, wrapped network message',
    enters: [
      'v2 detail',
      'v2 metadata',
      'null rejection',
      'wrapped network message',
      'transient network failure with a status',
    ],
    build: (base: History): History => ({
      ...base,
      response: json(422, {
        message: 'x',
        messages: [{ detail: 'd', title: 'Error', metadata: 1 }],
      }),
      rejection: { k: 'null' },
      classified: err(400, ['Failed to fetch'], 'TypeError: ', ' (gateway)'),
    }),
  },
  {
    name: 'v2 without detail, undefined rejection, piece of a network message',
    enters: ['v2 without detail falls back', 'undefined rejection', 'piece of a network message'],
    build: (base: History): History => ({
      ...base,
      response: json(400, { message: 'fallback', messages: [{ title: 'Error' }] }),
      rejection: { k: 'undefined' },
      classified: err(401, ['Failed']),
    }),
  },
  {
    name: 'gateway error after an empty message, abort reason, captcha 401',
    enters: [
      'gateway error',
      'empty message falls back to error',
      'abort rejection',
      'captcha 401',
    ],
    build: (base: History): History => ({
      ...base,
      response: json(401, { message: '', error: 'invalid captcha' }),
      rejection: { k: 'abort' },
      classified: err(401, ['invalid captcha']),
    }),
  },
  {
    name: 'body not JSON, string rejection, no-session message with 5xx',
    enters: [
      'body not JSON',
      'statusText fallback',
      'string rejection',
      'no-session message with 5xx',
    ],
    build: (base: History): History => ({
      ...base,
      response: {
        status: 502,
        statusText: 'Service Unavailable',
        mode: 'json',
        body: { k: 'raw', text: 1 },
      },
      rejection: { k: 'string', s: 'fallback' },
      classified: err(500, ['Invalid refresh token']),
    }),
  },
  {
    name: 'unreadable body, network TypeError, transient 5xx',
    enters: ['unreadable body', 'statusText fallback', 'network rejection', 'transient 5xx'],
    build: (base: History): History => ({
      ...base,
      response: {
        status: 500,
        statusText: 'Service Unavailable',
        mode: 'none',
        body: { k: 'unreadable' },
      },
      rejection: { k: 'network', message: 'Failed to fetch' },
      classified: err(503, ['Not found']),
    }),
  },
  {
    name: 'default mode, code without status, status 402',
    enters: ['default mode rejects the response', 'code without status', 'status 402'],
    build: (base: History): History => ({
      ...base,
      response: { ...json(500, { message: 'x' }), mode: 'default' },
      rejection: { k: 'object', code: 503, message: 'x' },
      classified: err(402, ['Not found']),
    }),
  },
  {
    name: 'success, refreshError, status 403',
    enters: ['success resolves', 'refreshError', 'status 403'],
    build: (base: History): History => ({
      ...base,
      response: json(204, {}),
      rejection: { k: 'object', status: 401, refreshError: true },
      classified: err(403, ['Not found']),
    }),
  },
  {
    name: 'opaque response, number rejection, status 429, no error',
    enters: ['opaque response', 'number rejection', 'status 429'],
    build: (base: History): History => ({
      ...base,
      response: json(0, {}, ''),
      rejection: { k: 'number' },
      classified: err(429, ['']),
    }),
  },
  {
    name: 'tiler concurrent report, parsed report without origin',
    enters: ['tiler concurrent report', 'parsed report without origin'],
    build: (base: History): History =>
      withReport(base, 429, tiler({ url: 0, origin: 0 }), {
        status: 429,
        meta: { url: 0, origin: 1 },
      }),
  },
  {
    name: 'gateway 429, abort value',
    enters: ['gateway 429', 'abort value'],
    build: (base: History): History => ({
      ...base,
      report: { status: 429, body: { k: 'gateway', error: 1 }, other: { k: 'abort' } },
    }),
  },
  {
    name: 'tracks 429, parsed report by code',
    enters: ['tracks 429', 'parsed report by code', 'parsed concurrent report'],
    build: (base: History): History =>
      withReport(base, 429, { k: 'tracks', reason: 0 }, { code: 429, meta: { url: 0, origin: 0 } }),
  },
  {
    name: 'html 429, parsed report with status not a number',
    enters: ['html 429', 'parsed report with status not a number'],
    build: (base: History): History =>
      withReport(base, 429, { k: 'html' }, { status: '429', meta: { url: 0 } }),
  },
  {
    name: 'tiler body with another status',
    enters: ['tiler body with another status'],
    build: (base: History): History => withReport(base, 503, tiler({ url: 0, origin: 0 })),
  },
  {
    name: 'tiler report without origin',
    enters: ['tiler report without origin'],
    build: (base: History): History => withReport(base, 429, tiler({ url: 0, origin: 2 })),
  },
  ...(
    [
      ['tiler 429 without metadata', 'missing'],
      ['tiler 429 with null metadata', 'null'],
      ['tiler 429 with metadata not an object', 'string'],
      ['tiler 429 with empty url', { url: 1, origin: 0 }],
      ['tiler 429 without url', { origin: 0 }],
      ['tiler 429 with url not a string', { url: 2 }],
    ] as const
  ).map(([name, m]) => ({
    name,
    enters: [name],
    build: (base: History): History => withReport(base, 429, tiler(m)),
  })),
  {
    name: 'no error',
    enters: ['no error'],
    build: (base: History): History => ({ ...base, classified: { k: 'undefined' } }),
  },
  {
    name: 'status or code out of range',
    enters: ['status or code out of range'],
    build: (base: History): History => ({
      ...base,
      rejection: { k: 'object', status: 600, code: 99, message: 'x' },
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

const DECISION = 'Decision by Jose Angel (GitHub j8seangel), 2026-12-16'
const shared = { histories, resolve, model, driver, reached }

/** Replaces one observation's value */
const corrupt =
  (checkpoint: string, change: (value: never) => unknown) => (trace: readonly Observation[]) =>
    trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: change(o.value as never) } : o))

// ---------------------------------------------------------------------------
// Laws
// ---------------------------------------------------------------------------

oracleProperty({
  owns: ['src/utils/errors.ts', 'src/utils/parse.ts'],
  id: 'api-errors-message',
  law: {
    statement:
      "For every error response, the parsed message is the first non-empty of messages[0].detail, message, error and statusText, else '', and processStatus rejects with the first non-empty of the last three; for any other rejection value, parseAPIError and parseAPIErrorMessage give the first non-empty of its messages[0].detail and message, else ''.",
    authority: `parse.ts comments "Compatibility with v1 and v2 errors format" and "The gateway answers { error }"; captcha.spec.ts reads a gateway captcha error by message. ${DECISION}: a v2 error without detail falls back to the next message source.`,
    limits: 'Body fields are strings; messages is an array. Only the first messages entry is read.',
  },
  ...shared,
  check: checkMessage,
  calibrations: [
    {
      name: 'v2 without detail loses its message',
      law: 'message',
      history: {
        constructed: 'v2 without detail, undefined rejection, piece of a network message',
      },
      corrupt: corrupt('parsed', (p: object) => ({ ...p, message: '' })),
    },
    {
      name: 'gateway error hidden by an empty message',
      law: 'message',
      history: { constructed: 'gateway error after an empty message, abort reason, captcha 401' },
      corrupt: corrupt('rejection', (r: object) => ({ ...r, message: 'Bad Request' })),
    },
  ],
})

oracleProperty({
  owns: ['src/utils/errors.ts', 'src/utils/parse.ts'],
  id: 'api-errors-shape',
  law: {
    statement:
      "For every response, processStatus resolves with the response when 200 ≤ status < 400 and otherwise rejects with { status, message }, or with the response itself in 'default' mode; for every rejection value, parseAPIError returns exactly status (the value's status, else its code, whichever first is an integer in 100–599, else null), message (a string), metadata (messages[0].metadata when it is an object, else {}) and refreshError: true when the value carries a truthy refreshError; parseAPIErrorStatus and parseAPIErrorMetadata give the same status and metadata.",
    authority: `The ParsedAPIError type (errors.ts); api-client.ts returns the raw rejection for responseType 'default'. ${DECISION}: metadata is always an object. ${DECISION}: the status is the HTTP status or code only when it is an integer in 100–599; anything else (an abort code 20, status 0) gives null.`,
    limits:
      'Response statuses are not 1xx; rejection statuses and codes come from a list around 100 and 599 with a fraction and a string code.',
  },
  ...shared,
  check: checkShape,
  calibrations: [
    {
      name: 'v2 error without metadata',
      law: 'shape',
      history: {
        constructed: 'v2 without detail, undefined rejection, piece of a network message',
      },
      corrupt: corrupt('parsed', (p: object) => ({ ...p, metadata: undefined })),
    },
    {
      name: 'abort code 20 taken as the status',
      law: 'shape',
      history: { constructed: 'gateway error after an empty message, abort reason, captcha 401' },
      corrupt: corrupt('direct parseAPIError', (p: object) => ({ ...p, status: 20 })),
    },
    {
      name: 'default mode parsed',
      law: 'shape',
      history: { constructed: 'default mode, code without status, status 402' },
      corrupt: corrupt('settled', (s: object) => ({ ...s, same: false })),
    },
  ],
})

oracleProperty({
  owns: ['src/utils/errors.ts', 'src/utils/parse.ts'],
  id: 'api-errors-no-throw',
  law: {
    statement:
      'For every value a request can reject with (null, undefined, a string, a number, an abort reason, a TypeError, an error object), parseAPIError, parseAPIErrorStatus, parseAPIErrorMessage and parseAPIErrorMetadata return; processStatus settles without throwing.',
    authority: `${DECISION}: parseAPIError accepts any rejection value (null, undefined, strings, abort reasons) and never throws.`,
    limits: 'Objects with throwing getters and proxies are not generated.',
  },
  ...shared,
  check: checkNoThrow,
  calibrations: [
    {
      name: 'null rejection throws',
      law: 'no throw',
      history: {
        constructed: 'v2 detail with metadata, null rejection, wrapped network message',
      },
      corrupt: (trace: readonly Observation[]) =>
        trace.map((o) =>
          o.checkpoint === 'direct parseAPIError'
            ? { checkpoint: 'direct parseAPIError threw', value: 'TypeError: null' }
            : o
        ),
    },
  ],
})

oracleProperty({
  owns: ['src/utils/errors.ts', 'src/utils/parse.ts'],
  id: 'api-errors-network-failure',
  law: {
    statement:
      "For every error, getIsTimeoutError is true iff its message contains 'Failed to fetch' (Chromium) or 'Load failed' (Safari); a piece of one of them is not a network failure.",
    authority: `errors.ts comment "The 524 timeout from cloudfare ... rejects with a typeError". ${DECISION}: a message is a network failure iff it contains one of the known browser network messages, because Cloudflare and browsers can wrap the text.`,
    limits: 'Matching is exact in letter case; a message in another case is not generated.',
  },
  ...shared,
  check: checkClassifiers('network failure', ['getIsTimeoutError']),
  calibrations: [
    {
      name: 'wrapped message missed',
      law: 'network failure',
      history: {
        constructed: 'v2 detail with metadata, null rejection, wrapped network message',
      },
      corrupt: corrupt('classify getIsTimeoutError', () => false),
    },
    {
      name: 'piece of a message counted',
      law: 'network failure',
      history: {
        constructed: 'v2 without detail, undefined rejection, piece of a network message',
      },
      corrupt: corrupt('classify getIsTimeoutError', () => true),
    },
  ],
})

oracleProperty({
  owns: ['src/utils/errors.ts', 'src/utils/parse.ts'],
  id: 'api-errors-partition',
  law: {
    statement:
      'For every error: isCaptchaError is true iff its message contains a captcha message; a captcha error is never a session error; otherwise it is a session error iff its status is 401, 402 or 403 or its message contains a no-session message; isTransientError is true iff it is not a session error and it has no status, a network-failure message or a status ≥ 500. undefined and null are transient and nothing else.',
    authority: `errors.ts comments "A rejected captcha is a 401 too, but the session is still valid" and "Auth/session rejection — incl. server-fn errors that lose status"; captcha.spec.ts "keeps the session when the refresh captcha is rejected". ${DECISION}: 401 and 402 are both unauthorized on purpose.`,
    limits: 'Statuses come from a fixed list around each boundary; messages from a pool of pieces.',
  },
  ...shared,
  check: checkClassifiers('partition', ['isCaptchaError', 'isSessionError', 'isTransientError']),
  calibrations: [
    {
      name: '5xx Invalid refresh token called transient',
      law: 'partition',
      history: { constructed: 'body not JSON, string rejection, no-session message with 5xx' },
      corrupt: (trace: readonly Observation[]) =>
        corrupt(
          'classify isTransientError',
          () => true
        )(corrupt('classify isSessionError', () => false)(trace)),
    },
    {
      name: 'captcha 401 called a session error',
      law: 'partition',
      history: { constructed: 'gateway error after an empty message, abort reason, captcha 401' },
      corrupt: corrupt('classify isSessionError', () => true),
    },
  ],
})

oracleProperty({
  owns: ['src/utils/errors.ts', 'src/utils/parse.ts'],
  id: 'api-errors-status-classifiers',
  law: {
    statement:
      'For every error, getIsUnauthorizedError is true iff its status is 401 or 402, isUnauthorized iff 401, isForbidden iff 403, isAuthError iff 401 or 403, and getIsRateLimitExceeded iff 429; each returns a boolean, false for undefined and null.',
    authority: `${DECISION}: 401 and 402 are both unauthorized on purpose (getIsUnauthorizedError). The function names, and api-client.ts: "401 = not authenticated, 403 = not authorized => try to refresh the token"; CONCURRENT_ERROR_STATUS is 429.`,
    limits: 'Statuses come from a fixed list around each boundary.',
  },
  ...shared,
  check: checkClassifiers('status classifiers', [
    'getIsUnauthorizedError',
    'isUnauthorized',
    'isForbidden',
    'isAuthError',
    'getIsRateLimitExceeded',
  ]),
  calibrations: [
    {
      name: '402 not unauthorized',
      law: 'status classifiers',
      history: { constructed: 'default mode, code without status, status 402' },
      corrupt: corrupt('classify getIsUnauthorizedError', () => false),
    },
  ],
})

oracleProperty({
  owns: ['src/utils/errors.ts', 'src/utils/parse.ts'],
  id: 'api-errors-concurrent-report',
  law: {
    statement:
      "For every value a report request can reject with (the raw processStatus rejection, its ParsedAPIError, or any other value), getConcurrentReport gives { url, origin } iff its parsed status is 429 and its metadata's currentReportUrl is a non-empty string, with origin only when currentReportOrigin is a non-empty string, else null; getIsConcurrentReportError is whether it gives one. The metadata is the value's own, else its first message's. The gateway's 429s and the tracks limit 429 are never one.",
    authority: `${DECISION}: only the tiler's "one concurrent report" 429, which names the running report in metadata.currentReportUrl, is a concurrent report error; the gateway's 429s (Too Many Requests, Blocked user, anonymous per-IP limit) and the vessel tracks limit 429 are not. The tiler's /v3/4wings/report 429 body, and running-report.ts reading currentReportUrl and currentReportOrigin.`,
    limits:
      'The tracks limit 429 body shape (a reason in the first message metadata) is assumed; a ParsedAPIError-like value carries no messages; only the first message is read.',
  },
  ...shared,
  check: checkConcurrent,
  calibrations: [
    {
      name: 'any 429 counted',
      law: 'concurrent report',
      history: { constructed: 'gateway 429, abort value' },
      corrupt: corrupt('concurrent raw', () => ({ is: true, report: null })),
    },
    {
      name: 'empty origin kept',
      law: 'concurrent report',
      history: { constructed: 'tiler concurrent report, parsed report without origin' },
      corrupt: corrupt('concurrent other', (c: { report: object }) => ({
        ...c,
        report: { ...c.report, origin: '' },
      })),
    },
    {
      name: 'parsed error loses the report',
      law: 'concurrent report',
      history: { constructed: 'tiler concurrent report, parsed report without origin' },
      corrupt: corrupt('concurrent parsed', () => ({ is: false, report: null })),
    },
  ],
})

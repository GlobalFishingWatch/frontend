/*
This oracle owns `GFWAPI.fetch`'s retry and token refresh promise, checked on every call the
client sends to the network, on what each request resolves or rejects with, and on the stored
session after the requests settle. It owns `_internalFetch`, `_fetchAttempt` (except the 429
parking branch), `refreshAPIToken`, `refreshTokens`, `reloadAPIToken`, `hasRefreshToken`,
`invalidateClientSession` and `normalizeError` in `src/api-client.ts`.

```ts
await client.fetch('/x') // 200 → its JSON; 204 or an empty body → undefined; a body that is not JSON → rejects
await client.fetch('/x') // 401 → one refresh, shared by every 401 that lands while it runs → retried once with the new bearer
await client.fetch('/x') // 5xx → retried once, unless `captcha` or a per-request `token`
await client.fetch('/x') // 401, refreshed, 401 again → rejects: at most 2 data calls and 1 refresh per request
await client.fetch('/x', { token }) // 401 → rejects at once, never refreshes
// refresh rejected as a session error (not 403, not a network failure), in a browser
//   → tokens cleared, sessionInvalidateStrategy called, error.refreshError = true
```

Why does a request whose backend stays down cost two calls, not three? `maxRefreshRetries = 1` is
one retry: the first attempt and one more, whatever failed. A 5xx followed by a 401 has used its
retry, so that 401 rejects without a refresh, and a 401 that a refresh did not cure is not
refreshed again.

Three parts make the behavior. The budget: every request has two data calls, shared by the 5xx
retry and the refresh retry. The shared refresh: while one refresh runs, every 401 joins it, and
each joined request retries with the token it stored. The reload chain: in local mode a refresh
reloads the stored refresh token inside the cross-tab lock; a transient failure (a 5xx or no
response) is retried up to `maxReloadRetries` times, each with a fresh captcha token, and a
refresh token that another tab rotated is used instead of the one the refresh started with.

- retry bound: for every request, at most 2 data calls and at most 1 refresh.
- which failures retry: for every reply, a 401 or 403 refreshes then retries (never with
  `skipAuthRefresh` or a per-request `token`), a captcha-rejected 401 neither refreshes nor
  retries, a 5xx retries unless the request has `captcha` or a per-request `token`, and every
  other failure rejects at once; every attempt of a captcha request sends a fresh token, and a
  visitor with no refresh token gets no refresh challenge.
- one refresh at a time: every 401 that lands while a refresh runs joins it, a direct
  `refreshAPIToken()` call gets the refreshed tokens (or the refresh's failure), and every data
  call carries the access token stored when it is sent. On a server with a `refreshStrategy`, no
  request joins another's refresh, whose tokens may be another user's: each 401 or 403, and each
  direct call, calls the strategy once itself, with no captcha and no cross-tab lock.
- session wipe: a refresh failure clears the stored tokens, calls `sessionInvalidateStrategy` and
  sets `refreshError` iff it is a session rejection (a 401 or 402, or a message naming a missing or
  invalid token, and not a captcha rejection, a 403 or a network failure), in a browser.
- reload resilience: a transient reload failure is retried up to `maxReloadRetries` times, after
  a wait and with a fresh captcha token; any other failure, a captcha 503 included, is not.
- cross-tab rotation: every reload sends the refresh token stored when it is sent; in a browser
  with Web Locks the refresh runs inside the `gfw-token-refresh` lock; a token rotated before the
  lock is used without a reload, and one rotated during a failed reload gets one more reload.
- decoding: a 2xx is decoded per `responseType`; for `json` and `withHeaders` a 204 or an empty
  body is `undefined` and a body that is not JSON rejects.
- request building: for every request, one fetch call to `generateUrl`'s URL with its method,
  signal, cache, serialized body and the headers (defaults, its own, Content-Type, local, captcha,
  Authorization with the per-request or stored token).
- login wait: for every request issued during a login, without a per-request token, the call
  waits for the login to settle and carries the token it stored.
- no throw: every rejection is a `ParsedAPIError` of the failure (`default`: the raw `Response`);
  an abort, with any reason (`null` included), rejects with that reason at once.

Authority: decisions by Jose Angel (GitHub j8seangel), 2026-12-16: `maxRefreshRetries = 1` means
at most 2 data calls and 1 refresh per request; a 2xx body that is not JSON rejects for `json` and
`withHeaders`, a 204 or an empty body resolves `undefined`; request headers and `defaultHeaders`
take any `HeadersInit` (or a function returning one) and names are case-insensitive. The rest: the comments in
`api-client.ts` (`FetchOptions.captcha`, `HasRefreshTokenStrategy`, the 5xx and 401/403 branches),
`fetch.spec.ts`, `auth-strategy.spec.ts`, `captcha.spec.ts` and `token-refresh.spec.ts`.

Request building and the login wait run their own histories: every call answers 200 at once, a
login's token exchange is held until the requests issued during it have been seen.

How the oracle knows: the driver holds every network call (data, reload, `refreshStrategy`) open
and answers one at a time, picked by the history's schedule from the calls pending, then lets the
client go quiet; the reload backoff runs on the oracle clock. The model replays the same schedule
over the rules above and predicts, step by step, the calls sent, the captcha widgets solved and
the requests settled, and at the end the stored tokens. Each law compares its part of each step.

Limits: `status` (`refreshingToken`/`idle`) is not observed: what it reports when a download, a
login and a refresh overlap is open. How long the reload backoff waits and debug logging are not
judged; the retry laws do not judge the request's headers, body, method, cache and signal, the
request building law does (every reply a 200 there). Whether a refresh outside a browser takes the lock where `navigator.locks` exists is
not judged. The
`vessel` response type is not generated. A captcha rejection under `responseType: 'default'` is
not generated: the client never reads that body. On a server, whether a session rejection still
sets `refreshError` is open, so either is accepted there. How many times
`sessionInvalidateStrategy` runs for one rejected refresh is open: the check sees whether it ran.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import {
  differs,
  oracleProperty,
  pass,
  useOracleClock as startOracleClock,
} from '@tanstack/oracles'
import fc from 'fast-check'
import { vi } from 'vitest'

import { createApiClient } from './tests/helpers'
import type { ApiVersion } from './api-client'
import { API_GATEWAY, CAPTCHA_HEADER } from './config'

// The widget is Cloudflare's; each solve gives a new single-use token named after its action
const solves = vi.hoisted(() => ({ seq: 0, log: [] as string[] }))
vi.mock('./utils/turnstile', () => ({
  renderCaptchaChallenge: async (_container: unknown, { action }: { action: string }) => {
    solves.log.push(action)
    return `${action}#${++solves.seq}`
  },
}))

// ---------------------------------------------------------------------------
// Histories: requests, their scripted replies, the refresh replies and a schedule
// ---------------------------------------------------------------------------

const DATA_REPLIES = [
  'json',
  'notJson',
  'empty',
  'noContent',
  's400',
  's404',
  's429',
  's401',
  's403',
  'captcha401',
  's500',
  's502',
  's503',
  'network',
  'networkSafari',
  // The caller aborts the request while its call is in flight, with `null` or no reason
  'abortNull',
  'abortUndefined',
] as const
type DataReply = (typeof DATA_REPLIES)[number]
// One script for the reload calls (local mode) or the refreshStrategy calls (strategy mode)
const REFRESH_REPLIES = [
  'ok',
  's401',
  'noRefresh',
  's403',
  'captcha401',
  's404',
  's503',
  'captcha503',
  'network',
  'wrappedNetwork',
] as const
type RefreshReply = (typeof REFRESH_REPLIES)[number]
const RESPONSE_TYPES = ['json', 'withHeaders', 'default', 'text', 'arrayBuffer', 'blob'] as const
type ResponseType = (typeof RESPONSE_TYPES)[number]

type Request = {
  responseType: ResponseType
  captcha: boolean
  token: boolean
  skipAuthRefresh: boolean
  absolute: boolean
  replies: DataReply[]
}
type History = {
  // local: refresh token in localStorage; strategy: a refreshStrategy; none: local, no refresh token
  auth: 'local' | 'strategy' | 'none'
  hasRefresh: 'absent' | 'yes' | 'no' | 'throws'
  container: boolean
  browser: boolean
  // a browser with Web Locks (Safari before 15.4 has none)
  locks: boolean
  rotation: 'none' | 'beforeLock' | 'duringReload'
  // a direct refreshAPIToken() call before the requests
  direct: boolean
  requests: Request[]
  refreshReplies: RefreshReply[]
  schedule: number[]
}

const rarely = fc.oneof(
  { weight: 4, arbitrary: fc.constant(false) },
  { weight: 1, arbitrary: fc.constant(true) }
)
const dataReply = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom<DataReply>('s401', 's403') },
  { weight: 2, arbitrary: fc.constantFrom<DataReply>('s500', 's502', 's503') },
  { weight: 2, arbitrary: fc.constantFrom<DataReply>('json', 'notJson', 'empty', 'noContent') },
  { weight: 2, arbitrary: fc.constantFrom(...DATA_REPLIES) },
  { weight: 1, arbitrary: fc.constantFrom<DataReply>('abortNull', 'abortUndefined') }
)
const request: fc.Arbitrary<Request> = fc.record({
  responseType: fc.constantFrom(...RESPONSE_TYPES),
  captcha: rarely,
  token: rarely,
  skipAuthRefresh: rarely,
  absolute: rarely,
  replies: fc.array(dataReply, { maxLength: 3 }),
})
const historyArbitrary: fc.Arbitrary<History> = fc.record({
  auth: fc.constantFrom('local', 'local', 'strategy', 'none'),
  hasRefresh: fc.constantFrom('absent', 'yes', 'no', 'throws'),
  container: fc.boolean(),
  browser: fc.oneof(
    { weight: 3, arbitrary: fc.constant(true) },
    { weight: 1, arbitrary: fc.constant(false) }
  ),
  locks: fc.oneof(
    { weight: 3, arbitrary: fc.constant(true) },
    { weight: 1, arbitrary: fc.constant(false) }
  ),
  rotation: fc.constantFrom('none', 'none', 'beforeLock', 'duringReload'),
  direct: rarely,
  requests: fc.array(request, { minLength: 1, maxLength: 3 }),
  refreshReplies: fc.array(fc.constantFrom(...REFRESH_REPLIES), { maxLength: 4 }),
  schedule: fc.array(fc.nat(3), { maxLength: 8 }),
})

/**
 * The plan is the history, except that a captcha rejection under `responseType: 'default'`
 * becomes a plain 401: that type never reads the body that tells them apart (a limit).
 */
const resolve = (h: History): History => ({
  ...h,
  requests: h.requests.map((r) =>
    r.responseType === 'default'
      ? { ...r, replies: r.replies.map((x) => (x === 'captcha401' ? 's401' : x)) }
      : r
  ),
})

// ---------------------------------------------------------------------------
// The replies, as the network sends them and as the model reads them
// ---------------------------------------------------------------------------

const NOT_JSON = '<html>proxy error</html>'
const STATUS: Partial<Record<DataReply | RefreshReply, number>> = {
  s400: 400,
  s401: 401,
  s403: 403,
  s404: 404,
  s429: 429,
  s500: 500,
  s502: 502,
  s503: 503,
  captcha401: 401,
  captcha503: 503,
  noRefresh: 400,
  wrappedNetwork: 401,
}
const NETWORK_MESSAGE: Partial<Record<DataReply | RefreshReply, string>> = {
  network: 'Failed to fetch',
  networkSafari: 'Load failed',
}
/** The message an error reply's body carries */
const MESSAGE: Partial<Record<DataReply | RefreshReply, string>> = {
  captcha401: 'invalid captcha',
  captcha503: 'captcha verification unavailable',
  wrappedNetwork: 'Invalid refresh token: Failed to fetch',
  s401: 'Invalid refresh token',
  noRefresh: 'No login token provided',
}
const messageOf = (reply: DataReply | RefreshReply) => MESSAGE[reply] ?? `m${STATUS[reply]}`
/** The gateway answers a captcha failure as `{ error }`, every other failure as `{ message }` */
const errorBody = (reply: DataReply | RefreshReply) =>
  JSON.stringify(
    reply === 'captcha401' || reply === 'captcha503'
      ? { error: messageOf(reply) }
      : { message: messageOf(reply) }
  )
const bodyOf = (reply: DataReply, req: number, attempt: number): string | null =>
  reply === 'json'
    ? JSON.stringify({ req, attempt })
    : reply === 'notJson'
      ? NOT_JSON
      : reply === 'empty'
        ? ''
        : reply === 'noContent'
          ? null
          : errorBody(reply)

// ---------------------------------------------------------------------------
// Model: the schedule replayed over the laws' rules
// ---------------------------------------------------------------------------

const MAX_DATA_CALLS = 2 // retry bound: maxRefreshRetries = 1 is one retry
const MAX_RELOAD_RETRIES = 2 // reload resilience: maxReloadRetries
const MAX_STEPS = 60
const LOCK = 'gfw-token-refresh'
const REFRESH_ACTION = 'refresh-token'
const REQUEST_ACTION = 'protected-action'
const PER_REQUEST_TOKEN = 'per-request-token'
// The settled entry of the direct refreshAPIToken() call
const DIRECT = -1

type Captcha = { action: string; fresh: boolean } | null
type CallObs =
  | { call: 'data'; req: number; attempt: number; url: string; bearer: string; captcha: Captcha }
  | {
      call: 'reload'
      url: string
      refreshToken: string
      captcha: Captcha
      inLock: boolean
      afterWait: boolean
    }
  | { call: 'strategy'; captcha: Captcha; inLock: boolean }
  | { call: 'lock'; name: string }
type Settled = { req: number; resolved?: unknown; rejected?: unknown; refreshError?: boolean }
type Step = { calls: CallObs[]; solves: string[]; settled: Settled[] }
type Session = { access: string | null; refresh: string | null; invalidated: boolean }
type Expected = { steps: Step[]; session: Session; states: Set<string> }

/** Sorted so the order of independent events within one step is free */
const sortBy = <T>(xs: T[]) =>
  [...xs].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
const normalizeStep = (s: Step): Step => ({
  calls: sortBy(s.calls),
  solves: [...s.solves].sort(),
  settled: sortBy(s.settled),
})

const isSuccess = (r: DataReply) =>
  r === 'json' || r === 'notJson' || r === 'empty' || r === 'noContent'
const isAuth = (r: DataReply) => r === 's401' || r === 's403'
const is5xx = (r: DataReply) => (STATUS[r] ?? 0) >= 500
/** reload resilience: a 5xx or no response at all is transient */
const isTransient = (r: RefreshReply) => r === 's503' || r === 'network'
/**
 * session wipe: 401/402 or a missing/invalid token message; never a captcha failure, a 403 or a
 * network failure (`wrappedNetwork` names an invalid token and a network failure: network wins)
 */
const isSessionRejection = (r: RefreshReply | 'missing') =>
  r === 's401' || r === 'noRefresh' || r === 'missing'

/** The reason an abort leaves on the signal: `null` as given, none → the platform's AbortError */
const isAbort = (r: DataReply) => r === 'abortNull' || r === 'abortUndefined'
function abortReasonOf(reply: DataReply): DOMException | null {
  if (reply === 'abortNull') return null
  const c = new AbortController()
  c.abort()
  return c.signal.reason as DOMException
}

/** What a request rejects with for a failure (no throw), before refreshError */
function rejectionOf(
  type: ResponseType,
  reply: DataReply,
  req: number,
  attempt: number
): Record<string, unknown> {
  // no throw: an abort rejects with its reason, whatever it is
  if (isAbort(reply)) {
    const reason = abortReasonOf(reply)
    if (type === 'default')
      return reason ? { error: `${reason.name}: ${reason.message}` } : { thrown: 'null' }
    return { status: null, message: reason?.message ?? '', metadata: {} }
  }
  if (type === 'default')
    return NETWORK_MESSAGE[reply]
      ? { error: `TypeError: ${NETWORK_MESSAGE[reply]}` }
      : { response: `d${req}.${attempt}` }
  if (NETWORK_MESSAGE[reply]) return { status: null, message: NETWORK_MESSAGE[reply], metadata: {} }
  if (reply === 'notJson' || reply === 'empty') {
    let message = ''
    try {
      JSON.parse(bodyOf(reply, req, attempt) ?? '')
    } catch (e) {
      message = (e as Error).message
    }
    return { status: null, message, metadata: {} }
  }
  return { status: STATUS[reply], message: messageOf(reply), metadata: {} }
}

/** decoding: the value a success resolves to, or undefined when it must reject */
function decoded(
  type: ResponseType,
  reply: DataReply,
  req: number,
  attempt: number
): { value: unknown } | undefined {
  const body = bodyOf(reply, req, attempt)
  switch (type) {
    case 'default':
      return { value: { response: `d${req}.${attempt}` } }
    case 'text':
      return { value: body ?? '' }
    case 'blob':
      return { value: { blob: body ?? '' } }
    case 'arrayBuffer':
      return { value: [...new TextEncoder().encode(body ?? '')] }
    case 'json':
    case 'withHeaders': {
      if (reply === 'notJson') return undefined
      const data = reply === 'json' ? { req, attempt } : undefined
      return { value: type === 'json' ? data : { data, headers: true } }
    }
  }
}

const API = 'https://api.example.com'
const OTHER_HOST = 'https://elsewhere.example.com'
const urlOf = (r: Request, req: number) => (r.absolute ? OTHER_HOST : `${API}/v3`) + `/x/${req}`
const RELOAD_URL = `${API}/v3/auth/tokens/reload`

/** A request whose 401 or 403 waits on the refresh, or the direct refreshAPIToken() call */
type Waiter = { req: number; reply: DataReply; attempt: number } | { direct: true }
type Refresh = {
  waiters: Waiter[]
  start: string
  transientRetries: number
  rotationRetried: boolean
}

/** What a direct refreshAPIToken() rejects with: the refresh failure itself */
function refreshFailure(auth: History['auth'], cause: RefreshReply | 'missing') {
  if (cause === 'missing') return { error: 'Error: No refresh token', status: 401 }
  if (cause === 'network') return { error: 'TypeError: Failed to fetch', status: null }
  if (auth !== 'strategy') return { status: STATUS[cause], message: messageOf(cause) }
  if (cause === 'noRefresh') return { error: 'Error: No refresh token', status: null }
  return { error: `Error: ${messageOf(cause)}`, status: STATUS[cause] }
}

function model(plan: History): Expected {
  const local = plan.auth !== 'strategy'
  const withLock = plan.browser && plan.locks
  const store = {
    access: 't0' as string | null,
    refresh: (plan.auth === 'none' ? null : 'r0') as string | null,
  }
  let invalidated = false
  const states = new Set<string>()
  const attempts = plan.requests.map(() => 0)
  const pending = new Map<string, () => void>()
  let timer = null as (() => void) | null
  let inTimer = false
  let refresh: Refresh | null = null
  let refreshes = 0
  let serverRefreshes = 0 // running now, one per caller
  let refreshCalls = 0
  let rotated = false
  const steps: Step[] = []
  let step: Step = { calls: [], solves: [], settled: [] }

  const solve = (action: string): Captcha => {
    if (!plan.container) return null
    step.solves.push(action)
    return { action, fresh: true }
  }
  const settle = (s: Settled) => step.settled.push(s)
  const rotate = () => {
    rotated = true
    store.access = 'tX'
    store.refresh = 'rX'
  }

  /** which failures retry + one refresh at a time: one data call, with the stored bearer */
  function attempt(req: number) {
    const r = plan.requests[req]
    const k = ++attempts[req]
    if (k > 1) states.add('retried request')
    step.calls.push({
      call: 'data',
      req,
      attempt: k,
      url: urlOf(r, req),
      bearer: `Bearer ${r.token ? PER_REQUEST_TOKEN : (store.access ?? '')}`.trim(),
      captcha: r.captcha ? solve(REQUEST_ACTION) : null,
    })
    pending.set(`d${req}`, () => onData(req, k, r.replies[k - 1] ?? 'json'))
  }

  function reject(req: number, reply: DataReply, k: number, refreshError = false) {
    const type = plan.requests[req].responseType
    settle({
      req,
      rejected: rejectionOf(type, reply, req, k),
      ...(refreshError && { refreshError: true }),
    })
  }

  function onData(req: number, k: number, reply: DataReply) {
    const r = plan.requests[req]
    if (isSuccess(reply)) {
      if (reply === 'notJson' || reply === 'empty') states.add(`${reply} 2xx`)
      if (reply === 'noContent') states.add('204')
      const d = decoded(r.responseType, reply, req, k)
      if (d) settle({ req, resolved: d.value })
      else reject(req, reply, k)
      return
    }
    if (isAbort(reply)) states.add('aborted request')
    if (reply === 'captcha401') {
      states.add('captcha rejection')
      return reject(req, reply, k)
    }
    if (isAuth(reply)) {
      if (r.token || r.skipAuthRefresh) {
        states.add(r.token ? 'stateless auth error' : 'skipAuthRefresh auth error')
        return reject(req, reply, k)
      }
      if (k >= MAX_DATA_CALLS) {
        states.add('auth error after the retry')
        return reject(req, reply, k)
      }
      return needRefresh({ req, reply, attempt: k })
    }
    if (is5xx(reply)) {
      if (r.token || r.captcha) {
        if (r.captcha) states.add('captcha 5xx')
        return reject(req, reply, k)
      }
      if (k >= MAX_DATA_CALLS) {
        states.add('5xx after the retry')
        return reject(req, reply, k)
      }
      return attempt(req)
    }
    reject(req, reply, k)
  }

  /** one refresh at a time: join the running refresh, or start one */
  function needRefresh(w: Waiter) {
    // a server client serves every user: each caller has a strategy call of its own
    if (plan.auth === 'strategy' && !plan.browser) {
      if (serverRefreshes > 0) states.add('concurrent server refreshes')
      serverRefreshes++
      return callStrategy([w], null)
    }
    if (refresh) {
      refresh.waiters.push(w)
      states.add('shared refresh')
      return
    }
    if (refreshes++ > 0) states.add('second refresh')
    if (plan.auth === 'strategy') {
      if (plan.hasRefresh === 'no') {
        states.add('no refresh token')
        return failRefresh([w], 'missing')
      }
      refresh = { waiters: [w], start: '', transientRetries: 0, rotationRetried: false }
      const captcha = solve(REFRESH_ACTION)
      lock()
      return callStrategy(refresh.waiters, captcha)
    }
    if (!store.refresh) {
      states.add('no refresh token')
      return failRefresh([w], 'missing')
    }
    refresh = { waiters: [w], start: store.refresh, transientRetries: 0, rotationRetried: false }
    const captcha = solve(REFRESH_ACTION)
    lock()
    if (withLock && plan.rotation === 'beforeLock' && !rotated) rotate()
    // cross-tab rotation: a token another tab rotated before the lock is used as it is
    if (store.refresh !== refresh.start) {
      states.add('rotated before lock')
      return succeed({ token: store.access, refreshToken: store.refresh })
    }
    reload(captcha)
  }

  /** cross-tab rotation: a refresh in a browser with Web Locks runs inside the lock */
  function lock() {
    if (!withLock) {
      if (plan.browser) states.add('refresh without Web Locks')
      return
    }
    step.calls.push({ call: 'lock', name: LOCK })
  }

  /** cross-tab rotation: every reload sends the refresh token stored when it is sent */
  function reload(captcha: Captcha) {
    const n = ++refreshCalls
    step.calls.push({
      call: 'reload',
      url: RELOAD_URL,
      refreshToken: store.refresh ?? '',
      captcha,
      inLock: withLock,
      afterWait: inTimer,
    })
    pending.set('r', () => onReload(n, plan.refreshReplies[n - 1] ?? 'ok'))
  }

  function onReload(n: number, reply: RefreshReply) {
    const f = refresh!
    if (plan.rotation === 'duringReload' && n === 1) rotate()
    if (reply === 'ok') {
      store.access = `t${n}`
      store.refresh = `r${n}`
      return succeed({ token: `t${n}`, refreshToken: `r${n}` })
    }
    // reload resilience: transient failures wait and retry with a fresh captcha token
    if (isTransient(reply) && f.transientRetries < MAX_RELOAD_RETRIES) {
      f.transientRetries++
      states.add('transient reload retried')
      if (rotated) states.add('transient reload after rotation')
      timer = () => reload(solve(REFRESH_ACTION))
      return
    }
    if (isTransient(reply)) states.add('transient reload exhausted')
    if (reply === 'captcha401' || reply === 'captcha503') states.add('reload captcha failure')
    // cross-tab rotation: one more reload with a token rotated during the failed one
    if (!f.rotationRetried && store.refresh && store.refresh !== f.start) {
      f.rotationRetried = true
      f.transientRetries = 0
      states.add('rotated during reload')
      return reload(solve(REFRESH_ACTION))
    }
    failRefresh(f.waiters, reply)
  }

  function callStrategy(waiters: Waiter[], captcha: Captcha) {
    step.calls.push({ call: 'strategy', captcha, inLock: withLock })
    const n = ++refreshCalls
    pending.set(`r${n}`, () => onStrategy(n, waiters, plan.refreshReplies[n - 1] ?? 'ok'))
    states.add('strategy refresh')
  }

  function onStrategy(n: number, waiters: Waiter[], reply: RefreshReply) {
    if (!plan.browser) serverRefreshes--
    if (reply === 'ok') {
      // the app's strategy stores the new access token where the client reads it
      store.access = `ts${n}`
      return succeed({ token: `ts${n}`, refreshToken: `rs${n}` }, waiters)
    }
    failRefresh(waiters, reply)
  }

  /** one refresh at a time: every waiter retries, a direct caller gets the refreshed tokens */
  function succeed(
    tokens: { token: string | null; refreshToken: string | null },
    waiters = refresh!.waiters
  ) {
    refresh = null
    for (const w of waiters)
      if ('direct' in w) settle({ req: DIRECT, resolved: tokens })
      else attempt(w.req)
  }

  /** session wipe: only a session rejection clears the session, in a browser, from fetch */
  function failRefresh(waiters: Waiter[], cause: RefreshReply | 'missing') {
    refresh = null
    const session = isSessionRejection(cause)
    states.add(session ? 'refresh rejected' : 'refresh failed, session kept')
    if (session && !plan.browser) states.add('server refresh rejected')
    if (cause === 'wrappedNetwork') states.add('network-wrapped refresh failure')
    for (const w of waiters) {
      if ('direct' in w) {
        settle({ req: DIRECT, rejected: refreshFailure(plan.auth, cause) })
        continue
      }
      if (session && plan.browser) {
        store.access = null
        if (local) store.refresh = null
        invalidated = true
      }
      reject(w.req, w.reply, w.attempt, session)
    }
  }

  // The direct call goes first, in a step of its own: requests start once it is quiet
  if (plan.direct) {
    states.add('direct refresh')
    needRefresh({ direct: true })
    steps.push(normalizeStep(step))
    step = { calls: [], solves: [], settled: [] }
  }
  plan.requests.forEach((_, i) => attempt(i))
  steps.push(normalizeStep(step))
  for (let s = 1; s <= MAX_STEPS; s++) {
    step = { calls: [], solves: [], settled: [] }
    if (pending.size) {
      const keys = [...pending.keys()].sort()
      const key = keys[(plan.schedule[(s - 1) % plan.schedule.length] ?? 0) % keys.length]
      const answer = pending.get(key)!
      pending.delete(key)
      answer()
    } else if (timer) {
      const fire = timer
      timer = null
      inTimer = true
      fire()
      inTimer = false
    } else break
    steps.push(normalizeStep(step))
  }
  if (invalidated) states.add('session wiped')
  return { steps, session: { access: store.access, refresh: store.refresh, invalidated }, states }
}

// ---------------------------------------------------------------------------
// Driver: every network call held open, answered one at a time
// ---------------------------------------------------------------------------

const TOKEN_KEY = 'GFW_API_USER_TOKEN'
const REFRESH_KEY = 'GFW_API_USER_REFRESH_TOKEN'

type Held = {
  answer: (reply: DataReply | RefreshReply) => void
  kind: 'data' | 'reload' | 'strategy'
}

async function driver(plan: History, observe: (checkpoint: string, value: unknown) => void) {
  const clock = startOracleClock()
  const storage = new Map<string, string>()
  const held = new Map<string, Held>()
  const seen = new Set<string>()
  const responses = new WeakMap<object, string>()
  let step: Step = { calls: [], solves: [], settled: [] }
  let activity = 0
  let inLock = 0
  let rotated = false
  let invalidated = false
  let refreshCalls = 0
  // Virtual time of the last answer: a reload sent later came after a wait
  let answeredAt = Date.now()
  const dataCalls = plan.requests.map(() => 0)
  const controllers = plan.requests.map(() => new AbortController())
  solves.log = []

  const captchaOf = (token: string | undefined): Captcha => {
    if (!token) return null
    const fresh = !seen.has(token)
    seen.add(token)
    return { action: token.split('#')[0], fresh }
  }
  const rotate = () => {
    rotated = true
    storage.set(TOKEN_KEY, 'tX')
    storage.set(REFRESH_KEY, 'rX')
  }
  const hold = (key: string, obs: CallObs, h: Held) => {
    activity++
    step.calls.push(obs)
    held.set(key, h)
  }
  const deferred = <T>() => {
    let res!: (v: T) => void
    let rej!: (e: unknown) => void
    const promise = new Promise<T>((a, b) => ((res = a), (rej = b)))
    return { promise, res, rej }
  }
  const settle = (s: Settled) => {
    activity++
    step.settled.push(s)
  }
  /** A refresh failure as data: an Error by its name, message and status, else its fields */
  const failureData = (e: unknown) => {
    const f = e as { name?: string; message?: string; status?: number }
    return e instanceof Error
      ? { error: `${f.name}: ${f.message}`, status: f.status ?? null }
      : { status: f?.status, message: f?.message }
  }

  try {
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    })
    if (!plan.browser) vi.stubGlobal('window', undefined)
    else if (!plan.locks) vi.stubGlobal('navigator', {})
    else
      vi.stubGlobal('navigator', {
        locks: {
          request: async (name: string, cb: () => Promise<unknown>) => {
            activity++
            step.calls.push({ call: 'lock', name })
            if (plan.rotation === 'beforeLock' && plan.auth === 'local' && !rotated) rotate()
            inLock++
            try {
              return await cb()
            } finally {
              inLock--
            }
          },
        },
      })

    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      const d = deferred<Response>()
      // header names are case-insensitive (values as sent, untrimmed)
      const header = (name: string) =>
        Object.entries((init.headers ?? {}) as Record<string, string>).find(
          ([k]) => k.toLowerCase() === name
        )?.[1]
      if (String(url).includes('/auth/tokens/reload')) {
        const n = ++refreshCalls
        hold(
          'r',
          {
            call: 'reload',
            url: String(url),
            refreshToken: header('refresh-token')!,
            captcha: captchaOf(header(CAPTCHA_HEADER)),
            inLock: inLock > 0,
            afterWait: Date.now() > answeredAt,
          },
          {
            kind: 'reload',
            answer: (reply) => {
              if (plan.rotation === 'duringReload' && n === 1) rotate()
              if (reply === 'ok')
                d.res(
                  new Response(JSON.stringify({ token: `t${n}`, refreshToken: `r${n}` }), {
                    status: 200,
                  })
                )
              else if (NETWORK_MESSAGE[reply]) d.rej(new TypeError(NETWORK_MESSAGE[reply]))
              else d.res(new Response(errorBody(reply), { status: STATUS[reply] }))
            },
          }
        )
        return d.promise
      }
      const req = Number(String(url).split('/x/')[1])
      const k = ++dataCalls[req]
      hold(
        `d${req}`,
        {
          call: 'data',
          req,
          attempt: k,
          url: String(url),
          bearer: header('authorization')!,
          captcha: captchaOf(header(CAPTCHA_HEADER)),
        },
        {
          kind: 'data',
          answer: (reply) => {
            const r = reply as DataReply
            if (NETWORK_MESSAGE[r]) return d.rej(new TypeError(NETWORK_MESSAGE[r]))
            // As a browser does: an aborted call rejects with the signal's reason
            if (isAbort(r)) {
              controllers[req].abort(r === 'abortNull' ? null : undefined)
              return d.rej(controllers[req].signal.reason)
            }
            const response = new Response(bodyOf(r, req, k), {
              status: r === 'noContent' ? 204 : (STATUS[r] ?? 200),
            })
            responses.set(response, `d${req}.${k}`)
            d.res(response)
          },
        }
      )
      return d.promise
    })

    storage.set(TOKEN_KEY, 't0')
    // A strategy client ignores this stored refresh token: its own is an httpOnly cookie
    if (plan.auth !== 'none') storage.set(REFRESH_KEY, 'r0')
    const client = createApiClient()
    const sessionInvalidateStrategy = () => {
      invalidated = true
    }
    if (plan.auth === 'strategy') {
      const hasRefreshTokenStrategy = {
        absent: undefined,
        yes: async () => true,
        no: async () => false,
        throws: async () => {
          throw new Error('offline')
        },
      }[plan.hasRefresh]
      client.configure({
        sessionInvalidateStrategy,
        ...(hasRefreshTokenStrategy && { hasRefreshTokenStrategy }),
        refreshStrategy: (captchaToken?: string) => {
          const d = deferred<{ token: string; refreshToken: string }>()
          const n = ++refreshCalls
          hold(
            `r${n}`,
            { call: 'strategy', captcha: captchaOf(captchaToken), inLock: inLock > 0 },
            {
              kind: 'strategy',
              answer: (reply) => {
                if (reply === 'ok') {
                  storage.set(TOKEN_KEY, `ts${n}`)
                  return d.res({ token: `ts${n}`, refreshToken: `rs${n}` })
                }
                if (NETWORK_MESSAGE[reply]) return d.rej(new TypeError(NETWORK_MESSAGE[reply]))
                const error = new Error(
                  reply === 'noRefresh' ? 'No refresh token' : messageOf(reply)
                ) as Error & { status?: number }
                if (reply !== 'noRefresh') error.status = STATUS[reply]
                d.rej(error)
              },
            }
          )
          return d.promise
        },
      })
    } else client.configure({ sessionInvalidateStrategy })
    if (plan.container) client.setCaptchaContainer(document.createElement('div'))

    const toData = async (type: ResponseType, value: unknown): Promise<unknown> => {
      if (type === 'default') return { response: responses.get(value as object) ?? 'other' }
      if (type === 'withHeaders') {
        const v = value as { data: unknown; headers: unknown }
        return { data: v.data, headers: v.headers instanceof Headers }
      }
      if (type === 'blob') return { blob: await (value as Blob).text() }
      if (type === 'arrayBuffer') return [...new Uint8Array(value as ArrayBuffer)]
      return value
    }
    const rejectionData = (type: ResponseType, e: unknown) => {
      if (type === 'default' && e instanceof Response)
        return {
          response: responses.get(e) ?? 'other',
          refreshError: (e as { refreshError?: boolean }).refreshError,
        }
      if (type === 'default' && (e instanceof Error || e instanceof DOMException))
        return { error: `${e.name}: ${e.message}` }
      if (e && typeof e === 'object' && !(e instanceof Error))
        return JSON.parse(JSON.stringify(e)) as Record<string, unknown>
      return { thrown: String(e) }
    }
    const settledReqs = new Set<number>()
    const startRequests = () =>
      plan.requests.forEach((r, req) => {
        void client
          .fetch(r.absolute ? `${OTHER_HOST}/x/${req}` : `/x/${req}`, {
            responseType: r.responseType,
            signal: controllers[req].signal,
            ...(r.captcha && { captcha: REQUEST_ACTION }),
            ...(r.token && { token: PER_REQUEST_TOKEN }),
            ...(r.skipAuthRefresh && ({ skipAuthRefresh: true } as object)),
          })
          .then(
            async (v) => {
              const resolved = await toData(r.responseType, v)
              settledReqs.add(req)
              settle({ req, resolved })
            },
            (e: unknown) => {
              settledReqs.add(req)
              const { refreshError, ...rejected } = rejectionData(r.responseType, e)
              settle({ req, rejected, ...(refreshError === true && { refreshError: true }) })
            }
          )
      })

    // Waits until the client is quiet: four macrotask turns without a new call, solve or settle
    const quiesce = async () => {
      for (let idle = 0, turns = 0; idle < 4 && turns < 200; turns++) {
        const before = activity + solves.log.length
        await new Promise((r) => setImmediate(r))
        idle = activity + solves.log.length === before ? idle + 1 : 0
      }
    }
    const flush = () => {
      step.solves = solves.log
      solves.log = []
      observe('step', normalizeStep(step))
      step = { calls: [], solves: [], settled: [] }
    }

    // The direct call goes first, in a step of its own: requests start once it is quiet
    if (plan.direct) {
      void client.refreshAPIToken().then(
        (v) => settle({ req: DIRECT, resolved: { token: v.token, refreshToken: v.refreshToken } }),
        (e: unknown) => settle({ req: DIRECT, rejected: failureData(e) })
      )
      await quiesce()
      flush()
    }
    startRequests()
    await quiesce()
    flush()
    for (let s = 1; s <= MAX_STEPS; s++) {
      if (held.size) {
        const keys = [...held.keys()].sort()
        const key = keys[(plan.schedule[(s - 1) % plan.schedule.length] ?? 0) % keys.length]
        const h = held.get(key)!
        held.delete(key)
        answeredAt = Date.now()
        if (h.kind === 'data') {
          const req = Number(key.slice(1))
          h.answer(plan.requests[req].replies[dataCalls[req] - 1] ?? 'json')
        } else {
          // several strategy calls can be held on a server: each has the reply of its own number
          const n = h.kind === 'strategy' ? Number(key.slice(1)) : refreshCalls
          h.answer(plan.refreshReplies[n - 1] ?? 'ok')
        }
      } else if (vi.getTimerCount() > 0) {
        await vi.advanceTimersToNextTimerAsync()
      } else break
      await quiesce()
      flush()
    }
    observe('session', {
      access: storage.get(TOKEN_KEY) ?? null,
      refresh: storage.get(REFRESH_KEY) ?? null,
      invalidated,
      unsettled: plan.requests.map((_, i) => i).filter((i) => !settledReqs.has(i)),
    })
  } finally {
    clock.release()
    vi.unstubAllGlobals()
  }
}

// ---------------------------------------------------------------------------
// Checks: each law compares its part of every step
// ---------------------------------------------------------------------------

const stepsOf = (trace: readonly Observation[]) =>
  trace.filter((o) => o.checkpoint === 'step').map((o) => o.value as Step)
const sessionOf = (trace: readonly Observation[]) =>
  trace.find((o) => o.checkpoint === 'session')?.value as
    (Session & { unsettled: number[] }) | undefined

/** Compares one projection of every step, then the step count */
function compareSteps(
  law: string,
  trace: readonly Observation[],
  e: Expected,
  project: (s: Step) => unknown
): Verdict | undefined {
  const actual = stepsOf(trace)
  for (let i = 0; i < Math.max(actual.length, e.steps.length); i++) {
    const v = differs(
      `step ${i}`,
      law,
      actual[i] && project(actual[i]),
      e.steps[i] && project(e.steps[i])
    )
    if (v) return v
  }
  return undefined
}
type DataCall = Extract<CallObs, { call: 'data' }>
type ReloadCall = Extract<CallObs, { call: 'reload' }>
const dataCalls = (s: Step) => s.calls.filter((c): c is DataCall => c.call === 'data')
const reloadCalls = (s: Step) => s.calls.filter((c): c is ReloadCall => c.call === 'reload')
const refreshCallsOf = (s: Step) =>
  s.calls.filter((c) => c.call === 'reload' || c.call === 'strategy')

/** The requests' settled entries; the direct refreshAPIToken() call is the refresh's own */
const requestsOf = (s: Step) => s.settled.filter((x) => x.req !== DIRECT)

const settledEverything = (trace: readonly Observation[], law: string) =>
  differs('session', law, sessionOf(trace)?.unsettled, [], 'a request never settled')

/** retry bound: per request, how many data calls; and how many refreshes in all */
const retryBound = (trace: readonly Observation[], e: Expected) => {
  const count = (steps: Step[]) => {
    const per: Record<string, number> = {}
    let refreshes = 0
    for (const s of steps) {
      for (const c of dataCalls(s)) per[`request ${c.req}`] = (per[`request ${c.req}`] ?? 0) + 1
      refreshes += s.calls.filter((c) => c.call === 'lock' || c.call === 'strategy').length
    }
    return { per, refreshes }
  }
  const actual = count(stepsOf(trace))
  const over = Object.entries(actual.per).find(([, n]) => n > MAX_DATA_CALLS)
  return (
    (over && differs('data calls', 'retry bound', over, [over[0], MAX_DATA_CALLS])) ??
    differs('data calls', 'retry bound', actual, count(e.steps)) ??
    settledEverything(trace, 'retry bound') ??
    pass
  )
}

/** which failures retry: each request's attempts, their captcha, the solves, and how it settles */
const whichFailuresRetry = (trace: readonly Observation[], e: Expected) =>
  compareSteps('which failures retry', trace, e, (s) => ({
    attempts: dataCalls(s).map((c) => ({
      req: c.req,
      attempt: c.attempt,
      url: c.url,
      captcha: c.captcha,
    })),
    solves: s.solves,
    settled: requestsOf(s).map((x) => ({
      req: x.req,
      outcome: x.rejected ? 'rejected' : 'resolved',
    })),
  })) ??
  settledEverything(trace, 'which failures retry') ??
  pass

/**
 * one refresh at a time: the refresh calls of each step, every data call's bearer, and what a
 * direct refreshAPIToken() caller gets: the refreshed tokens, or the refresh's failure
 */
const oneRefresh = (trace: readonly Observation[], e: Expected) =>
  compareSteps('one refresh at a time', trace, e, (s) => ({
    refreshes: refreshCallsOf(s).map((c) => c.call),
    bearers: dataCalls(s).map((c) => [c.req, c.bearer]),
    direct: s.settled.filter((x) => x.req === DIRECT),
  })) ?? pass

/** session wipe: refreshError on every rejection, then the stored tokens and the strategy call */
function sessionWipe(plan: History, trace: readonly Observation[], e: Expected): Verdict {
  const flags = (s: Step) =>
    requestsOf(s)
      .filter((x) => x.rejected)
      .map((x) => [x.req, x.refreshError === true])
  // On a server, whether a session rejection sets refreshError is open: the flag is not compared
  const v = plan.browser ? compareSteps('session wipe', trace, e, flags) : undefined
  const actual = sessionOf(trace)
  return (
    v ??
    differs(
      'session',
      'session wipe',
      actual && { access: actual.access, refresh: actual.refresh, invalidated: actual.invalidated },
      e.session
    ) ??
    pass
  )
}

/** reload resilience: the reload calls of each step and their captcha */
const reloadResilience = (trace: readonly Observation[], e: Expected) =>
  compareSteps('reload resilience', trace, e, (s) =>
    reloadCalls(s).map((c) => ({ url: c.url, captcha: c.captcha, afterWait: c.afterWait }))
  ) ?? pass

/** cross-tab rotation: each reload's refresh token, the lock around refreshes, the lock name */
const crossTab = (trace: readonly Observation[], e: Expected) =>
  compareSteps('cross-tab rotation', trace, e, (s) => ({
    locks: s.calls.filter((c) => c.call === 'lock'),
    reloads: reloadCalls(s).map((c) => [c.refreshToken, c.inLock]),
    strategy: s.calls.flatMap((c) => (c.call === 'strategy' ? [c.inLock] : [])),
  })) ?? pass

/** decoding: what each request resolves to */
const decoding = (trace: readonly Observation[], e: Expected) =>
  compareSteps('decoding', trace, e, (s) =>
    requestsOf(s).map((x) => (x.rejected ? [x.req, 'rejected'] : [x.req, x.resolved]))
  ) ?? pass

/** no throw: what each request rejects with, refreshError aside */
const noThrow = (trace: readonly Observation[], e: Expected) =>
  compareSteps('no throw', trace, e, (s) =>
    requestsOf(s)
      .filter((x) => x.rejected)
      .map((x) => [x.req, x.rejected])
  ) ?? pass

// ---------------------------------------------------------------------------
// Constructed histories: one per state the laws depend on
// ---------------------------------------------------------------------------

const req = (replies: DataReply[], extra: Partial<Request> = {}): Request => ({
  responseType: 'json',
  captcha: false,
  token: false,
  skipAuthRefresh: false,
  absolute: false,
  replies,
  ...extra,
})
const base = (h: History, extra: Partial<History>): History => ({
  ...h,
  auth: 'local',
  hasRefresh: 'absent',
  container: true,
  browser: true,
  locks: true,
  rotation: 'none',
  direct: false,
  refreshReplies: [],
  schedule: [],
  ...extra,
})

const constructed: { name: string; enters: string[]; build: (h: History) => History }[] = [
  {
    name: 'persistent 5xx',
    enters: ['retried request', '5xx after the retry'],
    build: (h) => base(h, { requests: [req(['s500', 's503', 's502'])] }),
  },
  {
    name: '401 after a refresh',
    enters: ['auth error after the retry'],
    build: (h) =>
      base(h, { requests: [req(['s401', 's403', 's401'])], refreshReplies: ['ok', 'ok'] }),
  },
  {
    name: '5xx then 401',
    enters: ['auth error after the retry'],
    build: (h) => base(h, { requests: [req(['s502', 's401'])] }),
  },
  {
    name: 'concurrent 401s',
    enters: ['shared refresh'],
    build: (h) =>
      base(h, {
        requests: [
          req(['s401']),
          req(['s403'], { captcha: true }),
          req(['s401'], { responseType: 'default' }),
        ],
        schedule: [0],
      }),
  },
  {
    name: 'a 401 after the refresh settled',
    enters: ['second refresh'],
    build: (h) => base(h, { requests: [req(['s401']), req(['s401'])], schedule: [0, 1] }),
  },
  {
    name: 'stateless, skipAuthRefresh and captcha 5xx',
    enters: ['stateless auth error', 'skipAuthRefresh auth error', 'captcha 5xx'],
    build: (h) =>
      base(h, {
        requests: [
          req(['s401'], { token: true }),
          req(['s403'], { skipAuthRefresh: true }),
          req(['s503'], { captcha: true }),
        ],
      }),
  },
  {
    name: 'captcha rejection',
    enters: ['captcha rejection'],
    build: (h) => base(h, { requests: [req(['captcha401'], { captcha: true })] }),
  },
  {
    name: 'refresh rejected',
    enters: ['refresh rejected', 'session wiped'],
    build: (h) => base(h, { requests: [req(['s401']), req(['s401'])], refreshReplies: ['s401'] }),
  },
  {
    name: 'refresh forbidden',
    enters: ['refresh failed, session kept'],
    build: (h) => base(h, { requests: [req(['s401'])], refreshReplies: ['s403'] }),
  },
  {
    name: 'server refresh rejected',
    enters: ['server refresh rejected'],
    build: (h) =>
      base(h, { browser: false, requests: [req(['s401'])], refreshReplies: ['noRefresh'] }),
  },
  {
    name: 'transient reloads',
    enters: ['transient reload retried'],
    build: (h) => base(h, { requests: [req(['s401'])], refreshReplies: ['s503', 'network', 'ok'] }),
  },
  {
    name: 'transient reloads exhausted',
    enters: ['transient reload exhausted'],
    build: (h) =>
      base(h, { requests: [req(['s401'])], refreshReplies: ['network', 's503', 's503'] }),
  },
  {
    name: 'reload captcha rejected',
    enters: ['reload captcha failure'],
    build: (h) => base(h, { requests: [req(['s401'])], refreshReplies: ['captcha401'] }),
  },
  {
    name: 'rotated before lock',
    enters: ['rotated before lock'],
    build: (h) => base(h, { rotation: 'beforeLock', requests: [req(['s401'])] }),
  },
  {
    name: 'rotated during a rejected reload',
    enters: ['rotated during reload'],
    build: (h) =>
      base(h, { rotation: 'duringReload', requests: [req(['s401'])], refreshReplies: ['s401'] }),
  },
  {
    name: 'rotated during a transient reload',
    enters: ['transient reload after rotation'],
    build: (h) =>
      base(h, { rotation: 'duringReload', requests: [req(['s401'])], refreshReplies: ['s503'] }),
  },
  {
    name: 'not JSON',
    enters: ['notJson 2xx'],
    build: (h) =>
      base(h, {
        requests: [
          req(['notJson']),
          req(['notJson'], { responseType: 'withHeaders' }),
          req(['notJson'], { responseType: 'text' }),
        ],
      }),
  },
  {
    name: 'no content',
    enters: ['empty 2xx', '204'],
    build: (h) =>
      base(h, {
        requests: [
          req(['empty']),
          req(['noContent'], { responseType: 'withHeaders' }),
          req(['empty'], { responseType: 'withHeaders' }),
        ],
      }),
  },
  {
    name: 'strategy refresh',
    enters: ['strategy refresh'],
    build: (h) =>
      base(h, { auth: 'strategy', hasRefresh: 'throws', requests: [req(['s401']), req(['s403'])] }),
  },
  {
    // answered last call first: each request still retries with its own refresh's result
    name: 'concurrent server refreshes',
    enters: ['strategy refresh', 'concurrent server refreshes'],
    build: (h) =>
      base(h, {
        auth: 'strategy',
        browser: false,
        requests: [req(['s401']), req(['s403'])],
        schedule: [0, 0, 1, 0],
      }),
  },
  {
    name: 'a direct server refresh',
    enters: ['direct refresh', 'strategy refresh'],
    build: (h) =>
      base(h, { auth: 'strategy', browser: false, direct: true, requests: [req(['s401'])] }),
  },
  {
    name: 'no refresh token',
    enters: ['no refresh token'],
    build: (h) => base(h, { auth: 'strategy', hasRefresh: 'no', requests: [req(['s401'])] }),
  },
  {
    name: 'a direct refresh joined by a 401',
    enters: ['direct refresh', 'shared refresh'],
    build: (h) => base(h, { direct: true, requests: [req(['s401'])] }),
  },
  {
    name: 'a direct refresh after a rotation before the lock',
    enters: ['direct refresh', 'rotated before lock'],
    build: (h) => base(h, { direct: true, rotation: 'beforeLock', requests: [req(['json'])] }),
  },
  {
    name: 'a direct refresh retried with the rotated token',
    enters: ['direct refresh', 'rotated during reload'],
    build: (h) =>
      base(h, {
        direct: true,
        rotation: 'duringReload',
        requests: [req(['json'])],
        refreshReplies: ['s404', 'ok'],
      }),
  },
  {
    name: 'a direct refresh after transient reloads',
    enters: ['direct refresh', 'transient reload retried'],
    build: (h) =>
      base(h, { direct: true, requests: [req(['json'])], refreshReplies: ['network', 'ok'] }),
  },
  {
    name: 'a direct strategy refresh',
    enters: ['direct refresh', 'strategy refresh'],
    build: (h) => base(h, { auth: 'strategy', direct: true, requests: [req(['json'])] }),
  },
  {
    name: 'a browser without Web Locks',
    enters: ['refresh without Web Locks'],
    build: (h) => base(h, { locks: false, requests: [req(['s401'])] }),
  },
  {
    name: 'reload captcha unavailable',
    enters: ['reload captcha failure'],
    build: (h) => base(h, { requests: [req(['s401'])], refreshReplies: ['captcha503'] }),
  },
  {
    name: 'a network-wrapped session failure',
    enters: ['network-wrapped refresh failure'],
    build: (h) =>
      base(h, {
        auth: 'strategy',
        requests: [req(['s401'])],
        refreshReplies: ['wrappedNetwork'],
      }),
  },
  {
    name: 'aborted with null and with no reason',
    enters: ['aborted request'],
    build: (h) =>
      base(h, {
        requests: [
          req(['abortNull']),
          req(['abortUndefined'], { responseType: 'default' }),
          req(['abortNull'], { responseType: 'default' }),
        ],
      }),
  },
  {
    name: 'an absolute URL retried',
    enters: ['retried request'],
    build: (h) => base(h, { requests: [req(['s502'], { absolute: true })] }),
  },
]

const STATES = [...new Set(constructed.flatMap((c) => c.enters))]

const histories = {
  arbitrary: historyArbitrary,
  runs: 40,
  fixedSeeds: [20261215],
  states: STATES,
  constructed,
}

const reached = (_plan: History, _trace: readonly Observation[], e: Expected) =>
  [...e.states].filter((s) => STATES.includes(s))

const DECISION = 'Decision by Jose Angel (GitHub j8seangel), 2026-12-16'
const SHARED_LIMITS =
  'The 429 parking branch belongs to the rate-limit oracle. Login waits and request building are the last two laws. Backoff delays, debug logging, `status` and the `vessel` type are not judged; a captcha rejection under `default` is not generated.'

/** Replaces the value of the n-th observation at a checkpoint */
const corruptStep =
  (n: number, change: (s: Step) => Step) =>
  (trace: readonly Observation[]): Observation[] | undefined => {
    let i = -1
    return trace.map((o) =>
      o.checkpoint === 'step' && ++i === n ? { ...o, value: change(o.value as Step) } : o
    )
  }
const lastStepWith = (trace: readonly Observation[], has: (s: Step) => boolean) =>
  stepsOf(trace).findIndex(has)

const shared = { histories, resolve, model, driver, reached, timeout: 240_000 }

// ---------------------------------------------------------------------------
// Laws
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'fetch-retry-bound',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.refreshAPIToken',
    'src/api-client.ts#GFW_API_CLASS.refreshTokens',
    'src/api-client.ts#GFW_API_CLASS.reloadAPIToken',
    'src/api-client.ts#GFW_API_CLASS.hasRefreshToken',
    'src/api-client.ts#GFW_API_CLASS.invalidateClientSession',
    'src/api-client.ts#GFW_API_CLASS.normalizeError',
  ],
  law: {
    statement:
      'For every request and every reply script, the client sends at most 2 data calls (the first attempt and one retry, whatever failed) and starts at most 1 refresh for it.',
    authority: `${DECISION}: retry only once; maxRefreshRetries = 1 means at most 2 data calls and at most 1 refresh per request.`,
    limits: SHARED_LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => retryBound(trace, e),
  calibrations: [
    {
      name: 'a third attempt after a persistent 5xx',
      law: 'retry bound',
      history: { constructed: 'persistent 5xx' },
      corrupt: (trace) => {
        const at = lastStepWith(trace, (s) =>
          s.calls.some((c) => c.call === 'data' && c.attempt === 2)
        )
        return corruptStep(at, (s) => ({
          ...s,
          calls: [
            ...s.calls,
            {
              call: 'data',
              req: 0,
              attempt: 3,
              url: `${API}/v3/x/0`,
              bearer: 'Bearer t0',
              captcha: null,
            },
          ],
        }))(trace)
      },
    },
  ],
})

oracleProperty({
  id: 'fetch-which-failures-retry',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.refreshAPIToken',
    'src/api-client.ts#GFW_API_CLASS.refreshTokens',
    'src/api-client.ts#GFW_API_CLASS.reloadAPIToken',
    'src/api-client.ts#GFW_API_CLASS.hasRefreshToken',
    'src/api-client.ts#GFW_API_CLASS.invalidateClientSession',
    'src/api-client.ts#GFW_API_CLASS.normalizeError',
  ],
  law: {
    statement:
      'For every reply, a 401 or 403 refreshes then retries (never with skipAuthRefresh or a per-request token), a captcha-rejected 401 neither refreshes nor retries, a 5xx retries unless the request has captcha or a per-request token, and every other failure rejects at once; every attempt of a captcha request solves and sends a fresh token for its action, and a refresh without a refresh token solves none.',
    authority:
      'Comments in api-client.ts: FetchOptions.captcha ("every attempt sends a fresh single-use token"), HasRefreshTokenStrategy ("a visitor with no session never gets a challenge"), the captcha-401, 401/403 and 5xx branches of _fetchAttempt; captcha.spec.ts "does not retry a protected request on 5xx", "a guest 401 asks for no captcha"; auth-strategy.spec.ts stateless tests.',
    limits: SHARED_LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => whichFailuresRetry(trace, e),
  calibrations: [
    {
      name: 'a captcha request retried on 5xx',
      law: 'which failures retry',
      history: { constructed: 'stateless, skipAuthRefresh and captcha 5xx' },
      corrupt: corruptStep(1, (s) => ({
        ...s,
        calls: [
          ...s.calls,
          {
            call: 'data',
            req: 2,
            attempt: 2,
            url: `${API}/v3/x/2`,
            bearer: 'Bearer t0',
            captcha: { action: REQUEST_ACTION, fresh: true },
          },
        ],
      })),
    },
  ],
})

oracleProperty({
  id: 'fetch-one-refresh-at-a-time',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.refreshAPIToken',
    'src/api-client.ts#GFW_API_CLASS.refreshTokens',
    'src/api-client.ts#GFW_API_CLASS.reloadAPIToken',
    'src/api-client.ts#GFW_API_CLASS.hasRefreshToken',
    'src/api-client.ts#GFW_API_CLASS.invalidateClientSession',
    'src/api-client.ts#GFW_API_CLASS.normalizeError',
  ],
  law: {
    statement:
      "For every set of requests whose 401 or 403 lands while a refresh runs, they all join that one refresh (one reload chain or one refreshStrategy call); a direct refreshAPIToken() call gets the refreshed tokens or the refresh failure; and every data call carries the access token stored when it is sent, so each retry uses the refreshed one. On a server with a refreshStrategy no request joins another's refresh: each 401 or 403, and each direct refreshAPIToken() call, calls the strategy once itself, with no captcha and no cross-tab lock.",
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-22: the server exception; auth-strategy.spec.ts "should not share one refresh between concurrent server requests". fetch.spec.ts "should share one token refresh across concurrent auth retries"; token-refresh.spec.ts "should refresh token and update storage", "should return the active refresh when already refreshing"; auth-strategy.spec.ts "should share one refresh-strategy call across concurrent auth retries (dedup)" and "retry with the rotated token".',
    limits: SHARED_LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => oneRefresh(trace, e),
  calibrations: [
    {
      name: 'a server request joined to the refresh of another',
      law: 'one refresh at a time',
      history: { constructed: 'concurrent server refreshes' },
      corrupt: (trace) => {
        const calls = stepsOf(trace).map((s) => refreshCallsOf(s).length)
        return corruptStep(calls.lastIndexOf(1), (s) => ({
          ...s,
          calls: s.calls.filter((c) => c.call !== 'strategy'),
        }))(trace)
      },
    },
    {
      name: 'two reloads for concurrent 401s',
      law: 'one refresh at a time',
      history: { constructed: 'concurrent 401s' },
      corrupt: (trace) => {
        const at = lastStepWith(trace, (s) => s.calls.some((c) => c.call === 'reload'))
        return corruptStep(at + 1, (s) => ({
          ...s,
          calls: [
            ...s.calls,
            {
              call: 'reload',
              url: RELOAD_URL,
              refreshToken: 'r0',
              captcha: null,
              inLock: true,
              afterWait: false,
            },
          ],
        }))(trace)
      },
    },
  ],
})

oracleProperty({
  id: 'fetch-session-wipe',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.refreshAPIToken',
    'src/api-client.ts#GFW_API_CLASS.refreshTokens',
    'src/api-client.ts#GFW_API_CLASS.reloadAPIToken',
    'src/api-client.ts#GFW_API_CLASS.hasRefreshToken',
    'src/api-client.ts#GFW_API_CLASS.invalidateClientSession',
    'src/api-client.ts#GFW_API_CLASS.normalizeError',
  ],
  law: {
    statement:
      'For every refresh failure, in a browser, the stored tokens are cleared, sessionInvalidateStrategy runs and each joined request rejects with refreshError = true iff the failure is a session rejection: a 401 or 402, or a message naming a missing or invalid token, and not a captcha rejection, a 403 or a network failure. Every other failure keeps the session.',
    authority:
      'fetch.spec.ts "should clear tokens and throw when refresh fails on 401", "should NOT wipe tokens when the refresh is rejected with 403"; auth-strategy.spec.ts "should call sessionInvalidateStrategy when refresh is rejected with 401"; captcha.spec.ts "keeps the session when the refresh captcha is rejected"; errors.ts isSessionError comment (server-fn errors that lose their status).',
    limits: `${SHARED_LIMITS} On a server, refreshError is not compared. How many times sessionInvalidateStrategy runs for one refresh is not compared, only whether it ran.`,
  },
  ...shared,
  check: (plan, trace, e) => sessionWipe(plan, trace, e),
  calibrations: [
    {
      name: 'tokens wiped on a 403 refresh failure',
      law: 'session wipe',
      history: { constructed: 'refresh forbidden' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'session'
            ? {
                ...o,
                value: { ...(o.value as object), access: null, refresh: null, invalidated: true },
              }
            : o
        ),
    },
  ],
})

oracleProperty({
  id: 'fetch-reload-resilience',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.refreshAPIToken',
    'src/api-client.ts#GFW_API_CLASS.refreshTokens',
    'src/api-client.ts#GFW_API_CLASS.reloadAPIToken',
    'src/api-client.ts#GFW_API_CLASS.hasRefreshToken',
    'src/api-client.ts#GFW_API_CLASS.invalidateClientSession',
    'src/api-client.ts#GFW_API_CLASS.normalizeError',
  ],
  law: {
    statement:
      'For every reload that fails transiently (a 5xx or no response), the client retries it up to maxReloadRetries (2) times, each after a wait and with a fresh refresh-token captcha, at the reload endpoint; a session, captcha (a captcha 503 included) or other failure is never retried.',
    authority:
      'token-refresh.spec.ts "token refresh resilience"; the reloadAPIToken comment ("A captcha failure is not retried, each attempt would solve another widget").',
    limits: `${SHARED_LIMITS} How long the wait before each retry lasts is not compared, only that time passed.`,
  },
  ...shared,
  check: (_plan, trace, e) => reloadResilience(trace, e),
  calibrations: [
    {
      name: 'a reload retry reuses its captcha token',
      law: 'reload resilience',
      history: { constructed: 'transient reloads' },
      corrupt: (trace) => {
        const steps = stepsOf(trace)
        const at = steps.findIndex((s, i) => i > 1 && s.calls.some((c) => c.call === 'reload'))
        return corruptStep(at, (s) => ({
          ...s,
          calls: s.calls.map((c) =>
            c.call === 'reload' ? { ...c, captcha: { action: REFRESH_ACTION, fresh: false } } : c
          ),
        }))(trace)
      },
    },
  ],
})

oracleProperty({
  id: 'fetch-cross-tab-rotation',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.refreshAPIToken',
    'src/api-client.ts#GFW_API_CLASS.refreshTokens',
    'src/api-client.ts#GFW_API_CLASS.reloadAPIToken',
    'src/api-client.ts#GFW_API_CLASS.hasRefreshToken',
    'src/api-client.ts#GFW_API_CLASS.invalidateClientSession',
    'src/api-client.ts#GFW_API_CLASS.normalizeError',
  ],
  law: {
    statement:
      "For every refresh, in a browser with Web Locks it runs inside the 'gfw-token-refresh' lock, and every reload sends the refresh token stored when it is sent: a token another tab rotated before the lock is used without a reload (a direct caller gets it), and a token rotated during a failed reload gets one more reload. No reload replays a token another tab replaced.",
    authority: `token-refresh.spec.ts "multi-tab refresh lock" and "should retry with the latest refresh token when storage changed in another tab"; the refreshTokens comment. ${DECISION}: the cross-tab rotation also covers the transient reload retry (a retry after a 5xx or no response sends the token stored when it is sent).`,
    limits: SHARED_LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => crossTab(trace, e),
  calibrations: [
    {
      name: 'the stale token replayed after a rotation',
      law: 'cross-tab rotation',
      history: { constructed: 'rotated during a rejected reload' },
      corrupt: (trace) => {
        const steps = stepsOf(trace)
        const at = steps.findIndex((s) =>
          s.calls.some((c) => c.call === 'reload' && c.refreshToken === 'rX')
        )
        return corruptStep(at, (s) => ({
          ...s,
          calls: s.calls.map((c) => (c.call === 'reload' ? { ...c, refreshToken: 'r0' } : c)),
        }))(trace)
      },
    },
  ],
})

oracleProperty({
  id: 'fetch-decoding',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.refreshAPIToken',
    'src/api-client.ts#GFW_API_CLASS.refreshTokens',
    'src/api-client.ts#GFW_API_CLASS.reloadAPIToken',
    'src/api-client.ts#GFW_API_CLASS.hasRefreshToken',
    'src/api-client.ts#GFW_API_CLASS.invalidateClientSession',
    'src/api-client.ts#GFW_API_CLASS.normalizeError',
  ],
  law: {
    statement:
      'For every responseType and every 2xx reply, the request resolves to the decoded body (default: the Response itself); for json and withHeaders, a 204 or an empty body resolves undefined and a body that is not JSON rejects.',
    authority: `${DECISION}: a 2xx body that is not JSON rejects on responseType 'json'; a 204 (no content) resolves undefined; same rule for json and withHeaders; an empty body is no content. The comment in _fetchAttempt ("when http response is no content, returns an empty response").`,
    limits: SHARED_LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => decoding(trace, e),
  calibrations: [
    {
      name: 'a non-JSON 200 resolves undefined',
      law: 'decoding',
      history: { constructed: 'not JSON' },
      corrupt: (trace) => {
        const at = lastStepWith(trace, (s) => s.settled.length > 0)
        return corruptStep(at, (s) => ({
          ...s,
          settled: s.settled.map((x) => (x.req === 0 ? { req: 0, resolved: undefined } : x)),
        }))(trace)
      },
    },
  ],
})

oracleProperty({
  id: 'fetch-no-throw',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.refreshAPIToken',
    'src/api-client.ts#GFW_API_CLASS.refreshTokens',
    'src/api-client.ts#GFW_API_CLASS.reloadAPIToken',
    'src/api-client.ts#GFW_API_CLASS.hasRefreshToken',
    'src/api-client.ts#GFW_API_CLASS.invalidateClientSession',
    'src/api-client.ts#GFW_API_CLASS.normalizeError',
  ],
  law: {
    statement:
      "For every rejection, a request rejects with the ParsedAPIError of its failure: the reply's status and message, or no status and the failure's message for a network, decoding or abort failure, with an object metadata; with responseType 'default', with the raw Response (or the network error or abort reason itself). An abort with any reason, null or none included, rejects with that reason at once, never with a TypeError from the client.",
    authority: `ParsedAPIError in errors.ts and normalizeError; fetch.spec.ts "should throw raw error for responseType default on 4xx". ${DECISION}: a request aborted with any reason, including abort(null) or abort(undefined), rejects with that reason and never with a TypeError from the client; a non-HTTP code (an AbortError's 20) is no status.`,
    limits: SHARED_LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => noThrow(trace, e),
  calibrations: [
    {
      name: 'a raw TypeError escapes',
      law: 'no throw',
      history: { constructed: 'not JSON' },
      corrupt: (trace) => {
        const at = lastStepWith(trace, (s) => s.settled.some((x) => x.rejected))
        return corruptStep(at, (s) => ({
          ...s,
          settled: s.settled.map((x) =>
            x.rejected ? { ...x, rejected: { thrown: 'SyntaxError' } } : x
          ),
        }))(trace)
      },
    },
  ],
})

// ---------------------------------------------------------------------------
// Request building and the login wait: every call answered 200 at once, except the login's
// token exchange, held until the requests issued during the login have been seen
// ---------------------------------------------------------------------------

type BuildRequest = {
  path: 'plain' | 'versioned' | 'absolute'
  version: 'default' | '' | 'v3' | 'v2'
  method: 'none' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body: 'none' | 'object' | 'string'
  requestType: 'default' | 'json' | 'formData'
  headers: 'none' | 'static' | 'function'
  // the HeadersInit form of the request's headers (a function returns that form)
  form: HeaderForm
  // a request header named like a client header (only with headers)
  clash: (typeof CLASHES)[number]
  // the clashing name in the client's case or another one (names are case-insensitive)
  clashCase: 'client' | 'lower' | 'upper'
  local: boolean
  cache: boolean
  signal: boolean
  token: boolean
  captcha: boolean
}
const CLASHES = [
  'none',
  'x-default',
  'Content-Type',
  'Authorization',
  CAPTCHA_HEADER,
  'x-gateway-url',
  'user',
] as const
type HeaderForm = 'object' | 'instance' | 'pairs'
type BuildHistory = {
  // an access token in storage before anything runs
  stored: boolean
  defaultHeaders: boolean
  defaultForm: HeaderForm
  container: boolean
  login: 'none' | 'ok' | 'rejected'
  requests: BuildRequest[]
}
type BuildCall =
  | { call: 'exchange' }
  | { call: 'me'; bearer: string }
  | { call: 'data'; req: number; url: string; init: Record<string, unknown> }
type BuildExpected = {
  steps: BuildCall[][]
  end: { login: string | null; unsettled: number[] }
  states: Set<string>
}

const buildRequest: fc.Arbitrary<BuildRequest> = fc.record({
  path: fc.constantFrom('plain', 'plain', 'versioned', 'absolute'),
  version: fc.constantFrom('default', 'default', '', 'v3', 'v2'),
  method: fc.constantFrom('none', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'),
  body: fc.constantFrom('none', 'object', 'string'),
  requestType: fc.constantFrom('default', 'json', 'formData'),
  headers: fc.constantFrom('none', 'static', 'function'),
  form: fc.constantFrom('object', 'instance', 'pairs'),
  clash: fc.constantFrom(...CLASHES),
  clashCase: fc.constantFrom('client', 'lower', 'upper'),
  local: rarely,
  cache: rarely,
  signal: fc.boolean(),
  token: rarely,
  captcha: rarely,
})
const buildArbitrary: fc.Arbitrary<BuildHistory> = fc.record({
  stored: fc.boolean(),
  defaultHeaders: fc.boolean(),
  defaultForm: fc.constantFrom('object', 'instance', 'pairs'),
  container: fc.boolean(),
  login: fc.constantFrom('none', 'ok', 'rejected'),
  requests: fc.array(buildRequest, { minLength: 1, maxLength: 3 }),
})

const LOCAL_USER = { id: 'u1', type: 't1', email: 'e1' }
const LOGIN_TOKEN = 'tL'
const pathOf = (r: BuildRequest, req: number) =>
  r.path === 'absolute'
    ? `${OTHER_HOST}/x/${req}`
    : `${r.path === 'versioned' ? '/v3' : ''}/x/${req}`
const bodyValueOf = (r: BuildRequest, req: number) =>
  r.body === 'object' ? { n: req } : r.body === 'string' ? `raw-${req}` : undefined
/** A body as data: a string as it is, anything else by its JSON */
const bodyData = (b: unknown) =>
  b === undefined || b === null ? undefined : typeof b === 'string' ? b : { raw: JSON.stringify(b) }
const clashName = (r: BuildRequest) =>
  r.clashCase === 'lower'
    ? r.clash.toLowerCase()
    : r.clashCase === 'upper'
      ? r.clash.toUpperCase()
      : r.clash
/** the request's own headers, its clashing name valued as a JSON string (the local user is JSON) */
const ownHeaders = (r: BuildRequest, req: number): Record<string, string> => ({
  'x-custom': `${r.headers === 'static' ? 's' : 'f'}${req}`,
  ...(r.clash !== 'none' && { [clashName(r)]: JSON.stringify(`c${req}`) }),
})
/** headers in one HeadersInit form */
const inForm = (o: Record<string, string>, form: HeaderForm): HeadersInit =>
  form === 'instance' ? new Headers(o) : form === 'pairs' ? Object.entries(o) : o
/** names are case-insensitive: the model compares them lowercased */
const lowerNames = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]))
const sortKeys = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)))

/** request building: the fetch call one request makes, by the rules in the law block */
function expectedCall(plan: BuildHistory, r: BuildRequest, req: number, stored: string): BuildCall {
  // generateUrl: an absolute URL as it is, a /v3/ path as it is, else the request's version or
  // the client's (v3), on the base URL
  const version = r.version === 'default' ? 'v3' : r.version
  const url =
    r.path === 'absolute'
      ? pathOf(r, req)
      : `${API}${r.path === 'versioned' || !version ? '' : `/${version}`}${pathOf(r, req)}`
  const json = r.requestType !== 'formData'
  const body = bodyValueOf(r, req)
  return {
    call: 'data',
    req,
    url,
    init: {
      method: r.method === 'none' ? 'GET' : r.method,
      signal: r.signal ? 'own' : 'none',
      ...(r.cache && { cache: 'no-cache' }),
      ...(body !== undefined && { body: json ? JSON.stringify(body) : bodyData(body) }),
      // a request header wins over the client's defaults and Content-Type; the local, captcha and
      // Authorization headers are the client's and win over the request's. One header per name,
      // in any case
      headers: sortKeys({
        ...(plan.defaultHeaders && { 'x-default': 'd' }),
        ...(json && { 'content-type': 'application/json' }),
        ...(r.headers !== 'none' &&
          Object.fromEntries(
            Object.entries(lowerNames(ownHeaders(r, req))).map(([k, v]) => [
              k,
              k === 'user'
                ? (JSON.parse(v as string) as unknown)
                : k === CAPTCHA_HEADER
                  ? `${v as string}:fresh`
                  : v,
            ])
          )),
        ...(r.local && { 'x-gateway-url': API_GATEWAY, user: LOCAL_USER }),
        ...(r.captcha && plan.container && { [CAPTCHA_HEADER]: `${REQUEST_ACTION}:fresh` }),
        // fetch trims a header value: "Bearer " with no token
        authorization: `Bearer ${r.token ? PER_REQUEST_TOKEN : stored}`.trim(),
      }),
    },
  }
}

function buildModel(plan: BuildHistory): BuildExpected {
  const states = new Set<string>()
  const r0 = plan.requests
  if (plan.defaultHeaders && plan.defaultForm !== 'object')
    states.add('default headers not an object')
  r0.forEach((r) => {
    if (r.local) states.add('local headers')
    if (r.requestType === 'formData' && r.body !== 'none') states.add('raw body')
    if (r.requestType !== 'formData' && r.body !== 'none') states.add('JSON body')
    if (r.headers === 'function') states.add('function headers')
    if (r.headers !== 'none' && r.form === 'instance') states.add('request Headers instance')
    if (r.headers !== 'none' && r.form === 'pairs') states.add('request header pairs')
    if (r.headers !== 'none') {
      const clientSets =
        r.clash === 'Authorization' ||
        (r.clash === CAPTCHA_HEADER && r.captcha && plan.container) ||
        ((r.clash === 'x-gateway-url' || r.clash === 'user') && r.local)
      const requestWins =
        (r.clash === 'x-default' && plan.defaultHeaders) ||
        (r.clash === 'Content-Type' && r.requestType !== 'formData')
      const otherCase = clashName(r) !== r.clash
      if (clientSets) states.add('client header beats request header')
      if (requestWins) states.add('request header beats client default')
      if (clientSets && otherCase) states.add('client header beats request header in another case')
      if (requestWins && otherCase)
        states.add('request header beats client default in another case')
    }
    if (r.captcha && plan.container) states.add('captcha header')
    if (r.path === 'absolute') states.add('absolute url')
    if (r.path === 'versioned') states.add('versioned path')
    if (r.path === 'plain' && r.version === '') states.add('empty version')
  })
  let stored = plan.stored ? 't0' : ''
  if (plan.login === 'none') {
    return {
      steps: [sortBy(r0.map((r, i) => expectedCall(plan, r, i, stored)))],
      end: { login: null, unsettled: [] },
      states,
    }
  }
  // login wait: only a request with its own token goes before the login settles
  const first: BuildCall[] = [{ call: 'exchange' }]
  const second: BuildCall[] = []
  r0.forEach((r, i) => {
    if (r.token) {
      states.add('own token during a login')
      first.push(expectedCall(plan, r, i, stored))
    } else states.add('waited for the login')
  })
  let login = 'resolved'
  if (plan.login === 'ok') stored = LOGIN_TOKEN
  else states.add(plan.stored ? 'login exchange failed, stored token kept' : 'login rejected')
  if (stored) second.push({ call: 'me', bearer: `Bearer ${stored}` })
  else login = 'rejected'
  r0.forEach((r, i) => !r.token && second.push(expectedCall(plan, r, i, stored)))
  return { steps: [sortBy(first), sortBy(second)], end: { login, unsettled: [] }, states }
}

async function buildDriver(
  plan: BuildHistory,
  observe: (checkpoint: string, value: unknown) => void
) {
  const storage = new Map<string, string>()
  const seen = new Set<string>()
  const controllers = plan.requests.map(() => new AbortController())
  let step: BuildCall[] = []
  let activity = 0
  let exchange: ((ok: boolean) => void) | null = null
  const push = (c: BuildCall) => {
    activity++
    step.push(c)
  }
  const describe = (req: number, init: RequestInit) => {
    // as fetch reads them: names lowercased, one value per name (a repeated name is joined)
    const headers: Record<string, string> = {}
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v
    })
    return {
      method: init.method,
      signal:
        init.signal === undefined
          ? 'none'
          : init.signal === controllers[req].signal
            ? 'own'
            : 'other',
      ...(init.cache !== undefined && { cache: init.cache }),
      ...(init.body !== undefined && { body: bodyData(init.body) }),
      headers: sortKeys(
        Object.fromEntries(
          Object.entries(headers).map(([k, v]) => {
            if (k === CAPTCHA_HEADER) {
              const fresh = !seen.has(v)
              seen.add(v)
              return [k, `${v.split('#')[0]}:${fresh ? 'fresh' : 'reused'}`]
            }
            if (k === 'user') return [k, JSON.parse(v) as unknown]
            return [k, v]
          })
        )
      ),
    }
  }
  const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
  try {
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    })
    vi.stubEnv('VITE_LOCAL_API_USER_ID', LOCAL_USER.id)
    vi.stubEnv('VITE_LOCAL_API_USER_TYPE', LOCAL_USER.type)
    vi.stubEnv('VITE_LOCAL_API_USER_EMAIL', LOCAL_USER.email)
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      const u = String(url)
      if (u.includes('/auth/tokens?')) {
        push({ call: 'exchange' })
        return new Promise<Response>((res) => {
          exchange = (accept) =>
            res(
              accept
                ? new Response(JSON.stringify({ token: LOGIN_TOKEN, refreshToken: 'rL' }), {
                    status: 200,
                  })
                : new Response(JSON.stringify({ message: 'Invalid' }), { status: 401 })
            )
        })
      }
      if (u.endsWith('/auth/me')) {
        push({ call: 'me', bearer: new Headers(init.headers).get('authorization') ?? '' })
        return ok({ id: 1 })
      }
      const req = Number(u.split('/x/')[1])
      push({ call: 'data', req, url: u, init: describe(req, init) })
      return ok({ req })
    })
    if (plan.stored) storage.set(TOKEN_KEY, 't0')
    const client = createApiClient()
    if (plan.defaultHeaders)
      client.configure({ defaultHeaders: inForm({ 'x-default': 'd' }, plan.defaultForm) })
    if (plan.container) client.setCaptchaContainer(document.createElement('div'))
    const login =
      plan.login === 'none'
        ? null
        : client.login({ accessToken: 'sso' }).then(
            () => 'resolved',
            () => 'rejected'
          )
    const settled = new Set<number>()
    plan.requests.forEach((r, req) => {
      const body = bodyValueOf(r, req)
      void client
        .fetch(pathOf(r, req), {
          ...(r.version !== 'default' && { version: r.version as ApiVersion }),
          ...(r.method !== 'none' && { method: r.method }),
          ...(body !== undefined && { body }),
          ...(r.requestType !== 'default' && { requestType: r.requestType }),
          ...(r.headers === 'static' && { headers: inForm(ownHeaders(r, req), r.form) }),
          ...(r.headers === 'function' && { headers: () => inForm(ownHeaders(r, req), r.form) }),
          ...(r.local && { local: true }),
          ...(r.cache && { cache: 'no-cache' as RequestCache }),
          ...(r.signal && { signal: controllers[req].signal }),
          ...(r.token && { token: PER_REQUEST_TOKEN }),
          ...(r.captcha && { captcha: REQUEST_ACTION }),
        })
        .finally(() => settled.add(req))
        .catch(() => undefined)
    })
    const quiesce = async () => {
      for (let idle = 0, turns = 0; idle < 4 && turns < 200; turns++) {
        const before = activity
        await new Promise((r) => setImmediate(r))
        idle = activity === before ? idle + 1 : 0
      }
    }
    const flush = () => {
      observe('step', sortBy(step))
      step = []
    }
    await quiesce()
    flush()
    const release = exchange as ((ok: boolean) => void) | null
    if (release) {
      release(plan.login === 'ok')
      await quiesce()
      flush()
    }
    observe('end', {
      login: login && (await login),
      unsettled: plan.requests.map((_, i) => i).filter((i) => !settled.has(i)),
    })
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
}

const buildSteps = (trace: readonly Observation[]) =>
  trace.filter((o) => o.checkpoint === 'step').map((o) => o.value as BuildCall[])
const buildEnd = (trace: readonly Observation[]) => trace.find((o) => o.checkpoint === 'end')?.value

function compareBuildSteps(
  law: string,
  trace: readonly Observation[],
  e: BuildExpected,
  project: (calls: BuildCall[]) => unknown
): Verdict | undefined {
  const actual = buildSteps(trace)
  for (let i = 0; i < Math.max(actual.length, e.steps.length); i++) {
    const v = differs(
      `step ${i}`,
      law,
      actual[i] && project(actual[i]),
      e.steps[i] && project(e.steps[i])
    )
    if (v) return v
  }
  return undefined
}

const buildReq = (extra: Partial<BuildRequest> = {}): BuildRequest => ({
  path: 'plain',
  version: 'default',
  method: 'none',
  body: 'none',
  requestType: 'default',
  headers: 'none',
  form: 'object',
  clash: 'none',
  clashCase: 'client',
  local: false,
  cache: false,
  signal: false,
  token: false,
  captcha: false,
  ...extra,
})
const buildBase = (h: BuildHistory, extra: Partial<BuildHistory>): BuildHistory => ({
  ...h,
  stored: true,
  defaultHeaders: false,
  defaultForm: 'object',
  container: true,
  login: 'none',
  ...extra,
})

const buildConstructed: {
  name: string
  enters: string[]
  build: (h: BuildHistory) => BuildHistory
}[] = [
  {
    name: 'a POST with every option',
    enters: ['JSON body', 'function headers', 'local headers', 'captcha header'],
    build: (h) =>
      buildBase(h, {
        defaultHeaders: true,
        requests: [
          buildReq({
            method: 'POST',
            body: 'object',
            headers: 'function',
            local: true,
            cache: true,
            signal: true,
            captcha: true,
          }),
          buildReq({ method: 'PUT', body: 'string', requestType: 'json', headers: 'static' }),
        ],
      }),
  },
  {
    name: 'request headers named like client headers',
    enters: ['request header beats client default', 'client header beats request header'],
    build: (h) =>
      buildBase(h, {
        defaultHeaders: true,
        requests: [
          buildReq({ headers: 'static', clash: 'Content-Type' }),
          buildReq({ headers: 'function', clash: 'x-default' }),
          buildReq({ headers: 'static', clash: CAPTCHA_HEADER, captcha: true }),
        ],
      }),
  },
  {
    name: 'headers in every form, names in another case',
    enters: [
      'request Headers instance',
      'request header pairs',
      'default headers not an object',
      'request header beats client default in another case',
      'client header beats request header in another case',
    ],
    build: (h) =>
      buildBase(h, {
        defaultHeaders: true,
        defaultForm: 'pairs',
        requests: [
          buildReq({ headers: 'static', form: 'pairs', clash: 'Content-Type', clashCase: 'lower' }),
          buildReq({
            headers: 'function',
            form: 'instance',
            clash: 'x-default',
            clashCase: 'upper',
          }),
          buildReq({
            headers: 'static',
            form: 'instance',
            clash: 'Authorization',
            clashCase: 'lower',
          }),
        ],
      }),
  },
  {
    name: 'a raw body',
    enters: ['raw body'],
    build: (h) =>
      buildBase(h, {
        requests: [
          buildReq({ method: 'POST', body: 'string', requestType: 'formData' }),
          buildReq({ method: 'PATCH', body: 'object', requestType: 'formData' }),
        ],
      }),
  },
  {
    name: 'every URL shape',
    enters: ['absolute url', 'versioned path', 'empty version'],
    build: (h) =>
      buildBase(h, {
        stored: false,
        requests: [
          buildReq({ path: 'absolute', version: 'v2' }),
          buildReq({ path: 'versioned', version: '' }),
          buildReq({ version: '' }),
        ],
      }),
  },
  {
    name: 'requests during a login',
    enters: ['waited for the login', 'own token during a login'],
    build: (h) =>
      buildBase(h, {
        login: 'ok',
        requests: [buildReq({ captcha: true }), buildReq({ token: true }), buildReq()],
      }),
  },
  {
    name: 'requests during a rejected login',
    enters: ['waited for the login', 'login rejected'],
    build: (h) => buildBase(h, { stored: false, login: 'rejected', requests: [buildReq()] }),
  },
  {
    name: 'requests during a login whose exchange fails',
    enters: ['waited for the login', 'login exchange failed, stored token kept'],
    build: (h) => buildBase(h, { login: 'rejected', requests: [buildReq(), buildReq()] }),
  },
]
const BUILD_STATES = [...new Set(buildConstructed.flatMap((c) => c.enters))]

const buildShared = {
  histories: {
    arbitrary: buildArbitrary,
    runs: 40,
    fixedSeeds: [20261215],
    states: BUILD_STATES,
    constructed: buildConstructed,
  },
  model: buildModel,
  driver: buildDriver,
  reached: (_plan: BuildHistory, _trace: readonly Observation[], e: BuildExpected) =>
    [...e.states].filter((s) => BUILD_STATES.includes(s)),
  timeout: 240_000,
}
const BUILD_LIMITS = `Every reply is a 200 here: the retries are the other laws. Request and default headers are generated in every HeadersInit form (a plain object, a Headers instance, pairs) and a clashing name in the client's case, lowercase or uppercase; the check compares header names lowercased, as fetch reads them, and a name sent twice in two cases is seen joined. Repeated names inside one request's headers are not generated. A function header re-read per retry is in fetch.spec.ts, not here. A login by refresh token and a per-request token of "" are not generated.`
const BUILD_AUTHORITY = `${DECISION}: cover request building and the login wait`

oracleProperty({
  id: 'fetch-request-building',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
  ],
  law: {
    statement:
      "For every request, the client makes one fetch call to generateUrl's URL on the base URL (an absolute URL as it is, a /v3/ path as it is, else prefixed with the request's version, none for '', or the client's v3), with the request's method (GET by default), its signal, its cache only when given, its body JSON-serialized for requestType json (the default) and as given for formData, and the headers, each name once in any case: the client's default headers, Content-Type application/json for json, then the request's own in any HeadersInit form (a function is called), which win over those two on a clashing name in any case, then x-gateway-url and the local user for local, a fresh captcha token for a protected request with a container, and Authorization Bearer with the per-request token, else the stored access token (empty when there is none), which win over a request header of the same name.",
    authority: `${BUILD_AUTHORITY}; rule from client.spec.ts (generateUrl: absolute unchanged, version prefix, no double prefix, empty version), fetch.spec.ts ("should pass body and method for POST", "should use custom version from options", "should include local headers when local option is true", "should re-read function headers on each attempt", default Content-Type and "Bearer " with no token), auth-strategy.spec.ts ("should use a per-request token for the bearer"), captcha.spec.ts ("sends no token without a container, nor on unprotected requests") and the FetchOptions comments (headers function, captcha). ${DECISION}: request headers (and defaultHeaders) accept any HeadersInit or a function returning one, callers never convert; names are case-insensitive. A header given by the request wins over the client's defaultHeaders and the json Content-Type; Authorization (per request it is the token option), the captcha header and the local gateway headers stay the client's and win.`,
    limits: BUILD_LIMITS,
  },
  ...buildShared,
  check: (_plan, trace, e) =>
    compareBuildSteps('request building', trace, e, (calls) =>
      calls.filter((c) => c.call === 'data')
    ) ?? pass,
  calibrations: [
    {
      name: 'a JSON body sent unserialized',
      law: 'request building',
      history: { constructed: 'a POST with every option' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'step'
            ? {
                ...o,
                value: (o.value as BuildCall[]).map((c) =>
                  c.call === 'data' && c.req === 0
                    ? { ...c, init: { ...c.init, body: { raw: JSON.stringify({ n: 0 }) } } }
                    : c
                ),
              }
            : o
        ),
    },
    {
      name: "a lowercase request content-type sent beside the client's Content-Type",
      law: 'request building',
      history: { constructed: 'headers in every form, names in another case' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'step'
            ? {
                ...o,
                value: (o.value as BuildCall[]).map((c) =>
                  c.call === 'data' && c.req === 0
                    ? {
                        ...c,
                        init: {
                          ...c.init,
                          headers: {
                            ...(c.init.headers as Record<string, unknown>),
                            'content-type': 'application/json, "c0"',
                          },
                        },
                      }
                    : c
                ),
              }
            : o
        ),
    },
    {
      name: "the json Content-Type over the request's",
      law: 'request building',
      history: { constructed: 'request headers named like client headers' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'step'
            ? {
                ...o,
                value: (o.value as BuildCall[]).map((c) =>
                  c.call === 'data' && c.req === 0
                    ? {
                        ...c,
                        init: {
                          ...c.init,
                          headers: {
                            ...(c.init.headers as Record<string, unknown>),
                            'content-type': 'application/json',
                          },
                        },
                      }
                    : c
                ),
              }
            : o
        ),
    },
  ],
})

oracleProperty({
  id: 'fetch-login-wait',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._internalFetch',
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
  ],
  law: {
    statement:
      'For every request issued while a login is in progress, without a per-request token, its data call is sent only once the login settles, resolved or rejected, and carries the access token the login stored (none when it stored none); a request with a per-request token is sent at once.',
    authority: `${BUILD_AUTHORITY}; rule from fetch.spec.ts "should continue fetch after login rejects when logging is in progress" and the _internalFetch login wait ("waiting for login before fetch", "login failed — fetch continues without session").`,
    limits: BUILD_LIMITS,
  },
  ...buildShared,
  check: (_plan, trace, e) =>
    compareBuildSteps('login wait', trace, e, (calls) =>
      calls.map((c) =>
        c.call === 'data'
          ? { req: c.req, bearer: (c.init.headers as Record<string, string>).authorization }
          : c
      )
    ) ??
    differs('end', 'login wait', buildEnd(trace), e.end) ??
    pass,
  calibrations: [
    {
      name: 'a request sent before the login settles',
      law: 'login wait',
      history: { constructed: 'requests during a login' },
      corrupt: (trace) => {
        const steps = buildSteps(trace)
        const moved = steps[1]?.filter((c) => c.call === 'data') ?? []
        let i = -1
        return trace.map((o) => {
          if (o.checkpoint !== 'step') return o
          i++
          const calls = o.value as BuildCall[]
          if (i === 0) return { ...o, value: sortBy([...calls, ...moved]) }
          if (i === 1) return { ...o, value: calls.filter((c) => c.call !== 'data') }
          return o
        })
      },
    },
  ],
})

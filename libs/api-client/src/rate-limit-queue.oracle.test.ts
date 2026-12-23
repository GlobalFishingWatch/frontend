/*
This oracle owns the rate-limit challenge queue of `GFWAPI`: what happens to a vessel track request
that gets a 429, to the reset calls that lift the limit, and to the challenge state the UI shows,
checked after every request reply, user action and container change. It owns the 429 branch of
`_fetchAttempt` and the rate-limit methods of `GFW_API_CLASS` in `src/api-client.ts`.

```ts
await client.fetch(tracks('a')) // 429 with a container → parked; one reset call for 'a' with a fresh captcha token; then retried once
await client.fetch(tracks('b')) // 429 while 'a' resets → waits behind 'a': one reset call at a time, in queue order
client.getRateLimitChallengeState() // → 'failed' after a failed reset; parked requests keep waiting until retry or cancel
client.cancelRateLimitChallenge() // → every parked request rejects with its own 429, state 'cancelled'
controller.abort(reason) // → that parked request rejects with `reason`, like an aborted captcha or an aborted call
```

Why does an aborted request not reject with the 429 that parked it? Because the abort is the
caller's own act: RTK Query and every `AbortError` check skip aborts, and a cancelled track load
must not be reported as a rate-limit error. A request rejects with its 429 only when the challenge
gives up on it (cancel, container removed, or a second 429 after its retry), and an abort in the
same turn as that give-up, such as a UI that aborts when the state changes, still wins.

Three parts make the behavior. The queue: one entry per dataset that waits for a reset, in the
order the datasets first parked; the API limits each dataset apart, and each reset call spends a
single-use captcha token, so the head of the queue is reset and the others wait. The waiters: the
parked requests and the `startRateLimitChallenge()` calls waiting on a dataset; a reset releases
only its own dataset's waiters. The limited set: every dataset that answered 429 and was not reset
since, kept after a cancel so that `startRateLimitChallenge()` can reset them again.

- parked requests settle once: for every parked request, it is retried once and settles with the
  retry only after its own dataset's reset succeeded; it rejects with its own 429 on cancel,
  container removal, or a 429 on the retry; it rejects with its abort reason when aborted. Every
  `startRateLimitChallenge()` call resolves once every limited dataset is reset, and rejects on
  cancel, container removal, or without a container. The parked retry shares the request's retry
  budget: at most 2 data calls in all, so a 5xx on the parked retry rejects it, and a 429 on a
  5xx retry rejects at once (the dataset is still limited).
- one reset at a time: for every history, a reset call (a POST to the reset endpoint with its
  dataset) is sent only for the head of the queue, never while another live one runs and never
  while the state is `failed`, each with a fresh captcha token, and the next dataset starts when
  one succeeds. A reset is never sent without a token: a widget that errors fails the attempt
  (`failed`), and a container removed mid-solve gives the queue up with no reset.
- state: for every history, the state changes only at these points: `resetting` when a reset
  starts, `failed` when it fails, `idle` when a successful reset empties the queue or the container
  goes while datasets wait, `cancelled` on a cancel after a failure; each change is notified to the
  challenge listeners.
- reset listeners: for every successful reset, every subscribed listener is called once with its
  dataset, even when one throws.
- no container, no parking: for every 429 without a container, on a URL that is not
  `…/vessels/<id>/tracks`, or without a dataset, the request rejects with it at once.
- debug lines: with `rate-limit` debug on, a user retry writes one `[rate-limit]` console line, and
  so does each parked request when it resumes or is aborted. The wording is free.

Authority: `rate-limit.spec.ts` (parking, failure and retry, one challenge per dataset, listeners,
cancel, no container, replaced and removed containers), the comments on `rateLimitResets`,
`rateLimitedDatasets`, `startRateLimitChallenge`, `ensureRateLimitChallenge` and
`runRateLimitChallengeAttempt`, the `RateLimitChallengeState` type, and for aborts: Decision by
Jose Angel (GitHub j8seangel), 2026-12-16: an aborted parked request rejects with the abort reason,
as the captcha path does (`captcha.spec.ts` "an aborted request gives up its widget"); the parked
retry shares the request's retry budget, at most 2 data calls per request; after a cancel,
clearing the container leaves the state `cancelled`. Decision by Jose Angel (GitHub j8seangel),
2026-12-22: the debug lines.

How the oracle knows: the driver holds every network call and every captcha widget open and
answers one at a time, picked by the history, then lets the client go quiet and records one step:
the calls sent, the requests and challenge calls settled, the states the challenge listeners saw,
the reset listener calls, the state, and any error a call threw. The fetch stub behaves like the
browser's: an abort rejects a call with its reason, and a GET with a body is refused. Histories
also abort a request from a challenge listener at the next state change, so an abort can land in
the same synchronous turn as a park, a release or a give-up. The model replays the same events
over the rules above and predicts every step. Each law compares its part of every step, and at
the end what never settled; a call that throws breaks every law.

Limits: a queued dataset whose last waiter aborts stays queued today, and whether it should is
open; from that step on only the settlements of that step are judged. Track replies other than
200, 429 and 500 are not generated, nor `responseType` other than `json`, nor an abort reason of
`null`. The other debug lines, the `Ratelimit-*` header parsing that only feeds them, and the
captcha state are not judged. A retry that restarts a reset also writes the reset's own lines, so
at least one line is judged there; a request's lines are the ones with its URL, and they are not
judged in the step that parks it.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'
import { vi } from 'vitest'

import { createApiClient } from './tests/helpers'

// Cloudflare's widget, replaced per history by the driver: solved at once or held open
const widget = vi.hoisted(() => ({
  render: (_container: unknown, _options: { action: string; signal: AbortSignal }) =>
    Promise.resolve('unset'),
}))
vi.mock('./utils/turnstile', () => ({
  renderCaptchaChallenge: (container: unknown, options: { action: string; signal: AbortSignal }) =>
    widget.render(container, options),
}))

// ---------------------------------------------------------------------------
// Histories
// ---------------------------------------------------------------------------

/**
 * Where a request goes: a track URL of dataset `a` or `b`, a track URL without a dataset
 * (`none`), or a track download of dataset `a`, which is not rate limited (`other`)
 */
const URL_KINDS = ['a', 'b', 'none', 'other'] as const
type UrlKind = (typeof URL_KINDS)[number]
type DataReply = 'ok' | 's429' | 's500'
type ResetReply = 'ok' | 's500' | 'captcha401'
// widgetError: the widget being solved reports a Turnstile error (its error-callback)
type UserAction = 'start' | 'retry' | 'cancel' | 'set' | 'clear' | 'clearOld' | 'widgetError'

type Event =
  // `signal`: the request carries an AbortSignal, so it can be aborted
  | { t: 'request'; url: UrlKind; signal: boolean; replies: DataReply[] }
  // Answers one held call or widget: the pick-th of their keys in sorted order
  | { t: 'answer'; pick: number }
  | { t: 'abort'; pick: number }
  // A challenge listener that aborts the request at the next state change, then unsubscribes
  | { t: 'abortOnChange'; pick: number }
  | { t: 'listen'; throws: boolean }
  | { t: 'unlisten'; pick: number }
  | { t: UserAction }
type History = {
  container: boolean
  // A widget that waits for an answer, so the container can change while it solves
  heldWidget: boolean
  resetReplies: ResetReply[]
  events: Event[]
}

const weighted = <T>(...options: [number, fc.Arbitrary<T>][]) =>
  fc.oneof(...options.map(([weight, arbitrary]) => ({ weight, arbitrary })))

const dataReply = weighted<DataReply>(
  [4, fc.constant('s429')],
  [2, fc.constant('ok')],
  [1, fc.constant('s500')]
)
const resetReply = weighted<ResetReply>(
  [3, fc.constant('ok')],
  [1, fc.constant('s500')],
  [1, fc.constant('captcha401')]
)
const urlKind = weighted<UrlKind>(
  [4, fc.constantFrom('a', 'b')],
  [1, fc.constantFrom(...URL_KINDS)]
)
const event: fc.Arbitrary<Event> = weighted<Event>(
  [
    3,
    fc.record({
      t: fc.constant('request'),
      url: urlKind,
      signal: weighted([3, fc.constant(true)], [1, fc.constant(false)]),
      replies: fc.array(dataReply, { maxLength: 2 }),
    }),
  ],
  [6, fc.record({ t: fc.constant('answer'), pick: fc.nat(3) })],
  [1, fc.record({ t: fc.constantFrom('abort', 'abortOnChange'), pick: fc.nat(3) })],
  [
    3,
    fc.record({
      t: fc.constantFrom<UserAction>(
        'start',
        'retry',
        'cancel',
        'set',
        'clear',
        'clearOld',
        'widgetError'
      ),
    }),
  ],
  [1, fc.record({ t: fc.constant('listen'), throws: fc.boolean() })],
  [1, fc.record({ t: fc.constant('unlisten'), pick: fc.nat(3) })]
)
const historyArbitrary: fc.Arbitrary<History> = fc.record({
  container: weighted([4, fc.constant(true)], [1, fc.constant(false)]),
  heldWidget: fc.boolean(),
  resetReplies: fc.array(resetReply, { maxLength: 4 }),
  events: fc.array(event, { maxLength: 14 }),
})

/**
 * The plan numbers the requests and the listeners, and resolves each abort and unsubscribe to
 * one of those started before it (null when there is none, or when that request has no signal).
 * Answers stay picks: which calls are held depends on the client, so the model and the driver
 * resolve them against the held keys.
 */
type PlanEvent =
  | { t: 'request'; req: number }
  | { t: 'answer'; pick: number }
  | { t: 'abort' | 'abortOnChange'; req: number | null }
  | { t: 'listen'; throws: boolean }
  | { t: 'unlisten'; listener: number | null }
  | { t: UserAction }
type Plan = {
  container: boolean
  heldWidget: boolean
  resetReplies: ResetReply[]
  requests: { url: UrlKind; signal: boolean; replies: DataReply[] }[]
  events: PlanEvent[]
}

function resolve(h: History): Plan {
  const requests: Plan['requests'] = []
  let listeners = 0
  const events = h.events.map((ev): PlanEvent => {
    switch (ev.t) {
      case 'request':
        requests.push({ url: ev.url, signal: ev.signal, replies: ev.replies })
        return { t: 'request', req: requests.length - 1 }
      case 'abort':
      case 'abortOnChange': {
        const req = requests.length ? ev.pick % requests.length : null
        return { t: ev.t, req: req !== null && requests[req].signal ? req : null }
      }
      case 'listen':
        listeners++
        return ev
      case 'unlisten':
        return { t: 'unlisten', listener: listeners ? ev.pick % listeners : null }
      default:
        return ev
    }
  })
  return {
    container: h.container,
    heldWidget: h.heldWidget,
    resetReplies: h.resetReplies,
    requests,
    events,
  }
}

// ---------------------------------------------------------------------------
// Observations
// ---------------------------------------------------------------------------

type State = 'idle' | 'resetting' | 'failed' | 'cancelled'
type Token = { action: string; fresh: boolean } | null
type Call =
  | { call: 'data'; req: number; attempt: number }
  | { call: 'reset'; dataset: string; token: Token }
  | { call: 'widget' }
  // A call to any other URL, which no history owes
  | { call: 'other'; url: string }
type Settled =
  | { req: number; resolved: unknown }
  | { req: number; rejected: { status: unknown; message: unknown } }
  | { start: number; resolved: true }
  | { start: number; rejected: unknown }
type Step = {
  calls: Call[]
  settled: Settled[]
  // The states the challenge listeners saw change to, in order
  states: State[]
  // The reset listener calls: which listener, with which dataset
  heard: { listener: number; dataset: string }[]
  state: State
  // Errors that a call into the client threw
  errors: string[]
}
type End = { requests: number[]; starts: number[] }

const RESET_ACTION = 'reset-visualize-tracks-limit'
const API = 'https://api.example.com'
const RESET_URL = `${API}/v3/vessels/tracks/visualize-limit/reset`
const LIMIT = { status: 429, message: 'limit' }
const DOWN = { status: 500, message: 'down' }
const CANCELLED = 'GFWAPI: rate limit challenge cancelled'
const REMOVED = 'GFWAPI: rate limit challenge container removed'
const NO_CONTAINER = 'GFWAPI: no rate limit challenge container'
const abortReason = (req: number) => `abort#${req}`
const MAX_DRAIN = 30

const emptyStep = (state: State): Step => ({
  calls: [],
  settled: [],
  states: [],
  heard: [],
  state,
  errors: [],
})
// Within one step the order of independent calls and settlements is free
const sortBy = <T>(xs: T[]) =>
  [...xs].sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1))
const normalizeStep = (s: Step): Step => ({
  ...s,
  calls: sortBy(s.calls),
  settled: sortBy(s.settled),
  heard: sortBy(s.heard),
})

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

/**
 * From the cut on (a queued dataset lost its last waiter to an abort, an open question) a step is
 * not judged; the cut step itself is judged on its settlements and errors only
 */
type Judged = 'all' | 'settlements' | 'none'
type Expected = {
  steps: Step[]
  judged: Judged[]
  end: End | null
  // Requests that park: the first law judges them, the last law judges every other request
  parked: number[]
  states: string[]
  logged: Logged[]
}
/** The debug lines a step owes: of a user retry, and of the parked requests that go on or abort */
type Logged = { retry: 'alone' | 'restarts' | null; requests: number[] }

type Held =
  | { kind: 'data'; req: number; attempt: number }
  | { kind: 'reset'; n: number; attempt: number }
  | { kind: 'widget'; attempt: number; dataset: string }

/**
 * A request's phase. `parking` and `releasing` last one synchronous turn: the 429 that parks it,
 * or the give-up or reset that releases it, and the state changes of that same turn, during
 * which an abort still decides how it settles.
 */
type Phase = 'idle' | 'sent' | 'parking' | 'parked' | 'releasing' | 'done'

/**
 * Replays the plan over the rules of the law block. `live` is the reset attempt that counts: a
 * container removal abandons it, and its late answer changes nothing. The queue is the datasets
 * waiting for a reset in the order they first waited, `waiters` their parked requests and
 * challenge calls, `limited` the datasets that answered 429 and were not reset since, `armed`
 * the requests a challenge listener aborts at the next state change.
 */
function model(plan: Plan): Expected {
  const steps: Step[] = []
  const judged: Judged[] = []
  const states = new Set<string>()
  const parked = new Set<number>()
  let container = plan.container
  let state: State = 'idle'
  const queue: string[] = []
  const waiters = new Map<string, { reqs: number[]; starts: number[] }>()
  const limited: string[] = []
  let live: { attempt: number; dataset: string } | null = null
  let attempts = 0
  let resetCalls = 0
  let widgets = 0
  const held = new Map<string, Held>()
  const requests = plan.requests.map(() => ({
    phase: 'idle' as Phase,
    attempt: 0,
    aborted: false,
  }))
  // How a released request goes on once its turn ends, unless an abort came first
  const releasing = new Map<number, 'retry' | 'limit'>()
  const armed = new Set<number>()
  const starts: { waiting: Set<string>; done: boolean }[] = []
  const listeners: { throws: boolean; active: boolean }[] = []
  let cut = false
  let step = emptyStep(state)
  const logged: Logged[] = []
  let lines: Logged = { retry: null, requests: [] }

  const settleReq = (
    req: number,
    outcome: { resolved: unknown } | { rejected: { status: unknown; message: unknown } }
  ) => {
    requests[req].phase = 'done'
    step.settled.push({ req, ...outcome })
  }
  const rejectAborted = (req: number) =>
    settleReq(req, { rejected: { status: null, message: abortReason(req) } })
  // A queued dataset with nobody waiting for it: an open question, judged no further
  const checkOrphan = (dataset: string) => {
    const w = waiters.get(dataset)
    if (w && !w.reqs.length && !w.starts.length) {
      states.add('orphaned dataset')
      cut = true
    }
  }
  const abortReq = (req: number) => {
    const r = requests[req]
    r.aborted = true
    if (r.phase === 'sent') {
      states.add('aborted call in flight')
      held.delete(`d${req}.${r.attempt}`)
      rejectAborted(req)
    } else if (r.phase === 'parked') {
      states.add('aborted parked request')
      lines.requests.push(req)
      const dataset = plan.requests[req].url
      const w = waiters.get(dataset)!
      w.reqs.splice(w.reqs.indexOf(req), 1)
      rejectAborted(req)
      checkOrphan(dataset)
    } else if (r.phase === 'parking' || r.phase === 'releasing') {
      states.add('aborted in the same turn')
    }
  }
  const emit = (s: State) => {
    if (s === state) return
    state = s
    step.states.push(s)
    const aborting = [...armed]
    armed.clear()
    aborting.forEach(abortReq)
  }
  const rejectStart = (id: number, message: string) => {
    if (starts[id].done) return
    starts[id].done = true
    step.settled.push({ start: id, rejected: message })
  }
  const sendData = (req: number) => {
    const attempt = ++requests[req].attempt
    requests[req].phase = 'sent'
    held.set(`d${req}.${attempt}`, { kind: 'data', req, attempt })
    step.calls.push({ call: 'data', req, attempt })
  }
  const sendReset = (attempt: number, dataset: string, token: Token) => {
    const n = ++resetCalls
    held.set(`r${n}`, { kind: 'reset', n, attempt })
    step.calls.push({ call: 'reset', dataset, token })
  }
  // Every reset call is captcha protected: a widget solves a fresh token for it first
  const solve = (attempt: number, dataset: string) => {
    widgets++
    step.calls.push({ call: 'widget' })
    if (plan.heldWidget) held.set(`w${widgets}`, { kind: 'widget', attempt, dataset })
    else sendReset(attempt, dataset, { action: RESET_ACTION, fresh: true })
  }
  // One reset at a time, always for the head of the queue
  const run = () => {
    if (live || !queue.length) return
    live = { attempt: ++attempts, dataset: queue[0] }
    emit('resetting')
    solve(live.attempt, live.dataset)
  }
  // A dataset joins the queue once; a new one starts a reset unless the last one failed
  const wait = (dataset: string) => {
    if (!waiters.has(dataset)) {
      if (queue.length)
        states.add(state === 'failed' ? 'queued while failed' : 'queued behind another dataset')
      queue.push(dataset)
      waiters.set(dataset, { reqs: [], starts: [] })
      if (state !== 'failed') run()
    }
    return waiters.get(dataset)!
  }
  // Cancel and container removal give up every waiter: requests with their 429
  const giveUp = (startMessage: string) => {
    for (const dataset of queue) {
      const w = waiters.get(dataset)!
      w.reqs.forEach((req) => {
        requests[req].phase = 'releasing'
        releasing.set(req, 'limit')
      })
      w.starts.forEach((id) => rejectStart(id, startMessage))
    }
    queue.length = 0
    waiters.clear()
  }
  const solving = () =>
    [...held].find(([, h]) => h.kind === 'widget') as
      [string, Held & { kind: 'widget' }] | undefined

  const answerData = (h: Held & { kind: 'data' }) => {
    const { url, replies } = plan.requests[h.req]
    const reply = replies[h.attempt - 1] ?? 'ok'
    if (reply === 'ok') {
      settleReq(h.req, { resolved: { req: h.req, attempt: h.attempt } })
      return
    }
    // One retry budget per request, the parked retry included: at most 2 data calls
    if (reply === 's500') {
      if (h.attempt === 1) {
        states.add('5xx retried')
        return sendData(h.req)
      }
      states.add(parked.has(h.req) ? '5xx on the parked retry' : '5xx after the retry')
      return settleReq(h.req, { rejected: DOWN })
    }
    const dataset = url === 'a' || url === 'b' ? url : null
    if (dataset && !limited.includes(dataset)) limited.push(dataset)
    if (dataset && h.attempt === 1 && container) {
      parked.add(h.req)
      requests[h.req].phase = 'parking'
      const w = wait(dataset)
      if (requests[h.req].aborted) {
        rejectAborted(h.req)
        checkOrphan(dataset)
      } else {
        requests[h.req].phase = 'parked'
        w.reqs.push(h.req)
      }
      return
    }
    states.add(
      !dataset
        ? 'not a rate-limited request'
        : h.attempt > 1
          ? '429 on the retry'
          : 'rejected without a container'
    )
    if (dataset && h.attempt > 1 && !parked.has(h.req)) states.add('429 after a 5xx retry')
    settleReq(h.req, { rejected: LIMIT })
  }
  const answerReset = (h: Held & { kind: 'reset' }) => {
    if (!live || h.attempt !== live.attempt) {
      states.add('stale reset answered')
      return
    }
    const { dataset } = live
    live = null
    if ((plan.resetReplies[h.n - 1] ?? 'ok') !== 'ok') {
      states.add('reset failed')
      emit('failed')
      return
    }
    const w = waiters.get(dataset)!
    queue.splice(queue.indexOf(dataset), 1)
    waiters.delete(dataset)
    limited.splice(limited.indexOf(dataset), 1)
    w.reqs.forEach((req) => {
      states.add('parked request retried')
      requests[req].phase = 'releasing'
      releasing.set(req, 'retry')
    })
    w.starts.forEach((id) => {
      starts[id].waiting.delete(dataset)
      if (!starts[id].waiting.size && !starts[id].done) {
        starts[id].done = true
        states.add('challenge call resolved after its resets')
        step.settled.push({ start: id, resolved: true })
      }
    })
    if (!queue.length) emit('idle')
    listeners.forEach(({ throws, active }, listener) => {
      if (!active) {
        states.add('unsubscribed listener')
        return
      }
      if (throws) states.add('throwing listener')
      step.heard.push({ listener, dataset })
    })
    run()
  }

  const act = (ev: PlanEvent) => {
    switch (ev.t) {
      case 'request':
        return sendData(ev.req)
      case 'answer': {
        const keys = [...held.keys()].sort()
        if (!keys.length) return
        const key = keys[ev.pick % keys.length]
        const h = held.get(key)!
        held.delete(key)
        if (h.kind === 'data') return answerData(h)
        if (h.kind === 'reset') return answerReset(h)
        return sendReset(h.attempt, h.dataset, { action: RESET_ACTION, fresh: true })
      }
      case 'abort':
        if (ev.req !== null) abortReq(ev.req)
        return
      case 'abortOnChange':
        if (ev.req !== null) armed.add(ev.req)
        return
      case 'start': {
        const id = starts.length
        starts.push({ waiting: new Set(limited), done: false })
        if (!limited.length) {
          starts[id].done = true
          return step.settled.push({ start: id, resolved: true })
        }
        if (!container) {
          states.add('challenge call without a container')
          return rejectStart(id, NO_CONTAINER)
        }
        return [...limited].forEach((dataset) => wait(dataset).starts.push(id))
      }
      case 'retry':
        if (state === 'failed' && container) {
          states.add('retried by the user')
          lines.retry = 'restarts'
          run()
        } else {
          states.add('retry with nothing failed')
          lines.retry = 'alone'
        }
        return
      case 'cancel':
        if (state !== 'failed') return
        states.add('cancelled')
        giveUp(CANCELLED)
        return emit('cancelled')
      case 'set': {
        container = true
        // The widget being solved restarts in the new container
        const w = solving()
        if (w) {
          states.add('widget moved to a new container')
          held.delete(w[0])
          widgets++
          held.set(`w${widgets}`, w[1])
          step.calls.push({ call: 'widget' })
        }
        return
      }
      case 'clear': {
        if (!container) return
        container = false
        // The widget being solved gives up, and no reset is sent without a token
        const w = solving()
        if (w) {
          states.add('widget aborted by removal')
          held.delete(w[0])
        }
        if (!queue.length) {
          if (state === 'cancelled') states.add('cleared after a cancel')
          return
        }
        states.add('container removed while parked')
        live = null
        giveUp(REMOVED)
        return emit('idle')
      }
      case 'clearOld':
        if (container) states.add('stale clear ignored')
        return
      case 'widgetError': {
        // A Turnstile error fails the attempt like a failed reset: no reset is sent
        const w = solving()
        if (!w) return
        states.add('widget error')
        held.delete(w[0])
        live = null
        return emit('failed')
      }
      case 'listen':
        listeners.push({ throws: ev.throws, active: true })
        return
      case 'unlisten':
        if (ev.listener !== null) listeners[ev.listener].active = false
    }
  }

  const close = () => {
    // The turn ends: a released request retries or rejects with its 429. Aborted in that turn, it
    // rejects with its abort reason; a reset released it first, so its retry is still sent, and
    // fetch refuses it at once
    releasing.forEach((outcome, req) => {
      if (outcome === 'retry' || requests[req].aborted) lines.requests.push(req)
      if (outcome === 'retry') sendData(req)
      if (!requests[req].aborted) {
        if (outcome === 'limit') settleReq(req, { rejected: LIMIT })
        return
      }
      held.delete(`d${req}.${requests[req].attempt}`)
      rejectAborted(req)
    })
    releasing.clear()
    const wasCut = judged.includes('settlements') || judged.includes('none')
    judged.push(wasCut ? 'none' : cut ? 'settlements' : 'all')
    steps.push(normalizeStep({ ...step, state }))
    step = emptyStep(state)
    logged.push(lines)
    lines = { retry: null, requests: [] }
  }
  for (const ev of plan.events) {
    act(ev)
    close()
  }
  for (let i = 0; i < MAX_DRAIN && held.size; i++) {
    act({ t: 'answer', pick: 0 })
    close()
  }
  return {
    steps,
    judged,
    end: cut
      ? null
      : {
          requests: requests.flatMap((r, i) => (r.phase === 'done' ? [] : [i])),
          starts: starts.flatMap((s, i) => (s.done ? [] : [i])),
        },
    parked: [...parked],
    states: [...states],
    logged,
  }
}

// ---------------------------------------------------------------------------
// Driver: every call and widget held open, answered one at a time
// ---------------------------------------------------------------------------

const urlOf = (req: number, kind: UrlKind) =>
  kind === 'none'
    ? `/vessels/v${req}/tracks`
    : kind === 'other'
      ? `/vessels/v${req}/tracks/download?dataset=a`
      : `/vessels/v${req}/tracks?dataset=${kind}`

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

type FetchInit = {
  method?: string
  body?: string
  headers: Record<string, string>
  signal?: AbortSignal
}

async function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void) {
  const held = new Map<string, () => void>()
  const widgetErrors = new Map<string, () => void>()
  const tokens = new Set<string>()
  const dataCalls = plan.requests.map(() => 0)
  let step = emptyStep('idle')
  let lines: string[] = []
  const { log } = console
  let activity = 0
  let widgets = 0
  let resets = 0
  const record = (f: () => void) => {
    activity++
    f()
  }
  const tokenOf = (token: string | undefined): Token => {
    if (!token) return null
    const fresh = !tokens.has(token)
    tokens.add(token)
    return { action: token.split('#')[0], fresh }
  }

  widget.render = (_container, { action, signal }) => {
    const n = ++widgets
    record(() => step.calls.push({ call: 'widget' }))
    if (!plan.heldWidget) return Promise.resolve(`${action}#${n}`)
    return new Promise((res, rej) => {
      const done = () => {
        held.delete(`w${n}`)
        widgetErrors.delete(`w${n}`)
      }
      held.set(`w${n}`, () => {
        done()
        res(`${action}#${n}`)
      })
      widgetErrors.set(`w${n}`, () => {
        done()
        rej(new Error('GFWAPI: captcha error 300030'))
      })
      signal.addEventListener(
        'abort',
        () => {
          done()
          rej(signal.reason)
        },
        { once: true }
      )
    })
  }

  // Like the browser's fetch: a GET with a body is refused, an abort rejects with its reason
  const fetchStub = (url: string, init: FetchInit) =>
    new Promise<Response>((res, rej) => {
      if ((init.method ?? 'GET') === 'GET' && init.body != null)
        return rej(new TypeError('Request with GET/HEAD method cannot have body.'))
      const dataReq = /\/vessels\/v(\d+)\/tracks/.exec(url)
      if (url === RESET_URL) {
        const n = ++resets
        record(() =>
          step.calls.push({
            call: 'reset',
            dataset: JSON.parse(init.body ?? '{}').dataset,
            token: tokenOf(init.headers['x-captcha-token']),
          })
        )
        held.set(`r${n}`, () => {
          const reply = plan.resetReplies[n - 1] ?? 'ok'
          res(
            reply === 'ok'
              ? new Response(null, { status: 204 })
              : reply === 's500'
                ? json(500, { message: 'reset failed' })
                : json(401, { error: 'invalid captcha' })
          )
        })
        return
      }
      if (!dataReq || !url.startsWith(API)) {
        record(() => step.calls.push({ call: 'other', url }))
        return res(json(404, { message: 'not found' }))
      }
      const req = Number(dataReq[1])
      const attempt = ++dataCalls[req]
      const key = `d${req}.${attempt}`
      record(() => step.calls.push({ call: 'data', req, attempt }))
      const { signal } = init
      if (signal?.aborted) return rej(signal.reason)
      signal?.addEventListener('abort', () => held.delete(key) && rej(signal.reason), {
        once: true,
      })
      held.set(key, () =>
        res(
          {
            ok: () => json(200, { req, attempt }),
            s429: () => json(429, { message: 'limit' }),
            s500: () => json(500, { message: 'down' }),
          }[plan.requests[req].replies[attempt - 1] ?? 'ok']()
        )
      )
    })

  try {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    })
    vi.stubGlobal('fetch', fetchStub)
    console.log = (...args: unknown[]) => {
      if (String(args[0]).startsWith('[rate-limit]')) lines.push(JSON.stringify(args))
    }

    const client = createApiClient({ debug: 'rate-limit' })
    let last: State = client.getRateLimitChallengeState()
    client.subscribeChallengeState(() => {
      const s = client.getRateLimitChallengeState()
      if (s !== last) record(() => step.states.push(s))
      last = s
    })
    const retired: HTMLElement[] = []
    let current: HTMLElement | null = null
    const setContainer = () => {
      if (current) retired.push(current)
      current = document.createElement('div')
      client.setCaptchaContainer(current)
    }
    if (plan.container) setContainer()

    const controllers = plan.requests.map(() => new AbortController())
    const settledRequests = new Set<number>()
    const settledStarts = new Set<number>()
    const unsubscribe: (() => void)[] = []
    let starts = 0

    const answer = (pick: number) => {
      const keys = [...held.keys()].sort()
      if (!keys.length) return
      const key = keys[pick % keys.length]
      const reply = held.get(key)!
      held.delete(key)
      reply()
    }
    const abort = (req: number) => controllers[req].abort(new Error(abortReason(req)))
    const act = (ev: PlanEvent) => {
      switch (ev.t) {
        case 'request': {
          const { req } = ev
          const { url, signal } = plan.requests[req]
          void client
            .fetch(urlOf(req, url), signal ? { signal: controllers[req].signal } : {})
            .then(
              (resolved) => record(() => step.settled.push({ req, resolved })),
              (e: { status?: unknown; message?: unknown }) =>
                record(() =>
                  step.settled.push({ req, rejected: { status: e?.status, message: e?.message } })
                )
            )
            .finally(() => settledRequests.add(req))
          return
        }
        case 'answer':
          return answer(ev.pick)
        case 'abort':
          if (ev.req !== null) abort(ev.req)
          return
        case 'abortOnChange': {
          const { req } = ev
          if (req === null) return
          const armedAt = client.getRateLimitChallengeState()
          const stop = client.subscribeChallengeState(() => {
            if (client.getRateLimitChallengeState() === armedAt) return
            stop()
            abort(req)
          })
          return
        }
        case 'start': {
          const id = starts++
          void client
            .startRateLimitChallenge()
            .then(
              () => record(() => step.settled.push({ start: id, resolved: true })),
              (e: Error) => record(() => step.settled.push({ start: id, rejected: e?.message }))
            )
            .finally(() => settledStarts.add(id))
          return
        }
        case 'retry':
          return client.retryRateLimitChallenge()
        case 'cancel':
          return client.cancelRateLimitChallenge()
        case 'set':
          return setContainer()
        case 'clear':
          client.clearCaptchaContainer(current ?? document.createElement('div'))
          current = null
          return
        case 'clearOld':
          return client.clearCaptchaContainer(retired[0] ?? document.createElement('div'))
        case 'widgetError': {
          const key = [...widgetErrors.keys()][0]
          if (key) widgetErrors.get(key)!()
          return
        }
        case 'listen': {
          const listener = unsubscribe.length
          const { throws } = ev
          unsubscribe.push(
            client.onRateLimitReset((dataset) => {
              record(() => step.heard.push({ listener, dataset }))
              if (throws) throw new Error('layer already removed')
            })
          )
          return
        }
        case 'unlisten':
          if (ev.listener !== null) unsubscribe[ev.listener]()
      }
    }
    // A call that throws is an observation, and the history goes on
    const tryAct = (f: () => void) => {
      try {
        f()
      } catch (e) {
        record(() => step.errors.push(`${(e as Error)?.name}: ${(e as Error)?.message}`))
      }
    }

    // Waits until the client is quiet: four macrotask turns without a new call or settlement
    const quiesce = async () => {
      for (let idle = 0, turns = 0; idle < 4 && turns < 200; turns++) {
        const before = activity
        await new Promise((r) => setImmediate(r))
        idle = activity === before ? idle + 1 : 0
      }
    }
    const flush = () => {
      observe('step', normalizeStep({ ...step, state: client.getRateLimitChallengeState() }))
      step = emptyStep('idle')
      observe('lines', lines)
      lines = []
    }
    for (const ev of plan.events) {
      tryAct(() => act(ev))
      await quiesce()
      flush()
    }
    for (let i = 0; i < MAX_DRAIN && held.size; i++) {
      tryAct(() => answer(0))
      await quiesce()
      flush()
    }
    observe('end', {
      requests: plan.requests.flatMap((_, i) => (settledRequests.has(i) ? [] : [i])),
      starts: Array.from({ length: starts }, (_, i) => i).filter((i) => !settledStarts.has(i)),
    } satisfies End)
  } finally {
    console.log = log
    vi.unstubAllGlobals()
  }
}

// ---------------------------------------------------------------------------
// Checks: each law compares its part of every judged step
// ---------------------------------------------------------------------------

const stepsOf = (trace: readonly Observation[]) =>
  trace.filter((o) => o.checkpoint === 'step').map((o) => o.value as Step)
const endOf = (trace: readonly Observation[]) =>
  trace.find((o) => o.checkpoint === 'end')?.value as End | undefined

/**
 * Compares one projection of every judged step, with the errors a call threw, then (without a
 * cut) the step count and the end. `onCut` is the projection for the cut step, undefined when the
 * law judges nothing there.
 */
function compareSteps(
  law: string,
  trace: readonly Observation[],
  e: Expected,
  project: (s: Step) => unknown,
  onCut?: (s: Step) => unknown,
  end?: (x: End) => unknown
): Verdict {
  const actual = stepsOf(trace)
  for (let i = 0; i < e.steps.length && e.judged[i] !== 'none'; i++) {
    const p = e.judged[i] === 'all' ? project : onCut
    if (!p) continue
    const of = (s: Step) => ({ errors: s.errors, part: p(s) })
    const v = differs(`step ${i}`, law, actual[i] && of(actual[i]), of(e.steps[i]))
    if (v) return v
  }
  if (!e.end) return pass
  return (
    differs('steps', law, actual.length, e.steps.length, 'a different number of steps') ??
    (end && differs('end', law, end(endOf(trace) ?? { requests: [], starts: [] }), end(e.end))) ??
    pass
  )
}

const parkedSettlements = (e: Expected) => (s: Step) =>
  s.settled.filter((x) => 'start' in x || e.parked.includes(x.req))
const otherSettlements = (e: Expected) => (s: Step) =>
  s.settled.filter((x) => 'req' in x && !e.parked.includes(x.req))

const parkedSettle = (trace: readonly Observation[], e: Expected) =>
  compareSteps(
    'parked requests settle once',
    trace,
    e,
    (s) => ({
      settled: parkedSettlements(e)(s),
      calls: s.calls.filter((c) => c.call === 'data' && e.parked.includes(c.req)),
    }),
    (s) => ({ settled: parkedSettlements(e)(s) }),
    (x) => ({ requests: x.requests.filter((r) => e.parked.includes(r)), starts: x.starts })
  )
const oneReset = (trace: readonly Observation[], e: Expected) =>
  compareSteps('one reset at a time', trace, e, (s) => s.calls.filter((c) => c.call !== 'data'))
const stateLaw = (trace: readonly Observation[], e: Expected) =>
  compareSteps('state', trace, e, (s) => ({ states: s.states, state: s.state }))
const resetListeners = (trace: readonly Observation[], e: Expected) =>
  compareSteps('reset listeners', trace, e, (s) => s.heard)
const noParking = (trace: readonly Observation[], e: Expected) =>
  compareSteps(
    'no container, no parking',
    trace,
    e,
    (s) => ({
      settled: otherSettlements(e)(s),
      calls: s.calls.filter((c) => c.call === 'data' && !e.parked.includes(c.req)),
    }),
    (s) => ({ settled: otherSettlements(e)(s) }),
    (x) => ({ requests: x.requests.filter((r) => !e.parked.includes(r)) })
  )

const linesOf = (trace: readonly Observation[]) =>
  trace.filter((o) => o.checkpoint === 'lines').map((o) => o.value as string[])
const debugLines = (trace: readonly Observation[], e: Expected): Verdict => {
  const law = 'debug lines'
  const actual = linesOf(trace)
  for (let i = 0; i < e.logged.length && e.judged[i] !== 'none'; i++) {
    const { retry, requests } = e.logged[i]
    const lines = actual[i] ?? []
    const count = retry === 'restarts' ? Math.min(lines.length, 1) : lines.length
    const v =
      (retry && differs(`step ${i}`, law, count, 1, 'the lines of a user retry')) ||
      differs(
        `step ${i}`,
        law,
        requests.map((req) => [req, lines.filter((l) => l.includes(`/vessels/v${req}/`)).length]),
        requests.map((req) => [req, 1]),
        'the lines of each parked request that resumes or is aborted'
      )
    if (v) return v
  }
  return pass
}

// ---------------------------------------------------------------------------
// Constructed histories: each enters the states a law needs, then explores from there
// ---------------------------------------------------------------------------

const ask = (url: UrlKind, ...replies: DataReply[]): Event => ({
  t: 'request',
  url,
  signal: true,
  replies,
})
const next = (pick = 0): Event => ({ t: 'answer', pick })
const user = (t: UserAction): Event => ({ t })
const build =
  (prefix: Partial<History> & { events: Event[] }) =>
  (h: History): History => ({
    container: prefix.container ?? true,
    heldWidget: prefix.heldWidget ?? false,
    resetReplies: [...(prefix.resetReplies ?? []), ...h.resetReplies].slice(0, 4),
    // The base's events continue after the prefix, so the states after it are explored
    events: [...prefix.events, ...h.events].slice(0, 14),
  })

const constructed: { name: string; enters: string[]; build: (h: History) => History }[] = [
  {
    name: 'parked, reset, retried',
    enters: ['parked request retried'],
    build: build({
      resetReplies: ['ok'],
      events: [ask('a', 's429', 'ok'), next(), next(), next()],
    }),
  },
  {
    name: 'a 429 on the retry',
    enters: ['429 on the retry'],
    build: build({
      resetReplies: ['ok'],
      events: [ask('a', 's429', 's429'), next(), next(), next()],
    }),
  },
  {
    name: 'a 5xx on the parked retry',
    enters: ['5xx on the parked retry'],
    build: build({
      resetReplies: ['ok'],
      events: [ask('a', 's429', 's500'), next(), next(), next()],
    }),
  },
  {
    name: 'a 429 after a 5xx retry',
    enters: ['5xx retried', '429 after a 5xx retry'],
    build: build({ events: [ask('a', 's500', 's429'), next(), next()] }),
  },
  {
    name: 'two datasets queue',
    enters: ['queued behind another dataset'],
    build: build({
      resetReplies: ['ok', 'ok'],
      events: [ask('a', 's429'), ask('b', 's429'), next(), next(), next()],
    }),
  },
  {
    name: 'failed, then retried',
    enters: ['reset failed', 'retried by the user'],
    build: build({
      resetReplies: ['s500', 'ok'],
      events: [ask('a', 's429'), next(), next(), user('retry'), next(), next()],
    }),
  },
  {
    name: 'a retry with nothing failed',
    enters: ['retry with nothing failed'],
    build: build({ events: [user('retry')] }),
  },
  {
    name: 'failed, cancelled, then the challenge again',
    enters: ['cancelled', 'challenge call resolved after its resets'],
    build: build({
      resetReplies: ['captcha401', 'ok'],
      events: [
        ask('a', 's429'),
        ask('a', 's429'),
        next(),
        next(),
        next(),
        user('cancel'),
        user('start'),
        next(),
      ],
    }),
  },
  {
    name: 'container removed mid-reset',
    enters: ['container removed while parked', 'stale reset answered'],
    build: build({
      resetReplies: ['ok'],
      events: [ask('a', 's429'), next(), user('clear'), next()],
    }),
  },
  {
    name: 'container removed while the widget solves',
    enters: ['widget aborted by removal'],
    build: build({ heldWidget: true, events: [ask('a', 's429'), next(), user('clear')] }),
  },
  {
    name: 'turnstile error while the widget solves',
    enters: ['widget error'],
    build: build({
      heldWidget: true,
      resetReplies: ['ok'],
      events: [ask('a', 's429', 'ok'), next(), user('widgetError'), user('retry'), next(), next()],
    }),
  },
  {
    name: 'container replaced while the widget solves',
    enters: ['widget moved to a new container', 'stale clear ignored'],
    build: build({
      heldWidget: true,
      resetReplies: ['ok'],
      events: [
        ask('a', 's429', 'ok'),
        next(),
        user('set'),
        user('clearOld'),
        next(),
        next(),
        next(),
      ],
    }),
  },
  {
    name: 'an aborted parked request with a second waiter',
    enters: ['aborted parked request', 'parked request retried'],
    build: build({
      resetReplies: ['s500', 'ok'],
      events: [
        ask('a', 's429', 'ok'),
        ask('a', 's429', 'ok'),
        next(),
        next(),
        next(),
        { t: 'abort', pick: 0 },
        user('retry'),
        next(),
        next(),
      ],
    }),
  },
  {
    name: 'an aborted parked request alone',
    enters: ['aborted parked request', 'orphaned dataset'],
    build: build({
      resetReplies: ['s500'],
      events: [ask('a', 's429'), next(), next(), { t: 'abort', pick: 0 }],
    }),
  },
  {
    name: 'a 429 without a container, reset later',
    enters: ['rejected without a container', 'challenge call resolved after its resets'],
    build: build({
      container: false,
      resetReplies: ['ok'],
      events: [ask('a', 's429'), next(), user('set'), user('start'), next()],
    }),
  },
  {
    name: 'a challenge call without a container',
    enters: ['challenge call without a container'],
    build: build({ container: false, events: [ask('b', 's429'), next(), user('start')] }),
  },
  {
    name: 'listeners, one throwing, one unsubscribed',
    enters: ['throwing listener', 'unsubscribed listener'],
    build: build({
      resetReplies: ['ok'],
      events: [
        { t: 'listen', throws: true },
        { t: 'listen', throws: false },
        { t: 'listen', throws: false },
        { t: 'unlisten', pick: 2 },
        ask('a', 's429'),
        next(),
        next(),
      ],
    }),
  },
  {
    name: 'URLs that are not rate limited',
    enters: ['not a rate-limited request'],
    build: build({ events: [ask('none', 's429'), ask('other', 's429'), next(), next()] }),
  },
  {
    name: 'an aborted call in flight',
    enters: ['aborted call in flight'],
    build: build({ events: [ask('a', 'ok'), { t: 'abort', pick: 0 }] }),
  },
  {
    name: 'a dataset parks while the challenge failed',
    enters: ['queued while failed'],
    build: build({
      resetReplies: ['s500', 'ok', 'ok'],
      events: [ask('a', 's429'), next(), next(), ask('b', 's429'), next(), user('retry')],
    }),
  },
  {
    name: 'cleared after a cancel',
    enters: ['cancelled', 'cleared after a cancel'],
    build: build({
      resetReplies: ['s500'],
      events: [ask('a', 's429'), next(), next(), user('cancel'), user('clear')],
    }),
  },
  {
    name: 'a stale reset answered while a new one runs',
    enters: ['stale reset answered'],
    build: build({
      resetReplies: ['ok', 'ok'],
      events: [
        ask('a', 's429'),
        next(),
        user('clear'),
        user('set'),
        ask('a', 's429', 'ok'),
        next(),
        next(),
      ],
    }),
  },
  {
    name: 'parked requests without a signal given up',
    enters: ['cancelled', 'container removed while parked'],
    build: build({
      resetReplies: ['s500', 'ok'],
      events: [
        { t: 'request', url: 'a', signal: false, replies: ['s429'] },
        next(),
        next(),
        user('cancel'),
        { t: 'request', url: 'b', signal: false, replies: ['s429'] },
        next(),
        user('clear'),
      ],
    }),
  },
  {
    name: 'aborted by its own park',
    enters: ['aborted in the same turn', 'orphaned dataset'],
    build: build({ events: [ask('a', 's429'), { t: 'abortOnChange', pick: 0 }, next()] }),
  },
  {
    name: 'aborted by the cancel that gives it up',
    enters: ['aborted in the same turn', 'cancelled'],
    build: build({
      resetReplies: ['s500'],
      events: [
        ask('a', 's429'),
        ask('a', 's429'),
        next(),
        next(),
        next(),
        { t: 'abortOnChange', pick: 0 },
        user('cancel'),
      ],
    }),
  },
  {
    name: 'aborted by the reset that releases it',
    enters: ['aborted in the same turn'],
    build: build({
      resetReplies: ['ok'],
      events: [ask('a', 's429', 'ok'), next(), { t: 'abortOnChange', pick: 0 }, next()],
    }),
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

const reached = (_plan: Plan, _trace: readonly Observation[], e: Expected) =>
  e.states.filter((s) => STATES.includes(s))

/** Replaces the first step observation that `find` matches */
const corruptStep =
  (find: (s: Step) => boolean, change: (s: Step) => Step) =>
  (trace: readonly Observation[]): Observation[] | undefined => {
    const at = trace.findIndex((o) => o.checkpoint === 'step' && find(o.value as Step))
    if (at < 0) return undefined
    return trace.map((o, i) => (i === at ? { ...o, value: change(o.value as Step) } : o))
  }

const LIMITS =
  'A queued dataset whose last waiter aborts: from that step on only its settlements are judged (open). Track replies other than 200, 429 and 500, response types other than json, a null abort reason, the debug lines no law names, the Ratelimit-* header parsing that feeds them, and the captcha state are not judged.'
const shared = { histories, resolve, model, driver, reached, timeout: 240_000 }

// ---------------------------------------------------------------------------
// Laws
// ---------------------------------------------------------------------------

oracleProperty({
  id: 'rate-limit-parked-requests-settle-once',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.startRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.ensureRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.runRateLimitChallengeAttempt',
    'src/api-client.ts#GFW_API_CLASS.retryRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.cancelRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.waitForRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.clearCaptchaContainer',
    'src/api-client.ts#GFW_API_CLASS.onRateLimitReset',
    'src/api-client.ts#GFW_API_CLASS.getRateLimitChallengeState',
  ],
  law: {
    statement:
      "For every parked request, it is retried once and settles with the retry only after its own dataset's reset succeeded; it rejects with its own 429 on cancel, container removal or a 429 on the retry, and with its abort reason when aborted, even in the same turn as that release. The parked retry shares the request's retry budget (at most 2 data calls per request): a 5xx on it rejects with that 5xx, and a 429 on a 5xx retry rejects at once. Every startRateLimitChallenge() call resolves once every limited dataset is reset, and rejects on cancel, container removal or without a container.",
    authority:
      'rate-limit.spec.ts ("parks a 429…", "keeps the request parked when the reset fails…", "resets each dataset with its own challenge…", "rejects parked requests with their 429 when the user cancels", "rejects parked requests when the container is removed mid-challenge"); the comments on rateLimitResets and startRateLimitChallenge. Decision by Jose Angel (GitHub j8seangel), 2026-12-16: an aborted parked request rejects with the abort reason, as the captcha path does. Decision by Jose Angel (GitHub j8seangel), 2026-12-16: the retry of a parked 429 request shares the request\'s retry budget, at most 2 data calls per request in total; a parked request whose retry gets 5xx rejects, no third call.',
    limits: LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => parkedSettle(trace, e),
  calibrations: [
    {
      name: 'an aborted parked request rejects with its 429',
      law: 'parked requests settle once',
      history: { constructed: 'an aborted parked request with a second waiter' },
      corrupt: corruptStep(
        (s) => s.settled.some((x) => 'rejected' in x && 'req' in x && x.req === 0),
        (s) => ({
          ...s,
          settled: s.settled.map((x) =>
            'req' in x && x.req === 0 ? { req: 0, rejected: LIMIT } : x
          ),
        })
      ),
    },
  ],
})

oracleProperty({
  id: 'rate-limit-one-reset-at-a-time',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.startRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.ensureRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.runRateLimitChallengeAttempt',
    'src/api-client.ts#GFW_API_CLASS.retryRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.cancelRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.waitForRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.clearCaptchaContainer',
    'src/api-client.ts#GFW_API_CLASS.onRateLimitReset',
    'src/api-client.ts#GFW_API_CLASS.getRateLimitChallengeState',
  ],
  law: {
    statement:
      'For every history, a reset call (a POST of its dataset to the reset endpoint) is sent only for the head of the queue, never while another live one runs and never while the state is failed, each after a widget solves a fresh captcha token for it, so a reset always carries a token: a widget error or a container removed mid-solve sends none, and the next dataset starts when one succeeds.',
    authority:
      'Comments in api-client.ts: rateLimitResets ("Insertion order is the challenge queue, one reset call per dataset"), runRateLimitChallengeAttempt ("One at a time: each reset needs its own single-use token"), ensureRateLimitChallenge ("After a failure the queue waits for the user to retry or cancel"), CAPTCHA_CONTAINER_REMOVED; rate-limit.spec.ts "parks a 429, resets the limit with the challenge token and retries" (reset URL and body), "resets each dataset with its own challenge…", "moves a running challenge to a new container"; Decision by Jose Angel (GitHub j8seangel), 2026-12-16: the visualize-limit reset is never sent without a captcha token; with none the attempt fails like a failed reset (state failed, parked requests wait for retry or cancel), or, when the container was removed, the parked requests reject with their 429.',
    limits: LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => oneReset(trace, e),
  calibrations: [
    {
      name: "a second dataset's reset while the first runs",
      law: 'one reset at a time',
      history: { constructed: 'two datasets queue' },
      corrupt: corruptStep(
        (s) => s.calls.some((c) => c.call === 'data' && c.req === 1),
        (s) => ({
          ...s,
          calls: [
            ...s.calls,
            { call: 'widget' },
            { call: 'reset', dataset: 'b', token: { action: RESET_ACTION, fresh: true } },
          ],
        })
      ),
    },
    {
      name: 'a tokenless reset after the container goes mid-solve',
      law: 'one reset at a time',
      history: { constructed: 'container removed while the widget solves' },
      corrupt: corruptStep(
        (s) => s.states.includes('idle'),
        (s) => ({ ...s, calls: [...s.calls, { call: 'reset', dataset: 'a', token: null }] })
      ),
    },
  ],
})

oracleProperty({
  id: 'rate-limit-challenge-state',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.startRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.ensureRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.runRateLimitChallengeAttempt',
    'src/api-client.ts#GFW_API_CLASS.retryRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.cancelRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.waitForRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.clearCaptchaContainer',
    'src/api-client.ts#GFW_API_CLASS.onRateLimitReset',
    'src/api-client.ts#GFW_API_CLASS.getRateLimitChallengeState',
  ],
  law: {
    statement:
      'For every history, the state changes only at these points: resetting when a reset starts, failed when it fails, idle when a successful reset empties the queue or the container goes while datasets wait, cancelled on a cancel after a failure; every change is notified to the challenge listeners.',
    authority:
      'The RateLimitChallengeState type; rate-limit.spec.ts (state after success, failure, retry, cancel and container removal); comments on retryRateLimitChallenge, cancelRateLimitChallenge and challengeListeners ("Notified on captcha and rate limit challenge changes"). Decision by Jose Angel (GitHub j8seangel), 2026-12-16: after a cancel, clearing the container leaves the state cancelled.',
    limits: `${LIMITS} The law names no transition for a container removed while no dataset waits, so the state does not change then (after a cancel it stays cancelled).`,
  },
  ...shared,
  check: (_plan, trace, e) => stateLaw(trace, e),
  calibrations: [
    {
      name: 'idle instead of failed after a failed reset',
      law: 'state',
      history: { constructed: 'failed, then retried' },
      corrupt: corruptStep(
        (s) => s.state === 'failed',
        (s) => ({
          ...s,
          states: s.states.map((x) => (x === 'failed' ? 'idle' : x)),
          state: 'idle',
        })
      ),
    },
  ],
})

oracleProperty({
  id: 'rate-limit-reset-listeners',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.startRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.ensureRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.runRateLimitChallengeAttempt',
    'src/api-client.ts#GFW_API_CLASS.retryRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.cancelRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.waitForRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.clearCaptchaContainer',
    'src/api-client.ts#GFW_API_CLASS.onRateLimitReset',
    'src/api-client.ts#GFW_API_CLASS.getRateLimitChallengeState',
  ],
  law: {
    statement:
      'For every successful reset, every listener subscribed with onRateLimitReset and not unsubscribed is called once with its dataset, even when another listener throws.',
    authority:
      'rate-limit.spec.ts "calls every reset listener even when one throws, and keeps the reset successful"; the comment in runRateLimitChallengeAttempt ("A failing listener must not skip the others…").',
    limits: LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => resetListeners(trace, e),
  calibrations: [
    {
      name: 'a throwing listener skips the next one',
      law: 'reset listeners',
      history: { constructed: 'listeners, one throwing, one unsubscribed' },
      corrupt: corruptStep(
        (s) => s.heard.length > 1,
        (s) => ({ ...s, heard: s.heard.filter((x) => x.listener !== 1) })
      ),
    },
  ],
})

oracleProperty({
  id: 'rate-limit-no-container-no-parking',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.startRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.ensureRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.runRateLimitChallengeAttempt',
    'src/api-client.ts#GFW_API_CLASS.retryRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.cancelRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.waitForRateLimitChallenge',
    'src/api-client.ts#GFW_API_CLASS.clearCaptchaContainer',
    'src/api-client.ts#GFW_API_CLASS.onRateLimitReset',
    'src/api-client.ts#GFW_API_CLASS.getRateLimitChallengeState',
  ],
  law: {
    statement:
      'For every request that is not parked (a 429 without a container, on a URL that is not …/vessels/<id>/tracks, or without a dataset), it settles with its own reply at once: its 429 rejects it, and an abort rejects it with the abort reason.',
    authority:
      'rate-limit.spec.ts "rejects the 429 as before when no challenge container is set", "matches only track visualisation urls"; Decision by Jose Angel (GitHub j8seangel), 2026-12-16: only GET …/vessels/<id>/tracks is visualization rate limited.',
    limits: LIMITS,
  },
  ...shared,
  check: (_plan, trace, e) => noParking(trace, e),
  calibrations: [
    {
      name: 'a 429 without a container is parked',
      law: 'no container, no parking',
      history: { constructed: 'a 429 without a container, reset later' },
      corrupt: corruptStep(
        (s) => s.settled.some((x) => 'req' in x),
        (s) => ({ ...s, settled: s.settled.filter((x) => !('req' in x)) })
      ),
    },
  ],
})

oracleProperty({
  id: 'rate-limit-debug-lines',
  owns: [
    'src/api-client.ts#GFW_API_CLASS._fetchAttempt',
    'src/api-client.ts#GFW_API_CLASS.retryRateLimitChallenge',
  ],
  law: {
    statement:
      'For every history with rate-limit debug on, a user retry writes one [rate-limit] console line, and so does each parked request when it resumes or is aborted.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-22: these debug lines are a promise, their wording is not.',
    limits: `${LIMITS} The wording is free. A retry that restarts a reset also writes the reset's lines, so at least one line is judged there. A request's lines are the ones with its URL, not judged in the step that parks it.`,
  },
  ...shared,
  check: (_plan, trace, e) => debugLines(trace, e),
  calibrations: [
    {
      name: 'a silent user retry',
      law: 'debug lines',
      history: { constructed: 'a retry with nothing failed' },
      corrupt: (trace) =>
        trace.map((o, i) =>
          i === trace.findIndex((x) => x.checkpoint === 'lines') ? { ...o, value: [] } : o
        ),
    },
    {
      name: 'a parked request resumed in silence',
      law: 'debug lines',
      history: { constructed: 'parked, reset, retried' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'lines'
            ? { ...o, value: (o.value as string[]).filter((l) => !l.includes('/vessels/v0/')) }
            : o
        ),
    },
  ],
})

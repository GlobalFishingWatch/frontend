/*
This oracle owns the cookie round trip: what `readDocumentCookie` returns after
`writeDocumentCookie`, `writeDocumentCookieJSON` and `removeDocumentCookie`, what `readCookie` and
`readCookieString` return for a server's `Cookie` header, and what a token storage's `get` returns
after its `set`. It owns `src/utils/cookies.ts` and the two storages of `src/utils/token-storage.ts`.

```ts
writeDocumentCookie('k', '50%;x')
readDocumentCookie({ key: 'k' })                      // → '50%;x': any string comes back
writeDocumentCookieJSON('k', { a: [1, 'b'] })
readDocumentCookie({ key: 'k', type: 'object' })      // → { a: [1, 'b'] }
readDocumentCookie({ key: 'k', type: 'number' })      // → 12 for '12', null for '12abc' or 'Infinity'
readCookie({ cookie: 'ab=1; a(b=2', key: 'a.b' })     // → null: names match literally, never throws
createCookieTokenStorage('t').set('x'); .get()        // → 'x'; after set(''), or on a server, ''
```

Why did `writeDocumentCookie('k', '50%')` make the next read throw? Every reader decodes with
`decodeURIComponent`, so a writer must encode: `;` ends a cookie value, `%` must start a valid
escape, and `%20` typed by a user comes back as a space unless the writer escapes the `%`.
`writeDocumentCookieJSON` already encoded; the string writer did not.

Three parts decide a read. The jar: the browser keeps the last write per name, and `max-age=0`
deletes it. The text: each writer stores its value as text (a number as `String(n)`, JSON as its
JSON text), encoded, and the reader decodes it back. The type: a string read is the text, a number
read is the text's number when the whole text is a finite number, and an object read is the
JSON value the text holds.

- string round trip: for every cookie name and every string `v`, `readDocumentCookie({ key })`
  after `writeDocumentCookie(key, v)` is `v` (`''` included), and null for a name never written or
  removed; outside a browser (no `window`, as during SSR) nothing is stored, every read is null, and
  no call throws. Decision by Jose Angel (GitHub j8seangel), 2026-12-16: `writeDocumentCookie`
  encodes its value like `writeDocumentCookieJSON` (encodeURIComponent). The SSR part extends
  `token-storage.spec.ts` ("SSR-safe: return empty and not throw") to the functions it calls.
- JSON round trip: for every JSON value `x`, the object read after `writeDocumentCookieJSON(key, x)`
  deep-equals `x` (as JSON text holds it, so `-0` is `0`); a cookie whose text is not JSON reads as
  null. Authority: the comment at `writeDocumentCookieJSON` and `readCookie`'s `T | null` type.
- number: for every cookie text, the number read is its number when the whole text, trimmed, is
  finite decimal text (optional sign, digits, optional fraction, optional exponent), and null
  otherwise (`'12abc'`, `'Infinity'`, `'1e999'`, `''`, `'0x1F'`, `'0o17'`, `'0b101'`). Decisions by
  Jose Angel (GitHub j8seangel), 2026-12-16: a number cookie parses only when the whole value is a
  finite number; only decimal text parses.
- header: for every `Cookie` header and every key, `readCookieString` and `readCookie` read the pair
  whose name is exactly the key, decoded, or null when there is none (an item without `=` names no
  cookie; name and value are trimmed of surrounding whitespace, RFC 6265 §5.2, so `k =1` names `k`
  and reads `'1'`), and never throw, even on a malformed `%` (a server render reads the header). Decision by Jose Angel (GitHub j8seangel),
  2026-12-16: a cookie name is matched literally, never as a regular expression; reading never
  throws.
- token storage: for every sequence of `set` and `get` on a cookie or localStorage token storage,
  `get` returns the last value set, `''` after `set('')`, which leaves no localStorage key and no
  cookie behind (Decision by Jose Angel, 2026-12-16), and `''` when the storage is unavailable
  (no `document`, with or without `window`, no localStorage, or a localStorage that throws). Authority:
  `src/tests/token-storage.spec.ts` and the comment on `safeLocalStorage`.

How the oracle knows: histories write and read a few look-alike names (`a.`, `ab`, `a(`) in jsdom's
real cookie jar, with values from any string, number texts built from sign, digits, fraction,
exponent and a tail, doubles, and JSON values. The model keeps the jar as a `Map` and predicts each
read from the written value, never from the cookie string. Header histories build each value from
segments (plain cookie octets, an escaped character, a malformed escape), so the model knows the
decoded value without decoding.

Limits: lone surrogates are not written (`document.cookie` is a USVString and cannot hold one).
A malformed value in a header may read as null or as its raw text. A header never repeats a name. The cookie attributes (`path`, `max-age`, `samesite`) are not observed, and
jsdom stands in for the browser's cookie jar and localStorage.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'
import { vi } from 'vitest'

import {
  readCookie,
  readCookieString,
  readDocumentCookie,
  removeDocumentCookie,
  writeDocumentCookie,
  writeDocumentCookieJSON,
} from './cookies'
import { createCookieTokenStorage, createLocalStorageTokenStorage } from './token-storage'

// ---------------------------------------------------------------------------
// Shared rules: the type of a read, from the text the cookie holds
// ---------------------------------------------------------------------------

/** number: only decimal text, whitespace around it allowed (decision 2026-12-16) */
const DECIMAL = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*$/i
const numberOf = (text: string | null): number | null => {
  if (text === null) return null
  const n = DECIMAL.test(text) ? parseFloat(text) : NaN
  return Number.isFinite(n) ? n : null
}
/** JSON round trip: the value JSON text holds; JSON has no `-0` */
const asJson = (x: unknown): unknown =>
  Object.is(x, -0)
    ? 0
    : Array.isArray(x)
      ? x.map(asJson)
      : x !== null && typeof x === 'object'
        ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, asJson(v)]))
        : x
const objectOf = (text: string | null): unknown => {
  if (text === null) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

// Look-alike names: `.`, `*`, `+`, `?`, `(`, `[`, `\`, `$`, `^`, `|` mean something to a pattern
const NAME_CHARS = ['a', 'b', '.', '(', ')', '*', '+', '?', '[', '\\', '$', '^', '|'] as const
const nameArb = fc.string({ unit: fc.constantFrom(...NAME_CHARS), minLength: 1, maxLength: 3 })
const namesArb = fc.uniqueArray(nameArb, { minLength: 1, maxLength: 4 })

const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e))

/** Expire every cookie jsdom holds, so each history starts from an empty jar */
function clearJar() {
  for (const pair of document.cookie.split('; ')) {
    const name = pair.slice(0, pair.indexOf('='))
    if (name) document.cookie = `${name}=;path=/;max-age=0`
  }
}

// ---------------------------------------------------------------------------
// Document histories: writes, removals and reads on a few names
// ---------------------------------------------------------------------------

const SPECIAL_TEXTS = [
  '',
  ' ',
  '50%',
  'x;y',
  'a%20b',
  '%E9',
  'Infinity',
  '-Infinity',
  'NaN',
  '0x1F',
  ' 0b101 ',
  '0o17',
  '0b2',
  '-0x1',
] as const
type ValueSpec =
  | { k: 'text'; text: string }
  | { k: 'special'; i: number }
  | {
      k: 'numeric'
      lead: string
      sign: string
      digits: string
      frac: string
      exp: string
      tail: string
    }
type DocAction =
  | { k: 'write'; name: number; value: ValueSpec }
  | { k: 'number'; name: number; value: number }
  | { k: 'json'; name: number; value: fc.JsonValue }
  | { k: 'remove'; name: number }
  | { k: 'read'; name: number }
/** server: no `window`, as during SSR */
type DocHistory = { server: boolean; names: string[]; actions: DocAction[] }

const valueArb: fc.Arbitrary<ValueSpec> = fc.oneof(
  fc.record({ k: fc.constant('text' as const), text: fc.string({ unit: 'binary', maxLength: 8 }) }),
  fc.record({ k: fc.constant('special' as const), i: fc.nat(SPECIAL_TEXTS.length - 1) }),
  fc.record({
    k: fc.constant('numeric' as const),
    lead: fc.constantFrom('', ' ', '\t'),
    sign: fc.constantFrom('', '-', '+'),
    digits: fc.string({ unit: fc.constantFrom(...'0123456789'), minLength: 1, maxLength: 3 }),
    frac: fc.constantFrom('', '.', '.5', '.25'),
    exp: fc.constantFrom('', 'e3', 'e-2', 'E+1', 'e999'),
    tail: fc.constantFrom('', '', '', 'abc', '%', '.1', ' ', 'e', 'px'),
  })
)
const nameIndex = fc.nat(3)
const docActionArb: fc.Arbitrary<DocAction> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({ k: fc.constant('write' as const), name: nameIndex, value: valueArb }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      k: fc.constant('number' as const),
      name: nameIndex,
      value: fc.double(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      k: fc.constant('json' as const),
      name: nameIndex,
      value: fc.jsonValue({ maxDepth: 2, stringUnit: 'binary' }),
    }),
  },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('remove' as const), name: nameIndex }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('read' as const), name: nameIndex }) }
)
const docArb: fc.Arbitrary<DocHistory> = fc.record({
  server: fc.oneof(
    { weight: 4, arbitrary: fc.constant(false) },
    { weight: 1, arbitrary: fc.constant(true) }
  ),
  names: namesArb,
  actions: fc.array(docActionArb, { maxLength: 12 }),
})

type DocStep =
  | { k: 'write'; name: string; text: string }
  | { k: 'number'; name: string; value: number }
  | { k: 'json'; name: string; value: unknown }
  | { k: 'remove'; name: string }
  | { k: 'read'; name: string }
type DocPlan = { server: boolean; names: string[]; steps: DocStep[] }

const textOf = (v: ValueSpec): string =>
  v.k === 'text'
    ? v.text
    : v.k === 'special'
      ? SPECIAL_TEXTS[v.i]
      : v.lead + v.sign + v.digits + v.frac + v.exp + v.tail

function resolveDoc(h: DocHistory): DocPlan {
  const steps = h.actions.map((a): DocStep => {
    const name = h.names[a.name % h.names.length]
    switch (a.k) {
      case 'write':
        return { k: 'write', name, text: textOf(a.value) }
      case 'number':
        return { k: 'number', name, value: a.value }
      case 'json':
        return { k: 'json', name, value: a.value }
      case 'remove':
      case 'read':
        return { k: a.k, name }
    }
  })
  return { server: h.server, names: h.names, steps }
}

/**
 * The jar: the last write per name; a removal deletes it. A cookie written by
 * `writeDocumentCookie` holds its text (a number as `String(n)`); one written by
 * `writeDocumentCookieJSON` holds a JSON value, whose string and number reads no law judges.
 */
type Held = { k: 'text'; text: string } | { k: 'json'; value: unknown }
type ExpectedRead = {
  name: string
  string: string | null | undefined
  number: number | null | undefined
  object: unknown
}

function modelDoc(plan: DocPlan): ExpectedRead[] {
  const jar = new Map<string, Held>()
  const reads: ExpectedRead[] = []
  for (const s of plan.steps) {
    // string round trip: outside a browser nothing is stored, so every read is of a name never written
    if (plan.server && s.k !== 'read') continue
    if (s.k === 'write') jar.set(s.name, { k: 'text', text: s.text })
    else if (s.k === 'number') jar.set(s.name, { k: 'text', text: String(s.value) })
    else if (s.k === 'json') jar.set(s.name, { k: 'json', value: asJson(s.value) })
    else if (s.k === 'remove') jar.delete(s.name)
    else {
      const held = jar.get(s.name)
      if (held?.k === 'json')
        reads.push({ name: s.name, string: undefined, number: undefined, object: held.value })
      else {
        const text = held?.text ?? null
        reads.push({ name: s.name, string: text, number: numberOf(text), object: objectOf(text) })
      }
    }
  }
  return reads
}

/** Runs the plan on jsdom's real cookie jar; each read records all three types */
function driveDoc(
  plan: DocPlan,
  observe: (checkpoint: string, value: unknown) => void,
  write: (name: string, text: string) => void = (name, text) => writeDocumentCookie(name, text)
) {
  clearJar()
  if (plan.server) {
    vi.stubGlobal('window', undefined)
    vi.stubGlobal('document', undefined)
  }
  try {
    for (const s of plan.steps) {
      try {
        if (s.k === 'write') write(s.name, s.text)
        else if (s.k === 'number') writeDocumentCookie(s.name, s.value)
        else if (s.k === 'json') writeDocumentCookieJSON(s.name, s.value)
        else if (s.k === 'remove') removeDocumentCookie(s.name)
        else
          observe('read', {
            name: s.name,
            string: readDocumentCookie({ key: s.name }),
            number: readDocumentCookie({ key: s.name, type: 'number' }),
            object: readDocumentCookie({ key: s.name, type: 'object' }),
          })
      } catch (e) {
        observe(s.k === 'read' ? 'read' : 'write', { name: s.name, error: errorText(e) })
      }
    }
  } finally {
    vi.unstubAllGlobals()
    clearJar()
  }
}

/** Compares one field of every read; an error at any step breaks every law */
const checkDoc =
  (law: string, field: 'string' | 'number' | 'object') =>
  (_plan: DocPlan, trace: readonly Observation[], expected: ExpectedRead[]): Verdict => {
    const failed = trace.find((o) => (o.value as { error?: string }).error !== undefined)
    if (failed)
      return violation(failed.checkpoint, `production threw: ${JSON.stringify(failed.value)}`, law)
    const reads = trace.filter((o) => o.checkpoint === 'read').map((o) => o.value as ExpectedRead)
    for (const [i, e] of expected.entries()) {
      if (e[field] === undefined) continue
      const r = reads[i]
      const d = differs(
        'read',
        law,
        { name: r?.name, [field]: r?.[field] },
        { name: e.name, [field]: e[field] }
      )
      if (d) return d
    }
    return differs('read', law, reads.length, expected.length, 'a read is missing') ?? pass
  }

// Reach, from the plan: what the reads of a history meet
const lastHeld = (plan: DocPlan, upTo: number, name: string): DocStep | undefined =>
  plan.steps
    .slice(0, upTo)
    .filter((s) => s.name === name && s.k !== 'read')
    .at(-1)
function* docReach(plan: DocPlan): Generator<string> {
  for (const [i, s] of plan.steps.entries()) {
    if (s.k !== 'read') continue
    if (plan.server) {
      if (plan.steps.slice(0, i).some((w) => w.k !== 'read' && w.k !== 'remove'))
        yield 'server read'
      continue
    }
    const held = lastHeld(plan, i, s.name)
    const text = held?.k === 'write' ? held.text : held?.k === 'number' ? String(held.value) : null
    if (held?.k === 'write' && /[%;]/.test(held.text)) yield 'reserved text read'
    if (text === '') yield 'empty text read'
    if (held?.k === 'remove') yield 'removed read'
    if (held?.k === 'json') yield 'json read'
    if (text !== null && numberOf(text) !== null) yield 'number text read'
    if (text !== null && numberOf(text) === null && /^\s*[+-]?\d/.test(text))
      yield 'number prefix read'
    if (text !== null && /^\s*[+-]?(Infinity|NaN)|e999/.test(text)) yield 'non-finite text read'
    const lookAlike = plan.names.some(
      (other) =>
        other !== s.name &&
        other.length === s.name.length &&
        [...s.name].every((c, j) => c === other[j] || !/[a-z]/.test(c)) &&
        lastHeld(plan, i, other)?.k === 'write'
    )
    if (lookAlike && (held === undefined || held.k === 'remove')) yield 'look-alike name read'
  }
}

const DOC_STATES = [
  'reserved text read',
  'empty text read',
  'removed read',
  'json read',
  'number text read',
  'number prefix read',
  'non-finite text read',
  'look-alike name read',
  'server read',
] as const

/** Appends a write of `value` to `names[0]` and a read of it, keeping the action bound */
const writeThenRead =
  (value: ValueSpec) =>
  (base: DocHistory): DocHistory => ({
    server: false,
    names: base.names,
    actions: [
      ...base.actions.slice(0, 8),
      { k: 'remove', name: 0 },
      { k: 'write', name: 0, value },
      { k: 'read', name: 0 },
    ],
  })
const special = (text: (typeof SPECIAL_TEXTS)[number]): ValueSpec => ({
  k: 'special',
  i: SPECIAL_TEXTS.indexOf(text),
})
const numeric = (
  sign: string,
  digits: string,
  frac: string,
  exp: string,
  tail: string
): ValueSpec => ({
  k: 'numeric',
  lead: '',
  sign,
  digits,
  frac,
  exp,
  tail,
})

const docConstructed = [
  { name: 'percent text', enters: ['reserved text read'], build: writeThenRead(special('50%')) },
  { name: 'semicolon text', enters: ['reserved text read'], build: writeThenRead(special('x;y')) },
  {
    name: 'escape-like text',
    enters: ['reserved text read'],
    build: writeThenRead(special('a%20b')),
  },
  { name: 'empty text', enters: ['empty text read'], build: writeThenRead(special('')) },
  {
    name: 'removed name',
    enters: ['removed read'],
    build: (base: DocHistory): DocHistory => ({
      server: false,
      names: base.names,
      actions: [
        ...base.actions.slice(0, 8),
        { k: 'write', name: 0, value: special('50%') },
        { k: 'remove', name: 0 },
        { k: 'read', name: 0 },
      ],
    }),
  },
  {
    name: 'json value',
    enters: ['json read'],
    build: (base: DocHistory): DocHistory => ({
      server: false,
      names: base.names,
      actions: [
        ...base.actions.slice(0, 9),
        { k: 'json', name: 0, value: { a: '50%;x', b: [1.5, null, true], c: { d: 'é"' } } },
        { k: 'read', name: 0 },
      ],
    }),
  },
  {
    name: 'number text',
    enters: ['number text read'],
    build: writeThenRead(numeric('-', '12', '.5', 'e3', '')),
  },
  {
    name: 'number prefix',
    enters: ['number prefix read'],
    build: writeThenRead(numeric('', '12', '', '', 'abc')),
  },
  {
    name: 'overflowing number',
    enters: ['non-finite text read'],
    build: writeThenRead(numeric('', '1', '', 'e999', '')),
  },
  {
    name: 'infinity text',
    enters: ['non-finite text read'],
    build: writeThenRead(special('Infinity')),
  },
  {
    name: 'look-alike names',
    enters: ['look-alike name read'],
    build: (base: DocHistory): DocHistory => ({
      server: false,
      names: ['a.', 'ab'],
      actions: [
        ...base.actions.slice(0, 8),
        { k: 'remove', name: 0 },
        { k: 'write', name: 1, value: special('NaN') },
        { k: 'read', name: 0 },
      ],
    }),
  },
  {
    name: 'parenthesis name',
    enters: ['reserved text read'],
    build: (base: DocHistory): DocHistory => ({
      server: false,
      names: ['a(', 'b'],
      actions: [
        ...base.actions.slice(0, 9),
        { k: 'write', name: 0, value: special('x;y') },
        { k: 'read', name: 0 },
      ],
    }),
  },
  {
    name: 'server',
    enters: ['server read'],
    build: (base: DocHistory): DocHistory => ({
      server: true,
      names: base.names,
      actions: [
        ...base.actions.slice(0, 7),
        { k: 'write', name: 0, value: special('50%') },
        { k: 'json', name: 0, value: [1] },
        { k: 'remove', name: 0 },
        { k: 'read', name: 0 },
      ],
    }),
  },
]

const docHistories = (states: readonly string[]) => ({
  arbitrary: docArb,
  states,
  measured: DOC_STATES.filter((s) => !states.includes(s)),
  runs: 100,
  fixedSeeds: [20261215],
  constructed: docConstructed.filter((c) => c.enters.every((s) => states.includes(s))),
})

const LIMITS_DOC =
  'Lone surrogates are not written (document.cookie is a USVString). Cookie attributes (path, max-age, samesite) are not observed. jsdom ' +
  "stands in for the browser's cookie jar."

oracleProperty({
  id: 'api-client/cookies/string-round-trip',
  owns: ['src/utils/cookies.ts'],
  law: {
    statement:
      'For every cookie name and every string v, readDocumentCookie({ key }) after ' +
      "writeDocumentCookie(key, v) is v ('' included), and null for a name never written or removed; " +
      'outside a browser (no window, as during SSR) nothing is stored and every read is null, and ' +
      'no write, removal or read throws.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-16: writeDocumentCookie encodes its value ' +
      'like writeDocumentCookieJSON (encodeURIComponent), because every reader decodes with ' +
      'decodeURIComponent; and a cookie name is matched literally, never as a regular expression; ' +
      'reading never throws. Outside a browser: src/tests/token-storage.spec.ts (SSR-safe: return ' +
      'empty and not throw without document), applied to the cookie functions it calls.',
    limits: LIMITS_DOC,
  },
  histories: docHistories([
    'reserved text read',
    'empty text read',
    'removed read',
    'look-alike name read',
    'server read',
  ]),
  resolve: resolveDoc,
  model: modelDoc,
  reached: (plan) => docReach(plan),
  driver: (plan, observe) => driveDoc(plan, observe),
  check: checkDoc('string round trip', 'string'),
  calibrations: [
    {
      // The original defect 4.1: the string writer stores its value unencoded
      name: 'unencoded writer',
      law: 'string round trip',
      history: { constructed: 'escape-like text' },
      driver: (plan, observe) =>
        driveDoc(plan, observe, (name, text) => {
          document.cookie = `${name}=${text};path=/;max-age=100;samesite=lax`
        }),
    },
    {
      // A pattern reader: `a.` finds the value of `ab`
      name: 'look-alike value',
      law: 'string round trip',
      history: { constructed: 'look-alike names' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'read' && (o.value as ExpectedRead).name === 'a.'
            ? { ...o, value: { ...(o.value as ExpectedRead), string: 'NaN' } }
            : o
        ),
    },
  ],
})

oracleProperty({
  id: 'api-client/cookies/json-round-trip',
  owns: ['src/utils/cookies.ts'],
  law: {
    statement:
      'For every JSON value x, the object read after writeDocumentCookieJSON(key, x) deep-equals x ' +
      '(-0 reads as 0, as JSON text holds it); a cookie whose text is not JSON reads as null.',
    authority:
      'The comment at writeDocumentCookieJSON (readCookieString decodes, so encode the JSON) and ' +
      "readCookie's `T | null` return type; approved by Jose Angel (GitHub j8seangel), 2026-12-16.",
    limits: LIMITS_DOC + ' The string and number reads of a JSON cookie are not judged.',
  },
  histories: docHistories(['json read', 'reserved text read']),
  resolve: resolveDoc,
  model: modelDoc,
  reached: (plan) => docReach(plan),
  driver: (plan, observe) => driveDoc(plan, observe),
  check: checkDoc('JSON round trip', 'object'),
  calibrations: [
    {
      name: 'object field dropped',
      law: 'JSON round trip',
      history: { constructed: 'json value' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'read'
            ? { ...o, value: { ...(o.value as ExpectedRead), object: { a: '50%;x' } } }
            : o
        ),
    },
  ],
})

oracleProperty({
  id: 'api-client/cookies/number',
  owns: ['src/utils/cookies.ts'],
  law: {
    statement:
      'For every cookie text, the number read is its number when the whole text, trimmed, is a finite ' +
      'decimal number (optional sign, digits, optional fraction, optional exponent), and null ' +
      "otherwise ('12abc', 'Infinity', '1e999', '', ' ', '0x1F', '0o17', '0b101').",
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-16: a number cookie parses only when the ' +
      "whole value is a finite number; '12abc' and 'Infinity' are not numbers. Decision by Jose Angel " +
      "(GitHub j8seangel), 2026-12-16: only decimal text parses; '0x1F', '0o17', '0b101' read as null.",
    limits: LIMITS_DOC,
  },
  histories: docHistories([
    'number text read',
    'number prefix read',
    'non-finite text read',
    'empty text read',
  ]),
  resolve: resolveDoc,
  model: modelDoc,
  reached: (plan) => docReach(plan),
  driver: (plan, observe) => driveDoc(plan, observe),
  check: checkDoc('number', 'number'),
  calibrations: [
    {
      // Reading B, prefix parsing: '12abc' → 12
      name: 'prefix parsing',
      law: 'number',
      history: { constructed: 'number prefix' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'read'
            ? { ...o, value: { ...(o.value as ExpectedRead), number: 12 } }
            : o
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// Header histories: a server's Cookie header, read by name
// ---------------------------------------------------------------------------

// Cookie octets (RFC 6265) other than `%`, which only an escape may start
const PLAIN_CHARS = [..."!#$&'()*+-./0123456789:<=>?@ABCXYZ[]^_`abcxyz{|}~"] as const
// Escapes that stay malformed whatever comes before or after them. A bare lead byte (`%C3`) is not
// one: a following `%80` completes it to `À`, so the truncated sequence carries its own `%28`
const BAD_ESCAPES = ['%G1', '%ZZ', '%%', '%C3%28', '%80', '%ED%A0%80'] as const
type Segment = { k: 'plain'; s: string } | { k: 'char'; c: string } | { k: 'bad'; i: number }
/** pad: whitespace before `=`, after `=` and after the value (RFC 6265 §5.2 trims it) */
type Pair = { name: string; segments: Segment[]; pad: [string, string, string] }
type HeaderHistory =
  | {
      k: 'pairs'
      /** items without `=`, which name no cookie */
      bare: string[]
      pairs: Pair[]
      seps: number[]
      key: { k: 'pair'; i: number } | { k: 'name'; name: string }
    }
  | { k: 'free'; header: string; key: string }

const SEPS = ['; ', ';', ';  '] as const
const padArb = fc.oneof(
  { weight: 3, arbitrary: fc.constant('') },
  fc.constantFrom(' ', '\t', ' \t ')
)
const segmentArb: fc.Arbitrary<Segment> = fc.oneof(
  fc.record({
    k: fc.constant('plain' as const),
    s: fc.string({ unit: fc.constantFrom(...PLAIN_CHARS), minLength: 1, maxLength: 4 }),
  }),
  fc.record({
    k: fc.constant('char' as const),
    c: fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }),
  }),
  fc.record({ k: fc.constant('bad' as const), i: fc.nat(BAD_ESCAPES.length - 1) })
)
const headerArb: fc.Arbitrary<HeaderHistory> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      k: fc.constant('pairs' as const),
      bare: fc.array(nameArb, { maxLength: 2 }),
      pairs: fc.uniqueArray(
        fc.record({
          name: nameArb,
          segments: fc.array(segmentArb, { maxLength: 4 }),
          pad: fc.tuple(padArb, padArb, padArb),
        }),
        {
          selector: (p) => p.name,
          maxLength: 5,
        }
      ),
      seps: fc.array(fc.nat(SEPS.length - 1), { maxLength: 4 }),
      key: fc.oneof(
        fc.record({ k: fc.constant('pair' as const), i: fc.nat(4) }),
        fc.record({ k: fc.constant('name' as const), name: nameArb })
      ),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      k: fc.constant('free' as const),
      header: fc.string({ unit: 'binary', maxLength: 16 }),
      key: fc.string({ maxLength: 4 }),
    }),
  }
)

type HeaderPlan = {
  header: string
  key: string
  /** pairs: the decoded value, or the raw text when it holds a malformed escape; free: unknown */
  value:
    | { k: 'absent' }
    | { k: 'decoded'; text: string }
    | { k: 'malformed'; raw: string }
    | { k: 'free' }
  lookAlike: boolean
  suffix: boolean
  /** an item without `=` that starts with the key */
  bare: boolean
  /** the key's pair has whitespace around its `=` or after its value */
  padded: boolean
}

const rawOf = (s: Segment) =>
  s.k === 'plain' ? s.s : s.k === 'char' ? encodeURIComponent(s.c) : BAD_ESCAPES[s.i]

function resolveHeader(h: HeaderHistory): HeaderPlan {
  if (h.k === 'free')
    return {
      header: h.header,
      key: h.key,
      value: { k: 'free' },
      lookAlike: false,
      suffix: false,
      bare: false,
      padded: false,
    }
  const raws = h.pairs.map((p) => p.segments.map(rawOf).join(''))
  const items = [
    ...h.bare,
    ...h.pairs.map(({ name, pad }, i) => `${name}${pad[0]}=${pad[1]}${raws[i]}${pad[2]}`),
  ]
  const header = items.map((item, i) => (i === 0 ? '' : SEPS[h.seps[i - 1] ?? 0]) + item).join('')
  const key =
    h.key.k === 'name' || h.pairs.length === 0
      ? h.key.k === 'name'
        ? h.key.name
        : 'a'
      : h.pairs[h.key.i % h.pairs.length].name
  const at = h.pairs.findIndex((p) => p.name === key)
  const pair = h.pairs[at]
  const others = h.pairs.filter((p) => p.name !== key)
  return {
    header,
    key,
    value: !pair
      ? { k: 'absent' }
      : pair.segments.some((s) => s.k === 'bad')
        ? { k: 'malformed', raw: raws[at] }
        : {
            k: 'decoded',
            text: pair.segments
              .map((s) => (s.k === 'plain' ? s.s : s.k === 'char' ? s.c : ''))
              .join(''),
          },
    lookAlike: others.some(
      (p) =>
        p.name.length === key.length &&
        [...key].every((c, j) => c === p.name[j] || !/[a-z]/.test(c))
    ),
    suffix: others.some((p) => p.name.endsWith(key) || p.name.startsWith(key)),
    bare: h.bare.some((b) => b.startsWith(key)),
    padded: pair?.pad.some(Boolean) ?? false,
  }
}

/** header: the allowed results of each read; a malformed value may read as null or as its raw text */
type HeaderExpected =
  { string: (string | null)[]; number: (number | null)[]; object: unknown[] } | 'any'
function modelHeader(plan: HeaderPlan): HeaderExpected {
  const v = plan.value
  if (v.k === 'free') return 'any'
  const texts = v.k === 'absent' ? [null] : v.k === 'decoded' ? [v.text] : [null, v.raw]
  return { string: texts, number: texts.map(numberOf), object: texts.map(objectOf) }
}

function driveHeader(plan: HeaderPlan, observe: (checkpoint: string, value: unknown) => void) {
  const { header: cookie, key } = plan
  const read = (checkpoint: string, call: () => unknown) => {
    try {
      observe(checkpoint, { value: call() })
    } catch (e) {
      observe(checkpoint, { error: errorText(e) })
    }
  }
  read('readCookieString', () => readCookieString(cookie, key))
  read('string', () => readCookie({ cookie, key }))
  read('number', () => readCookie({ cookie, key, type: 'number' }))
  read('object', () => readCookie({ cookie, key, type: 'object' }))
}

const HEADER_LAW = 'header'
function checkHeader(
  _plan: HeaderPlan,
  trace: readonly Observation[],
  expected: HeaderExpected
): Verdict {
  const sameData = (a: unknown, b: unknown) => differs('', '', a, b) === undefined
  for (const o of trace) {
    const { value, error } = o.value as { value?: unknown; error?: string }
    if (error !== undefined) return violation(o.checkpoint, `reading threw: ${error}`, HEADER_LAW)
    const allowed =
      expected === 'any'
        ? null
        : expected[
            o.checkpoint === 'readCookieString'
              ? 'string'
              : (o.checkpoint as 'string' | 'number' | 'object')
          ]
    const ok = allowed
      ? allowed.some((a) => sameData(value, a))
      : value === null ||
        (o.checkpoint === 'number'
          ? Number.isFinite(value)
          : o.checkpoint === 'object' || typeof value === 'string')
    if (!ok)
      return violation(
        o.checkpoint,
        `read ${JSON.stringify(value)}, allowed ${JSON.stringify(allowed ?? 'a ' + o.checkpoint + ' or null')}`,
        HEADER_LAW,
        {
          actual: value,
          expected: allowed,
        }
      )
  }
  return differs('reads', HEADER_LAW, trace.length, 4, 'a read is missing') ?? pass
}

const pairsHistory = (pairs: Pair[], key: string, bare: string[] = []): HeaderHistory => ({
  k: 'pairs',
  bare,
  pairs,
  seps: [1, 0, 2],
  key: { k: 'name', name: key },
})
const plainPair = (name: string, s: string): Pair => ({
  name,
  segments: [{ k: 'plain', s }],
  pad: ['', '', ''],
})

oracleProperty({
  id: 'api-client/cookies/header',
  owns: ['src/utils/cookies.ts'],
  law: {
    statement:
      'For every Cookie header and every key, readCookieString and readCookie read the pair whose ' +
      'name is exactly the key, decoded, or null when there is none, and never throw, even on a ' +
      "malformed % escape; name and value are trimmed of surrounding whitespace, so `k =1` names k and reads '1'.",
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-16: a cookie name is matched literally, ' +
      'never as a regular expression; reading never throws (SSR reads the Cookie header in ' +
      'i18n.server.ts and screen-size.server.ts). Decision by Jose Angel (GitHub j8seangel), ' +
      '2026-12-16: name and value are trimmed of surrounding whitespace (RFC 6265 §5.2).',
    limits:
      'A malformed value may read as null or as its trimmed raw text. A header never repeats a name. ' +
      'Free-text headers are judged only for not throwing and ' +
      'for the type of each read.',
  },
  histories: {
    arbitrary: headerArb,
    states: [
      'look-alike name',
      'suffix name',
      'malformed value',
      'absent key',
      'free header',
      'bare item',
      'padded pair',
    ],
    measured: ['decoded value'],
    runs: 100,
    fixedSeeds: [20261215],
    constructed: [
      {
        name: 'look-alike name',
        enters: ['look-alike name', 'absent key'],
        build: () => pairsHistory([plainPair('ab', '1'), plainPair('a(b', '2')], 'a.b'),
      },
      {
        name: 'suffix name',
        enters: ['suffix name'],
        build: () =>
          pairsHistory([plainPair('ba', 'x'), plainPair('a', '2'), plainPair('ab', 'y')], 'a'),
      },
      {
        name: 'malformed value',
        enters: ['malformed value'],
        build: () =>
          pairsHistory(
            [
              {
                name: 'a',
                segments: [
                  { k: 'plain', s: '50' },
                  { k: 'bad', i: 2 },
                ],
                pad: [' ', '', ''],
              },
              plainPair('b', '1'),
            ],
            'a'
          ),
      },
      {
        name: 'bare item',
        enters: ['bare item', 'absent key'],
        build: () => pairsHistory([plainPair('b', '1')], 'a', ['ab']),
      },
      {
        name: 'padded pair',
        enters: ['padded pair'],
        build: () =>
          pairsHistory(
            [
              { ...plainPair('a', '1'), pad: [' ', ' \t ', '\t'] },
              { ...plainPair('b', '2'), pad: ['\t', '', ' '] },
            ],
            'a'
          ),
      },
      {
        name: 'free header',
        enters: ['free header'],
        build: () => ({ k: 'free', header: 'a(b=1; k=50%', key: 'a(b' }),
      },
    ],
    fixed: [
      {
        // A truncated lead byte followed by a stray continuation byte: still malformed
        name: 'lead byte then continuation',
        enters: ['malformed value'],
        history: {
          k: 'pairs',
          bare: [],
          pairs: [
            {
              name: 'a',
              segments: [
                { k: 'bad', i: 3 },
                { k: 'bad', i: 4 },
              ],
              pad: ['', '', ''],
            },
          ],
          seps: [],
          key: { k: 'pair', i: 0 },
        },
      },
      {
        // Plain cookie octets can spell a prefixed integer, which is not decimal text
        name: 'hex value',
        enters: ['decoded value'],
        history: {
          k: 'pairs',
          bare: [],
          pairs: [{ name: 'a', segments: [{ k: 'plain', s: '0x1' }], pad: ['', '', ''] }],
          seps: [],
          key: { k: 'pair', i: 0 },
        },
      },
    ],
  },
  resolve: resolveHeader,
  model: modelHeader,
  reached: function* (plan) {
    if (plan.value.k === 'free') yield 'free header'
    else {
      if (plan.lookAlike) yield 'look-alike name'
      if (plan.suffix) yield 'suffix name'
      if (plan.value.k === 'malformed') yield 'malformed value'
      if (plan.value.k === 'absent') yield 'absent key'
      if (plan.value.k === 'decoded') yield 'decoded value'
      if (plan.bare) yield 'bare item'
      if (plan.padded) yield 'padded pair'
    }
  },
  driver: driveHeader,
  check: checkHeader,
  calibrations: [
    {
      // A pattern reader: `a.b` finds the value of `a(b`
      name: 'pattern match',
      law: HEADER_LAW,
      history: { constructed: 'look-alike name' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'string' ? { ...o, value: { value: '2' } } : o)),
    },
  ],
})

// ---------------------------------------------------------------------------
// Token storage: set and get on a cookie or localStorage storage
// ---------------------------------------------------------------------------

/**
 * Where the storage runs. cookie: ssr has neither `window` nor `document` (a server render), blocked
 * has `window` but no `document` (as `token-storage.spec.ts` stubs it). local: ssr has no
 * localStorage, blocked has one whose access throws SecurityError.
 */
type TokenEnv = 'browser' | 'ssr' | 'blocked'
type TokenHistory = {
  storage: { k: 'cookie' | 'local'; env: TokenEnv }
  key: string
  actions: ({ k: 'set'; v: string } | { k: 'get' })[]
}
const JWT_CHARS = [...'abcXYZ019-_.'] as const
const tokenArb = fc.oneof(
  fc.constant(''),
  fc.string({ unit: fc.constantFrom(...JWT_CHARS), minLength: 1, maxLength: 12 }),
  fc.string({ unit: 'binary', minLength: 1, maxLength: 6 })
)
const tokenHistoryArb: fc.Arbitrary<TokenHistory> = fc.record({
  storage: fc.record({
    k: fc.constantFrom('cookie' as const, 'local' as const),
    env: fc.constantFrom('browser' as const, 'ssr' as const, 'blocked' as const),
  }),
  key: nameArb,
  actions: fc.array(
    fc.oneof(
      fc.record({ k: fc.constant('set' as const), v: tokenArb }),
      fc.record({ k: fc.constant('get' as const) })
    ),
    { maxLength: 8 }
  ),
})

/**
 * token storage: each get is the last value set, '' after set(''), and '' when the storage is
 * unavailable; in a browser, each set leaves a key or cookie behind exactly when its value is not ''
 */
function modelToken(h: TokenHistory): (string | boolean)[] {
  const browser = h.storage.env === 'browser'
  let current = ''
  const seen: (string | boolean)[] = []
  for (const a of h.actions) {
    if (a.k === 'get') seen.push(browser ? current : '')
    else {
      current = a.v
      if (browser) seen.push(a.v !== '')
    }
  }
  return seen
}

/** Whether the backing store holds the key: a localStorage item, or a cookie of that exact name */
const isStored = (k: TokenHistory['storage']['k'], key: string) =>
  k === 'local'
    ? localStorage.getItem(key) !== null
    : document.cookie.split(';').some((p) => p.split('=')[0].trim() === key)

function driveToken(h: TokenHistory, observe: (checkpoint: string, value: unknown) => void) {
  const { env } = h.storage
  const localDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  if (h.storage.k === 'cookie') {
    clearJar()
    if (env !== 'browser') vi.stubGlobal('document', undefined)
    if (env === 'ssr') vi.stubGlobal('window', undefined)
  } else if (env === 'ssr') vi.stubGlobal('localStorage', undefined)
  else if (env === 'blocked')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      },
    })
  try {
    const storage =
      h.storage.k === 'cookie'
        ? createCookieTokenStorage(h.key)
        : createLocalStorageTokenStorage(h.key)
    for (const a of h.actions) {
      try {
        if (a.k === 'get') observe('get', storage.get())
        else {
          storage.set(a.v)
          if (env === 'browser') observe('stored', isStored(h.storage.k, h.key))
        }
      } catch (e) {
        observe(a.k, { error: errorText(e) })
      }
    }
  } finally {
    vi.unstubAllGlobals()
    if (localDescriptor) Object.defineProperty(globalThis, 'localStorage', localDescriptor)
    if (h.storage.k === 'cookie') clearJar()
    else localStorage.removeItem(h.key)
  }
}

const TOKEN_LAW = 'token storage'
function checkToken(
  _h: TokenHistory,
  trace: readonly Observation[],
  expected: (string | boolean)[]
): Verdict {
  const failed = trace.find((o) => typeof o.value === 'object')
  if (failed)
    return violation(
      failed.checkpoint,
      `production threw: ${JSON.stringify(failed.value)}`,
      TOKEN_LAW
    )
  return (
    differs(
      'get and stored',
      TOKEN_LAW,
      trace.map((o) => o.value),
      expected
    ) ?? pass
  )
}

const withActions =
  (storage: TokenHistory['storage'], actions: TokenHistory['actions']) =>
  (base: TokenHistory): TokenHistory => ({ storage, key: base.key, actions })

oracleProperty({
  id: 'api-client/token-storage',
  owns: [
    'src/utils/token-storage.ts#createCookieTokenStorage',
    'src/utils/token-storage.ts#createLocalStorageTokenStorage',
  ],
  law: {
    statement:
      'For every sequence of set and get on a cookie or localStorage token storage, get returns the ' +
      "last value set, '' after set(''), which leaves no localStorage key and no cookie behind, and " +
      "'' when the storage is unavailable (no document, with " +
      'or without window, no localStorage, or a localStorage that throws).',
    authority:
      'src/tests/token-storage.spec.ts (round trip, SSR-safe) and the comment on safeLocalStorage ' +
      '(Android WebViews expose null, blocked storage throws SecurityError); approved by Jose Angel ' +
      "(GitHub j8seangel), 2026-12-16. Decision by Jose Angel (GitHub j8seangel), 2026-12-16: set('') " +
      'leaves no key (localStorage) and no cookie behind.',
    limits:
      'Lone surrogates are not set. jsdom stands in for the cookie jar and localStorage. ' +
      'getTokenExpiry is not owned: no approved law covers it.',
  },
  histories: {
    arbitrary: tokenHistoryArb,
    states: ['cleared', 'reserved token', 'ssr', 'blocked'],
    runs: 100,
    fixedSeeds: [20261215],
    constructed: [
      {
        name: 'cleared cookie',
        enters: ['cleared'],
        build: withActions({ k: 'cookie', env: 'browser' }, [
          { k: 'set', v: 'abc.X' },
          { k: 'set', v: '' },
          { k: 'get' },
        ]),
      },
      {
        name: 'cleared local',
        enters: ['cleared'],
        build: withActions({ k: 'local', env: 'browser' }, [
          { k: 'set', v: 'abc.X' },
          { k: 'set', v: '' },
          { k: 'get' },
        ]),
      },
      {
        name: 'reserved token',
        enters: ['reserved token'],
        build: withActions({ k: 'cookie', env: 'browser' }, [
          { k: 'set', v: '5%;é' },
          { k: 'get' },
        ]),
      },
      {
        name: 'server cookie',
        enters: ['ssr'],
        build: withActions({ k: 'cookie', env: 'ssr' }, [{ k: 'set', v: 'abc' }, { k: 'get' }]),
      },
      {
        name: 'no localStorage',
        enters: ['ssr'],
        build: withActions({ k: 'local', env: 'ssr' }, [{ k: 'set', v: 'abc' }, { k: 'get' }]),
      },
      {
        name: 'blocked localStorage',
        enters: ['blocked'],
        build: withActions({ k: 'local', env: 'blocked' }, [
          { k: 'set', v: 'abc' },
          { k: 'get' },
          { k: 'set', v: '' },
        ]),
      },
      {
        name: 'no document',
        enters: ['blocked'],
        build: withActions({ k: 'cookie', env: 'blocked' }, [
          { k: 'set', v: 'abc' },
          { k: 'get' },
          { k: 'set', v: '' },
        ]),
      },
    ],
  },
  model: modelToken,
  reached: function* (h) {
    if (h.storage.env === 'ssr') yield 'ssr'
    if (h.storage.env === 'blocked') yield 'blocked'
    const firstGetAfter = (i: number) => h.actions.slice(i + 1).some((a) => a.k === 'get')
    for (const [i, a] of h.actions.entries()) {
      if (a.k !== 'set' || h.storage.env !== 'browser' || !firstGetAfter(i)) continue
      if (a.v === '' && h.actions.slice(0, i).some((p) => p.k === 'set' && p.v)) yield 'cleared'
      if (h.storage.k === 'cookie' && /[%;]/.test(a.v)) yield 'reserved token'
    }
  },
  driver: driveToken,
  check: checkToken,
  calibrations: [
    {
      name: 'cleared token kept',
      law: TOKEN_LAW,
      history: { constructed: 'cleared cookie' },
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 'abc.X' })),
    },
    {
      name: 'cleared cookie left behind empty',
      law: TOKEN_LAW,
      history: { constructed: 'cleared cookie' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'stored' ? { ...o, value: true } : o)),
    },
  ],
})

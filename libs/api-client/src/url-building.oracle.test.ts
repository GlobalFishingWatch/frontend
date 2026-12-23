/*
This oracle owns the URLs the API client builds and reads: the request URL `generateUrl` returns,
the four auth URLs, the query parameter `getURLParameterByName` reads, and which URLs
`isVisualizationRateLimitedUrl` and `getRateLimitDataset` treat as rate limited. It owns those
methods of `GFW_API_CLASS` in `src/api-client.ts` and those functions in `src/utils/url.ts` and
`src/utils/rate-limit.ts`.

```ts
generateUrl('/datasets', { absolute: true })       // → 'https://api.example.com/v3/datasets'
generateUrl('/v3/auth/me')                          // → '/v3/auth/me': no second prefix
generateUrl('HTTP://cdn/x'), generateUrl('//cdn/x') // → unchanged: absolute URLs
getRegisterUrl(cb, { locale: 'es&x=1' })            // → searchParams give back cb, 'es&x=1', 'gfw'
getURLParameterByName('t', 'https://a/?t=%E0%A4%A') // → '\uFFFD%A', as URLSearchParams reads it
isVisualizationRateLimitedUrl('/v3/vessels/a/tracks/?x=1') // → true; '/v3/events' → false
getRateLimitDataset('/v3/vessels/a/tracks?datasets[]=b&datasets[]=c') // → 'b'
```

Why does `/v3/x?next=/vessels/a/tracks` count as a tracks URL, and `?a.b=` answer for `aXb`? A
regular expression run over the whole URL string sees the query and the hash as path, and a
parameter name pasted into a pattern matches more than itself. Each of these functions reads
one part of a URL: the path (everything before the first `?` or `#`), or the query's decoded
name/value pairs; the hash never counts.

- version prefix: for every path `p` that starts with `/` and does not start with `/v3/`,
  `generateUrl(p)` is `/${version}${p}`, or `p` when the version is `''`; a `/v3/…` path is
  kept whatever the version; `absolute: true` puts `baseUrl` in front. A URL whose scheme is
  `http(s)://` in any case, or that starts with `//`, comes back unchanged. The version is the
  call's `version` option, else the client's.
- auth URLs carry their parameters: for every callback, client and locale, the query of
  `getLoginUrl`, `getRegisterUrl`, `getSettingsUrl` and `getLogoutSessionUrl` decodes to exactly
  `client` (default `gfw`), `locale` (the given one, else the stored `i18nextLng`, else `en`),
  `callback` (not on logout) and `hideHeader=true` (login, when asked), at
  `baseUrl/v3/auth[/registration|/settings|/logout-session]`.
- query parameter read: for every URL and name, `getURLParameterByName(name, url)` (and, with no
  URL, `window.location.href`) is `new URL(url).searchParams.get(name)`, the first value, and
  never throws; a string that is not a URL has no parameter (`null`).
- rate-limited URL: for every URL, `isVisualizationRateLimitedUrl` is true iff its path ends in
  `/vessels/<id>/tracks` or `/vessels/<id>/tracks/`; events URLs are not limited.
- rate-limit dataset: `getRateLimitDataset(url)` is the decoded `dataset` when it is not empty,
  else the first item of `datasets` (`datasets[0]`, `datasets[]`, repeated `datasets`, or the
  first comma-separated item), else `undefined`.

Authority: `src/tests/client.spec.ts` "generateUrl", "getLoginUrl" and "getRegisterUrl" tests;
decisions by Jose Angel (GitHub j8seangel), 2026-12-16: `getRegisterUrl` encodes `locale` like
the other auth URLs; callers pass paths that start with `/`; a scheme is matched in any case and
`//host` URLs are absolute; `getURLParameterByName` never throws and equals
`new URL(url).searchParams.get(name)`; only `GET …/vessels/:vesselId/tracks` is rate limited
(api-vessels `tracks.module.ts`, Express non-strict routing accepts the trailing slash) and its
dataset is `dataset`, else the first of `datasets` (api `load-dataset.middleware.ts`, which
tests each with `if (req.query[…])`, so an empty value is absent).

How the oracle knows: every history describes a URL by its parts (segments, scheme, the
decoded name and value of each parameter, how each is spelled), and `resolve` renders the
string. The models answer from those parts, never by parsing the rendered string, so a
production parser that reads the wrong part disagrees with them. The drivers call the real
functions, record their result or the error they throw, and the checks compare it exactly; the
auth check decodes the returned query with `URLSearchParams`, as the law states.

Limits: paths that do not start with `/` are outside the version prefix law. Path case
(`/VESSELS/a/TRACKS`, which Express also routes) and percent-encoded path segments are not
generated. URLs that mix two spellings of `datasets`, or list `datasets[n]` out of index order,
and dataset ids with a comma inside an array form are not generated: the API's parse of those
(qs merging and sorting) is not stated here.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'
import { vi } from 'vitest'

import { getRateLimitDataset, isVisualizationRateLimitedUrl } from './utils/rate-limit'
import { getAccessTokenFromUrl, getURLParameterByName } from './utils/url'
import type { ApiVersion } from './api-client'
import { GFW_API_CLASS } from './api-client'

const SEED = 20261215
const BASE_URLS = ['https://api.example.com', 'http://localhost:8080/gw', ''] as const
// 'v2' is outside `ApiVersion`, as client.spec.ts "should use custom version" passes it: it
// separates the kept '/v3/' prefix from the version in use
const VERSIONS: ApiVersion[] = ['', 'v3', 'v2' as ApiVersion]

/** The first `max` code points of `text`, so a constructed string stays inside its arbitrary */
const fit = (text: string, max: number) => [...text].slice(0, max).join('')

/** The value a driver saw: a result, or the message of what production threw */
const attempt = <T>(call: () => T): T | { thrown: string } => {
  try {
    return call()
  } catch (error) {
    return { thrown: error instanceof Error ? error.message : String(error) }
  }
}

const exact =
  <P>(law: string, checkpoint: string) =>
  (_plan: P, observations: readonly Observation[], expected: unknown): Verdict =>
    differs(
      checkpoint,
      law,
      observations.find((o) => o.checkpoint === checkpoint)?.value,
      expected
    ) ?? pass

/** Flips the observation at `checkpoint` to a value the law never owes */
const replaceAt =
  (checkpoint: string, wrong: unknown) =>
  (trace: readonly Observation[]): readonly Observation[] =>
    trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: wrong } : o))

// ---------------------------------------------------------------------------
// version prefix: generateUrl
// ---------------------------------------------------------------------------

// A path is '/' + its segments; a first segment '' renders '//…', a protocol-relative URL.
// 'V3', 'v3x' and 'http:' are the near misses of '/v3/' and of a scheme.
const SEGMENTS = ['datasets', 'v3', 'V3', 'v3x', 'http:', '', '4wings', 'v2'] as const
const SCHEMES = ['http://', 'https://', 'HTTP://', 'Https://', 'hTtPs://'] as const
const QUERIES = ['', '?a=1', '?u=https://x.example/y'] as const

type PrefixHistory = {
  baseUrl: number
  clientVersion: number
  version: 'omit' | ApiVersion
  absolute: 'omit' | boolean
  url:
    | { k: 'path'; segments: number[]; query: number }
    | { k: 'absolute'; scheme: number; segments: number[]; query: number }
}
type PrefixPlan = {
  baseUrl: string
  clientVersion: ApiVersion
  options: { version?: ApiVersion; absolute?: boolean }
  url: string
  /** model-only: the URL is absolute by its spelling (a scheme, or '//') */
  absoluteUrl: boolean
  uppercaseScheme: boolean
  protocolRelative: boolean
  /** model-only: the path's first segment is exactly 'v3' and another segment follows */
  versioned: boolean
}

const segmentsArb = fc.array(fc.nat(SEGMENTS.length - 1), { minLength: 1, maxLength: 4 })
const prefixArb: fc.Arbitrary<PrefixHistory> = fc.record({
  baseUrl: fc.nat(BASE_URLS.length - 1),
  clientVersion: fc.nat(VERSIONS.length - 1),
  version: fc.constantFrom<'omit' | ApiVersion>('omit', ...VERSIONS),
  absolute: fc.constantFrom<'omit' | boolean>('omit', false, true),
  url: fc.oneof(
    fc.record({
      k: fc.constant('path' as const),
      segments: segmentsArb,
      query: fc.nat(QUERIES.length - 1),
    }),
    fc.record({
      k: fc.constant('absolute' as const),
      scheme: fc.nat(SCHEMES.length - 1),
      segments: segmentsArb,
      query: fc.nat(QUERIES.length - 1),
    })
  ),
})

function resolvePrefix(h: PrefixHistory): PrefixPlan {
  const segments = h.url.segments.map((i) => SEGMENTS[i])
  const path = `/${segments.join('/')}${QUERIES[h.url.query]}`
  const scheme = h.url.k === 'absolute' ? SCHEMES[h.url.scheme] : ''
  const protocolRelative = h.url.k === 'path' && segments[0] === '' && segments.length > 1
  return {
    baseUrl: BASE_URLS[h.baseUrl],
    clientVersion: VERSIONS[h.clientVersion],
    options: {
      ...(h.version !== 'omit' && { version: h.version }),
      ...(h.absolute !== 'omit' && { absolute: h.absolute }),
    },
    url: h.url.k === 'absolute' ? `${scheme}h.example${path}` : path,
    absoluteUrl: h.url.k === 'absolute' || protocolRelative,
    uppercaseScheme: /[A-Z]/.test(scheme),
    protocolRelative,
    versioned: h.url.k === 'path' && segments[0] === 'v3' && segments.length > 1,
  }
}

/** version prefix: absolute URLs unchanged; '/v3/…' kept; else '/<version>' unless '' */
function modelPrefix(plan: PrefixPlan): string {
  if (plan.absoluteUrl) return plan.url
  const version = plan.options.version ?? plan.clientVersion
  const path = plan.versioned || version === '' ? plan.url : `/${version}${plan.url}`
  return plan.options.absolute ? `${plan.baseUrl}${path}` : path
}

const prefixStates = [
  'absolute url',
  'uppercase scheme',
  'protocol-relative url',
  'versioned path',
  'prefixed path',
  'empty version',
  'absolute option',
  'versioned path under another version',
] as const

oracleProperty({
  id: 'url-building/version-prefix',
  law: {
    statement:
      "For every path starting with '/' and not with '/v3/', generateUrl(p) is `/${version}${p}` (p when the version is ''), a '/v3/' path is kept, and absolute: true puts baseUrl in front; a URL whose scheme is http(s):// in any case, or that starts with '//', is returned unchanged.",
    authority:
      'src/tests/client.spec.ts "generateUrl" tests. Decision by Jose Angel (GitHub j8seangel), 2026-12-16: callers pass a path that starts with `/`; absolute URL detection is case-insensitive on the scheme and `//host` URLs are absolute.',
    limits:
      "Paths that do not start with '/' ('datasets', 'v3/x') are outside the law. Schemes other than http(s) are not generated.",
  },
  owns: ['src/api-client.ts#GFW_API_CLASS.generateUrl', 'src/utils/url.ts#isUrlAbsolute'],
  histories: {
    arbitrary: prefixArb,
    runs: 100,
    fixedSeeds: [SEED],
    states: [...prefixStates],
    constructed: [
      {
        name: 'absolute url',
        enters: ['absolute url'],
        build: (b): PrefixHistory => ({ ...b, url: { ...b.url, k: 'absolute', scheme: 1 } }),
      },
      {
        name: 'uppercase scheme',
        enters: ['absolute url', 'uppercase scheme'],
        build: (b): PrefixHistory => ({ ...b, url: { ...b.url, k: 'absolute', scheme: 2 } }),
      },
      {
        name: 'protocol-relative url',
        enters: ['absolute url', 'protocol-relative url'],
        build: (b): PrefixHistory => ({
          ...b,
          url: { k: 'path', segments: [5, ...b.url.segments.slice(0, 3)], query: b.url.query },
        }),
      },
      {
        name: 'versioned path',
        enters: ['versioned path'],
        build: (b): PrefixHistory => ({
          ...b,
          url: { k: 'path', segments: [1, ...b.url.segments.slice(0, 3)], query: b.url.query },
        }),
      },
      {
        name: 'prefixed path',
        enters: ['prefixed path'],
        build: (b): PrefixHistory => ({
          ...b,
          version: 'v3',
          url: { k: 'path', segments: [0, ...b.url.segments.slice(0, 3)], query: b.url.query },
        }),
      },
      {
        name: 'empty version',
        enters: ['empty version'],
        build: (b): PrefixHistory => ({
          ...b,
          version: '',
          url: { k: 'path', segments: [0, ...b.url.segments.slice(0, 3)], query: b.url.query },
        }),
      },
      {
        name: 'absolute option',
        enters: ['absolute option', 'prefixed path'],
        build: (b): PrefixHistory => ({
          ...b,
          baseUrl: 0,
          version: 'v3',
          absolute: true,
          url: { k: 'path', segments: [0, ...b.url.segments.slice(0, 3)], query: b.url.query },
        }),
      },
      {
        name: 'versioned path under another version',
        enters: ['versioned path', 'versioned path under another version'],
        build: (b): PrefixHistory => ({
          ...b,
          version: VERSIONS[2],
          url: { k: 'path', segments: [1, ...b.url.segments.slice(0, 3)], query: b.url.query },
        }),
      },
    ],
  },
  resolve: resolvePrefix,
  model: modelPrefix,
  reached: (plan) => {
    const version = plan.options.version ?? plan.clientVersion
    return [
      plan.absoluteUrl && 'absolute url',
      plan.uppercaseScheme && 'uppercase scheme',
      plan.protocolRelative && 'protocol-relative url',
      !plan.absoluteUrl && plan.versioned && 'versioned path',
      !plan.absoluteUrl && !plan.versioned && version !== '' && 'prefixed path',
      !plan.absoluteUrl && !plan.versioned && version === '' && 'empty version',
      !plan.absoluteUrl && plan.options.absolute === true && 'absolute option',
      !plan.absoluteUrl &&
        plan.versioned &&
        version !== '' &&
        version !== 'v3' &&
        'versioned path under another version',
    ].filter((s): s is string => typeof s === 'string')
  },
  // The real client, built with the history's baseUrl and version; one call per history.
  driver: (plan, observe) => {
    const client = new GFW_API_CLASS({
      debug: false,
      baseUrl: plan.baseUrl,
      version: plan.clientVersion,
    })
    observe(
      'url',
      attempt(() =>
        Object.keys(plan.options).length
          ? client.generateUrl(plan.url, plan.options)
          : client.generateUrl(plan.url)
      )
    )
  },
  check: exact<PrefixPlan>('version prefix', 'url'),
  calibrations: [
    {
      name: 'a versioned path prefixed again',
      law: 'version prefix',
      history: { constructed: 'versioned path' },
      corrupt: (trace, plan) => replaceAt('url', `/v3${plan.url}`)(trace),
    },
    {
      name: 'an uppercase scheme treated as a path',
      law: 'version prefix',
      history: { constructed: 'uppercase scheme' },
      corrupt: (trace, plan) => replaceAt('url', `/v3${plan.url}`)(trace),
    },
  ],
})

// ---------------------------------------------------------------------------
// auth URLs carry their parameters
// ---------------------------------------------------------------------------

const AUTH_METHODS = ['login', 'register', 'settings', 'logout'] as const
const AUTH_PATHS = {
  login: '',
  register: '/registration',
  settings: '/settings',
  logout: '/logout-session',
}
const RESERVED = ['&', '=', '#', '+', '%', '?', ' '] as const
// One code point per unit: the reserved characters of a query, or any code point but a lone surrogate
const textArb = (opts: { minLength?: number } = {}) =>
  fc.string({
    unit: fc.oneof(
      fc.constantFrom(...RESERVED),
      fc.string({ unit: 'binary', minLength: 1, maxLength: 1 })
    ),
    maxLength: 8,
    ...opts,
  })
const STORAGE = ['value', 'empty', 'missing', 'null', 'throws'] as const

type AuthHistory = {
  method: number
  baseUrl: number
  clientVersion: number
  callback: string
  client: { given: boolean; text: string }
  locale: { given: boolean; text: string }
  hideHeader: 'omit' | boolean
  storage: number
  stored: string
}
type AuthPlan = {
  method: (typeof AUTH_METHODS)[number]
  baseUrl: string
  clientVersion: ApiVersion
  callback: string
  options: { client?: string; locale?: string; hideHeader?: boolean }
  storage: (typeof STORAGE)[number]
  stored: string
}
type AuthExpected = { path: string; params: [string, string][] }

const authArb: fc.Arbitrary<AuthHistory> = fc.record({
  method: fc.nat(AUTH_METHODS.length - 1),
  baseUrl: fc.nat(1),
  clientVersion: fc.nat(VERSIONS.length - 1),
  callback: textArb(),
  client: fc.record({ given: fc.boolean(), text: textArb() }),
  locale: fc.record({ given: fc.boolean(), text: textArb() }),
  hideHeader: fc.constantFrom<'omit' | boolean>('omit', false, true),
  storage: fc.nat(STORAGE.length - 1),
  stored: textArb({ minLength: 1 }),
})

function resolveAuth(h: AuthHistory): AuthPlan {
  const method = AUTH_METHODS[h.method]
  return {
    method,
    baseUrl: BASE_URLS[h.baseUrl],
    clientVersion: VERSIONS[h.clientVersion],
    callback: h.callback,
    options: {
      ...(h.client.given && { client: h.client.text }),
      ...(h.locale.given && { locale: h.locale.text }),
      ...(method === 'login' && h.hideHeader !== 'omit' && { hideHeader: h.hideHeader }),
    },
    storage: STORAGE[h.storage],
    stored: h.stored,
  }
}

/** The stored i18nextLng the client can read: none when storage is missing, null or throws */
const storedLocale = (plan: AuthPlan) =>
  plan.storage === 'value' ? plan.stored : plan.storage === 'empty' ? '' : null

/** auth URLs: the path under /v3/auth, and exactly these decoded parameters, sorted by name */
function modelAuth(plan: AuthPlan): AuthExpected {
  const params: [string, string][] = [
    ['client', plan.options.client ?? 'gfw'],
    ['locale', plan.options.locale || storedLocale(plan) || 'en'],
  ]
  if (plan.method !== 'logout') params.push(['callback', plan.callback])
  if (plan.options.hideHeader) params.push(['hideHeader', 'true'])
  return {
    path: `${plan.baseUrl}/v3/auth${AUTH_PATHS[plan.method]}`,
    params: params.sort(([a], [b]) => a.localeCompare(b)),
  }
}

const hasReserved = (text: string | undefined) =>
  text !== undefined && RESERVED.some((c) => text.includes(c))

const authStates = [
  'locale given',
  'stored locale',
  'en fallback',
  'unavailable storage',
  'reserved characters in register locale',
  'reserved characters in register client',
  'hidden header',
] as const

oracleProperty({
  id: 'url-building/auth-urls',
  law: {
    statement:
      'For every callback, client and locale, the query of getLoginUrl, getRegisterUrl, getSettingsUrl and getLogoutSessionUrl decodes to exactly client (default gfw), locale (given, else the stored i18nextLng, else en), callback (not on logout) and hideHeader=true (login, when asked), at baseUrl/v3/auth plus the method path.',
    authority:
      'src/tests/client.spec.ts "getLoginUrl" and "getRegisterUrl" tests (callback, client, the stored locale and the en fallback). Decision by Jose Angel (GitHub j8seangel), 2026-12-16: getRegisterUrl encodes locale like the other auth URLs.',
    limits:
      'The order of the parameters is not part of the law. The stored locale is read through localStorage only (cookies are not involved).',
  },
  owns: [
    'src/api-client.ts#GFW_API_CLASS.getLoginUrl',
    'src/api-client.ts#GFW_API_CLASS.getRegisterUrl',
    'src/api-client.ts#GFW_API_CLASS.getSettingsUrl',
    'src/api-client.ts#GFW_API_CLASS.getLogoutSessionUrl',
  ],
  histories: {
    arbitrary: authArb,
    runs: 100,
    fixedSeeds: [SEED],
    states: [...authStates],
    constructed: [
      {
        name: 'locale given',
        enters: ['locale given'],
        build: (b): AuthHistory => ({
          ...b,
          locale: { given: true, text: fit(`es${b.locale.text}`, 8) },
        }),
      },
      {
        name: 'stored locale',
        enters: ['stored locale'],
        build: (b): AuthHistory => ({ ...b, locale: { given: true, text: '' }, storage: 0 }),
      },
      {
        name: 'en fallback',
        enters: ['en fallback'],
        build: (b): AuthHistory => ({ ...b, locale: { given: false, text: '' }, storage: 1 }),
      },
      {
        name: 'unavailable storage',
        enters: ['en fallback', 'unavailable storage'],
        build: (b): AuthHistory => ({ ...b, locale: { given: false, text: '' }, storage: 4 }),
      },
      {
        name: 'reserved characters in register locale',
        enters: ['locale given', 'reserved characters in register locale'],
        build: (b): AuthHistory => ({
          ...b,
          method: 1,
          locale: { given: true, text: fit(`es&x=1${b.locale.text}`, 8) },
        }),
      },
      {
        name: 'reserved characters in register client',
        enters: ['reserved characters in register client'],
        build: (b): AuthHistory => ({
          ...b,
          method: 1,
          client: { given: true, text: fit(`a b&l=#${b.client.text}`, 8) },
        }),
      },
      {
        name: 'hidden header',
        enters: ['hidden header'],
        build: (b): AuthHistory => ({ ...b, method: 0, hideHeader: true }),
      },
    ],
  },
  resolve: resolveAuth,
  model: modelAuth,
  reached: (plan) =>
    [
      plan.options.locale && 'locale given',
      !plan.options.locale && storedLocale(plan) && 'stored locale',
      !plan.options.locale && !storedLocale(plan) && 'en fallback',
      (plan.storage === 'null' || plan.storage === 'throws') && 'unavailable storage',
      plan.method === 'register' &&
        hasReserved(plan.options.locale) &&
        'reserved characters in register locale',
      plan.method === 'register' &&
        hasReserved(plan.options.client) &&
        'reserved characters in register client',
      plan.options.hideHeader && 'hidden header',
    ].filter((s): s is string => typeof s === 'string' && s !== ''),
  // localStorage is stubbed for the one call: a store holding i18nextLng, an empty one, a missing
  // key, a null localStorage (Android WebViews) or one whose access throws (blocked storage).
  driver: (plan, observe) => {
    const storage =
      plan.storage === 'null'
        ? null
        : {
            getItem: (key: string) => {
              if (plan.storage === 'throws') throw new Error('SecurityError')
              return key === 'i18nextLng' ? storedLocale(plan) : null
            },
            setItem: () => undefined,
            removeItem: () => undefined,
          }
    vi.stubGlobal('localStorage', storage)
    try {
      const client = new GFW_API_CLASS({
        debug: false,
        baseUrl: plan.baseUrl,
        version: plan.clientVersion,
      })
      const { hideHeader, ...options } = plan.options
      const url = attempt(() =>
        plan.method === 'login'
          ? client.getLoginUrl(plan.callback, { ...options, hideHeader })
          : plan.method === 'register'
            ? client.getRegisterUrl(plan.callback, options)
            : plan.method === 'settings'
              ? client.getSettingsUrl(plan.callback, options)
              : client.getLogoutSessionUrl(options)
      )
      observe('url', url)
    } finally {
      vi.unstubAllGlobals()
    }
  },
  // Decodes the returned URL the way the law reads it: the text before '?' is the path, and the
  // query's pairs, sorted by name, are compared with the owed ones.
  check: (_plan, observations, expected) => {
    const url = observations.find((o) => o.checkpoint === 'url')?.value
    if (typeof url !== 'string')
      return violation('url', `no URL was returned: ${JSON.stringify(url)}`, 'auth urls')
    const at = url.indexOf('?')
    const actual: AuthExpected = {
      path: at < 0 ? url : url.slice(0, at),
      params: [...new URLSearchParams(at < 0 ? '' : url.slice(at + 1))].sort(([a], [b]) =>
        a.localeCompare(b)
      ),
    }
    return differs('url', 'auth urls', actual, expected) ?? pass
  },
  calibrations: [
    {
      name: 'an unencoded locale',
      law: 'auth urls',
      history: { constructed: 'reserved characters in register locale' },
      corrupt: (trace, plan) =>
        trace.map((o) =>
          o.checkpoint === 'url' && typeof o.value === 'string'
            ? {
                ...o,
                value: o.value.replace(/locale=[^&]*/, `locale=${plan.options.locale ?? ''}`),
              }
            : o
        ),
    },
  ],
})

// ---------------------------------------------------------------------------
// query parameter read: getURLParameterByName
// ---------------------------------------------------------------------------

// Each spelling with the name URLSearchParams decodes it to. 'a.b' and 'aXb' are a regular
// expression and a string it matches; 'a%5B%5D' and 'a[]' are two spellings of one name.
const NAMES = [
  { raw: 'a', name: 'a' },
  { raw: 'aXb', name: 'aXb' },
  { raw: 'a.b', name: 'a.b' },
  { raw: 'access-token', name: 'access-token' },
  { raw: 'x+y', name: 'x y' },
  { raw: 'a%5B%5D', name: 'a[]' },
  { raw: 'a[]', name: 'a[]' },
  { raw: '%C3%A9', name: 'é' },
  { raw: 't', name: 't' },
] as const
const QUERY_NAMES = [...new Set([...NAMES.map((n) => n.name), 'b', 'access'])]
// Raw value tokens and what the WHATWG URL parser decodes each to. None ends in a hex digit
// or starts with one, so two tokens never form an escape together; malformed ones are kept.
const TOKENS = [
  { raw: 'x', value: 'x' },
  { raw: '+', value: ' ' },
  { raw: '%20', value: ' ' },
  { raw: '%C3%A9', value: 'é' },
  { raw: '=', value: '=' },
  { raw: '%', value: '%' },
  { raw: '%zz', value: '%zz' },
  { raw: '%E0%A4%A', value: '\uFFFD%A' },
] as const
const MALFORMED = new Set([5, 6, 7])
const LOCATION = 'http://localhost:3000/'
const PARAM_BASES = ['https://a.example/', 'http://localhost:3000/p/q', '', 'not a url'] as const
const HASHES = ['', '#', '#a=9', '#?t=9&a=9&b=9', '#t=%E0'] as const

type ParamHistory = {
  base: number
  location: boolean
  params: {
    name: number
    value: { enc: 'search-params'; text: string } | { enc: 'raw'; tokens: number[] }
    equals: boolean
  }[]
  hash: number
  query: number
}
type ParamPlan = {
  url: string
  location: boolean
  /** model-only: the decoded pairs in URL order, and whether the URL parses at all */
  pairs: { name: string; value: string; malformed: boolean; raw: string }[]
  isUrl: boolean
  hash: string
  query: string
}

const paramArb: fc.Arbitrary<ParamHistory> = fc.record({
  base: fc.nat(PARAM_BASES.length - 1),
  location: fc.boolean(),
  params: fc.array(
    fc.record({
      name: fc.nat(NAMES.length - 1),
      value: fc.oneof(
        fc.record({ enc: fc.constant('search-params' as const), text: textArb() }),
        fc.record({
          enc: fc.constant('raw' as const),
          tokens: fc.array(fc.nat(TOKENS.length - 1), { maxLength: 4 }),
        })
      ),
      equals: fc.boolean(),
    }),
    { maxLength: 4 }
  ),
  hash: fc.nat(HASHES.length - 1),
  query: fc.nat(QUERY_NAMES.length - 1),
})

function resolveParam(h: ParamHistory): ParamPlan {
  // Reading window.location needs a URL of the test page's origin
  const base = h.location ? LOCATION : PARAM_BASES[h.base]
  const pairs = h.params.map(({ name, value, equals }) => {
    const spelling = NAMES[name]
    const [raw, decoded, malformed] =
      value.enc === 'search-params'
        ? // URLSearchParams spells the name and the value
          [new URLSearchParams([[spelling.name, value.text]]).toString(), value.text, false]
        : [
            `${spelling.raw}=${value.tokens.map((t) => TOKENS[t].raw).join('')}`,
            value.tokens.map((t) => TOKENS[t].value).join(''),
            value.tokens.some((t) => MALFORMED.has(t)),
          ]
    // An empty value may be written without '=': `?a` reads as ''
    const text = !equals && decoded === '' && raw.endsWith('=') ? raw.slice(0, -1) : raw
    return { name: spelling.name, value: decoded, malformed, raw: text }
  })
  const search = pairs.length ? `?${pairs.map((p) => p.raw).join('&')}` : ''
  return {
    url: `${base}${search}${HASHES[h.hash]}`,
    location: h.location,
    pairs,
    isUrl: base.includes('://'),
    hash: HASHES[h.hash],
    query: QUERY_NAMES[h.query],
  }
}

/** query parameter read: the first pair of that decoded name, or null; a non-URL has none */
const lookup = (plan: ParamPlan, name: string) =>
  plan.isUrl ? (plan.pairs.find((p) => p.name === name)?.value ?? null) : null

const modelParam = (plan: ParamPlan) => ({
  value: lookup(plan, plan.query),
  accessToken: plan.location ? lookup(plan, 'access-token') : 'not read',
})

const paramStates = [
  'parameter found',
  'parameter missing',
  'malformed escape',
  'pattern-like name',
  'name only in hash',
  'read from location',
  'not a url',
] as const

oracleProperty({
  id: 'url-building/query-parameter',
  law: {
    statement:
      'For every URL and name, getURLParameterByName(name, url), and with no URL window.location.href, is new URL(url).searchParams.get(name): the first value of that decoded name, or null, and it never throws; a string that is not a URL has no parameter (null). getAccessTokenFromUrl() is the same read of access-token.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-16: getURLParameterByName never throws; it equals new URL(url).searchParams.get(name). The decoding of each token follows the WHATWG URL standard (application/x-www-form-urlencoded parsing).',
    limits:
      'A string that is not a URL returning null is this oracle\'s reading of "never throws". Values are drawn from the listed raw tokens and from strings URLSearchParams encodes; raw text that would form an escape across two tokens is not generated.',
  },
  owns: ['src/utils/url.ts#getURLParameterByName', 'src/utils/url.ts#getAccessTokenFromUrl'],
  histories: {
    arbitrary: paramArb,
    runs: 100,
    fixedSeeds: [SEED],
    states: [...paramStates],
    constructed: [
      {
        name: 'parameter found',
        enters: ['parameter found'],
        build: (b): ParamHistory => ({
          ...b,
          base: 0,
          query: QUERY_NAMES.indexOf('a'),
          params: [
            ...b.params.slice(0, 3),
            { name: 0, value: { enc: 'search-params', text: 'v' }, equals: true },
          ],
        }),
      },
      {
        name: 'parameter missing',
        enters: ['parameter missing'],
        build: (b): ParamHistory => ({ ...b, base: 0, query: QUERY_NAMES.indexOf('b') }),
      },
      {
        name: 'malformed escape',
        enters: ['parameter found', 'malformed escape'],
        build: (b): ParamHistory => ({
          ...b,
          base: 0,
          query: QUERY_NAMES.indexOf('t'),
          params: [
            { name: 8, value: { enc: 'raw', tokens: [7, 0] }, equals: true },
            ...b.params.slice(0, 3),
          ],
        }),
      },
      {
        name: 'pattern-like name',
        enters: ['parameter missing', 'pattern-like name'],
        build: (b): ParamHistory => ({
          ...b,
          base: 0,
          query: QUERY_NAMES.indexOf('a.b'),
          params: [
            { name: 1, value: { enc: 'search-params', text: '1' }, equals: true },
            ...b.params.filter((p) => p.name !== 2).slice(0, 3),
          ],
        }),
      },
      {
        name: 'name only in hash',
        enters: ['parameter missing', 'name only in hash'],
        build: (b): ParamHistory => ({
          ...b,
          base: 0,
          hash: 3,
          query: QUERY_NAMES.indexOf('b'),
        }),
      },
      {
        name: 'read from location',
        enters: ['read from location'],
        build: (b): ParamHistory => ({
          ...b,
          location: true,
          params: [
            ...b.params.slice(0, 3),
            { name: 3, value: { enc: 'search-params', text: 'tok' }, equals: true },
          ],
        }),
      },
      {
        name: 'not a url',
        enters: ['not a url'],
        build: (b): ParamHistory => ({
          ...b,
          location: false,
          base: 2,
          params: [
            { name: 0, value: { enc: 'search-params', text: '1' }, equals: true },
            ...b.params.slice(0, 3),
          ],
          query: QUERY_NAMES.indexOf('a'),
        }),
      },
    ],
  },
  resolve: resolveParam,
  model: modelParam,
  reached: (plan) => {
    const found = plan.isUrl && plan.pairs.find((p) => p.name === plan.query)
    return [
      found && 'parameter found',
      plan.isUrl && !found && 'parameter missing',
      found && found.malformed && 'malformed escape',
      plan.query === 'a.b' &&
        !found &&
        plan.pairs.some((p) => p.name === 'aXb') &&
        'pattern-like name',
      plan.isUrl && !found && plan.hash.includes(`${plan.query}=`) && 'name only in hash',
      plan.location && 'read from location',
      !plan.isUrl && 'not a url',
    ].filter((s): s is string => typeof s === 'string')
  },
  // With `location`, the URL becomes the test page's own (same origin, so history.replaceState
  // accepts it) and both functions read window.location.href; the page URL is put back after.
  driver: (plan, observe) => {
    if (!plan.location) {
      observe(
        'value',
        attempt(() => getURLParameterByName(plan.query, plan.url))
      )
      observe('accessToken', 'not read')
      return
    }
    const before = window.location.href
    if (window.location.origin !== new URL(LOCATION).origin)
      throw new Error(`the test page is ${before}, not ${LOCATION}`)
    window.history.replaceState(null, '', plan.url)
    try {
      observe(
        'value',
        attempt(() => getURLParameterByName(plan.query))
      )
      observe(
        'accessToken',
        attempt(() => getAccessTokenFromUrl())
      )
    } finally {
      window.history.replaceState(null, '', before)
    }
  },
  check: (_plan, observations, expected) =>
    differs(
      'value',
      'query parameter read',
      observations.find((o) => o.checkpoint === 'value')?.value,
      expected.value
    ) ??
    differs(
      'accessToken',
      'query parameter read',
      observations.find((o) => o.checkpoint === 'accessToken')?.value,
      expected.accessToken
    ) ??
    pass,
  calibrations: [
    {
      name: 'a pattern-matched name',
      law: 'query parameter read',
      history: { constructed: 'pattern-like name' },
      corrupt: replaceAt('value', '1'),
    },
    {
      name: 'a throw on a malformed escape',
      law: 'query parameter read',
      history: { constructed: 'malformed escape' },
      corrupt: replaceAt('value', { thrown: 'URI malformed' }),
    },
  ],
})

// ---------------------------------------------------------------------------
// rate-limited URL: isVisualizationRateLimitedUrl
// ---------------------------------------------------------------------------

const ORIGINS = ['', 'https://gw.org', 'http://localhost:8080/gw'] as const
const PREFIX_SEGMENTS = ['v3', '4wings', 'x'] as const
// 'tracks' as an id, and ids with a comma or a space, are still one path segment
const VESSEL_IDS = ['abc', 'abc,def', 'a b', 'tracks', ''] as const
const TRACK_SUFFIXES = ['', '/', '/download', 's', '/x/'] as const
const OTHER_TAILS = [
  'events',
  'events/',
  'events/stats',
  'vessels/search',
  'myvessels/a/tracks',
] as const
const RATE_QUERIES = ['', '?x=1', '?next=/vessels/a/tracks', '?a=1#/vessels/b/tracks'] as const
const RATE_HASHES = ['', '#x', '#/vessels/a/tracks', '#?/vessels/a/tracks'] as const

type RateUrlHistory = {
  origin: number
  prefix: number[]
  tail: { k: 'tracks'; id: number; suffix: number } | { k: 'other'; tail: number }
  query: number
  hash: number
}
type RateUrlPlan = {
  url: string
  /** model-only: the path's last segments are vessels, a non-empty id, tracks, maybe '/' */
  tracks: boolean
  events: boolean
  trailingSlash: boolean
  download: boolean
  decoy: boolean
}

const rateUrlArb: fc.Arbitrary<RateUrlHistory> = fc.record({
  origin: fc.nat(ORIGINS.length - 1),
  prefix: fc.array(fc.nat(PREFIX_SEGMENTS.length - 1), { maxLength: 2 }),
  tail: fc.oneof(
    fc.record({
      k: fc.constant('tracks' as const),
      id: fc.nat(VESSEL_IDS.length - 1),
      suffix: fc.nat(TRACK_SUFFIXES.length - 1),
    }),
    fc.record({ k: fc.constant('other' as const), tail: fc.nat(OTHER_TAILS.length - 1) })
  ),
  query: fc.nat(RATE_QUERIES.length - 1),
  hash: fc.nat(RATE_HASHES.length - 1),
})

function resolveRateUrl(h: RateUrlHistory): RateUrlPlan {
  const tail =
    h.tail.k === 'tracks'
      ? `vessels/${VESSEL_IDS[h.tail.id]}/tracks${TRACK_SUFFIXES[h.tail.suffix]}`
      : OTHER_TAILS[h.tail.tail]
  const path = ['', ...h.prefix.map((i) => PREFIX_SEGMENTS[i]), tail].join('/')
  const query = RATE_QUERIES[h.query]
  // A query that carries its own hash takes no second one
  const hash = query.includes('#') ? '' : RATE_HASHES[h.hash]
  const suffix = h.tail.k === 'tracks' ? TRACK_SUFFIXES[h.tail.suffix] : ''
  return {
    url: `${ORIGINS[h.origin]}${path}${query}${hash}`,
    tracks:
      h.tail.k === 'tracks' && VESSEL_IDS[h.tail.id] !== '' && (suffix === '' || suffix === '/'),
    events: h.tail.k === 'other' && OTHER_TAILS[h.tail.tail].startsWith('events'),
    trailingSlash: h.tail.k === 'tracks' && suffix === '/',
    download: h.tail.k === 'tracks' && suffix === '/download',
    decoy: /tracks/.test(query + hash),
  }
}

const rateUrlStates = [
  'tracks url',
  'trailing slash',
  'events url',
  'tracks text after the path',
  'tracks download',
] as const

oracleProperty({
  id: 'url-building/rate-limited-url',
  law: {
    statement:
      'For every URL, isVisualizationRateLimitedUrl(url) is true iff its path (the text before the first ? or #) ends in /vessels/<id>/tracks or /vessels/<id>/tracks/ with a non-empty id; events URLs are not rate limited.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-16, from api-vessels tracks.module.ts: only GET v:d/vessels/:vesselId/tracks is visualization-rate-limited (an exact Express route, so /tracks/download is not; non-strict routing accepts /tracks/); no events route has this limit.',
    limits: 'Path case (/VESSELS/a/TRACKS) and percent-encoded path segments are not generated.',
  },
  owns: ['src/utils/rate-limit.ts#isVisualizationRateLimitedUrl'],
  histories: {
    arbitrary: rateUrlArb,
    runs: 100,
    fixedSeeds: [SEED],
    states: [...rateUrlStates],
    constructed: [
      {
        name: 'tracks url',
        enters: ['tracks url'],
        build: (b): RateUrlHistory => ({ ...b, tail: { k: 'tracks', id: 0, suffix: 0 } }),
      },
      {
        name: 'trailing slash',
        enters: ['tracks url', 'trailing slash'],
        build: (b): RateUrlHistory => ({ ...b, tail: { k: 'tracks', id: 1, suffix: 1 } }),
      },
      {
        name: 'events url',
        enters: ['events url'],
        build: (b): RateUrlHistory => ({ ...b, tail: { k: 'other', tail: 0 } }),
      },
      {
        name: 'tracks text after the path',
        enters: ['tracks text after the path'],
        build: (b): RateUrlHistory => ({ ...b, tail: { k: 'other', tail: 3 }, query: 2 }),
      },
      {
        name: 'tracks download',
        enters: ['tracks download'],
        build: (b): RateUrlHistory => ({ ...b, tail: { k: 'tracks', id: 0, suffix: 2 } }),
      },
    ],
  },
  resolve: resolveRateUrl,
  model: (plan) => plan.tracks,
  reached: (plan) =>
    [
      plan.tracks && 'tracks url',
      plan.trailingSlash && 'trailing slash',
      plan.events && 'events url',
      !plan.tracks && plan.decoy && 'tracks text after the path',
      plan.download && 'tracks download',
    ].filter((s): s is string => typeof s === 'string'),
  driver: (plan, observe) => {
    observe(
      'limited',
      attempt(() => isVisualizationRateLimitedUrl(plan.url))
    )
  },
  check: exact<RateUrlPlan>('rate-limited url', 'limited'),
  calibrations: [
    {
      name: 'events limited',
      law: 'rate-limited url',
      history: { constructed: 'events url' },
      corrupt: replaceAt('limited', true),
    },
    {
      name: 'a trailing slash not limited',
      law: 'rate-limited url',
      history: { constructed: 'trailing slash' },
      corrupt: replaceAt('limited', false),
    },
  ],
})

// ---------------------------------------------------------------------------
// rate-limit dataset: getRateLimitDataset
// ---------------------------------------------------------------------------

const DATASET_URLS = ['/v3/vessels/abc/tracks', 'https://gw.org/v3/vessels/abc/tracks'] as const
const DATASETS_FORMS = [
  'none',
  'datasets[0]',
  'datasets%5B0%5D',
  'datasets[]',
  'datasets%5B%5D',
  'repeated',
  'comma',
] as const
const DATASET_HASHES = ['', '#dataset=z', '#?dataset=z&datasets=z'] as const
const NOISE = 'datasetsX=n&xdataset=n&dataset_=n'

const idArb = (minLength: number, comma: boolean) =>
  fc.string({
    unit: fc.oneof(
      fc.constantFrom('&', '=', '#', '+', '%', ' ', '[', ']', ':', '.', ...(comma ? [','] : [])),
      fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }).filter((c) => c !== ',')
    ),
    minLength,
    maxLength: 5,
  })

type DatasetHistory = {
  url: number
  dataset: { given: boolean; text: string }
  datasets: { form: number; ids: string[] }
  datasetFirst: boolean
  noise: boolean
  hash: number
}
type DatasetPlan = {
  url: string
  /** model-only: the parts the URL was built from */
  dataset: string | undefined
  form: (typeof DATASETS_FORMS)[number]
  ids: string[]
}

const datasetArb: fc.Arbitrary<DatasetHistory> = fc.record({
  url: fc.nat(DATASET_URLS.length - 1),
  dataset: fc.record({ given: fc.boolean(), text: idArb(0, true) }),
  datasets: fc.record({
    form: fc.nat(DATASETS_FORMS.length - 1),
    ids: fc.array(idArb(1, false), { maxLength: 3 }),
  }),
  datasetFirst: fc.boolean(),
  noise: fc.boolean(),
  hash: fc.nat(DATASET_HASHES.length - 1),
})

function resolveDataset(h: DatasetHistory): DatasetPlan {
  const form = DATASETS_FORMS[h.datasets.form]
  const enc = encodeURIComponent
  const ids = h.datasets.ids
  const datasets =
    form === 'none'
      ? []
      : form === 'comma'
        ? [`datasets=${ids.map(enc).join(',')}`]
        : ids.map((id, i) => {
            const key =
              form === 'repeated'
                ? 'datasets'
                : form.includes('0')
                  ? form.replace('0', String(i))
                  : form
            return `${key}=${enc(id)}`
          })
  const dataset = h.dataset.given ? [`dataset=${enc(h.dataset.text)}`] : []
  const params = [
    ...(h.noise ? [NOISE] : []),
    ...(h.datasetFirst ? [...dataset, ...datasets] : [...datasets, ...dataset]),
  ]
  return {
    url: `${DATASET_URLS[h.url]}${params.length ? `?${params.join('&')}` : ''}${DATASET_HASHES[h.hash]}`,
    dataset: h.dataset.given ? h.dataset.text : undefined,
    form,
    ids,
  }
}

/** rate-limit dataset: a non-empty dataset, else the first datasets item, else undefined */
const modelDataset = (plan: DatasetPlan) =>
  plan.dataset || (plan.form === 'none' ? undefined : plan.ids[0])

const datasetStates = [
  'dataset',
  'empty dataset',
  'dataset over datasets',
  ...DATASETS_FORMS.filter((f) => f !== 'none').map((f) => `first of ${f}`),
  'no dataset',
]

oracleProperty({
  id: 'url-building/rate-limit-dataset',
  law: {
    statement:
      'For every URL, getRateLimitDataset(url) is the decoded dataset query parameter when it is not empty, else the first item of datasets (datasets[0], datasets[], repeated datasets, or the first comma-separated item), else undefined; the hash never counts.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-16, from api load-dataset.middleware.ts: the dataset key is the datasets query (array or comma-separated string, first item), overridden by dataset when present; the middleware tests each with if (req.query[...]), so an empty value is absent.',
    limits:
      'URLs that mix two spellings of datasets, list datasets[n] out of index order, or put a comma inside an array item are not generated: the API parses those with qs merging and sorting, which this law does not state.',
  },
  owns: ['src/utils/rate-limit.ts#getRateLimitDataset'],
  histories: {
    arbitrary: datasetArb,
    runs: 100,
    fixedSeeds: [SEED],
    states: datasetStates,
    constructed: [
      {
        name: 'dataset',
        enters: ['dataset'],
        build: (b): DatasetHistory => ({
          ...b,
          dataset: { given: true, text: fit(`a,b${b.dataset.text}`, 5) },
          datasets: { form: 0, ids: b.datasets.ids },
        }),
      },
      {
        name: 'empty dataset',
        enters: ['empty dataset', 'first of datasets[0]'],
        build: (b): DatasetHistory => ({
          ...b,
          dataset: { given: true, text: '' },
          datasets: { form: 1, ids: ['first', ...b.datasets.ids.slice(0, 2)] },
        }),
      },
      {
        name: 'dataset over datasets',
        enters: ['dataset', 'dataset over datasets'],
        build: (b): DatasetHistory => ({
          ...b,
          dataset: { given: true, text: fit(`d${b.dataset.text}`, 5) },
          datasets: { form: 5, ids: ['first', ...b.datasets.ids.slice(0, 2)] },
          datasetFirst: false,
        }),
      },
      ...DATASETS_FORMS.flatMap((form, i) =>
        form === 'none'
          ? []
          : [
              {
                name: `first of ${form}`,
                enters: [`first of ${form}`],
                build: (b: DatasetHistory): DatasetHistory => ({
                  ...b,
                  dataset: { given: false, text: b.dataset.text },
                  datasets: { form: i, ids: [fit(`id${b.datasets.ids[0] ?? ''}`, 5), 'other'] },
                }),
              },
            ]
      ),
      {
        name: 'no dataset',
        enters: ['no dataset'],
        build: (b): DatasetHistory => ({
          ...b,
          dataset: { given: false, text: b.dataset.text },
          datasets: { form: 6, ids: [] },
          noise: true,
          hash: 2,
        }),
      },
    ],
  },
  resolve: resolveDataset,
  model: modelDataset,
  reached: (plan) => {
    const first = plan.form === 'none' ? undefined : plan.ids[0]
    return [
      plan.dataset && 'dataset',
      plan.dataset === '' && 'empty dataset',
      plan.dataset && first && 'dataset over datasets',
      !plan.dataset && first && `first of ${plan.form}`,
      !plan.dataset && !first && 'no dataset',
    ].filter((s): s is string => typeof s === 'string' && s !== '')
  },
  driver: (plan, observe) => {
    observe(
      'dataset',
      attempt(() => getRateLimitDataset(plan.url))
    )
  },
  check: exact<DatasetPlan>('rate-limit dataset', 'dataset'),
  calibrations: [
    {
      name: 'datasets[] ignored',
      law: 'rate-limit dataset',
      history: { constructed: 'first of datasets[]' },
      corrupt: replaceAt('dataset', undefined),
    },
    {
      name: 'an empty dataset kept',
      law: 'rate-limit dataset',
      history: { constructed: 'empty dataset' },
      corrupt: replaceAt('dataset', ''),
    },
  ],
})

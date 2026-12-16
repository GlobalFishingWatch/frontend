# Oracle proposal: `@globalfishingwatch/react-hooks`

Status: **proposal, nothing approved yet** (2026-12-15). Every law below is a _potential law_. A
maintainer must approve it, or settle the design question it depends on, before an agent writes
the oracle. When you approve one, write your name, GitHub login and the date next to it; the
oracle file records that decision as its authority.

Every finding comes with a probe: a small script that calls the real code and prints what
happens. The probes are in the appendix and can be run again. Probes only sample the design. Once
an oracle runs, it generates inputs and sequences over the whole space, and often finds more.

## Summary

| #   | Potential oracle        | Owns                                           | What the probes found                                                                                    | Priority |
| --- | ----------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------- |
| O1  | Login redirect storage  | `use-login-redirect/use-login-redirect.ts`     | 2 possible bugs: the redirect URL never round-trips; `cleanRedirectUrl` leaves the hook state stale      | High     |
| O2  | Analytics event payload | `use-analytics/use-analytics.ts`               | `value: 0`, `label: ''` and `false` are dropped; `other` overrides `category`; digits split by snakeCase | High     |
| O3  | Debounced value         | `use-debounce/use-debounce.ts`                 | Inline `options` + frequent re-renders: the value never settles                                          | Medium   |
| O4  | Login state             | `use-login/use-login.ts`                       | `error` is an `Error` object, not a string; a stale response can win                                     | Medium   |
| O5  | Render-sequence hooks   | `use-memo-compare.ts`, `use-previous.ts`       | No defect found; cheap oracle that holds the contract                                                    | Low      |
| O6  | Key listener            | `use-event-listener/use-event-key-listener.ts` | Changing `keys` is ignored (latent: every caller passes a constant today)                                | Low      |

Not proposed, with the reason:

- `useLocalStorage`, `useSessionStorage`: re-exports of `usehooks-ts`. No code of ours to own.
- `useSmallScreen` (18 callers): the interesting law is "the server snapshot agrees with the
  media query for the same width" (`initialScreenWidth <= width` vs `(max-width: Npx)`). jsdom has
  no real `matchMedia`, so a model would only restate the code. Better covered by `platform-e2e`.
- `usePrintSize`: `isPrintSupported` is hard-coded `false`, so `getPrintSize` always returns
  `'landscape'`. Nothing to hold.
- No callers anywhere in `apps/` or `libs/`: `useStateCallback`, `useTrackDependencyChanges`,
  `usePageVisibility`, `useNavigatorOnline`, `usePrintSize`. The package is published to npm, so
  outside users may exist. Consider deleting them instead of testing them. `useStateCallback`
  findings are in the appendix in case it stays.

---

## O1. Login redirect storage

**Owns:** `setRedirectUrl`, `redirectToLogin`, `setHistoryNavigation`, `getHistoryNavigation`,
`getLoginUrl` and `useLoginRedirect`. The redirect handoff: before login, the app stores where the
user was; after login, it reads it back and restores the view.

```ts
redirectToLogin() // stores location under 'CallbackUrl', navigates to getLoginUrl()
useLoginRedirect().redirectUrl // → the stored location, read under the same key
setHistoryNavigation(h)
getHistoryNavigation() // → h
```

### Finding 1 (possible bug): the redirect URL written by `redirectToLogin` is never readable by `useLoginRedirect`

**The class:** a URL stored by `setRedirectUrl` / `redirectToLogin` must come back from
`useLoginRedirect().redirectUrl` under the same key. Every URL fails. The function writes the raw
string; the hook reads it with `usehooks-ts`'s JSON deserializer, which fails on a raw URL and
returns the initial value `''` (and logs `console.error` twice).

```ts
setRedirectUrl() // localStorage.CallbackUrl = https://example.org/map/path?x=1#h
useLoginRedirect().redirectUrl // → ""   expected "https://example.org/map/path?x=1#h"
useLoginRedirect().saveRedirectUrl() // writes "\"https://...\"" (JSON-quoted): the two writers disagree
```

- **Why I think it's wrong:** both sides share `DEFAULT_CALLBACK_URL_KEY`
  (`use-login-redirect.ts:7`), and the history pair on the same keys does round-trip, because both
  of its writers use `JSON.stringify`. A real caller depends on the pair:
  `apps/port-labeler/src/features/user/user.slice.ts:57` calls `redirectToLogin()` on logout, and
  `apps/port-labeler/src/routes/routes.hook.ts:20-31` restores the workspace only
  `if (redirectUrl && …)`.
- **Why it matters:** in port-labeler, after logout and login again, the workspace the user had
  open is never restored. The same applies to any app that mixes the two writers.
- **Why the tests miss it:** the library has no tests.
- **How often:** every URL (a URL is never valid JSON). 1 of 1 probe runs.

### Finding 2 (possible bug): `cleanRedirectUrl` clears storage but the hook keeps returning the old values

**The class:** after `cleanRedirectUrl()`, the same hook instance still returns the old
`redirectUrl` and `historyNavigation`, even after a re-render. It calls `localStorage.removeItem`
directly, which bypasses the `usehooks-ts` setters, so the hook state never learns about it.

```ts
saveRedirectUrl()
saveHistoryNavigation(['/a'])
cleanRedirectUrl()
rerender()
// hook → "https://example.org/map/path?x=1#h", ["/a"]   storage → null, null
// expected hook → "", []
```

- **Why it matters:** a caller that checks `redirectUrl` again in the same mount (the
  port-labeler effect re-runs when its dependencies change) can restore the old view a second
  time.
- **How often:** every call, 1 of 1 probe runs.

### Potential laws

- **L1.1 Redirect round trip.** For every location URL and key, after any writer
  (`setRedirectUrl(key)`, `redirectToLogin(key)`, `saveRedirectUrl()` of `useLoginRedirect(key)`),
  `useLoginRedirect(key).redirectUrl` equals that URL. _Authority:_ the shared key constants
  (`use-login-redirect.ts:7-9`) and the port-labeler caller. _Probe:_ fails today (Finding 1).
- **L1.2 History round trip.** For every JSON-serializable array `h` and key, after any history
  writer (`setHistoryNavigation`, `saveHistoryNavigation`), both readers
  (`getHistoryNavigation`, `useLoginRedirect().historyNavigation`) return a value deep-equal to
  `h`. _Probe:_ holds for the sample.
- **L1.3 Clean.** For every stored state, after `cleanRedirectUrl()`, storage holds neither key,
  and the same hook instance returns `redirectUrl === ''` and `historyNavigation` deep-equal to
  `[]`. _Probe:_ fails today (Finding 2).
- **L1.4 Login URL.** For every origin, pathname, `callbackUrlParam` and `customParams`, the
  `callback` parameter of `getLoginUrl(...)` decodes to `origin + pathname + '?' + params`, where
  `params` holds `callbackUrlParam=true` (when non-empty) and every custom param, with custom
  params winning on a clash. _Authority:_ the code only (observed); needs approval.
- **L1.5 No throw.** For every valid input, none of these functions throws.

### Design questions (each is a limit until decided)

1. **Which format is canonical** for `CallbackUrl`: raw string (the plain functions) or JSON (the
   hook)? Either fixes L1.1. JSON in both writers is consistent with the history key; raw string
   needs a custom `deserializer` in the hook. Old values already in users' storage matter here.
2. **Trailing `?`:** `getLoginUrl('', {})` gives a callback ending in `…/map/path?`. Keep, or drop
   the `?` when there are no params?
3. **Current query and hash are dropped** from the callback URL (only `origin + pathname`). This
   looks intended (the stored redirect URL brings them back). Confirm.

---

## O2. Analytics event payload

**Owns:** `trackEvent` (108 calling files) and `useAnalyticsInit`. `react-ga4` is replaced by a
fake that records calls.

```ts
trackEvent({ category: 'Vessel Profile', action: 'Click Layer2 Toggle', label: '', value: 0 })
// → event('click_layer_2_toggle', { category: 'vessel_profile' })   label and value are gone
trackEvent({
  category: 'user',
  action: 'already_snake',
  value: false,
  other: { category: 'override' },
})
// → event('already_snake', { category: 'override' })
```

### Finding 3 (design question, with a real caller): falsy `value` and `label` are dropped

**The class:** `...(value && { value })` and `...(label && { label })` drop `0`, `''` and
`false`. Five callers send a count:
`apps/platform/features/_map/workspace/user/UserSection/UserSection.tsx:97,106`,
`vessel-groups/VesselGroupsSection.tsx:58`, `environmental/EnvironmentalSection.tsx:62`,
`context-areas/ContextAreaSection.tsx:43`, all `value: userDatasets.length`. A user with 0
datasets sends no `value`, so GA cannot tell "zero" from "not reported".

**Two readings:** (a) `value` is sent whenever it is not `undefined`/`null`, so 0 is a valid
count; (b) falsy means "no value" (today's behavior), and callers that need 0 must send it in
`other`.

### Finding 4 (design question): `other` overrides `category`, `label` and `value`

`other` is spread last. `other: { category: 'override' }` replaces the snake-cased category. Is
`other` allowed to override the fixed fields?

### Finding 5 (design question): `snakeCase` splits letters from digits

`es-toolkit` `snakeCase` turns `click_layer2` into `click_layer_2` and `v2_report` into
`v_2_report`. Actions built from ids (`activity_tab_toggle_${option.id}`,
`ReportActivitySubsectionSelector.tsx:108`) change spelling in GA if an id has digits. The
comment at `use-analytics.ts:64-75` says the intent is "send the category and action in
snake_case". Is an already snake-cased action meant to pass through unchanged?

### Potential laws

- **L2.1 Event name.** For every action string `a`, the event name is `snakeCase(a)`.
  _Authority:_ comment at `use-analytics.ts:64-75`. (Finding 5 decides whether the law becomes
  "is unchanged when `a` is already snake_case".)
- **L2.2 Fixed fields.** For every event, `category` is sent as `snakeCase(category)` when given;
  `label` and `value` are sent when given (Finding 3 decides what "given" means); `other`'s keys
  are sent (Finding 4 decides precedence).
- **L2.3 Never throws, never rejects unhandled.** For every input, and also when `react-ga4`
  fails to load, `trackEvent` and `setConfig` return normally and leave no unhandled rejection.
  _Authority:_ the `.catch(() => {})` on every path.
- **L2.4 One import, retried after failure.** For every sequence of concurrent calls, `react-ga4`
  is imported at most once while the import is pending or succeeded; after a failed import, the
  next call imports again. _Authority:_ comment at `use-analytics.ts:25-26`.
- **L2.5 Init.** For every combination of `googleTagManagerId` / `googleMeasurementId` /
  `debugMode` / `gtagUrl`: with neither id, `deferInit` is never called; otherwise `initialize`
  receives the GTM id first, then the GA id, with `gtagUrl` only when GTM is set and
  `debug_mode: 1` only in debug mode. `initialized` turns true only after `initialize` ran.
  If the cancel function runs (unmount, or a config change) before `init` resolves, `initialize`
  is not called for that config. _Authority:_ JSDoc on `deferInit` (`use-analytics.ts:91`).

---

## O3. Debounced value

**Owns:** `useDebounce(value, delay, options?)` (12 calling files). Use Vitest fake timers.

```ts
// value a → b, c, d within 10 ms each, delay 40
// returned values over time: a … d   (never b or c)
```

### Finding 6 (possible bug): with an inline `options` object, re-renders restart the timer forever

**The class:** `options` is a dependency of the effect. A caller that writes
`useDebounce(v, 40, { signal })` creates a new object each render, so every re-render (even with
the same `value`) cancels and restarts the timer. If the component re-renders more often than
`delay`, the debounced value never updates.

```ts
// value 'b', parent re-renders every 15 ms for 150 ms, delay 40, inline { signal }
// → still 'a' after 150 ms; becomes 'b' only 40 ms after the re-renders stop
```

- **Why I think it's wrong:** the comment at `use-debounce.ts:19-30` says the timer is "cleared
  and restarted" when `value` changes; a re-render with the same value is not a change.
- **Why it matters:** no caller passes `options` today (grep), so it is latent. The type invites
  it, and a map component re-renders on every animation frame.
- **How often:** every history where re-renders come faster than `delay` with an inline
  `options`.

### Potential laws

- **L3.1 Settles to the last value.** For every sequence of `(value, time)` updates with a fixed
  `delay`, at every time `t` the hook returns the newest value `v` that has stayed unchanged for at
  least `delay` ms before `t`, or the initial value if there is none. No other value is ever
  returned. _Probe:_ holds without `options`.
- **L3.2 Re-renders with the same value don't move the timer.** For every history, adding
  re-renders that do not change `value` or `delay` does not change what is returned at any time.
  _Probe:_ fails with inline `options` (Finding 6).
- **L3.3 Abort freezes.** For every history, after `options.signal` aborts, the returned value
  does not change again.

### Design questions

4. When `delay` changes while a value is pending, does the timer restart with the new delay
   (today), or keep the old deadline?
5. Fix for Finding 6: depend on `options?.signal` instead of `options`, or document that
   `options` must be stable.

---

## O4. Login state

**Owns:** `useGFWLogin(APIClient)` (8 calling files). The API client is a fake whose `login`
resolves or rejects under the oracle's control.

```ts
login resolves user   → { logged: true,  loading: false, user, error: undefined }
login resolves null   → { logged: false, loading: false, user: null, error: 'no user' }
login rejects (Error) → { logged: false, loading: false, user: null, error: Error }  // typed string | undefined
```

### Finding 7 (possible bug): `error` holds an `Error` object, typed as `string | undefined`

`GFWLoginHook.error` is `string | undefined` (`use-login.ts:14`), but the reject path stores the
caught value as is (`use-login.ts:45`). A caller that renders `error` or calls string methods on
it gets `[object Object]` or a crash.

### Finding 8 (possible bug, low reach): a stale login response can win, with a contradictory state

When `APIClient` changes while a login is pending, the older response is not ignored. Probe:
client A (slow, resolves a user), then client B (resolves `null`): final state is
`{ logged: true, user: 'stale', error: 'no user' }`: logged in, with an error, from the client
that is no longer used. Reachable only when the `APIClient` argument changes; every caller found
passes a constant.

### Potential laws

- **L4.1 State shape.** For every login outcome, after it settles: `loading === false`,
  `logged === (user !== null)`, and `error` is a string exactly when `logged` is false.
- **L4.2 Last client wins.** For every sequence of `APIClient` values and response orders, the
  settled state reflects the response of the current client only.
- **L4.3 Token cleanup.** For every URL with an access token, after a successful login the token
  is removed from the URL; it is left alone when there was none.

---

## O5. Render-sequence hooks (`useMemoCompare`, `usePrevious`)

No defect found. Proposed because they are cheap, have several callers, and the contracts are
easy to break in a refactor (the effect timing in both).

- **L5.1 `useMemoCompare`.** For every sequence of values rendered, the result is the previously
  _returned_ object (same reference) when `isEqual(previousReturned, next)`, and `next` otherwise.
  _Authority:_ comment at `use-memo-compare.ts:13-21` and https://usehooks.com/useMemoCompare/.
  _Probe:_ holds.
- **L5.2 `usePrevious`.** For every sequence of rendered values, the first render returns
  `undefined` and every later render returns the value of the render before it. _Probe:_
  `[1,1,2,2,3,1] → [undefined,1,1,2,2,3]`, holds. Includes `NaN` (holds).

---

## O6. Key listener

**Owns:** `useEventKeyListener(keys, callback)` (3 callers, all with `['Enter']`).

### Finding 9 (possible bug, latent): changing `keys` has no effect

`keys` is missing from the effect dependencies. With a stable `callback`, a change from
`['Escape']` to `['Enter']` keeps listening for Escape: pressing Escape, Enter, Escape calls the
callback with `["Escape","Escape"]`; expected `["Escape","Enter"]`.

- **L6.1** For every sequence of `(keys, callback)` props and keydown events, the current
  callback is called exactly for events whose target is inside the returned ref's node and whose
  `key` is in the current `keys`. _Probe:_ fails on a `keys` change; holds for events outside the
  node.

---

## How to build these (for the agents)

- Read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md` in full before writing an
  oracle, and only build laws a maintainer approved.
- `libs/react-hooks` has **no Vitest config and no tests**. It needs a minimal `vitest.config.mts`
  like `libs/deck-layers/vitest.config.mts`, with `environment: 'jsdom'` and an `include` that
  picks up `src/**/*.oracle.test.ts(x)`. `vitest`, `jsdom`, `fast-check`, `@testing-library/react`
  and `@tanstack/oracles` are already in the root `package.json`. Check whether `project.json` needs
  a `test` target for `oracle-gaps`.
- Use `renderHook` / `act` from `@testing-library/react`, and Vitest fake timers for O3. Replace
  `react-ga4` with `vi.mock` for O2, and `@globalfishingwatch/api-client`'s `GFWAPI.getLoginUrl`
  for O1 if its environment-dependent base URL gets in the way.
- Gap check, one owned file per run:
  `pnpm exec oracle-gaps --package libs/react-hooks --source src/<owned file>.ts --seed 20261215`.
  Then add the owned files to the list in the root `CLAUDE.md`.
- Red first: Findings 1, 2, 7 (and 3–6, 8, 9 once decided) must fail the oracle on unchanged
  code before production is fixed.

## Appendix: probes

They run outside Vitest, with jsdom set up by hand. Harness (put both files in an empty
directory outside the repo; `R` is the repository root):

```sh
# run.sh — usage: ./run.sh probe.tsx
R=/path/to/frontend
"$R/node_modules/.bin/esbuild" "$1" --bundle --supported:dynamic-import=false --platform=node \
  --format=cjs --conditions=development --external:react --external:react-dom \
  --external:@testing-library/* --external:jsdom --external:es-toolkit --external:usehooks-ts \
  --external:react-ga4 --jsx=automatic --log-level=error --outfile="${1%.*}.out.cjs" &&
NODE_PATH="$R/libs/react-hooks/node_modules:$R/node_modules" node -r ./setup.cjs "${1%.*}.out.cjs"
```

```js
// setup.cjs
const { JSDOM } = require('jsdom')
const w = new JSDOM('<!doctype html><body></body>', { url: 'https://example.org/map/path?x=1#h' })
  .window
for (const k of [
  'window',
  'document',
  'navigator',
  'localStorage',
  'HTMLElement',
  'Node',
  'KeyboardEvent',
  'Event',
  'StorageEvent',
  'CustomEvent',
  'getComputedStyle',
])
  Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
```

Probes (import paths point to `libs/react-hooks/src/...`):

```tsx
// Findings 1, 2 and L1.2
setRedirectUrl()
renderHook(() => useLoginRedirect()).result.current.redirectUrl // ""
setHistoryNavigation([{ pathname: '/a' }, 'x', 3]) // both readers return it unchanged
const { result, rerender } = renderHook(() => useLoginRedirect())
act(() => {
  result.current.saveRedirectUrl()
  result.current.saveHistoryNavigation(['/a'])
})
act(() => result.current.cleanRedirectUrl())
rerender() // hook still returns the old values

// Findings 3, 4, 5: intercept require('react-ga4') with Module._load and record event(name, params)
trackEvent({ category: 'Vessel Profile', action: 'Click Layer2 Toggle', label: '', value: 0 })
trackEvent({
  category: 'user',
  action: 'already_snake',
  value: false,
  other: { category: 'override' },
})

// Finding 6: delay 40, inline { signal }, rerender({ v: 'b', tick }) every 15 ms for 150 ms
// Finding 7, 8: useGFWLogin({ login: () => Promise.reject(new Error('x')) } as any)
// Finding 9: component with useEventKeyListener(keys, stableCb), rerender keys ['Escape'] → ['Enter']
```

`useStateCallback` (no callers; kept here in case it stays): a callback passed with a value equal
to the current state is never called; when two sets run in one batch, only the last set's
callback runs (a later set without a callback cancels an earlier one); the setter has a new
identity on every render, unlike React's `useState` setter, which the React docs say is stable.

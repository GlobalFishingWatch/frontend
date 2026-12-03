---
name: platform-browser-floor
description: platform's client targets chrome87/safari15, below Baseline Widely available — new runtime JS APIs need a polyfill, and build.target must never be raised
paths:
  - 'apps/platform/vite.config.ts'
  - 'apps/platform/utils/polyfills.ts'
  - 'apps/platform/client.tsx'
---

# platform supports browsers below Baseline Widely available

`apps/platform` builds for `['chrome87', 'safari15', 'firefox115', 'edge111']`
(`environments.client.build.target`), older than the Chrome 111 / Safari 16.4 that Vite 8 and the
`modern-web-guidance` skill assume.

**Why:** the oldest browsers seen failing in Sentry (FRONTEND-NE, 2026-11). Vite's default target
emitted class static blocks, a `SyntaxError` on Chrome < 94 that crashed the app.

**How to apply:**

- Never raise `build.target` or set it to `'esnext'`, even for top-level `await` (use a dynamic
  `import()`).
- Syntax is down-levelled; **runtime APIs are not**. A newer built-in (`Object.groupBy`,
  `Promise.withResolvers`, …) needs an entry in `utils/polyfills.ts` (imported first by
  `client.tsx`) or must be avoided. As of 2026-11 it covers `toSorted`, `toReversed`, `findLast`,
  `findLastIndex`, `at`, `Object.hasOwn`. TS types every ES2023 method, so a missing polyfill only
  fails at runtime.
- CSS/HTML features: follow the guide's non-Baseline fallback advice unless the feature shipped in
  Chrome 87 and Safari 15.
- Other apps use Vite's default targets.

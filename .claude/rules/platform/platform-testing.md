---
name: platform-testing
description: How to verify platform changes — offline vitest integration specs against recorded API responses, component specs with renderComponent, typecheck/lint, real SSR, and what belongs in platform-e2e instead
---

# Verifying platform changes

The vitest integration specs in `apps/platform/test/integration` run **offline** (since
2026-11-19): a `fetch` stub answers every API request from handlers or recordings, so they need
no credentials ([[integration-network-stub]]). Run them for UI and data-flow changes.

**How to apply:**

- Integration spec (Chromium only; `TEST_ALL_BROWSERS=true` adds Firefox/WebKit, which CI never
  runs): `pnpm nx integration platform -- test/integration/<Spec>.spec.tsx`. Needs Node ≥ 24.
- `Unmocked network requests` means the spec needs a recording or a handler, not a retry. See
  `apps/platform/test/README.md`.
- `LEGACY_SPECS` in `vitest.config.ts` never run, CI included (`HelpHub`, `UserDatasets`).
- Anything whose value is the real backend (login, grants, private datasets, writes) goes to
  `apps/platform-e2e` ([[browser-testing-uses-platform-e2e]]).
- Also: `pnpm nx typecheck platform`, `pnpm nx lint platform`.
- Real SSR: `pnpm nx run platform:build:app`, then `node apps/platform/scripts/serve-ssr.mjs` and
  curl `http://localhost:3003/platform/...`.
- **CI is ~3x slower than a dev machine** (no GPU, software WebGL). `testTimeout` is 60s. Size new
  wait timeouts against CI; a local pass that times out on CI is usually this, not a regression.
- CI runs the split `integration-ci` tasks offline on every affected PR ([[split-e2e-directives]]).

## Component specs use `renderComponent`, not `render`

`render()` (`test/appTestUtils.tsx`) boots the whole app and loads a workspace over the network,
so it is for integration specs only. A component spec next to the code (`features/**/X.test.tsx`)
uses `renderComponent(<X />, { store })` from `test/componentTestUtils.tsx`: Redux, Jotai and a
one-route memory router, no network. It re-reports errors caught by route error boundaries to the
window so vitest fails. A component that "needs a RouterProvider" gets `renderComponent`.

See [[platform-dist-workspace-link]] for why typecheck reads lib source.

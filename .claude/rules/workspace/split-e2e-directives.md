---
name: split-e2e-directives
description: e2e and platform vitest suites run as per-spec e2e-ci / integration-ci tasks on the GitHub runner (Nx Cloud off); why no spec carries @nx-depends-on / @nx-ignore-server-inputs; wiring that is load-bearing
paths:
  - 'apps/platform-e2e/**'
  - 'apps/platform/vitest.config.ts'
  - 'apps/platform/test/setup/**'
  - '.github/workflows/*test*.yml'
  - 'nx.json'
---

# Split e2e and integration tasks (as of 2026-11-25)

Nx Cloud is off (`NX_NO_CLOUD`). The Playwright and vitest plugins split each suite into one task
per spec, run on the GitHub runner with `NX_SKIP_ATOMIZER_VALIDATION=true`:

- `e2e-tests.yml`: `nx affected -t e2e-ci --parallel=2` (the unsplit suite's 2 workers).
- `integration-tests.yml`: `nx affected -t integration-ci --parallel=1`, plus lib `test`.

Results are cached per PR by [[nx-ci-cache-server]]. Every `e2e-ci--*` task hashes all of
platform-e2e plus platform and its libs, so any app edit reruns every spec. Continuous tasks
(`platform:serve`) do not take a `--parallel` slot.

## Load-bearing wiring

- `webServer.command` is the bare `pnpm nx run platform:serve`, with `reuseExistingServer: true`
  and no `env`/`wait`. Only that shape becomes a `dependsOn platform:serve` (`waitFor: "ready"`,
  `readyWhen: { logMatches: "Listening on" }`).
- The smoke target sets `"dependsOn": []` so the run against the Docker image boots no server.
- `testDir` is `src/tests`, or `src/screenshots` when `PLAYWRIGHT_SCREENSHOTS=true` (only the
  `screenshots` targets), so pixel comparisons never become `e2e-ci--*` tasks.
- `targetDefaults["e2e-ci--**/**"]` passes `--pass-with-no-tests` (a draft spec file with no
  tests would otherwise fail its task).
- An env var a spec reads must be in the `e2e-tests.yml` job `env`.

## Why no spec has a directive

- `@nx-depends-on` drops the app from the hash; an app change that breaks a spec would replay a
  cached pass.
- `@nx-ignore-server-inputs` needs the spec to import the feature. Playwright's own transpiler
  throws on `.module.css`, and libs resolve to `dist`, so it fails (tried 2026-10-24).

## Platform vitest: `integration-ci`

- A second `@nx/vitest` entry in `nx.json`, scoped to `apps/platform/**`, sets
  `testTargetName: "integration"`, `ciTargetName: "integration-ci"`. Not `e2e-ci`, which
  `e2e-tests.yml` runs workspace-wide.
- So `-t test` means lib unit tests only; platform-e2e's server-already-running target is `e2e`.
- Split tasks do not inherit `test`'s `dependsOn`: `targetDefaults["integration-ci--**/**"]` adds
  `prepare-loaders`. `clean-test-artifacts` is left out on purpose (it would delete `__traces__`
  while sibling specs write them).
- The integration job does not log in; specs replay recordings with a fake token
  ([[integration-network-stub]]). `globalSetup` logs in only when `VITEST_RECORD=true`.
- **One login per test user at a time**: the API keeps one token per user. Locally, an `mkdir`
  lock in `auth-setup.ts` lets one parallel task log in while the others reuse its tokens; the
  login proxy uses fixed port 3000.
- Browser profile (`persistentContext`): one per runner on CI (specs share the tile cache), one
  per Nx task locally (Chromium refuses a profile another process holds).

See [[browser-testing-uses-platform-e2e]] and [[task-based-affected]].

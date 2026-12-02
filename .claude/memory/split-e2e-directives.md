---
name: split-e2e-directives
description: How platform-e2e specs run as split Nx tasks on Nx Cloud workers, and why no spec carries @nx-depends-on / @nx-ignore-server-inputs
---

# Split e2e: per-spec tasks on workers, no scoping directives (as of 2026-10-24)

**Superseded on 2026-11-25:** Nx Cloud is off (`NX_NO_CLOUD`, `.nx/ci-config*.yaml` deleted). Both
workflows run the split tasks on the GitHub runner with `NX_SKIP_ATOMIZER_VALIDATION=true`:
`e2e-tests.yml` runs `e2e-ci` with `--parallel=2` (the unsplit suite's 2 Playwright workers), and
`integration-tests.yml` runs `integration-ci` with `--parallel=1`. Results are cached per PR by
[[nx-ci-cache-server]], not Nx Cloud, so there is no Ultracache: every `e2e-ci--*` task hashes all
of platform-e2e plus platform and its libs (`implicitDependencies: ["platform"]`), and any app or
e2e edit reruns every spec. Continuous tasks (`platform:serve`, the built app, since 2026-12-01) do not take a
`--parallel` slot. The worker, ci-config and CIPE details below are historical.

`.github/workflows/e2e-tests.yml` runs `nx affected -t e2e-ci` on Nx Cloud workers
(`.nx/ci-config.yaml`, launch template in `.nx/workflows/agents.yaml`). The Playwright plugin splits
the suite into one `e2e-ci--src/tests/<file>` task per spec. Ultracache and dynamic task packing are
on in the Nx Cloud workspace settings.

Wiring that makes this work, all load-bearing:

- `webServer.command` is the bare `pnpm nx run platform:serve` (was `platform:start` until
  2026-12-01). The plugin only turns a `webServer` into a task dependency (`dependsOn
platform:serve`, `waitFor: "ready"`) for that exact shape, with `reuseExistingServer: true` and no
  `env`/`wait`. Readiness comes from `serve`'s `readyWhen: { logMatches: "Listening on" }`.
- The smoke target `test` sets `"dependsOn": []` so the run against the Docker image never boots a
  dev server; `reuseExistingServer` finds the image already listening.
- `testDir` is `src/tests`, or `src/screenshots` when `PLAYWRIGHT_SCREENSHOTS=true`. Only the
  `screenshots` target sets that, so pixel comparisons (local baselines) never become `e2e-ci--*`
  tasks. This replaced the duplicated `grep: "^(?!.*Screenshot comparison).*"` options.

**Why no spec has a directive:**

- `@nx-depends-on` keeps only the listed projects in the hash and drops the app. Every spec exercises
  code in `apps/platform`, so an app change that breaks a spec would replay a cached pass.
- `@nx-ignore-server-inputs` needs the spec to bare-import the feature it tests. Tried on
  2026-10-24 and it fails: Playwright transpiles specs itself, so a component's `.module.css` import
  throws `SyntaxError` even with a Node ESM loader stub, and libs resolve to `dist`, not the
  `development` condition the dev server uses. Importing only a feature's `.ts` helpers loads, but
  Ultracache then hashes those files and not the components or CSS — an edit to them would replay a
  stale pass.

So each split task hashes its own recorded reads (spec + e2e helpers) **plus** the dev server's
declared inputs. An e2e-only edit reruns only the specs that read it; any app edit reruns all. Correct,
not maximal.

**How to apply:**

- New spec → nothing to configure; it becomes a `e2e-ci--*` task automatically.
- Revisit `@nx-ignore-server-inputs` only for a spec whose feature is plain TS a spec can import
  without CSS or Vite-only imports (`?react` SVGs).
- A spec file with no tests (`src/tests/Pipe5.e2e.spec.ts`, a draft) would fail its split task
  with `No tests found`. `nx.json` `targetDefaults["e2e-ci--**/**"]` passes
  `--pass-with-no-tests` to every split task for this reason (2026-10-26).
- An env var a spec reads must be listed in **both** the `e2e-tests.yml` job `env` and
  `.nx/ci-config.yaml` `workers.with-env-vars`. The job env alone never reaches the Nx Cloud
  workers. On 2026-10-26 `TEST_USER_NAME` was missing from both, which failed every spec using
  `LoginPage` (LoginFlow, Report, Workspace) with `Missing required env var`.
- The deploy smoke run (`nx e2e platform-e2e -c smoke`, `cache: false`) is a different task
  from `e2e-ci--*`, so it never reuses their cache. That is intended: it checks the production
  image and the live API at deploy time.
- Verify a spec's inputs with `nx show target inputs 'platform-e2e:e2e-ci--src/tests/<file>'`.
- The specs hit the live dev/staging API, so a replayed pass can hide an API-side break; smoke runs
  uncached against the deployed image.

## The platform vitest suite is split too, as `integration-ci` (since 2026-10-28)

A second `@nx/vitest` entry in `nx.json`, scoped to `apps/platform/**`, sets
`ciTargetName: "integration-ci"`. The bare `@nx/vitest` entry excludes `apps/platform/**`, so
libs keep a plain `test`. `.github/workflows/integration-tests.yml` distributes it to the same
`linux-large-pnpm` workers.

- **Not `e2e-ci`:** `e2e-tests.yml` runs `nx affected -t e2e-ci` across the workspace and
  would pick up the vitest specs.
- **Its own `ci-config`, swapped in:** `start-workers` reads only `.nx/ci-config.yaml` and takes
  no flags. That file is e2e's, with `stop-after: e2e-ci`. `start-ci-run` exits 1 while that file
  exists ("A CI configuration file was detected, but `start-ci-run` does not load it", seen
  2026-10-28). So the integration job runs `cp .nx/ci-config.integration.yaml .nx/ci-config.yaml`
  before `start-workers`. Listing both targets in one shared file was avoided because
  stop-after waits for every listed target.
- **`-t test` means lib unit tests only (since 2026-11-30).** platform's unsplit vitest target is
  named `integration` (`testTargetName` on its `@nx/vitest` entry) and platform-e2e's
  server-already-running Playwright target is `e2e`. Before, both were `test`, so every
  `-t test` needed `--exclude='*-e2e,platform'` to skip a duplicate suite and a run with no server.
- **On in CI again (since 2026-11-23).** From 2026-10-29 `integration-ci` ran only when the
  repository variable `PLATFORM_INTEGRATION_TESTS` was `true`, because most specs failed against
  the live API. The specs now replay recordings, so the gate was removed.
- **Workers, browsers and login only when `integration-ci` is affected.** A `Detect affected
tests` step runs `nx show projects -t <target> --affected --json`. When platform is not
  affected, lib tests run on the GitHub runner. They use jsdom/node, never vitest browser mode,
  and finish faster than workers boot. A PR that only edits the workflow or
  `.nx/ci-config.integration.yaml` affects nothing, so it runs no tests. To exercise a CI change,
  touch an input as well.
- **Integration Tests sets `NX_BRANCH: <PR number>-integration`.** Each GitHub workflow has its
  own run id, so it opens its own Nx Cloud pipeline execution (CIPE). A new CIPE on a branch
  cancels the running one. From 2026-10-28, E2E failed on every push with `One or more workflows
were cancelled`, even when Integration Tests only read the remote cache and started no workers.
  `NX_CI_EXECUTION_ENV` did not help (tried 2026-10-28): it separates main jobs inside **one**
  CIPE, not two CIPEs. E2E keeps the plain PR number, which the Nx Cloud GitHub integration needs.
  Integration Tests writes its result to the job summary, so it does not need that integration.
- Split tasks do not inherit `test`'s `dependsOn`. `targetDefaults["integration-ci--**/**"]`
  adds `prepare-loaders`. `clean-test-artifacts` is left out on purpose: it would delete
  `__traces__` while sibling specs are writing to them.
- **The integration job does not log in (since 2026-11-23).** The specs replay recorded API
  responses with a fake token ([[integration-network-stub]]); `globalSetup`, and so the login,
  runs only when `VITEST_RECORD=true`. The `platform:test:login` step and `TEST_AUTH_TOKENS` were
  removed from `integration-tests.yml`. Only the weekly recording job logs in now.
- **One login at a time per test user.** The API keeps one token per user, and a new login
  invalidates the previous one. `auth-setup.ts` still honours `TEST_AUTH_TOKENS` (it writes the
  value and skips the login) for anyone who forwards tokens from a single login.
- Locally, split tasks run `globalSetup` in parallel processes. An `mkdir` lock in
  `auth-setup.ts` lets one log in while the others reuse its tokens. The login proxy uses fixed
  port 3000, so concurrent logins would also collide there.
- **Browser profile (`persistentContext`).** On CI there is one profile per worker, and
  `integration-ci` runs with `--parallel=1`. A worker's specs share the tile cache, as in the old
  serial run. Locally there is one profile per Nx task, because Chromium refuses a profile that
  another process holds.

**Why the cache does not persist across CI runs:** checked 2026-10-28 against the dev gateway.
4wings tiles send `cache-control: private, max-age=86400`, and dataset/dataview JSON sends
`no-cache`. A restored profile therefore only helps tiles less than 24h old. PR runs use the
read-only Nx Cloud token, so they cannot write a workflow cache.

**Also known (2026-10-28):** `e2e-tests.yml` (`LoginPage`) uses the same `TEST_USER_EMAIL`. Its
logins can invalidate the integration run's token when both workflows run on the same push.

See [[browser-testing-uses-platform-e2e]] and [[task-based-affected]].

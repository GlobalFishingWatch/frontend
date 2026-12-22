---
name: nx-ci-cache-server
description: CI shares the Nx cache through the .github/actions/nx-cache node action (self-hosted remote cache on 127.0.0.1:4911) that also saves after failed jobs
paths:
  - '.github/**'
  - 'nx.json'
  - '**/project.json'
---

# CI shares the Nx cache through `.github/actions/nx-cache`

Nx rejects a cache directory copied in by `actions/cache`, so CI serves the restored folder as a
self-hosted remote cache (`NX_SELF_HOSTED_REMOTE_CACHE_SERVER`, `nx-cache-server.mjs` on
`127.0.0.1:4911`). One `uses: ./.github/actions/nx-cache` with a `key` restores, starts the
server and exports the URL; its post step saves.

**Why a node action calling `@actions/cache`, not a composite around `actions/cache`:** a failed
job must still save (flaky specs would otherwise discard every spec that passed).
`actions/cache` hard-codes `post-if: success()`; our `post` uses `always()`. Safe because Nx never
caches a failed task.

**How to apply:**

- The action imports `@actions/cache` / `@actions/core` from root `node_modules`, so it must run
  **after** `pnpm install`.
- `patches/@actions__glob@0.7.0.patch` replaces `matchOne`, which minimatch 11 removed. Without it,
  saving fails with `this.minimatch.matchOne is not a function`.
- Key is `<key>-<sha>-<run attempt>` so a re-run can save; restore falls back to the newest
  `<key>-`. The post step drops entries the run did not touch.
- PR runs read their own PR's caches and the base branch's, never another PR's.
- Users: `build-image`, `integration-tests.yml`, `e2e-tests.yml`. Not the daily e2e or recording
  runs; deploy smoke runs stay uncached.
- A task's hash includes everything in its `dependsOn`, continuous tasks too. A dependency with no
  `inputs` falls back to `default` + `^default` and drags every lib's tests into the hash. When a
  cache miss makes no sense, check `nx show target inputs <dependent>`.

See [[task-based-affected]].

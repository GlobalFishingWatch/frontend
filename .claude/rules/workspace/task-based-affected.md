---
name: task-based-affected
description: nx affected selects tasks, not projects (Nx 24); deploys and lib releases key off `-t build`, so build inputs decide what deploys
paths:
  - 'nx.json'
  - '**/project.json'
  - '.github/**'
  - 'Dockerfile'
  - '.dockerignore'
---

# `nx affected` selects tasks, not projects

Since Nx 24 a change selects only the tasks whose inputs it touches. A test-only edit in a lib
selects its `test`, not its `build` or any dependent's `build`. CI relies on this:

- `.github/actions/detect-affected` → `nx show projects --affected -t build --type app` picks
  which apps get an image and a deploy.
- `libs-release.yml` → `nx show projects --affected -t build --projects='libs/*'` picks which libs
  publish ([[libs-release-scope]]).

**How to apply:**

- A file a build reads but its `inputs` do not list is a **missed deploy**, not just a stale
  cache hit. Add build-time files to `build` inputs, not `sharedGlobals`. `Dockerfile` and
  `.dockerignore` (an allowlist for the image) are in the `build` target default for this reason.
- `apps/platform/project.json` overrides `production` to exclude test-only files (`test/**`,
  `.vitest/**`, `vitest.config.ts`, `.claude/**`, `CLAUDE.md`, `scripts/*record*`), so fixture or
  note edits do not deploy platform. A root `production` change does not reach platform; edit
  both. `scripts/load-boundaries/**` is a real build input, and
  `test/fixtures/api/i18n-labels/*.json` is a typecheck input — keep exclusions narrow.
- **Dependency bumps select only users of the package**:
  `pluginsConfig["@nx/js"].projectsAffectedByDependencyUpdates: "auto"`, and `sharedGlobals`
  must not list `pnpm-lock.yaml` or root deps. Every `nx:run-commands` target that feeds `build`
  must declare its tool in `{ "externalDependencies": [...] }`, or every lockfile change
  redeploys the app.
- The deploy base is the last successful run (`nrwl/nx-set-shas@v5`), not `HEAD~1`, so a
  cancelled or failed run's apps are covered by the next success.
- Check a selection: `nx show projects --affected -t build --files=<path>` or
  `--base=<sha>~1 --head=<sha> --explain=stdout`.
- In an agent session Nx prints `--plain` output as JSON. Unset `CLAUDECODE` / `AI_AGENT` to
  reproduce CI's one-name-per-line output.
- The Nx cache lives in `~/.nx/<workspace-hash>/cache`, not `.nx/cache`. CI shares it through
  [[nx-ci-cache-server]].

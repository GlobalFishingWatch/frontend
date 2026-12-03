---
name: app-dependency-catalog
description: apps/*/package.json list only workspace: deps; npm packages are declared once in the root package.json; libs declare their own ranges because they are published
paths:
  - 'package.json'
  - 'apps/*/package.json'
  - 'pnpm-workspace.yaml'
---

# App manifests list workspace deps only

Every `apps/*/package.json` declares **only** `workspace:^` / `workspace:*` entries. npm packages
(`react`, `es-toolkit`, `luxon`, …) are declared once in the root `package.json` and resolve
because Node walks up to the root `node_modules/`.

`libs/*` are the opposite: they are published to npm, so each declares every dependency with its
own `"4.x"`-style range.

**Why:** the `workspace:` entries are what make pnpm create
`apps/<app>/node_modules/@globalfishingwatch/*` symlinks. Per-app npm ranges only duplicated root
and could install a second React copy, which breaks hooks. A pnpm `catalog:` block was tried and
removed on 2026-08-07; do not reintroduce it without a reason root-only declaration cannot cover.

**How to apply:**

- New npm dep for an app → root `package.json`. Nothing in the app manifest.
- New lib dep for an app → `"@globalfishingwatch/x": "workspace:^"` in the app manifest, then
  `pnpm install`. Skipping it fails loudly (unresolved module).
- The lint rule is scoped: app manifests run `@nx/dependency-checks` with
  `checkMissingDependencies: false` but keep `checkObsoleteDependencies`. Never run
  `eslint --fix` on an app `package.json` with `checkMissingDependencies: true`; it dumps root
  deps into the app manifest.

See [[lib-build-target-name]] and [[platform-dist-workspace-link]].

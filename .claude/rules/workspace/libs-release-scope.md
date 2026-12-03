---
name: libs-release-scope
description: nx release for libs uses updateDependents never so commits, tags and publishes cover the same projects; the affected base must be a lib tag
paths:
  - 'nx.json'
  - '.github/workflows/libs-release.yml'
  - 'libs/*/package.json'
---

# Libs release versions only the projects it publishes

With the default `updateDependents: "auto"`, `nx release` patch-bumps, commits and **tags** every
dependent but publishes only `--projects`. One `api-types` release once tagged 13 libs and
published one. The libs group in `nx.json` sets `"updateDependents": "never"`.

**Why:** a tag for a version never published breaks "since the last tag" logic and leaves version
gaps. Dependents need no republish for patch/minor: with `preserveLocalDependencyProtocols`,
`workspace:^` publishes as `^<version>`. For a major bump, release with `project: affected`.

**How to apply:**

- Keep `updateDependents: "never"` unless the publish step publishes every versioned project.
  Check with `pnpm nx release patch --projects=<lib> --dry-run --verbose --skip-publish`; the
  `git tag` lines must match the projects passed in.
- Apps also deploy under `@gfw/*` tags, so the affected base resolves with one
  `--match "@gfw/<lib>@*"` per libs-group project, never a bare `@gfw/*`. `i18n-labels` is
  excluded because it releases on every labels push.

See [[task-based-affected]].

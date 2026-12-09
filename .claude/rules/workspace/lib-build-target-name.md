---
name: lib-build-target-name
description: Every project's build target is named `build` (never `dist`) because @nx/dependency-checks reuses the consumer's build-target name; traps in that rule's --fix, ignores and cached graph
paths:
  - '**/project.json'
  - 'package.json'
  - '{apps,libs}/*/package.json'
  - 'nx.json'
  - 'linting/**'
  - '**/eslint.config.js'
---

# Every project's build target is named `build`

`libs/*` emit to `dist/` via a target **named `build`** (`@nx/js:tsc`; `libs/skills` uses
`@nx/esbuild:esbuild` under the same name, see [[skills-lib]]). `dist` is the output folder,
not a target name.

**Why:** `@nx/dependency-checks` picks one build-target name from the _consumer_ project and
reuses that string to decide whether each workspace dependency counts. Apps get `build` from
`@nx/vite/plugin`, so a lib target named anything else is invisible: every `workspace:^` entry in
an app manifest reads as unused, and the rule is silently inert on libs. Adding the name to
`buildTargets` does not help; only aligned names do.

**How to apply:**

- New libs declare `build`. Cross-project deps use `"dependsOn": ["^build"]`.
- `nx.json` has no `targetDefaults.dist`. The executor-key default (`@nx/js:tsc`) wins over the
  target-name default, so libs do not pick up `build`'s `inputs`.
- `deck-loaders` keeps `dist:workers` on purpose (named after the folder).
- `protobufjs` and `long` in `api-client` / `deck-loaders` are **not** obsolete: their only
  importers are the gitignored `*.gen.*` decoders. They sit in `ignoredDependencies` in
  `linting/nx.js`. Never accept a `--fix` that removes them.
- `@platform/config` has no `build` target by design ([[platform-config-package]]), so the rule
  cannot see it in either direction; it is in `ignoredDependencies`. pnpm is the real guard: an
  undeclared `workspace:` import fails typecheck with `TS2307`.
- Build/test-only imports (`vitest`, `vite`, `esbuild`, `sharp`) belong in the root manifest and
  are excluded through the rule's `ignoredFiles`.

## Traps

- **`--fix` on a lib is not safe blind.** `ignoredFiles` hides tests, `scripts/**` and
  vite/vitest/esbuild configs, so a package imported only there reads as obsolete and is deleted.
  That is fine only if root declares it (2026-08-07 it silently uninstalled `sharp`). After any
  `--fix` on a `libs/*/package.json`, check each removal, and change exact versions back to the
  libs' `x` ranges (`1.x`).
- **The rule only reads a cached project graph.** After `nx reset` it prints
  `No cached ProjectGraph is available. The rule will be skipped.` Run manifest lint through
  `pnpm nx lint <project>`, not raw eslint or an IDE quick fix.
- **A target `outputs` entry that names a source directory removes that directory from the
  project file map.** Its imports then look unused and `--fix` deletes the dependency (this
  deleted `qs` from `dataviews-client`). `outputs` must name generated artifacts only. Check with
  `readProjectGraph('probe').projectFileMap['<project>']`.
- **A `package.json` nested in a source tree** (`libs/dataviews-client/src/url-workspace/`) is
  linted as the parent lib's manifest. It is excluded by `ignores: ['**/url-workspace/package.json']`
  in `linting/nx.js`; the leading `**/` is required because the config runs from two base paths.

See [[platform-dist-workspace-link]] and [[app-dependency-catalog]].

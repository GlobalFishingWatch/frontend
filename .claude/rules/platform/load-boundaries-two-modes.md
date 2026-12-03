---
name: load-boundaries-two-modes
description: The page-load guard (scripts/load-boundaries) has a source mode that gates CI and a build mode that only reports; they disagree by design
paths:
  - 'apps/platform/scripts/load-boundaries/**'
  - 'apps/platform/vite.config.ts'
---

# load-boundaries: source mode gates, build mode reports

`apps/platform/scripts/load-boundaries/` has one rule set (`config.ts`) and two graphs:

|       | source (default)                           | build (`--mode build`)                                          |
| ----- | ------------------------------------------ | --------------------------------------------------------------- |
| Reads | our imports via `ts.resolveModuleName`     | `dist/chunk-graph.json` (written by `chunk-graph.plugin.ts`)    |
| Sees  | exact import edges → names the edge to cut | real chunks after Rolldown grouping and tree shaking; gzip size |
| Role  | CI gate (`platform:check-load-boundaries`) | report only, appended to the deploy job summary                 |

**Why both:** source mode cannot see chunking ([[rolldown-lib-app-chunk-colocation]]); build mode
needs a build and cannot name the import. Build mode finds, source mode explains.

**How to apply:**

- A build-mode hit with a clean source mode is a bundler-placement problem: fix `vite.config.ts`
  `codeSplitting`, not the allowlist.
- `libKey()` maps lib src (source mode) and dist (build mode) to one key, which relies on lib
  dist being a per-file tsc emit of src.
- CSS modules are walked; plain CSS is not (`cssCodeSplit: false`).
- Unused allowlist entries fail the check — delete them.
- Raise a `maxModules` budget only with a reason in the commit.

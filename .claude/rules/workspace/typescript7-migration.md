---
name: typescript7-migration
description: TypeScript 7 is installed through npm aliases that look inverted but are correct; tsc is TS 7 native, the JS API (Nx, typescript-eslint, @nx/js:tsc) is TS 6
paths:
  - '**/tsconfig*.json'
  - 'package.json'
  - '.vscode/settings.json'
  - '**/project.json'
---

# TypeScript 7 is aliased, not plainly installed

TS 7.0 is a native Go port with **no** programmatic compiler API until 7.1, and 7.1's API (`typescript/sync`, `typescript/ast`) is new, not the old `ts.*` one. Anything that does
`require('typescript')` (Nx's project graph, typescript-eslint) breaks on a naive bump. Root
`package.json` uses Nx's aliasing scheme:

```json
"typescript": "npm:@typescript/typescript6@6.0.2",
"@typescript/native": "npm:typescript@7.1.2"
```

**Do not "fix" these aliases — they read backwards and are correct.** In `node_modules/.bin/`,
`tsc` is TS 7 native and `tsc6` is TS 6.

| Consumer                                           | Compiler    |
| -------------------------------------------------- | ----------- |
| every `typecheck` target (shells out to `tsc`)     | TS 7 native |
| VS Code (`js/ts.tsdk.path` → `@typescript/native`) | TS 7 native |
| `@nx/js:tsc` (lib `.d.ts` emit), typescript-eslint | TS 6        |

**Why:** the goal was editor memory (VS Code OOM in this monorepo) as much as CI speed. The editor
half lives in `.vscode/settings.json` (`js/ts.experimental.useTsgo`, `js/ts.tsdk.path`) and needs
the `TypeScriptTeam.native-preview` extension. Platform typecheck: 2.4s on TS 7 vs 13.4s on TS 6,
identical diagnostics (2026-08).

**How to apply:**

- Typecheck targets list `@typescript/native` in `externalDependencies`; `typescript` alone is TS 6
  and a native bump would hit a stale cache.
- Read this before recommending "just bump typescript". As of 2026-12-21 (TS 7.1.2 stable),
  typescript-eslint 8.76 still peers `typescript <6.1.0` and Nx 24.1 `^5.8.0 || ^6.0.0`, so TS 6
  cannot be removed yet. Re-check Nx and typescript-eslint
  changelogs for native TS 7 support before removing the aliases.
- Each `libs/*/project.json` keeps an empty `"typecheck": {}`. `@nx/js/typescript` skips
  projects whose `build` already type-checks, so removing it removes the lib's typecheck.
- Lib builds stay on `@nx/js:tsc` (TS 6) until TS 7.1 and nrwl/nx#36306 (decided 2026-10-28).
  `tsc --build` was ~5x faster but copies no assets and rejects `--rootDir`, so every lib
  tsconfig and five asset-copying libs would need changes.

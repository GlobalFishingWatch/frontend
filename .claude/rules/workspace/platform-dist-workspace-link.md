---
name: platform-dist-workspace-link
description: Apps resolve libs/* through real pnpm symlinks and three export conditions (development → src, types → dist d.ts, default → dist); do not restore tsconfig src paths or a watch → dist loop
paths:
  - '**/tsconfig*.json'
  - 'libs/*/package.json'
  - 'apps/platform/vite.config.ts'
---

# platform consumes libs via dist, on purpose

`apps/platform` resolves `libs/*` through pnpm workspace symlinks (`workspace:^`) and each lib's
`package.json` exports, not through tsconfig `src` path overrides. See [[platform-config-package]].

Every `libs/*/package.json` export has three conditions, **in this order**:

```json
{ "development": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" }
```

- Vite dev matches `development` → serves lib src with HMR, no lib rebuilds.
- `tsc` and the IDE match `development` too, because `apps/tsconfig.apps.base.json` (and
  `libs/tsconfig.lib.base.json`) set `"customConditions": ["development"]`. Both the order and `customConditions` are required;
  either alone is a no-op (with `types` first, TS stops there and reads stale `dist`).
- Build, nitro and node get `default` → `dist`.

**Why:** the driver is performance — match prod's dist resolution while keeping dev fast. Do not
propose reverting to the src-override hybrid to cut dev-reload cost.

**How to apply:**

- Never restore `paths` overrides for `@globalfishingwatch/*` in an app tsconfig, and never add
  an `nx watch → dist` loop or a dev-only `resolve.alias`. Fix the lib's `package.json` instead.
- `platform:typecheck` and `start` do **not** depend on `^build`; `platform:build` **does**
  (production resolves `dist`).
- Every `typecheck` and vitest `test` task depends on `proto:generate` / `^proto:generate`:
  reading lib source reads the gitignored `*.gen.js` / `*.gen.d.ts` decoders in `api-client` and
  `deck-loaders`. Without it, a fresh clone or a fresh CI worker fails with
  `Cannot find module './vessel-track-proto.gen.js'`.
- Trade-off: typecheck validates lib _source_, so a declaration-emit-only bug shows up in
  `build`, not `typecheck`.
- `tsconfig.base.json` has no `paths` (removed 2026-07-27). Apps without a `package.json` carry
  their own `paths` in `apps/<app>/tsconfig.json`.

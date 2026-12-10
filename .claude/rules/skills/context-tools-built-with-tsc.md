---
name: context-tools-built-with-tsc
description: libs/skills context-tools JS is emitted by tsc, never by the esbuild bundle, because the browser imports it
paths:
  - libs/skills/project.json
  - libs/skills/src/context-tools/**
---

# `@globalfishingwatch/skills/context-tools` is emitted by `tsc`, not esbuild

The `bundle` target (esbuild, `platform: node`) adds a banner to every entry:
`import { createRequire } from 'node:module'`. The platform production build reads `dist` for
libs, and Vite stubs `node:module` in the browser. A context-tools entry built by esbuild then
breaks the assistant panel with `createRequire is not a function` (as of 2026-12).

**Why:** context-tools is the only subpath the browser imports (`apps/platform/features/**/assistant`).
The other subpaths are Node-only skill scripts and need the banner.

**How to apply:**

- Keep `libs/skills/src/context-tools/index.ts` out of the esbuild `additionalEntryPoints`.
- The `build` target runs `tsc` without `--emitDeclarationOnly`, so it writes both `.js` and `.d.ts`.
- Keep context-tools free of Node APIs and of runtime imports that need bundling: type-only imports
  and plain constants.

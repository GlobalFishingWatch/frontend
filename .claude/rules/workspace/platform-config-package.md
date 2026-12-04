---
name: platform-config-package
description: '@platform/config is a build-less, source-only package with subpath exports only (no barrel); erasable syntax only; shared e2e test ids live in its selectors/'
paths:
  - 'apps/platform/config/**'
  - 'libs/skills/**'
  - 'apps/platform-e2e/src/**'
---

# @platform/config is a build-less source-only package

`@platform/config` (`apps/platform/config`) has `exports` pointing straight at TS source and no
nx build target. Subpath exports only: `./routes`, `./user-guide`, `./map/*`, `./selectors/*`.
There is no root `.` entry and no `index.ts` barrel.

It is the single source of truth for `WorkspaceCategory`, dataview slugs / instance ids and
`ROUTE_PATHS`. [[skills-lib]] consumes it through an esbuild alias that points at the
**directory** (esbuild appends the subpath; an `index.ts` target would produce
`…/index.ts/map/dataviews`).

**How to apply:**

- **Erasable syntax only** — no `enum`, no `namespace` — so Node type stripping can load it.
  `WorkspaceCategory` is a const object plus a same-name type alias; use
  `typeof WorkspaceCategory.X` in type positions.
- **One import path per constant**: import from the subpath of the defining file
  (`@platform/config/map/dataviews`). Never re-export these constants from app files, and do not
  bring back the root barrel (deleted 2026-09-24; it made auto-import offer three paths).
- A new file under `map/` or `selectors/` is exported by its `/*` pattern. Only a new top-level
  file needs its own `exports` entry.
- **Test ids live in `selectors/<area>.ts`.** Every `data-testid` / DOM id that
  `apps/platform-e2e` queries is a constant there, imported by both the component and the e2e
  page/helper, so a rename is a typecheck error. Never use a string literal on either side.
  Out of scope: ids owned by `libs/ui-components` and i18n text in role/label selectors.

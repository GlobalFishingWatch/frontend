<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

# General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax

<!-- nx configuration end-->

## This workspace

pnpm only (`preinstall` runs `only-allow pnpm`), pinned `pnpm@12.10.1`. Never use npm/yarn here.
pnpm 12 is a native binary — Corepack and Homebrew cannot install it, see [[pnpm-12-native-binary-bootstrap]].

Apps in `apps/*`, shared libs in `libs/*`. pnpm workspace members: `linting`, `apps/*`, `apps/platform/config`, `libs/*`. Every app now carries a `package.json` and resolves `@globalfishingwatch/*` through real pnpm symlinks — the `tsconfig.base.json` paths that used to stand in for them are gone. App manifests list **only** `workspace:` deps — npm packages are declared once in the root `package.json`; see `.claude/memory/app-dependency-catalog.md`.

`apps/platform` is the main map app. It was named `fishing-map` — older notes, memory files and branches still say so. Current names: `apps/platform`, project `platform`, e2e project `platform-e2e`, config package `@platform/config`.

### Lib resolution (read before touching tsconfig or vite config)

Libs are consumed via built `dist/`, not src paths. Each `libs/*/package.json` export has three conditions: `types` → `dist/*.d.ts`, `development` → `src/*` (Vite dev only, gives HMR without lib rebuilds), `default` → `dist/*`. Consequence: after editing a lib's public types, run that lib's `build` target or typecheck fails on correct code. Details and the traps in `.claude/memory/platform-dist-workspace-link.md`.

### Commands

| Task               | Command                                            |
| ------------------ | -------------------------------------------------- |
| Run the map app    | `pnpm nx start platform` (port 3003)               |
| Build a lib's dist | `pnpm nx build <lib>` (emits to `libs/<lib>/dist`) |
| Typecheck          | `pnpm nx typecheck platform`                       |
| Build app          | `pnpm nx build platform`                           |
| e2e                | `pnpm nx e2e platform-e2e`                         |

`platform` integration specs run offline against recorded API responses (as of 2026-11-19): `pnpm nx integration platform -- test/integration/<Spec>.spec.tsx`. Anything needing the real backend goes to `platform-e2e`. See `apps/platform/.claude/memory/platform-testing.md`.

## Team knowledge

Durable facts about this repo live in a `.claude/memory/` folder, one fact per file. The workspace-wide ones are imported below; project-scoped ones live in that project's own folder (see the table). They are committed and reviewed like code.

**Claude: these folders are where repo knowledge goes.** When you learn something durable about this codebase — an architectural constraint, a non-obvious build behavior, a trap that cost time to find — write it as a new file in a `.claude/memory/` and add an import line to the `CLAUDE.md` beside it. Do **not** put it in your per-user memory directory; that one is only for an individual's personal working preferences. Rules of thumb:

- **Pick the tier first.** A fact needed only while working inside one project goes in `apps/<app>/.claude/memory/` or `libs/<lib>/.claude/memory/`, imported from that project's `CLAUDE.md`. Nested memory lives at the **project root**, never in a feature folder — one predictable place per project. If you'd need the fact _before_ knowing which project you'll touch (build commands, dependency rules, tsconfig resolution, how to verify a change), it belongs here at root instead.
- One fact per file, kebab-case filename, `name` + `description` frontmatter, an `# H1`, then `**Why:**` and `**How to apply:**`.
- Cross-link with `[[other-file-name]]`. Links work across tiers — the filename is the address, not the path.
- Prefer updating an existing file over adding a near-duplicate.
- Don't record what the code or git history already says. Record the reasoning that isn't in them.
- Date any claim that will age ("as of 2026-08"), so a stale note is recognisable as stale.

@.claude/memory/platform-dist-workspace-link.md
@.claude/memory/lib-build-target-name.md
@.claude/memory/app-dependency-catalog.md
@.claude/memory/platform-config-package.md
@.claude/memory/browser-testing-uses-platform-e2e.md
@.claude/memory/typescript7-migration.md
@.claude/memory/locales-source-is-the-only-editable.md
@.claude/memory/sheets-append-row-placement.md
@.claude/memory/task-based-affected.md
@.claude/memory/split-e2e-directives.md
@.claude/memory/libs-release-scope.md
@.claude/memory/modern-web-guidance-skill.md
@.claude/memory/nx-ci-cache-server.md

### Project-scoped knowledge lives with the project

The nine facts below are **not** imported here. Each project's own `CLAUDE.md` imports them, so
they load only once a file in that project is opened. A cross-link above pointing at one of these
names resolves to the paths listed here.

| Project                                          | Facts                                                                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| [apps/platform](apps/platform/CLAUDE.md)         | `platform-testing`, `integration-network-stub`, `locales-source-is-the-only-editable`, `popup-component-naming` | `platform-browser-floor` |
| [libs/deck-layers](libs/deck-layers/CLAUDE.md)   | `deck-collision-priority-range`, `label-layer-sdf-outline-opacity`                                              |
| [libs/deck-loaders](libs/deck-loaders/CLAUDE.md) | `deck-loaders-parsers-run-in-prebuilt-workers`                                                                  |
| [libs/skills](libs/skills/CLAUDE.md)             | `skills-lib`, `encode-url-skill-maintenance`                                                                    |

**Why the split:** `@` imports are inlined into the session prompt at startup, in full, every
session — so a flat root import list charges every session for facts about projects it never
touches.

Two facts stay at root despite platform-ish names: `platform-config-package` (`libs/skills`
inlines `@platform/config` via an esbuild alias, so skills work needs it too) and
`browser-testing-uses-platform-e2e` (it describes `apps/platform-e2e` but is consulted while
working in `apps/platform`, so either project root would hide it from the other).

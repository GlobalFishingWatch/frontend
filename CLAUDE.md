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
pnpm 12 is a native binary — Corepack and Homebrew cannot install it.

Never `git commit` or `git push` without asking first, worktrees included. Finish the edit, show
the diff (or `git diff --stat` plus the relevant hunks) and wait for an explicit yes.

Apps in `apps/*`, shared libs in `libs/*`. pnpm workspace members: `linting`, `apps/*`,
`apps/platform/config`, `libs/*`. Apps resolve `@globalfishingwatch/*` through real pnpm symlinks.
App manifests list **only** `workspace:` deps; npm packages go in the root `package.json`.

`apps/platform` is the main map app. It was named `fishing-map` — older notes and branches still
say so. Current names: `apps/platform`, project `platform`, e2e project `platform-e2e`, config
package `@platform/config`.

### Lib resolution (read before touching tsconfig or vite config)

Libs export three conditions, in this order: `development` → `src/*`, `types` → `dist/*.d.ts`,
`default` → `dist/*`. Vite dev, `tsc` and the IDE read `src` (`apps/tsconfig.apps.base.json` sets
`customConditions: ["development"]`); build, nitro and node read `dist`. Never restore tsconfig
`paths` overrides for libs.

### Commands

| Task               | Command                                                            |
| ------------------ | ------------------------------------------------------------------ |
| Run the map app    | `pnpm nx start platform` (port 3003)                               |
| Build a lib's dist | `pnpm nx build <lib>` (emits to `libs/<lib>/dist`)                 |
| Typecheck          | `pnpm nx typecheck platform`                                       |
| Build app          | `pnpm nx build platform`                                           |
| Integration specs  | `pnpm nx integration platform -- test/integration/<Spec>.spec.tsx` |
| e2e                | `pnpm nx e2e platform-e2e`                                         |

A `Stop` hook (`.claude/hooks/typecheck-on-stop.sh`) runs `nx affected -t typecheck` on
uncommitted changes when a turn edited `.ts`/`.tsx` files, and blocks the stop on errors.

### Browser support and web guidance

`apps/platform` targets Chrome 87 / Safari 15: a new runtime JS API needs a polyfill in
`apps/platform/utils/polyfills.ts`, and `build.target` is never raised. The vendored
`modern-web-guidance` skill is upstream-only (never edit its `SKILL.md`; run its commands with
`pnpx`, not `npx`) and is for DOM/CSS/HTML work only, not deck.gl, Redux, server or build config.

## Team knowledge

Durable repo facts live in `.claude/rules/<project>/<name>.md` (`workspace/`, `platform/`,
`deck-layers/`, `deck-loaders/`, `skills/`), one fact per file, committed and reviewed like code.
Claude Code loads a rule only when it reads or edits a file matching the rule's `paths:`.

**Claude: when you learn something durable about this codebase** — an architectural constraint, a
non-obvious build behavior, a trap that cost time — write it there, not in your per-user memory.

- Frontmatter: `name`, `description`, and `paths` (a YAML list of globs relative to the repo
  root). Then an `# H1`, `**Why:**` and `**How to apply:**`.
- Derive `paths` by grepping the files and symbols the fact names. Omit `paths` only if the fact
  is needed before knowing which file you will touch — those load in every session, so keep them
  rare and short.
- Keep each rule under ~60 lines. Record the decision and its reasoning, not the history of how
  it was found; cut anything Claude could find in code or git and would look for.
- Multi-step procedures go in a skill (`.claude/skills/<name>/SKILL.md`), not a rule.
- Hard prohibitions go in `permissions.deny` in `.claude/settings.json`, not in prose.
- Cross-link with `[[file-name]]` (filename without `.md`). Prefer updating a rule over adding a
  near-duplicate. Date claims that will age ("as of 2026-08").

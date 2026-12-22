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

<!-- BEGIN @tanstack/oracles (template 4) -->

## Oracle tests

This repository tests its design with `@tanstack/oracles`. An oracle
captures the code's design as laws and enforces them against an independent
model. Work oracle first, production second.

**Who owns what.** The laws belong to the people who maintain this
repository: what the code promises, the authority for each promise, and its
limits. Propose a law, but do not adopt or change one without their
approval. The production code that the oracles own is yours. Whenever you
change it, do a good job, not a minimal or lazy one: the fast, small,
elegant version, as an optimizing compiler for the oracle would write it.
Anything that keeps every oracle passing is allowed, so a big refactor is
fine when it makes the code better; the oracle is the review. Keep it in
proportion to the task: improve the code the work touches, and when you see
a larger win elsewhere, offer it instead of turning the task into a long
optimization project.

**How the work goes.**

- **Probe first.** Before you propose anything, call the real code with
  small scripts and show what they print. Every law and every finding comes
  with a probe that can be rerun.
- **Propose the laws, then build only the approved ones.** Each law is a
  "For every …" sentence with where its promise is written: the docs, a
  test, or a maintainer's decision. A question nobody has decided is fine:
  state it as a limit.
- **Red first, like TDD, but the oracle goes red.** A bug becomes a law and
  a history that fail on the unchanged code. Then fix production at once,
  and show the run going green.
- **Never weaken or quarantine an oracle:** no skip, no `test.fails`, no
  loosened expectation, no switch that turns a check off.
- **Build the strongest model the laws need.** Compare every observable
  result they speak about. The model states the rule a user relies on,
  never the code's algorithm, even when the docs describe that algorithm.
  Give each law a calibration: a wrong answer the check must reject.
- **Run the oracles only through the gap check, never Vitest alone.** It
  prints each owner file's result first, then each gap as it is judged, and
  ends with one `oracle-gaps: done` line. A run
  can take minutes: run it in the background with `oracle-gaps start` (it
  prints the run's pid and its own log's path) and wait with `oracle-gaps
watch --log <path> --pid <n>`, which blocks until a line to act on
  arrives (a failing oracle of the baseline, the baseline's decisive line,
  `blocked`, a `gap`, or `done`) or the run ends, acting on a failure
  first. Never poll the log on a tight timer or a scheduled-wakeup loop,
  and do not wake on `progress` or `busy` lines. Stop a run only with
  `oracle-gaps stop --pid <n>`, the pid `start` printed, never by name.
- **Green is not done.** A gap is a change to the owned code that no law
  notices. There are no equivalent mutants: never call one equivalent.
  Widen the histories or the check until the oracle sees it, and keep going
  until a bug or a design question turns up.
- **Report classes of bugs:** the rule broken, and the measured share of
  generated inputs that break it. Never call one minor.

**Skills.**

- To explore an area of the code (or the whole repository), find where an
  oracle would help, or propose a new one, read
  `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md` in full
  and follow it.
- Before you create or change an oracle, or change production code that an
  oracle owns, read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`
  in full and follow it.
- Before you review oracle work, read
  `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md` in full.
- Before you act on review findings, read
  `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md` in
  full.
- Lint each oracle file and each changed production file after you edit it.
  Fix every report. Do not disable a rule.
- Typecheck each oracle file after you edit it (Vitest strips types without
  checking them).
- Oracle files: `libs/*/src/**/*.oracle.test.ts`. Gap check, one owned source file per run:
  `pnpm exec oracle-gaps --package libs/<lib> --source src/<owned file>.ts --seed 20261215`
  (owned today: `deck-layers` `src/layers/fourwings/heatmap/fourwings-heatmap.utils.ts`,
  `src/layers/fourwings/fourwings.utils.ts` (`getIntervalFrames` only) and
  `src/layers/fourwings/fourwings-tile.utils.ts` (`getCellLayerFrames` only);
  `deck-loaders` `src/fourwings/helpers/running-totals.ts` and
  `src/fourwings/lib/parse-fourwings.ts`; `data-transforms` `src/schema/schema.ts`;
  `datasets-client` `src/resolve-endpoint.ts`, `src/datasets.ranges.ts`, `src/endpoints.ts` and
  `src/datasets.utils.ts` (`getDatasetsLatestEndDate`, `getIsDatasetVersionDowngrade`,
  `getDatasetsExtent` and the related-dataset lookups);
  `dataviews-client` `src/url-workspace/url-workspace.ts` (`parseWorkspace`, `stringifyWorkspace`)
  and `src/resolve-dataviews.ts` (`getDataviewSqlFiltersResolved`, `resolveDataviews` and
  `mergeWorkspaceUrlDataviewInstances`);
  `api-client` `src/utils/search.ts`, `src/utils/errors.ts`, `src/utils/parse.ts`,
  `src/utils/cookies.ts`, `src/utils/token-storage.ts`, `src/utils/url.ts`,
  `src/utils/rate-limit.ts` and `src/api-client.ts` (fetch/retry/refresh, rate-limit queue,
  URL building)).
- Every lib with an oracle file gets an `oracle-gaps` Nx target from
  `scripts/oracle-gaps-plugin.mjs`; it checks the source files the oracles name in `owns:`
  (`pnpm nx run-many -t oracle-gaps`; append `--diff-base=<rev>` for changed lines only). It
  fails on any gap, unlike the bare CLI, which exits 0. `.github/workflows/oracle-gaps.yml`
  runs it on affected PRs. A new oracle needs no config.

<!-- END @tanstack/oracles -->

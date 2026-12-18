# @tanstack/oracles feedback log (preview, uncommitted)

- 2026-12-15 09:31 — Probing TypeScript libs in an Nx/pnpm monorepo. `references/problems.md` says "Run the probe with `npx tsx`"; tsx is not installed here (pnpm-only repo, `npx` would fetch it), and the libs need the `development` export condition plus package `#imports`. Worked around with the repo's own `jiti` and `NODE_OPTIONS=--conditions=development`. Would help: a line about resolving custom export conditions / subpath `#imports`, and preferring a TS loader already in the repo before `npx tsx`.
- 2026-12-15 09:40 — Probing. The chosen spot (`aggregateCell` over running totals) already has a randomized equivalence spec against the legacy slicing code; most probes confirmed it. The skill's "present each finding as a class" shape has no guidance for when the strongest finding sits in a sibling caller of the same helper (vectors layer averaging speed and direction separately) rather than in the owned function. Guessed: present it as a design question inside the spot.
- 2026-12-15 11:12 — First gap-check run refused: `owns: OWNS` (a shared `as const` array reused by five properties) is "not a literal list". The design skill says `owns` must be literal, but the natural thing with 5 laws on the same code is a shared constant; I had to paste the same list 5 times. Would help: accept a module-level `const` array literal, or say explicitly in oracles-design step 6 that a shared const is refused.
- 2026-12-15 11:52 — Proposing laws for a pure function (`getDatasetFilters`, one call, no state). The natural split (type, range enum, timestamp enum, boolean enum, string enum, list vs GeoJSON agreement, no throw) gives 7 laws, which fires the design-grammar trigger ("more than five laws"). The card is written for state/concurrency/retries; for a pure per-column classifier most of its steps (preservation relation, formal check) don't apply. Would help: let the trigger count laws that share one pure model function as one, or say how to apply the card briefly for pure functions.
- 2026-12-15 11:52 — The developer asked to fix one decided behavior (fields from every row, not only the first) directly in code with tests later, which contradicts "oracle first". Followed the developer. Would help: a line in oracles-explore on what to do when the developer explicitly opts a fix out of the oracle.
- 2026-12-15 11:53 — Authored mutants: a mutant that deletes a line needs `replace: ""`, but the loader refuses an empty `replace` ("lacks replace"). Workaround: replace with a comment line. Would help: allow an empty replace for deletions, or document the comment workaround in the mutant-gap-search card.
- 2026-12-15 13:00 — Constructed histories over an arbitrary built with `fc.boolean().chain(...)` (records whose shape depends on a flag) are refused at run time: "built a history the arbitrary cannot take back (its `canShrinkWithoutContext` is false)". The fix was to flatten the grammar (generate every field always, let the driver and model ignore what the flag makes irrelevant). Would help: oracles-design saying up front that `chain` arbitraries cannot carry constructed histories, with the flatten pattern.
- 2026-12-15 13:00 — `oracle-gaps` run in the background while `nx affected -t lint` ran: the gap check's temporary `.oracle-gaps-<pid>` directory inside the package made `eslint .` crash with ENOENT when the directory vanished mid-walk. Would help: put the scratch copy outside the package (OS temp), or document that lint must not run on the package during a gap check.

## 2026-12-15 — data-transforms configuration cleaners oracle

- `owns` built from a shared `const OWNS = [...]` passes lint and Vitest, and is only refused by
  `oracle-gaps` ("its owns list is not a literal list"). A lint rule (or a Vitest-time error) would
  catch it at the first run instead of after the oracle is written.
- Two approved laws conflicted on one corner: "clean twice is a no-op" and "a taken id gets `_n`"
  disagree for punctuation-only names (`'%'` + `_1` re-cleans to `'1'`). The design skill says to
  record the conflict as an open question; the oracle states it as a limit and the grammar avoids
  it. A worked example of "limit vs grammar exclusion" for such conflicts would help.

## 2026-12-16 — api-client: gap check breaks every spec that uses `test.extend` (vitest 5.1.2)

- Inside `oracle-gaps`, every ordinary spec whose `it` comes from `test.extend` fails with
  `FixtureParseError: The 1st argument inside a fixture must use object destructuring pattern ...
received "context"`. Cause: `oracle-gaps/capture-setup.mjs` (~lines 1350-1385) registers
  `beforeEach((context) => ...)` hooks. Vitest 5 wraps every `beforeEach` in `withFixtures`, and when
  the test file has fixture registrations it parses the hook's first parameter with `getUsedProps`,
  which throws on any non-destructured name. Nothing in the spec or its fixtures is involved (our
  fixtures' `async ({}, use)` parse fine). Fix in the package: destructure in those hooks, e.g.
  `beforeEach(({ onTestFinished, task }) => ...)`. No fix on the consumer side short of dropping `test.extend` from every spec.

## 2026-12-17 — dataviews-client explore

- 08:20 — Probing. `node node_modules/.bin/jiti probe.ts` fails (`SyntaxError: Invalid or unexpected token`): pnpm's `.bin/jiti` is a shell shim, not JS. Ran the shim directly, with `NODE_PATH=<root>/node_modules`, and from inside the lib with `NODE_OPTIONS=--conditions=development` so workspace deps resolve to `src`. `references/problems.md` could mention pnpm shims and running the probe from inside the package.
- 08:30 — The developer asked for oracles on three spots at once. The explore skill assumes one spot per session (present spots, "recommend one, and stop"). I guessed: probe all three, propose three potential oracles in one message, and build them one after another. A line on handling several spots in one session would help.
- Probing: `node node_modules/.bin/jiti probe.ts` fails (pnpm `.bin` entries are shell shims). Ran the shim directly with `NODE_PATH=<root>/node_modules`, from inside the lib with `NODE_OPTIONS=--conditions=development`. `references/problems.md` could mention pnpm shims.
- The developer asked for oracles on three spots at once; the explore skill assumes one spot ("recommend one, and stop"). Guessed: probe all three, propose three potential oracles in one message, build them one after another.

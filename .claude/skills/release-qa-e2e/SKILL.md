---
name: release-qa-e2e
description: Last step of release-qa. Fill the E2E column of a published release QA board — triage every check as automatable or not, write temporary Playwright specs in apps/platform-e2e for the automatable ones, run them with the durable suite, and republish the board with pass / fail / not automatable per check. Use after a release-qa board exists and someone asks to "fill the E2E column", "automate the QA board", or "run e2e for the release".
---

# Release QA board: E2E column

Input: a board made by `release-qa`. Output: a new version of the same artifact with `const E2E` filled in.
The ticks are in the artifact's `db`, so they carry over to the new version.

The specs are **temporary**. They live in `apps/platform-e2e/src/tests/release-qa/<base>/`, which is gitignored.
They are never committed and never count as 🧪 coverage (`features-list.mjs` skips that folder). The E2E result
does not replace the manual tick. It tells testers where to look first.

## 0. Preconditions

- `BOARD=$SCRATCH/release-qa-<base>/index.html`. If the file is gone, `read_artifact` the board and save its HTML
  there. Stop if it has no `const E2E = …` line: boards from before 2026-12 have no E2E column.
- The code under test is the board's head. `git rev-parse --short=10 HEAD` must match the board's `head` chip,
  and `git status --porcelain apps/platform libs` must be empty, because `platform:serve` builds the working tree.
  If either check fails, ask the user. Do not switch branches or stash for them.
- `apps/platform-e2e/.env` has `TEST_USER_EMAIL`, `TEST_USER_PASSWORD` and `TEST_USER_NAME`.
- Check :3003 (`lsof -i :3003`). Never kill or replace a server you did not start: see step 3.
- Delete every folder in `apps/platform-e2e/src/tests/release-qa/` other than `<base>`. They belong to old
  releases.

## 1. Triage every item

Read every item in `TIERS` and put each one in exactly one bucket:

1. **Durable test.** The item's `feature` names a 🧪 line in `../release-qa/platform-features-list.md`. The
   existing test reports on it. Write nothing.
2. **Not automatable.** Add it to `$SCRATCH/release-qa-<base>/triage.json` as `"<id>": "<reason>"`, with a reason
   that a tester understands:
   - it needs a user group or grant that the test user lacks (GFW, JAC, private datasets, VMS);
   - it is a judgement on visuals: colours, rendering quality, legend steps, animation, performance;
   - it is "confirm intended state", a flag or production config value, or a deploy-order check;
   - it is a human-only or third-party flow: captcha, email, a file opened in another app;
   - the data is not stable enough to assert on (real-time positions, data that changes daily).
3. **Temporary spec.** Everything else.

Show the user the three counts and the list of temporary specs. Ask whether to write all of them, Tier 01–02
only, or a list they pick. Each spec costs several minutes and runs against the real API. Items left out are not
put in `triage.json`: the board shows them as "—" (not assessed), not as "not automatable".

## 2. Write the specs

Write one file per board group, `src/tests/release-qa/<base>/<group-slug>.e2e.spec.ts`, with one test per item:

```ts
import { expect, test } from '../../../fixtures'

test(
  'Read-only workspace shows the disclaimer toast once',
  { annotation: { type: 'qa', description: 'p5-ro' } },
  async ({ page, workspacePage }) => {
    // …
  }
)
```

- Every test gets the `qa` annotation with its board item `id`. Never use `feature()` and never add tags.
- The board shows the test title under the result, so the title must say what the test checks. When only part
  of the item can be automated, the title names that part.
- Assert what the check text says a tester sees. Do not assert implementation details.
- Reuse `src/pages/*`, `src/helpers/*` (`TIMEOUTS`), `src/paths.ts` (`appPath()`, `MAP_PATH`), and the test ids
  in `@platform/config/selectors/*`. Do not edit those shared files for a temporary spec. Write the locator
  inline instead.
- To log in, use `loginPage.login()`. The `userResourcesCleanup` fixture deletes whatever a test creates. Give
  created resources unique names.
- When a selector is unknown, look at the live UI first with a throwaway spec in the same folder that writes
  `await page.locator('body').ariaSnapshot()` to a file in `$SCRATCH`, and delete it afterwards. Do not use
  the `playwright-test` MCP `planner_setup_page`: it runs the config's `webServer` command, and
  `serve-ssr.mjs` kills the server already on :3003, even one the user started.
- `waitForHydration(page, BASIC_INPUT_SELECTOR)` times out on a bare `/vessel-search` (as of 2026-12-04). Wait
  for `searchPage.basicInput` to be enabled instead.

## 3. Run and stabilise

Start one server for the whole run and keep it: `pnpm nx run platform:serve` (background), or reuse the user's
if `git status` is clean and its `.output` build is newer than the last app commit. Then run with the `e2e`
target, which has no serve dependency and reuses the server on :3003. Iterate on the new specs only:

```bash
PLAYWRIGHT_BROWSER=chromium pnpm nx e2e platform-e2e -- tests/release-qa/<base>/ --reporter=list
```

When a test fails, read `test-results/<test>/error-context.md` (error, call log and an aria snapshot of the
page) and `test-failed-1.png` to decide whether the test or the app is wrong. Do not judge from the error text
alone.

- **The test is wrong** (selector, timing, URL). Fix it, at most twice. If it still fails, delete the test and
  add the item to `triage.json` as `"could not automate reliably: <why>"`.
- **The app is wrong** (it does not do what the check says). Keep the test and let it fail.

The final run covers the whole suite, so items with a 🧪 `feature` get results from their durable tests too:

```bash
PLAYWRIGHT_BROWSER=chromium PLAYWRIGHT_JSON_OUTPUT_FILE=$SCRATCH/release-qa-<base>/e2e.json \
  pnpm nx e2e platform-e2e -- --reporter=list,json
```

## 4. Fill the column and republish

```bash
node .claude/skills/release-qa-e2e/scripts/e2e-results.mjs --board $BOARD \
  --report $SCRATCH/release-qa-<base>/e2e.json --triage $SCRATCH/release-qa-<base>/triage.json \
  --run "$(date +%F) · develop <head sha from step 0>"
```

The label names the code the server built, so use the sha checked in step 0, not `git rev-parse HEAD` now:
the user may commit while the suite runs.

The script replaces the whole `const E2E` line, so a re-run after a fix replaces the old results. It fails on an
id that is not on the board.

Then publish the new version. Never create a new artifact here: the ticks belong to this one.

1. `get_artifact` gives the version and the read mode. `list_files` gives the served paths.
2. `publish_files` with the slug, `base_version`, `shared_live` (when the read mode is not `owner`), the file
   `{ as: 'index.html', path: $BOARD }` and `label: "e2e <date>"`.
3. `read_artifact` and confirm that the `const E2E` line has the new `run` label.

## 5. Report

Reply with the link and four counts: passed, failed, not automatable, not assessed. List every failure with its
item text and note. A person must confirm each failure before anyone files a bug.

Per Global Fishing Watch AI policy, the generated specs and their results are drafts. The team owns them, and no
generated test goes into the repo unless someone has read and understood it.

To keep a test, the user must ask. Then move it to `src/tests/<Area>.e2e.spec.ts`, replace the `qa` annotation
with `feature('<path>')` and a tag from `src/tags.ts`, and run `pnpm nx features-list platform-e2e -c write`.
Show the diff and do not commit.

## Traps

- `PLAYWRIGHT_JSON_OUTPUT_FILE` writes nothing unless `json` is in `--reporter`.
- `test:local` serves the cached `build:app`. The first run after an app change rebuilds it (about 45 s).
- Retries are 0 locally, so a flaky test shows up as a failure. That is why step 3 checks the trace.

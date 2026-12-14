# Environment comparison (`CompareEnv`)

Opens the same map pages on two deployed environments at once, screenshots both, and fails when
they differ by more than a threshold. Use it to catch rendering drift, e.g. dev against staging
before a release. Nothing is committed: the leader's screenshot is the expected image.

| File                           | Role                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| `CompareEnv.e2e.spec.ts`       | One test per `COMPARISON_PATHS` entry, run in parallel.           |
| `CompareEnvPage.ts`            | Opens both envs, renders a path on each, compares and reports.    |
| `screenshots.config.ts`        | `COMPARISON_PATHS`: the pages to compare (`id` + path and query). |
| `../helpers/screenshotDiff.ts` | Pixel diff and red diff image (shared with `compare-envs.ts`).    |

## Running it

```sh
pnpm nx screenshots:compare-envs platform-e2e         # dev (leader) vs staging (follower)
pnpm nx screenshots:compare-envs platform-e2e -c ui   # Playwright UI mode, one worker
pnpm nx show-report platform-e2e                      # HTML report
```

It loads the **deployed** dev and staging sites: no local server or build. It needs full Chromium
(`pnpm exec playwright install chromium`, not `--only-shell`), see [GPU rendering](#gpu-rendering).

## Environment variables

| Variable                              | Default                                              | Meaning                                                   |
| ------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------- |
| `COMPARE_ENVS_LEADER`                 | `https://fishing-map.dev.globalfishingwatch.org`     | Reference env (expected image). Origin only.              |
| `COMPARE_ENVS_FOLLOWER`               | `https://fishing-map.staging.globalfishingwatch.org` | Env checked against the leader (actual image).            |
| `COMPARE_ENVS_MAX_DIFF_RATIO`         | `0.01`                                               | Share of pixels allowed to differ (0-1).                  |
| `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` | none                                                 | Basic auth for dev and staging, see [below](#basic-auth). |

Set them for one run on the command line, or keep them in `apps/platform-e2e/.env` (gitignored,
loaded by `playwright.config.mts`). The shell wins over `.env`.

```sh
# bash / zsh / Git Bash: this command only
COMPARE_ENVS_LEADER=https://globalfishingwatch.org pnpm nx screenshots:compare-envs platform-e2e
```

```powershell
# PowerShell: until the terminal is closed
$env:COMPARE_ENVS_LEADER = 'https://globalfishingwatch.org'
pnpm nx screenshots:compare-envs platform-e2e
```

An empty leader or follower falls back to its default. An empty `COMPARE_ENVS_MAX_DIFF_RATIO` is
read as `0`: any difference fails.

## How a test works

1. **Two contexts.** One browser context per env (1920×1080), with welcome popups off, English
   pinned, and basic auth when set.
2. **Load.** Each env runs a full `page.goto` to the path on its own origin, with
   `skipColorDomainSampling=true` so heatmap colours are not random. Both envs load at the same
   time, so time-dependent data is the same age on each side.
3. **Wait.** The map spinner mounts with `aria-busy="true"` and keeps it until every deck.gl layer
   has loaded. The test waits for it to go idle, racing a workspace error ("not found", "private",
   "error loading"). Both waits time out after 90 s.
4. **Screenshot**, after a 1 s margin for deck.gl's last frame. The first idle is final: on
   2026-12-11 no comparison page went busy again or changed a pixel in the 30 s after it.
5. **Decide.**

   | Leader | Follower | Result                                                            |
   | ------ | -------- | ----------------------------------------------------------------- |
   | error  | error    | Skipped: neither env has the workspace.                           |
   | error  | map      | Failed: "Only one env shows a workspace error". (And vice versa.) |
   | map    | map      | Compared.                                                         |

6. **Compare.** The leader's image is written as the snapshot
   (`test-results/compare-envs-leader/<id>.png`, emptied every run), then
   `toMatchSnapshot(<id>.png, { maxDiffPixelRatio })` checks the follower. The test also gets an
   `approx. pixel diff` annotation (channels differing by more than 32/255). It is stricter than
   Playwright's comparator, so it can exceed the threshold on a pass. Passes attach
   `<id>-expected/actual/diff.png`, so the report shows them in the same viewer as failures.

## Reading the report

- **Passed:** within the threshold. Open the images to see what still differs.
- **Failed on `toMatchSnapshot`:** differs by more than the threshold. Red pixels in the diff image.
- **Failed with "Only one env…":** the workspace exists on one env only.
- **Skipped:** neither env has the workspace.

Heatmap legend steps can change between two runs on the same env. Re-run before calling a
legend-only difference drift. Half-loaded maps usually mean a layer was added after the spinner's
first idle: `aria-busy` only covers layers deck.gl already has.

## Which spec runs

| Env var                        | Specs                                        |
| ------------------------------ | -------------------------------------------- |
| `PLAYWRIGHT_COMPARE_ENVS=true` | `*CompareEnv.e2e.spec.ts` in this folder     |
| `PLAYWRIGHT_SCREENSHOTS=true`  | every other spec here (production baselines) |
| neither (default, CI)          | the functional specs in `src/tests`          |

Nx builds its graph without either variable, so neither screenshot suite runs on CI.

## GPU rendering

The spec uses `channel: 'chromium'` (full Chromium, GPU WebGL). The default headless shell renders
on the CPU (SwiftShader), where dense layers freeze the page for minutes. A map wait that times out
with no failed request usually means this. See
`.claude/rules/workspace/headless-webgl-swiftshader.md`.

## Basic auth

Dev and staging sit behind basic auth. The credentials go as an `authorization` header to the env's
own origin only: on the API gateway the header breaks the app's cross-origin requests, and
`httpCredentials` left `page.goto` hanging on dev and staging (Playwright 1.65, 2026-12-04).

## Adding a page

Add `{ id: 'my_layer_default', path: '/map?...' }` to `COMPARISON_PATHS`. The path is an app route
with no origin and no `/platform`: from `https://<host>/platform/map?...` keep `/map?...`. Any
route works (`/vessel-search`, `/user`); `appPath()` adds the basename. Keep `id` unique (it names the
test and images) and avoid dense layers at low zoom. `ALL_URLS` also photographs these paths on
production for the baseline suite.

## Related

- `scripts/compare-envs.ts` (`pnpm nx compare-envs platform-e2e`): interactive tool that mirrors
  navigation between two Chrome windows and diffs on demand.
- `apps/platform-e2e/README.md`: the functional e2e suite.

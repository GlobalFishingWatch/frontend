# Oracle candidates for `@globalfishingwatch/responsive-visualizations`

Explored 2026-12-15 by Claude while j8seangel (GitHub `j8seangel`) set the task. None of the potential laws below has been approved yet. Each one says where its promise comes from. Where nothing in the repo decides a behavior, it is listed as a decision for the maintainers to make. Approve, change or reject each law before an agent builds its oracle.

Every finding comes from a probe: a small script that calls the real library code and prints the result. The probe sources are in `/private/tmp/claude-501/s/262490684306/scratchpad/rv-probes/` (temporary, so it may be cleared). Each finding below includes a minimal repro, so an agent can rebuild its probe. How to run one: bundle it with esbuild from `libs/responsive-visualizations/src` (`NODE_PATH=<repo>/node_modules esbuild probe.ts --bundle --platform=node --format=cjs --conditions=development`), then run the output with `node`. Hook probes use `@testing-library/react` `renderHook` on top of `jsdom`.

## What the library promises (authorities)

The library has few written promises. These are all of them:

- `README.md`: "Automatic switching between aggregated and individual data views", "Responsive sizing based on container dimensions", and the component examples.
- `src/charts/config.ts`: `MAX_INDIVIDUAL_ITEMS = 1000`, and `POINT_SIZES` with the comment "Ensure this is ordered from largest to smallest (24, 18, 12)".
- `src/charts/utils.ts`: the constants `minContrastText = 1.8` (WCAG) and `minContrastMichelson = 0.15`, and the name `getContrastSafeColor`.
- Commit `e0e55a24e5`: "block producing a new object identity which re-runs every data getter on resize sidebar". The intent is that a resize does not refetch data.
- Commits `191582b95c` and `f0d1cd06ca`: two separate fixes to the aggregated bar chart's stack totals and value lookup.

There are no existing tests in this library. The library also has no `vitest.config` and no `test` target yet (see "Setup" at the end).

## Findings, worst first

### F1. Data loading: the chart can settle on stale data or the wrong mode (possible bug)

**The class:** after props or the container size change while a data getter is still pending, the chart does not always end up showing what the latest getters and the latest size decide. An older `loadData` call that resolves later overwrites the newer result. Two ways this happens:

1. **Stale getter.** The getters change (for example, a filter change gives new `useCallback` getters) while the old request is still pending. The old response arrives last and replaces the new data.
2. **Resize while individual data is loading.** A large container starts loading individual data. The container then shrinks to a size where only the aggregated view fits. The aggregated view is set first, then the pending individual load finishes and switches the chart back to individual points that do not fit.

```ts
// R1: getA is slow, then props change to getB; B resolves first, A resolves last
data → A's rows (c0:9, c1:9, c2:9)          // expected B's rows (c0:1, c1:2)
// R2: loadData(600x400) waits for individual data; then loadData(600x60) (too short)
isIndividualSupported → true                 // expected false at 600x60
```

**Why I think it's wrong:** the README promises switching "based on available space" and "container dimensions". Showing data from getters the component no longer has breaks the data contract of `getAggregatedData` and `getIndividualData`. Nothing in the repo states this "latest request wins" rule explicitly, so it needs your approval (decision 1).
**Why it matters:** reports (activity evolution, events, vessel groups) show a chart for filters the user has already changed. Or the chart shows points that overflow a sidebar the user just resized.
**Why the tests miss it:** there are no tests, and both races need overlapping async calls.
**How often:** 135 of 300 random histories ended on the wrong chart. Each history was a random sequence of getter changes, resizes and out-of-order responses. As a calibration, the same probe with every response settled in order gave 0 of 300, so the probe's model is not the cause.

### F2. Bar chart density: columns narrower than 20 px always "fit" at the largest point size (possible bug)

**The class:** `getIsIndividualBarChartSupported` divides the width per column minus `2 * COLUMN_PADDING`. When a column is narrower than 20 px, `pointsByRow` is negative. Then the row count is negative, the needed height is negative, and every point size "fits". The function reports individual mode with point size 24 for any non-empty data up to 1000 items. At slightly more width, `pointsByRow` is 0 and the result is correct ("not supported"). So more room turns individual mode off.

```ts
getIsIndividualBarChartSupported({ data: 20 columns (one with 100 points), width: 200, height: 120 })
// → { isSupported: true, individualItemSize: 24 }   expected: not supported
// same data at width 400 → { isSupported: false }
```

**Why I think it's wrong:** the `POINT_SIZES` comment and the function's own check intend "the largest size whose rows fit in the height". A column narrower than one point holds no point. **Why it matters:** with many categories in a narrow container, for example a sidebar on mobile, the chart draws 24 px points over each other instead of bars. **Why the tests miss it:** there are no tests. **How often:** 5600 of 5600 non-empty cases with columns narrower than 20 px. Over a broad grid of widths, 2268 of 117,936 cases show "wider turns individual off".

### F3. Only `getIndividualData`, too dense: the aggregated fallback draws an empty chart (possible bug)

**The class:** when only `getIndividualData` is given and the points do not fit, the hook builds aggregated rows as `{ [labelKey], [individualValueKey]: count }`. The aggregated chart then reads `aggregatedValueKeys`, which default to `'value'`, not `'values'`. So every bar has no value. An item without the `values` key also throws (`value.length` of undefined).

```ts
// only getIndividualData: 10 columns x 150 points, 300x200
data[0] → { label: 'c0', values: 150 }   // the aggregated chart reads 'value' → empty bars
```

**Why I think it's wrong:** the README's first feature, "Automatic switching between aggregated and individual data views". **Why it matters:** no platform caller uses individual-only today (they all pass both getters), so no user hits this yet. It is a public API path, though. **How often:** every individual-only chart that falls back, unless the caller sets `aggregatedValueKey` equal to `individualValueKey`.

### F4. Timeseries density disagrees with the buckets the chart draws, and depends on the time zone (inconsistency)

**The class:** `getIsIndividualTimeseriesSupported` counts intervals as `floor(Duration.fromMillis(end - start).as(unit))`. It parses dates in the browser's local zone and uses 30-day months. `useFullTimeseries` draws `ceil(diff)` buckets in UTC with long-term months. When the two counts differ, individual mode is allowed with one bucket less room than the chart needs. The difference is common across DST changes, because a local day can be 23 h.

```ts
// TZ=Europe/Madrid, DAY, 2017-11-13 → 2018-07-26: the chart draws 255 buckets,
// density allows widths 1 px (up to 12 px) too narrow for them
// UTC, MONTH, 2015-02-03 → 2015-03-03: 1 bucket drawn, density counts 0
```

**Sources that disagree:** `src/lib/density.ts` (local zone, `Duration.fromMillis`, `floor`) and `src/charts/timeseries/timeseries.hooks.ts` (`getUTCDateTime`, `conversionAccuracy: 'longterm'`, `ceil`). **How often:** in Europe/Madrid, 254 of 4000 random ranges (245 too permissive, 9 too strict). In UTC, 3 of 4000. Decision 4.

### F5. Timeseries gap filling matches dates by string prefix (design question and possible bug)

`useFullTimeseries` finds a bucket's item with `bucketISO.startsWith(item[dateKey])`. These probes show the classes this creates:

```ts
// HOUR interval, item dated '2024-01-01' (value 7): all 4 hourly buckets get 7 (one value drawn 4 times)
// MONTH, item dated '2024-1' (no zero padding): October and November get 9, January gets 0
// numeric series, missing bucket: filled with { value: 0 } (an object), not 0
```

The third case mixes types inside one series. The line's `dataKey` is the plain key, so a missing bucket is probably drawn as a gap instead of 0. I did not probe the rendering. A range that starts mid-interval (Jan 15 → Apr 15, MONTH) draws Jan, Feb and Mar and drops April. It is not decided whether a partial last bucket belongs in the chart (decision 5).

### F6. Contrast-safe colors miss their own threshold for saturated colors (possible bug)

**The class:** `getContrastSafeColor(c, 'text')` lowers the OKLCH lightness until the WCAG contrast reaches 1.8, measured on the unclipped color. `toString()` then gamut-maps it into sRGB, and the color shown has a lower contrast. In `'line'` mode, a single `darken(deficit)` does not always reach Michelson 0.15.

```ts
getContrastSafeColor('#03fe2a', 'text') // contrast 1.776 vs #F4F9FA, expected ≥ 1.8
getContrastSafeColor('#2df79d', 'line') // Michelson 0.149, expected ≥ 0.15
```

**Authority:** the constants `minContrastText = 1.8` and `minContrastMichelson = 0.15` in `src/charts/utils.ts`. **Who hits it:** `DataComparisonLegend` (text) and every report line chart (line), with bright greens and cyans. **How often:** text mode 18 of 3000 random sRGB colors, line mode 2 of 3000. The function also only darkens, so on a dark background it cannot reach the threshold (`'#111'` on black returns black). That is decision 7.

### Not probed (suspicions only)

- `AggregatedBarChart` shows the stack total on the segment whose top equals the total, compared exactly. When the top segment is 0, two segments share that top, so the total may be printed twice. Float sums may also print it on no segment. This needs a render probe, and an e2e or component spec suits it better than an oracle.
- `useTimeseriesDomain` returns `[end, end - 1 interval]` and ignores `start`. It is unclear whether recharts reads it on a category axis.
- When a getter rejects, `loadData` rejects inside an effect that nobody awaits. The result is an unhandled rejection, and the placeholder stays up forever (R4 probe). It is a design question what the chart should show instead (decision 3).

## Potential oracles

Each potential oracle owns one public behavior. They are ordered by impact. O1 and O2 are the ones worth doing first.

### O1. Data loading and mode switching — `src/charts/hooks.ts` (`useResponsiveVisualizationData`, `callCachedDataGetter`)

**Owns:** what `data`, `isIndividualSupported` and `individualItemSize` settle on after any sequence of prop changes, resizes and getter responses, plus how often each getter is called.

```ts
loadData({ width, height })  // both getters, the points fit → individual data, size from density
loadData(resize)             // same getters → no new getter call
props: new getAggregatedData → the next load calls it once; once all requests settle, data = the new getter's data
getter rejects               // the next load calls it again
```

Potential laws:

- **L1 Latest wins.** For every sequence of getter changes, resizes and response orderings, once every pending getter has settled, `data`, `isIndividualSupported` and `individualItemSize` equal what the latest getters' data and the latest size decide. Authority: README, "based on available space" (decision 1). Catches F1 (135/300).
- **L2 Mode decision.** For every settled state, individual mode is on exactly when density accepts the aggregated data and then the individual data at the latest size. `data` is the individual data in individual mode and the aggregated data otherwise. `individualItemSize` is the density's size in individual mode and `DEFAULT_POINT_SIZE` otherwise. Authority: README, plus the hook's own branching (needs approval). Note: today a load where individual mode is accepted but `individualItemSize` is undefined keeps the previous size. L2 decides that case.
- **L3 Individual-only fallback.** For every call with only `getIndividualData` whose points do not fit, the fallback rows carry each column's point count under the key the aggregated chart reads. An item without the values key counts as 0 and does not throw. Authority: README (decision 2). Catches F3.
- **L4 One call per getter.** For every sequence of resizes with the same getter identities, each getter is called at most once. After a getter rejects, the next load calls it again. Authority: commit `e0e55a24e5`. The probe showed this holds today (R4, R5): a regression guard.
- **L5 No throw on valid input.** `loadData` resolves for every getter that resolves (including `undefined`). Rejection is decision 3, and stays a limit until then.
- **L6 `onIndividualSupportedChange`.** In `useResponsiveVisualization`, the callback is called with each new mode value. This is a candidate only. It needs a decision on whether a repeat call with the same value (for example, when the callback identity changes) is allowed.

Model: a list of pending requests, each tagged with its getter identity and size. The expected state is the density decision of the latest getter's data at the latest size. Histories: random interleavings of `rerender(newGetters)`, `loadData(size)` and resolving one pending request (the probe in `race.probe.tsx` is a working start). Constructed histories: R1 and R2 above. Calibration: settling requests in order must give a passing history, and a planted "older data" answer must be rejected.

### O2. Individual-view density — `src/lib/density.ts` (`getIsIndividualBarChartSupported`, `getIsIndividualTimeseriesSupported`, `getColumnsStats`)

**Owns:** whether a dataset fits as individual points in a given box, and at what point size.

```ts
getIsIndividualBarChartSupported({ data, width, height, ... }) // → { isSupported, individualItemSize ∈ POINT_SIZES }
getIsIndividualTimeseriesSupported({ data, start, end, timeseriesInterval, width, height, ... })
```

Potential laws:

- **D1 Item cap.** For every dataset with more than `MAX_INDIVIDUAL_ITEMS` items, neither function supports individual mode. 1000 is allowed. Authority: `config.ts`. Holds today (P5).
- **D2 Bar layout fits.** For every dataset and box, the bar function accepts point size `s` exactly when every column fits at least one point per row (`floor((width/columns − 2·COLUMN_PADDING) / (s + POINT_GAP)) ≥ 1`) and the tallest column's rows fit in `height − AXIS_LABEL_PADDING − COLUMN_PADDING − COLUMN_LABEL_SIZE`. It returns the largest accepted size from `POINT_SIZES`. Authority: the `POINT_SIZES` comment (approval needed for the "at least one point per row" condition). Catches F2.
- **D3 More room never hurts.** For every dataset, growing the width or the height never turns individual mode off and never lowers the point size. Decision 6. Catches F2 (2268 cases).
- **D4 Timeseries fits the drawn buckets.** For every range and interval, in every time zone, timeseries individual mode requires `buckets × DEFAULT_POINT_SIZE ≤ width − 2·TIMESERIES_PADDING`, where `buckets` is the number of buckets the chart draws (O3's T1), and `tallest × (DEFAULT_POINT_SIZE + POINT_GAP) < height − AXIS_LABEL_PADDING`. Decision 4. Catches F4. Run histories under `TZ=Europe/Madrid` as well as UTC.
- **D5 Column totals.** For every aggregated dataset, a column's total is the sum of its stacked keys' values (number, numeric string, or `{ value }`). For every individual dataset, it is the length of the values array. Decision 8: today a column that lacks one of the stacked keys counts as 0. That only causes an extra individual fetch, because the final decision is checked again on the individual data.
- **No throw on valid input** applies: every valid input returns, including empty data (probe: empty data returns `isSupported: true, size 24`; decision 6 also decides that case).

Model: a geometric fit computed directly from the box and the column counts, independent of the formula's ordering. Histories: grids and random columns, widths and heights, with constructed histories at column width 20 ± 1 px, rows exactly equal to the available height (`<` versus `≤`), and 1000/1001 items.

### O3. Timeseries buckets — `src/charts/timeseries/timeseries.hooks.ts` (`useFullTimeseries`)

**Owns:** the full timeseries the aggregated and individual timeseries charts draw: one row per interval, with each item's value placed in its bucket and zeros elsewhere.

```ts
useFullTimeseries({
  start: '2024-01-01',
  end: '2024-01-04',
  interval: 'DAY',
  data: [{ date: '2024-01-03', value: 5 }],
})
// → [{ date: '2024-01-01T00:00:00.000Z', value: 0 }, { …02…, value: 0 }, { …03…, value: 5 }]
```

Potential laws:

- **T1 Buckets.** For every `start < end` and interval, the rows are the starts of every interval that overlaps `[start, end)`, in order, without duplicates. Decision 5 settles whether a partial last interval is included.
- **T2 Placement.** For every item whose date falls in the range, its value appears in exactly the bucket that contains its instant (compared as time, not as a string prefix), and in no other bucket. Catches F5 (HOUR with date-only items, the `'2024-1'` case).
- **T3 Zero fill.** For every bucket without an item, the value is the zero of the series' shape: `0` for a numeric series, `{ value: 0 }` for an object series, `[]` in individual mode. Catches F5's mixed types.
- **T4 Conservation.** For every dataset, the sum of the bucket values equals the sum of the in-range items' values.

The hook only wraps `useMemo`, so the driver can call it through `renderToString` (see `fullts.probe.tsx`). An agent may extract the body to a pure function if that makes the code clearer. The oracle stays the same either way.

### O4. Contrast-safe colors — `src/charts/utils.ts` (`getContrastSafeColor`)

**Owns:** the color the charts and `DataComparisonLegend` draw against the report background.

- **C1 Text contrast.** For every valid CSS color `c`, `getContrastSafeColor(c, 'text')` has WCAG contrast ≥ 1.8 against the background, measured on the sRGB color it returns, whenever darkening can reach that contrast. Authority: `minContrastText`. Catches F6 (18/3000).
- **C2 Line contrast.** For every valid color, the `'line'` output has Michelson contrast ≥ 0.15 against the background. Authority: `minContrastMichelson`. Catches F6 (2/3000).
- **C3 Unchanged when already safe.** For every color that already meets the threshold, the output is the same displayed color. Applying the function a second time changes nothing. Observed to hold.
- **C4 Invalid input.** For every empty or unparseable color, the result is `'#000000'` with a warning, and no throw. Observed to hold.

Decision 7 (dark backgrounds) is a limit until it is decided. This is the smallest oracle. A good first one if you want something quick and green.

### Not worth an oracle

- `getResponsiveVisualizationItemValue` and `useValueKeys`: a law for either would only restate the code.
- The recharts components (`AggregatedBarChart`, `IndividualTimeseries`, …): what they promise is visual. Use an e2e or screenshot spec in `apps/platform-e2e` instead, for example for the stack-total suspicion.

## Decisions needed (most important first)

1. **Latest wins (L1):** once all requests settle, does the chart always show the latest getters' data at the latest size? (Recommended: yes. The fix ignores responses from superseded `loadData` calls.)
2. **Individual-only fallback (L3):** which key should the fallback rows use: the first `aggregatedValueKey`, or should the hook pass `individualValueKey` to the aggregated chart?
3. **Getter rejection:** keep the placeholder, show an empty or error state, or rethrow to an error boundary?
4. **Timeseries width rule (D4):** should it count exactly the buckets the chart draws, in UTC, whatever the user's time zone?
5. **Partial buckets (T1):** when `start` or `end` falls inside an interval, is that interval drawn?
6. **Monotonic density (D3), and empty data:** is "more room never turns individual mode off" a rule? Should empty or all-zero data go individual or aggregated?
7. **Contrast on dark backgrounds:** should `getContrastSafeColor` lighten when darkening cannot reach the threshold?
8. **Stacked totals with a missing key (D5):** count the missing key as 0, and keep the other keys?

## Setup an agent needs first

- Add `libs/responsive-visualizations/vitest.config.mts`, modeled on `libs/deck-loaders/vitest.config.mts`, that includes `src/**/*.oracle.test.ts`. O1 needs `environment: 'jsdom'` (or a per-file `// @vitest-environment jsdom`). `@testing-library/react` and `jsdom` are already in the root `node_modules`.
- Oracle files: `src/**/<area>.<behavior>.oracle.test.ts`, for example `src/charts/data-loading.oracle.test.ts`, `src/lib/density.fit.oracle.test.ts`, `src/charts/timeseries/timeseries.buckets.oracle.test.ts`, `src/charts/contrast.oracle.test.ts`.
- Gap check, one owned file per run: `pnpm exec oracle-gaps --package libs/responsive-visualizations --source src/<owned file>.ts --seed 20261215`.
- After approval, add the owned files to the "owned today" list in the root `CLAUDE.md`.

## Agent briefs (one agent per oracle, they can run side by side)

> **O1:** Read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md` in full and follow it. Build the oracle described as O1 in `libs/responsive-visualizations/ORACLES.md`, using only the laws marked approved there. Do the setup section first. Red first: R1 and R2 must fail on the unchanged code. Then fix `src/charts/hooks.ts` and close the gaps for `src/charts/hooks.ts`.

> **O2:** The same brief, for O2 and `src/lib/density.ts`. D2 and D3 must fail on the unchanged code at the 20 px column edge. D4 must fail under `TZ=Europe/Madrid`.

> **O3:** The same brief, for O3 and `src/charts/timeseries/timeseries.hooks.ts`.

> **O4:** The same brief, for O4 and `src/charts/utils.ts`.

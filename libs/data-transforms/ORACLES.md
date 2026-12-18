# Oracle proposal: `@globalfishingwatch/data-transforms`

Status: **two oracles adopted, eight proposed** (2026-12-15). Every law under "Proposed" is a
_potential law_. A maintainer must approve it, or settle the design question it depends on, before
an agent writes the oracle. When you approve one, write your name, GitHub login and the date next
to it; the oracle file records that decision as its authority.

Every finding comes with a probe: a small script that calls the real code and prints what happens.
The probes are in [`oracle-probes/`](oracle-probes/) and run from the repository root:

```sh
NODE_OPTIONS=--conditions=development node_modules/.bin/jiti libs/data-transforms/oracle-probes/<probe>.ts
```

Generated runs use fast-check seed 20261215. A share such as "474 of 2000" depends on the probe's
generator, which is in the probe file. Probes only sample the design: once an oracle runs, it
generates inputs over the whole space and often finds more.

## Adopted

| Oracle                                                              | Owns (`src/schema/schema.ts`)                                                                                                           | Laws | Tests |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---- | ----- |
| [Filter inference](src/schema/schema.filters.oracle.test.ts)        | `getDatasetFilters` and its call tree                                                                                                   | 8    | 648   |
| [Property-name cleaners](src/schema/schema.cleaners.oracle.test.ts) | `getFilterIdClean`, `normalizePropertiesKeys`, `getDatasetFiltersClean`, `getDatasetConfigurationClean`, `dedupeFeaturesPropertiesKeys` | 7    | 210   |

Gap check: `pnpm nx run data-transforms:oracle-gaps` (205 mutants, 205 killed, 0 gaps as of
2026-12-15). CI runs it on every pull request that affects the lib (`.github/workflows/oracle-gaps.yml`).
When a proposed oracle is adopted, add its source file to the `oracle-gaps` target in
`project.json` and to the "owned today" list in the root `CLAUDE.md`.

## Summary of proposals

| #   | Potential oracle       | Owns                                                                           | What the probes found                                                                                                 | Priority |
| --- | ---------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | -------- |
| O1  | Viewport membership    | `features/filter-features-by-bounds.ts`                                        | A cell at lon 0 is dropped from every viewport; a cell at lat 0 is kept in every viewport                             | High     |
| O2  | CSV track upload       | `list-to-track-segments/`, `coordinates.ts#parseCoords`                        | One empty time cell scrambles the track's order; points beside an antimeridian crossing vanish; `-45.5` read as 45°5′ | High     |
| O3  | Track and event bbox   | `segments/segments-to-bbox.ts`, `events/events-to-bbox.ts`                     | Points with a 0 coordinate are ignored; an equator-only track gives an `Infinity` bbox                                | High     |
| O4  | Antimeridian           | `wrap-longitudes/wrap-longitudes.ts`                                           | A polygon's hole moves to another world copy than its outer ring; split handles one seam only                         | High     |
| O5  | Upload column guessing | `schema/guess-columns.ts#guessColumnsFromFilters`                              | `platform` is guessed as latitude, `last_update` as the time column; `lat_long` is both lat and lon                   | High     |
| O6  | Point upload           | `points/points-to-geojson.ts#pointsListToGeojson`, `dates/dates.ts#getUTCDate` | Empty time cells become 1970 or "now" without a date error; a falsy id is replaced by the row index                   | High     |
| O7  | CSV header text repair | `files/text-encoding.ts#fixTextEncoding`                                       | Every accent is "repaired" as `ç`: `País` → `Paçs`                                                                    | Medium   |
| O8  | Vessel track decoding  | `track-value-array-to-segments/`                                               | Correct today; O(values × segments) time (3 s for 1.4M values in 10,000 segments)                                     | Medium   |

**One class runs through O1, O2 and O3: `0` read as "missing".** Coordinates and timestamps are
read with `||` or tested with `&&`, so the equator, the prime meridian and epoch 0 behave as if the
value were absent. `numbers/toFiniteNumber`'s JSDoc already states the opposite rule ("`0` itself
is preserved"), and `deck-layers` `fourwings-tile.utils.spec.ts:22` works around it in a test
("Never 0 … the cell drops out of every viewport"). The filter-inference oracle fixed the same
class in `getDatasetFilters`. One decision ("`0` is a value") would settle it in all three.

---

## O1. Viewport membership

**Owns:** `isFeatureInBounds` and `filterFeaturesByBounds`. **Callers:** `deck-layers`
`_shared/tiles.utils.ts#getViewportFeatures`, `FourwingsClustersLayer.ts:560`,
`fourwings-tile.utils.ts:108`. They feed viewport values, clusters and the positions-over-limit
check.

```ts
isFeatureInBounds(cell(5, 5), { west: -10, east: 10, south: -10, north: 10 }) // → true
filterFeaturesByBounds({ features, bounds }) // → the features in bounds, in their order
```

### Finding 1 (possible bug): a coordinate of exactly 0 counts as missing

The coordinates are read with `||` (`filter-features-by-bounds.ts:43-48`). A fourwings cell's
`coordinates` start at its south-west corner, so whole grid lines are hit, not rare points:

```ts
isFeatureInBounds(cell(0, 5), { west: -10, east: 10, south: -10, north: 10 }) // → false, expected true
isFeatureInBounds(cell(5, 0), { west: -10, east: 10, south: 1, north: 10 }) // → true, expected false
```

- The prime-meridian column of cells drops out of every viewport. The equator row stays in every
  viewport, even one far from it: `lat` is `undefined`, so both latitude tests are false.
- **How often:** 383 of 2000 random viewports over a 1° grid have at least one wrong cell; 2767
  wrong cells at lon 0 and 3392 at lat 0, **none with any other cause**.
- **Probe:** `p1-bounds.ts`.

### Potential laws

- **L1.1** For every feature and bounds, the feature is kept iff its latitude is in
  [south, north] and some world copy of its longitude is in (west, east). _Authority:_ the spec
  comment above; needs approval. Fails today, only at 0.
- **L1.2** For every list of features, `filterFeaturesByBounds` returns exactly the features that
  `isFeatureInBounds` keeps, in order. Holds today apart from the 0 cases.

### Design question

Longitude bounds are exclusive (`lon === west` → out), latitude bounds inclusive
(`lat === north` → in). Which is intended?

---

## O2. CSV track upload

**Owns:** `listToTrackSegments` (with its private sort and antimeridian split),
`check-record-validity.ts#checkRecordValidity`, and `coordinates.ts#parseCoords` as the track
uses it. Observed through `segmentsToGeoJSON`, as `getTrackFromList`
(`apps/platform/.../datasets-parse.utils.ts`) does.

```ts
listToTrackSegments({ records, latitude: 'lat', longitude: 'lon', startTime: 't', lineId: 'id' })
// → one line per id; points in time order; a new segment where |Δlon| > 180
```

### Finding 1 (possible bug): one empty time cell scrambles the track

The sort comparator returns `1` whenever either record has no timestamp. It is not a consistent
order, so `Array.sort` may return any order. papaparse turns an empty CSV cell into `null`.

```ts
t: ['2025-01-03', null, '2025-01-01'] // → points stay in that order; the track zig-zags
```

**How often:** 474 of 2000 shuffled random-walk tracks with **one** empty time cell come out of
time order; 0 of 2000 with none. **Probes:** `p1b-realistic.ts`, `p1-list-to-track.ts`.

### Finding 2 (possible bug): points beside an antimeridian crossing vanish

The split can leave a one-point run (the repository's own test expects `[-179.5]` alone), and
`segmentsToGeoJSON` drops every segment of length ≤ 1.

```ts
lon: [179, 179.5, -179.5] // → GeoJSON [[179, 1], [179.5, 1.5]]: -179.5 is gone
```

**How often:** 20 of 57 generated crossing tracks lose points (23 of 544 points).
**Probe:** `p1b-realistic.ts`.

### Finding 3 (possible bug): signed number strings are read as degrees and minutes

`parseCoords` sends strings to `geo-coordinates-parser`, which reads `"-45.5"` as 45°5′:
`("-45.5", "-10.25")` → `[-45.08333, -10.41667]`, about 45 km off. Unsigned strings
(`"45.5"`) are dropped: 1852 of 2000 generated number-string pairs. papaparse keeps `+45.5` as a
string, so a CSV can reach this. **Probes:** `p2b-strings.ts`, `p2c-papaparse.ts`, `p2d-plus.ts`.

### Finding 4 (inconsistency): the upload check and the track disagree

The upload form checks the first row with `checkRecordValidity` (`NewTrackDataset.tsx:212`);
`listToTrackSegments` applies other rules. They disagree on 781 of 2000 generated cells: the
check accepts and the track drops 715 (`"45abc"`, `"1e1"`, `"0x10"`, `"45°30'N"`), the check
rejects and the track keeps 66 (`lon: 200`, which then vanishes by finding 2). DMS support in
`parseCoords` cannot be reached here: `isValidLngLat` filters DMS strings out first.
**Probe:** `p2-validity.ts`.

### Finding 5 (possible bug): 0 is missing here too

Timestamp `0` loses its `timestamp`; line id `0` becomes `no_id-0`. Integer line ids come out in
numeric key order, not first appearance, so colours follow that order (ids 10, 2 → 2 gets the
first colour). **Probe:** `p1-list-to-track.ts`.

### Potential laws

- **L2.1** For every list of records, the points with a timestamp in each line are in
  non-decreasing time order. _Authority:_ the existing test "keeps a track crossing the prime
  meridian as one line, in time order". Fails today.
- **L2.2** For every record with finite lat in [-90, 90] and lon in [-180, 180], a number or a
  number string, exactly one point at that position appears in the segments and in the GeoJSON.
  _Authority:_ needs approval. Holds for numbers in the segments; fails in the GeoJSON and for
  strings.
- **L2.3** For every output segment, consecutive points differ by at most 180° in longitude.
  _Authority:_ the test "splits a track crossing the antimeridian". Holds.
- **L2.4** For every record, `checkRecordValidity` reports no lat/lon error exactly when
  `listToTrackSegments` keeps it. _Authority:_ needs approval. Fails today.
- **L2.5** For every record, its timestamp is `getUTCDate(cell)` whenever that date is valid,
  epoch 0 included. Fails at 0.
- **L2.6** No throw on any list of records.

### Design questions

1. At a crossing, interpolate a point on ±180 on each side, or keep one-point runs as points?
2. A longitude outside [-180, 180]: reject or wrap?
3. Keep DMS strings (then the check must accept them) or drop `parseCoords`'s string branch?
4. Records with no time: sort last, or drop?
5. Line order: first appearance, or numeric key order?

---

## O3. Track and event bbox

**Owns:** `segmentsToBbox`, `getBboxFromPoints`, `eventsToBbox`. **Callers:** `FitBounds.tsx:171`,
`SearchBasicResult.tsx:181`, `VesselAreas.tsx:61`, `ActivityByVoyage.tsx:86`, track-labeler,
port-labeler.

```ts
segmentsToBbox([
  [
    { longitude: -5, latitude: -2 },
    { longitude: 5, latitude: 3 },
  ],
]) // → [-5, -2, 5, 3]
```

### Finding (possible bug): points with a 0 coordinate are ignored

`if (p.longitude && p.latitude)` and the `||` in `eventsToBbox` drop them:

```ts
segmentsToBbox([[(-5, -2), (0, 0), (5, 0)]]) // → [-5, -2, -5, -2], expected [-5, -2, 5, 0]
segmentsToBbox(equatorOnlyTrack) // → [Infinity, Infinity, -Infinity, -Infinity], passed to fitBounds
```

**How often:** 114 of 2000 random-walk tracks on an integer grid; every miss has a 0 coordinate.
On a 0.5° grid, 68 of 2000. **Probes:** `p2-track-bbox.ts`, `p4-bbox.ts`.

### Potential laws

- **L3.1** For every non-empty track and list of events, the bbox contains every finite point in
  some world copy. _Authority:_ needs approval; the `toFiniteNumber` zero rule. Fails today.
- **L3.2** For every track whose consecutive longitudes differ by at most 180°, the bbox is
  [min lon, min lat, max lon, max lat], with east past 180 when the track crosses the
  antimeridian (`[10, 179, -179]` → `[10, 1, 181, 1]`). _Authority:_ the wrap-longitudes tests.
  Holds apart from 0.

### Design questions

What should an empty input return? Can a track that circles the world give a bbox wider than 360?

---

## O4. Antimeridian

**Owns:** `unwrapFeatureLongitudes`, `splitGeometryAtAntimeridian`, `wrapGeometryBbox`.
**Callers:** area reports (`area-reports.utils.ts:159-163`, `areas.slice.ts:168`),
`tiles.utils.ts:251`, `reports-timeseries.hooks.ts:274`, `ContextLayer`, `UserBaseLayer`.

```ts
unwrapFeatureLongitudes(f) // → f itself when nothing moves, else a copy shifted by whole worlds
splitGeometryAtAntimeridian(g) // → a MultiPolygon in [-180, 180] covering the same places
wrapGeometryBbox(g) // → a bbox covering every vertex, possibly past 180, for fitBounds
```

### Finding 1 (possible bug): a hole moves to another world copy

Each ring is shifted by its own mean longitude, so a hole can land outside its polygon; the area
it cut out then counts as inside.

```ts
unwrapFeatureLongitudes(Polygon([outer 175..185], [hole 181..183])) // → outer 175..185, hole -179..-177
```

**How often:** 48 of 2000 generated holed polygons near the seam. **Probe:** `p3-unwrap.ts`.

### Finding 2 (inconsistency): a point at exactly 180 moves

`Math.round(0.5)` is 1, so `[180, 0]` becomes `[-180, 0]` and a new object is returned, against
the existing test "leaves coordinates already in range untouched". **Probe:** `p3-unwrap.ts`.

### Finding 3 (possible bug): split handles one seam and one world

For input spanning less than 360°, coverage is exact (0 of 1744 changed). Input spilling over both
seams keeps only the eastern spill; input two worlds away (530..550) is cut short.
**Probe:** `p4-split.ts`.

### Finding 4 (design question): the bbox is not always the narrowest

`wrapGeometryBbox` never misses a vertex (0 of 2000) but is wider than needed in 99 of 2000
multipolygons (parts at -173, 127, -4: width 230 where 192 covers). **Probe:** `p5-bbox-coords.ts`.

### Potential laws

- **L4.1** For every feature, each unwrapped position equals the input modulo 360, and the rings
  of one polygon shift together. _Authority:_ the JSDoc ("inverse of wrapFeatureLongitudes").
  Fails today.
- **L4.2** For every feature already in [-180, 180], the same object is returned. _Authority:_ the
  existing test. Fails at 180.
- **L4.3** For every Polygon or MultiPolygon spanning less than 360°, a point is inside the split
  output iff a world copy of it is inside the input, and the output stays within ±180. Holds.
- **L4.4** For every geometry, `wrapGeometryBbox` covers each vertex in some world copy, width ≤ 360. _Authority:_ `get-turf-bbox.test.ts`. Holds.

### Design questions

1. A ring that straddles the seam cannot sit inside ±180 without a cut (197 of 2000 keep a vertex
   outside): "mean in range" or "every vertex in range"?
2. A LineString shifts as a whole, the same positions as a MultiPoint one by one. Intended?
3. GeometryCollection is ignored. Support it?
4. Should the bbox be the narrowest cover? Should split accept spans of 360° or more?

---

## O5. Upload column guessing

**Owns:** `guessColumnsFromFilters`. **Callers:** `getTracksDatasetMetadata`,
`getPointsDatasetMetadata`, `getPolygonsDatasetMetadata` (`datasets-upload.utils.ts:100,121,182`)
put the guesses straight into the dataset configuration.

```ts
guessColumnsFromFilters(['lat', 'lon', 'obs_time']) // → { latitude: 'lat', longitude: 'lon', timestamp: 'obs_time' }
```

### Finding (possible bug): the first column containing a candidate wins

With no exact match, the first column that contains any candidate of 3+ letters wins
(`new RegExp(candidate).test(column)`); column order decides, not match quality.

```ts
guessColumnsFromFilters(['platform', 'lat_dd', 'lon_dd', 'obs_time']) // → latitude 'platform'
guessColumnsFromFilters(['lat_long', 'speed']) // → latitude and longitude both 'lat_long'
```

`relation`, `plate_number` become latitude; `salon` beats `longitude_wgs84`; `last_update` beats
`event_time`. **How often:** over 2000 shuffled headers with one real column each and 0–4 decoys,
latitude wrong 331, longitude 268, time 499. **Probe:** `guess-columns.ts`.

### Potential laws

- **L5.1** For every header list, an exact name match wins over a partial one. Holds.
- **L5.2** For every header list, latitude and longitude are different columns. Fails.
- **L5.3** For every header list, a partial match counts only on whole `_`-separated words of the
  cleaned id (`gps_lat` yes, `platform` no). Needs approval.
- **L5.4** For every permutation of the headers, the guess is the same. Fails.

### Design question

When several columns match, should the best match win instead of the first?

---

## O6. Point upload

**Owns:** `pointsListToGeojson` and `getUTCDate` as it reads time cells.

```ts
getUTCDate('') // → 1970-01-01
getUTCDate(null) // → 1970-01-01
getUTCDate(undefined) // → now
getUTCDate(1705312800) // → 1970-01-20 (unix seconds read as milliseconds)
getUTCDate('n/a') // → Invalid Date
```

### Finding 1 (possible bug): an empty time cell becomes a date, with no date error

An empty or `null` cell gives time 0 (1970); a missing key gives "now". Neither sets
`metadata.hasDatesError`; only text like `'n/a'` does. The points stretch the dataset's time
range, and the upload's date error never shows. 500 of 500 empty-like cells read as a valid date,
in UTC, Los Angeles and Tokyo alike. `schema.ts` already treats `null`, `undefined` and `''` as
empty cells. **Probe:** `dates-empty.ts`.

### Finding 2 (possible bug): a falsy id is replaced by the row index

`id && cleanedPoint[id] ? cleanedPoint[id] : index` turns id `0`, `''` or `null` into the row index,
which also counts rows dropped for bad coordinates. With a unique integer id column, 247 of 1000
outputs differ from the cell and 74 of 1000 collide: ids `[a, 0, (dropped), 1, null, 4]` →
`["a", 1, 1, 4, 4]`. **Probe:** `misc.ts`.

### Finding 3 (possible bug): numbers bypass coordinate validation

`parseCoords(123, 45)` returns latitude 123 and `parseCoords(NaN, 3)` a `NaN` latitude: the number
branch skips validation that the string branch applies. `pointsListToGeojson` uses it unguarded.
**Probe:** `p5-bbox-coords.ts`.

### What holds

Day-only strings (`yyyy-MM-dd`, `dd/MM/yyyy`, `yyyy-MM-dd 00:00:00`) read as UTC midnight in all
three time zones (0 of 3000 off).

### Potential laws

- **L6.1** For every empty cell, the point gets no time and `hasDatesError` is set. _Authority:_
  needs approval. Fails 100%.
- **L6.2** For every date string in a supported format, the time is the same in every machine
  time zone. _Authority:_ README "UTC date conversions". Holds.
- **L6.3** For every id column with unique values, output ids equal the cells. Needs approval.
  Fails.
- **L6.4** For every point kept, latitude is in [-90, 90] and longitude in [-180, 180]. Fails for
  numbers.

### Design question

papaparse runs with `dynamicTyping: true`, so a unix-seconds column arrives as numbers and is read
as milliseconds (1970), and a year column (`2024`) as 2 seconds after the epoch. Read small numbers
as seconds or years, or reject them?

---

## O7. CSV header text repair

**Owns:** `fixTextEncoding`. **Caller:** `datasets-parse.utils.ts` runs every CSV header through
it before `getFilterIdClean`.

### Finding (confirmed defect): every accent becomes `ç`

All 11 `from:` entries are the same character, U+FFFD `�`. The first rule (→ `ç`) catches every
`�`, so the `é`, `í`, `ñ`, `°`… rules can never fire.

```ts
fixTextEncoding('Pa�s') // → 'Paçs', expected 'País'
fixTextEncoding('Temperatura �C') // → 'Temperatura çC'
```

**How often:** 1827 of 2000 Latin-1 words misread as UTF-8 come out wrong; only `ç` words survive.
**Probe:** `text-encoding.ts`.

**Root cause:** once text is decoded to U+FFFD the letter is gone, so no replacement table can
restore it. The fix belongs in the read step: decode the file as `windows-1252` when UTF-8
decoding produces U+FFFD. That makes this a small fix with a unit test, or a one-law oracle on the
read step:

- **L7.1** For every string of Latin-1 letters saved as windows-1252, the header read back equals
  the string. _Authority:_ the function's comments name each target letter. Fails 91% today.

---

## O8. Vessel track decoding

**Owns:** `trackValueArrayToSegments`. **Callers:** `dataviews-client` `resources-slice.ts:76`
(every vessel track), track-labeler.

```ts
trackValueArrayToSegments([null, nSeg, ...offsets, ...ints], ['lonlat', 'timestamp']) // → points, fields scaled
```

- **L8.1** For every list of segments, decoding what an independent encoder of the API format
  produces gives back the same points, with empty segments removed. _Authority:_ the JSDoc
  ("inverse of formatterValueArray") and the existing test. **Holds** (0 of 2000, with and
  without empty segments). **Probe:** `p3-value-array.ts`.
- **Performance:** it calls `segmentIndices.includes` once per value, O(values × segments): 1.4M
  values take 72 ms with 10 segments, 365 ms with 1000, 2980 ms with 10,000. The oracle would hold
  correctness while that becomes a pointer to the next offset.

---

## Looked at, not proposed

- **`stickToClosestInterval`:** end > start, snapping twice is a no-op, both ends on a unit
  boundary, output in UTC: 0 failures in 3000 ranges in each of three time zones. A reversed range
  stays reversed; callers pass ordered ranges. **Probe:** `stick.ts`.
- **`toFiniteNumber`:** whitespace-only strings, `false` and `[]` become `0`, `'0x10'` becomes 16.
  Its JSDoc names only `null`, `undefined` and `''`. Worth a one-line fix and a unit test, not an
  oracle. **Probe:** `misc.ts`.
- **`filter-tracks-coordinates/`:** nothing in the lib calls it; `deck-loaders` has a diverged
  copy (`src/user/lib/utils.ts`). Put an oracle on that copy, or delete this one.
- **`filterSegmentsByTimerange`:** only track-labeler calls it; both ends exclusive and timestamp
  0 counted as non-temporal are design questions. Low.
- **`mergeTrackChunks`, `guessColumn`, `resolveVesselPropertyColumn`, `wrapLongitudes` and
  friends, `normalizeLongitude`:** a law would restate the code.
- **`union/`, `dissolve/`, `buffer/`:** thin wrappers over polyclip and turf; `union.test.ts`
  covers them. A law would test the dependency.
- **`formatDateForInterval`:** locale formatting.
- **`geoJSONToSegments`, `getSegmentExtents`:** fit later as the round trip of
  `segmentsToGeoJSON`, inside O2.

# Oracle exploration: `@globalfishingwatch/ocean-areas`

Explored on 2026-12-15 against the unchanged code on `chore/oracles-testing-deck`. This document
proposes oracles for the library's public API. **Nothing here is adopted yet**: every law below
is a potential law until a maintainer approves it, and every design question needs a decision
before an agent builds the law that depends on it. Each finding comes with a probe you can rerun
(see [Probes](#probes)).

Review it the way you would review a PR: approve, edit or drop each law, answer the design
questions, then hand one oracle per agent (prompts at the end).

## The code under test

There is one owned production file: `src/ocean-areas.ts` (361 lines). Data lives in `src/data/*.json`
(285 EEZs, 17,163 MPAs, 19 FAO areas, 37 RFMOs, 7,236 ports, plus `activity.json`). Names are
translated through `src/locales/{en,es,fr,id,pt}.json`. The library has no tests today.

Public API and its callers in `apps/platform`:

| Export                | Called from                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `getOceanAreaName`    | `routes/api/ocean-areas/name.ts`, `MiniGlobeInfo.tsx`, `WorkspaceCreateModal.tsx` (default workspace name) |
| `searchOceanAreas`    | `routes/api/ocean-areas/search.ts`, `MapSearch.tsx`, `AreaReportSearch.tsx`, `WorkspaceWizard.tsx`         |
| `matchOceanAreas`     | `features/_places/places.serverfn.ts` (places list, its count and total)                                   |
| `countOceanAreas`     | `features/_places/places.serverfn.ts`                                                                      |
| `getOceanAreaById`    | `features/_places/places.serverfn.ts` (`getPort`)                                                          |
| `getAreasByDistance`  | `features/_map/workspace/context-areas/context.utils.ts` (sorts context features by distance to center)    |
| `getOverlappingAreas` | only internally, through `getOceanAreaName`                                                                |

## Findings

Ordered by impact on users, worst first. "How often" counts come from the probes.

### F1. Overlapping areas are not ordered smallest first (possible bug)

**The class:** `getOverlappingAreas` promises the areas that contain a point "ordered from smallest
to biggest", and almost every point covered by two or more areas breaks it. The sort compares
`properties.area`, which is the area's **id** today (EEZ `8491`, FAO `"48"`, RFMO `"CCAMLR"`), not
its size (`properties.areaSize`). String ids give `NaN` and the `else return -1` branch makes the
comparator inconsistent, so the order depends on the data file order.

```ts
getOverlappingAreas(data, { latitude: -65, longitude: -70 })
// observed: Atlantic, Antarctic (1.56e13 m²), Pacific, Antarctic (1.28e13), CCAMLR (3.55e13)
// expected: Pacific, Antarctic, Atlantic, Antarctic, CCAMLR
```

**Why I think it's wrong:** the comment above `getOceanAreas` says "Returns all overlapping areas,
ordered from smallest to biggest" (`src/ocean-areas.ts:308`). In the original 2023 data
(`932e84654c`, `src/data/areas.ts`) `area` was the surface (`{ name: 'Rio de La Plata', area: 31797 }`);
it became an id later and `areaSize` (added in `32d0114dc0`, 2026-10-07) took its role, but the
sort was never moved.

**Why it matters:** `getOceanAreaName` takes the first non-EEZ area of that list as the "ocean"
name. That is the name in the mini globe and the default name of a saved workspace at zooms 3–5,
and the first half of the `combineWithEEZ` name at every zoom.

**Why the tests miss it:** there are no tests in this library.

**How often:** 1,575 of the 2,008 grid points (5° grid) that lie in two or more areas come back
out of order. At 1,357 of them the "ocean" picked is not the smallest non-EEZ area.

**Interaction with D1:** fixing the order alone makes MPAs win more often, because MPAs are the
smallest areas. Decide D1 before fixing F1.

### F2. The nearest-area fallback can name a port (possible bug)

**The class:** when no area contains the point, `getOceanAreaName` names the nearest area. Ports
joined the same collection in 2026 (`src/data/index.ts`), and the fallback does not exclude them,
so a point away from every polygon can be named after an upper-case port.

```ts
await getOceanAreaName({ latitude: 60, longitude: 90, zoom: 8 }) // → 'PODTYOSOVO'
```

**Why I think it's wrong:** nothing states it directly; it is a function that names an "ocean
area", and every other result is a polygon. Stated as a question: **Is this a bug, or intended?**

**Why it matters:** a workspace saved from central Siberia gets a port name as its default name.

**How often:** the fallback is rare, because RFMO polygons cover most land: 4 of 504 points on a
10° grid reach it, and the nearest area is a port at 1 of those 4.

### F3. README documents an API that does not exist (inconsistency)

**The class:** the README's only usage example imports `getOceanAreas` with `{ locale, types }`.
`getOceanAreas` is not exported (`src/ocean-areas.ts:312`, the export list is `OceanAreaLocale`,
`matchOceanAreas`, `searchOceanAreas`, `countOceanAreas`, `getOceanAreaById`,
`getOverlappingAreas`, `getAreasByDistance`, `getOceanAreaName`).

Read from code only, not reachable through the public API: its `types` branch
(`src/ocean-areas.ts:327-329`) filters properties objects by `feature.properties.type`, which would
throw a `TypeError` for any non-empty `types`. No caller passes `types`, so it is dead code today.
Either export it (and fix the branch) or delete the branch and fix the README.

### F4. `countOceanAreas([])` and `matchOceanAreas('', { types: [] })` disagree (inconsistency)

```ts
await countOceanAreas([]) // → 0
await matchOceanAreas('', { types: [] }) // → 24,740 areas: an empty list means "all types"
```

`places.serverfn.ts` uses `countOceanAreas(types)` as the "total" next to a
`matchOceanAreas(query, { types })` count, so the two must agree on what `types` means. Today no
caller passes `[]`; it becomes a bug as soon as one does.

### F5. Distance is to the nearest vertex, not to the area (design question)

`getAreasByDistance` measures the distance to the closest **vertex** (`explode` + `nearestPoint`).

- At all 4 fallback grid points, the area nearest by vertex is not the area nearest by edge
  (`60, -110`: vertex says NPFC at 444 km, edge says PICES at 152 km).
- A point inside a polygon gets a positive distance: at `43.5, -9` (inside Spain's EEZ) Spain is
  at 54 km.

`context.utils.ts` uses it to sort context-layer features around the viewport center, so a large
polygon that contains the center can be sorted after a small one beside it.

### F6. Results share objects with the module cache (design question)

`matchOceanAreas` returns the cached per-locale feature objects, not copies. Mutating one changes
every later call in the process (on the server: every later request).

```ts
const [jordan] = await matchOceanAreas('Jordan', { types: ['eez'] })
jordan.properties.name = 'MUTATED'
await matchOceanAreas('MUTATED') // → 1 result; 'Jordan' is no longer found
```

`searchOceanAreas` and `getOceanAreaById` return copies. No caller mutates today.

### Smaller questions the probes raised

- **D-limit:** `searchOceanAreas('a', { limit: -1 })` returns all matches but the last
  (`slice(0, -1)`); `limit: 0` returns none. `places.serverfn.ts` validates its own limit, the API
  routes pass none.
- **D-locale-search:** search matches only the localized name. `searchOceanAreas('spain', { locale: 'es' })`
  does not return España (the first result is "Joint regime area: Spain / France"), and
  `searchOceanAreas('españa')` in English does not return Spain.
- **D-val:** `src/locales/val.json` exists (304 keys) but `OceanAreaLocale` and `locales/index.ts`
  have no `val`, so Valencian users get English names.

### What held

- Bounds filter: shifting both edges by 360° changed nothing in 108 boxes; `east = 180` gives the
  same result as `east = 179.999999999` in 4 boxes; `[-190, -90, 170, 90]` returns the world.
- `countOceanAreas(types)` equals `matchOceanAreas('', { types }).length` for every non-empty
  `types` tried, including duplicates (`['eez', 'eez']`).
- `searchOceanAreas` names are unique, results never exceed `limit`, and `sortBy: 'area' | 'activity'`
  is descending with missing values last.
- Ids are unique per type in every data file; every polygon has `areaSize`.
- Concurrent first calls after a fresh import (5 runs) all saw localized, activity-enriched data.
- No locale maps a name to another key, so the double localization in the fallback
  (`src/ocean-areas.ts:323` then `:332`) is harmless today.

Probes only sample the design. Once an oracle runs, it generates inputs across the whole space,
which often turns up more bugs or design questions.

## Design questions to decide first

Each has two readings. Until one is decided, the oracle file states it as a limit.

- **D1. Which area names the "ocean" in `getOceanAreaName`?**
  (a) the smallest non-EEZ area that contains the point, MPAs included (what the comment at
  line 308 implies; today 8 of 504 grid points already show an MPA name such as "Flinders" at
  `-40, 150`, zoom 4); or
  (b) the FAO area (an ocean region), with RFMOs and MPAs used only when no FAO area contains the
  point (today 42 of 504 points show an RFMO name).
- **D2. Can the fallback return a port?** (a) no, only polygons; (b) yes.
- **D3. What distance does `getAreasByDistance` report?** (a) distance to the geometry, 0 inside a
  polygon; (b) distance to the nearest vertex (today's behavior, cheaper).
- **D4. What does `types: []` mean?** (a) all types, everywhere; (b) no types, everywhere.
- **D5. Must results be safe to mutate?** (a) every function returns fresh objects; (b) results
  are read-only by contract (documented, maybe `Object.freeze` in dev).
- **D6. Negative `limit`:** (a) treated as 0 or rejected; (b) undefined behavior, callers validate.
- **D7. Cross-locale search:** (a) a query also matches the English name in every locale; (b) only
  the localized name.

## Potential oracle 1: area at a point

**Owns** `getOverlappingAreas`, `getOceanAreaName` and the private `getOceanAreas` in
`src/ocean-areas.ts`.

```ts
getOverlappingAreas(fc, { latitude, longitude }) // → properties of every polygon containing the point, smallest areaSize first
getOceanAreaName({ latitude, longitude, zoom: 3 }) // → 'Global'
getOceanAreaName({ ...inSpain, zoom: 8 }, { locale: 'es' }) // → 'España'
getOceanAreaName({ ...inSpain, zoom: 4 }) // → the "ocean" name (D1)
getOceanAreaName({ ...inSpain, zoom: 8 }, { combineWithEEZ: true }) // → 'Atlantic, Northeast, Spain'
getOceanAreaName({ ...farFromEverything, zoom: 8 }) // → the nearest area's name (D2, D3)
```

**Bug classes it would catch:** F1 (order), F2 (port fallback), wrong zoom thresholds, wrong
localization, the EEZ/ocean choice swapped.

**Potential laws:**

1. **Containment.** For every feature collection of polygons, multipolygons and points, and every
   point, `getOverlappingAreas` returns exactly the properties of the polygons and multipolygons
   that contain the point, never a point feature. Authority: function name and line 308 comment.
2. **Smallest first.** For the same inputs, the result is ordered by `areaSize` ascending, areas
   without `areaSize` last. Authority: line 308 comment, 2023 data where `area` was the size.
   **Fails today (F1).**
3. **Zoom rule.** For every point and zoom: `zoom <= 3` returns `'Global'`; otherwise, if
   `combineWithEEZ` is false, `zoom > 5` and an EEZ contains the point, the EEZ name; otherwise the
   ocean name (D1). Authority: `MIN_ZOOM_NOT_GLOBAL`, `MIN_ZOOM_TO_PREFER_EEZS` (code constants;
   needs maintainer confirmation that the thresholds are intended as `<=` and `>`).
4. **Combined name.** For every point at `zoom > 3` with `combineWithEEZ`, the name is the ocean
   name and the EEZ name, in that order, each present only if it exists, joined by `', '`.
5. **Fallback.** For every point that no polygon contains, the name is that of the nearest area
   (D2 decides whether ports count, D3 decides "nearest").
6. **Localization.** For every locale in `OceanAreaLocale` and every name, the returned name is
   `locales[locale][name]` when present, otherwise the source name, translated once.
7. **No throw on valid input.** For every latitude in [-90, 90], longitude in [-180, 180] and
   zoom ≥ 0, `getOceanAreaName` resolves to a string.

**Model:** `getOverlappingAreas` takes its collection as a parameter, so laws 1–2 run on generated
collections of axis-aligned rectangles (and rectangles split at the antimeridian), where
containment and size are arithmetic, with no turf. Laws 3–7 run on the real data with the model's
own ray-casting point-in-polygon behind a bbox prefilter, never turf's. Histories: random points,
plus constructed points on a polygon edge, on a vertex, at the poles, at ±180, inside nested MPAs,
and the probe points above.

**Limits:** what "contains" means exactly on an edge is left to the model's convention plus a
tolerance band (points within 1e-9° of an edge are skipped and listed as a limit).

## Potential oracle 2: area search

**Owns** `matchOceanAreas`, `searchOceanAreas`, `countOceanAreas` and `getOceanAreaById` in
`src/ocean-areas.ts`.

```ts
matchOceanAreas('atl', { types: ['fao'] }) // → every FAO area whose localized name contains 'atl', case and accents ignored
matchOceanAreas('', { bounds: [170, -30, 190, 0] }) // → same as bounds [170, -30, -170, 0]
matchOceanAreas('', { types: ['eez'], sortBy: 'area' }) // → largest first, areas without areaSize last
searchOceanAreas('spain') // → first 10 unique names of matchOceanAreas('spain'), each with bounds = bbox
countOceanAreas(['eez']) // → 285 = matchOceanAreas('', { types: ['eez'] }).length
getOceanAreaById('eez', '8491', { locale: 'es' }) // → Jordan's properties, name 'Jordán'
```

**Bug classes it would catch:** results of the wrong type, missed or extra matches, antimeridian
bounds errors, a sort that loses its order or puts missing values first, limit/dedupe mistakes,
count and match disagreeing (F4), lookups that miss on number-versus-string ids, missing activity
enrichment after a concurrent first load.

**Potential laws:**

1. **Type filter.** For every query and non-empty `types`, every result's type is in `types`;
   with `types` undefined every type can appear. `types: []` per D4.
2. **Substring match.** For every query, when at least one area's localized name (or an extra
   search value) contains the query, ignoring case and diacritics, the results are exactly those
   areas. Authority: comment at lines 211–212. When none does, the result is match-sorter's fuzzy
   match (a limit: the oracle checks only that results are of the right types).
3. **Order.** For `sortBy: 'name'`, results are ordered by match quality, then by type priority
   (eez, rfmo, fao, port, mpa), then by name. For `'area'` and `'activity'`, by the value
   descending, areas without the value last, ties in the `'name'` order. Authority: the
   `sortBy` JSDoc (line 136) and `SEARCH_TYPE_PRIORITY`.
4. **Bounds.** For every bounds box, the results are the matches whose geometry intersects the
   box, with longitudes taken modulo 360 and any box at least 360° wide meaning the whole world.
   Shifting both edges by any multiple of 360 gives the same results. Authority: JSDoc line 134,
   commit `1611007aeb` ("antimeridian fixes").
5. **Search page.** For every query and `limit >= 0`, `searchOceanAreas` returns the first
   `limit` areas of `matchOceanAreas` with the same options after dropping repeated names (first
   one kept), each with `bounds` equal to the bbox of its geometry. Negative `limit` per D6.
6. **Count.** For every non-empty `types`, `countOceanAreas(types)` equals
   `matchOceanAreas('', { types }).length`.
7. **Lookup.** For every type and every id in the data, `getOceanAreaById(type, id)` and
   `getOceanAreaById(type, String(id))` return that area's properties with the name localized as
   in search; an id not in the data returns `undefined`. Ids are unique per type (comment at
   line 184).
8. **Localization.** For every locale, a result's name is `locales[locale][name]` when present,
   otherwise the source name.
9. **Activity.** For every area, `activityHours` is `activity.hours[type][area]` when present,
   and for ports `portVisits` is `activity.visits[area]`; both are absent otherwise.
10. **Concurrent first load.** For every set of calls started together on a freshly imported
    module, every result already carries localized names and activity values. Authority: comment
    at line 31, commit `409d5ff31e`.
11. **No throw on valid input.** For every string query and valid options, each function resolves.

Eleven laws that share the same filtered, localized feature list: this will trigger the design
grammar step in `oracles-design` (more than five laws). Expect the model to be one pipeline
(localize, filter by type, match, bounds, sort) that laws 1–6 read at different points.

**Model:** a plain list built from the JSON files and the locale files, without match-sorter or
turf: `normalize = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()` for matching,
the model's own polygon/box intersection for bounds. Histories: queries drawn from real names
(prefixes, middles, accented and unaccented, upper case), random type subsets, boxes across the
antimeridian, `sortBy`, `limit`, every locale, and a `vi.resetModules()` history for law 10.

**Limits:** match-sorter's rank tiers (equal, starts-with, word-starts-with, contains) need to be
modeled for law 3; if that proves to restate match-sorter, law 3 is reduced to the type-priority
and name order within one tier and the rest stated as a limit. D5, D6 and D7 stay limits until
decided.

## Potential oracle 3 (small): distance order

**Owns** `getAreasByDistance`.

```ts
getAreasByDistance(fc, { latitude, longitude }) // → every feature of fc, with `distance` in km, nearest first
```

**Potential laws:** for every feature collection and point, the result is a permutation of the
input features, each with a `distance`; it is sorted ascending by `distance`; `distance` is the
distance in kilometers per D3. The input collection is not modified.

Only worth building once D3 is decided; otherwise it restates `explode` + `nearestPoint`. It can
also fold into oracle 1 as the fallback law.

## Recommendation

Build **oracle 1** first: it owns the bug with the widest reach (F1, 78% of covered points) and a
user-visible output (mini globe, default workspace names). It needs D1 and D2 decided. Oracle 2
can run in parallel with a second agent, since it needs only D4 to start (D5–D7 can stay limits).

## Setup an agent will need

- The library has no Vitest config. Add `libs/ocean-areas/vitest.config.mts`, copied from
  `libs/deck-loaders/vitest.config.mts` with the name and paths changed.
- Oracle files: `libs/ocean-areas/src/ocean-areas.<topic>.oracle.test.ts`.
- Gap check (one owned file, so one command for both oracles):
  `pnpm exec oracle-gaps --package libs/ocean-areas --source src/ocean-areas.ts --seed 20261215`
- After the laws are approved, add `libs/ocean-areas` `src/ocean-areas.ts` to the "owned today"
  list in the root `CLAUDE.md`.
- Loading the data takes about 0.5 s (MPAs are 4.6 MB); share one import per file, and keep real
  data histories to a few hundred points per run.

## Agent prompts

Use these after the laws and design questions above are settled. Replace `<decisions>` with the
answers.

**Oracle 1:**

> Read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md` in full and follow it.
> Build oracle 1 ("area at a point") from `libs/ocean-areas/ORACLES.md`, with the laws approved
> there and these decisions: `<decisions for D1, D2, D3>`. Run it red on the unchanged code
> through the gap check, then fix F1 (and F2 if confirmed) oracle first, and close gaps.

**Oracle 2:**

> Read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md` in full and follow it.
> Build oracle 2 ("area search") from `libs/ocean-areas/ORACLES.md`, with the laws approved there
> and these decisions: `<decisions for D4, D5, D6, D7>`. Run it through the gap check, fix F4
> oracle first if confirmed, and close gaps.

## Probes

The probes run with Vitest, because the library imports JSON without import attributes, which
plain `node` refuses. Keep them outside the repository:

```sh
mkdir -p /tmp/ocean-probes && cd /tmp/ocean-probes
cat > vitest.config.mjs <<'EOF'
export default { root: import.meta.dirname, test: { include: ['*.probe.ts'], testTimeout: 600000 } }
EOF
# write probe.ts (below), then, from the repository root:
node_modules/.bin/vitest run --config /tmp/ocean-probes/vitest.config.mjs
```

```ts
// /tmp/ocean-probes/probe.ts
import { test, vi } from 'vitest'
const ROOT = '<repo>/libs/ocean-areas/src'
test('probes', async () => {
  const oa = await import(`${ROOT}/ocean-areas.ts`)
  const data = (await import(`${ROOT}/data/index.ts`)).default
  await oa.countOceanAreas(['eez']) // loads data

  // F1: overlapping order on a 5° grid
  let multi = 0,
    unordered = 0
  for (let lat = -70; lat <= 70; lat += 5)
    for (let lon = -180; lon < 180; lon += 5) {
      const r = oa.getOverlappingAreas(data, { latitude: lat, longitude: lon })
      if (r.length < 2) continue
      multi++
      if (r.some((p, i) => i && (p.areaSize ?? Infinity) < (r[i - 1].areaSize ?? Infinity)))
        unordered++
    }
  console.log('F1', unordered, 'of', multi) // 1575 of 2008
  console.log(
    oa.getOverlappingAreas(data, { latitude: -65, longitude: -70 }).map((p) => [p.name, p.areaSize])
  )

  // F2: port as fallback name
  console.log('F2', await oa.getOceanAreaName({ latitude: 60, longitude: 90, zoom: 8 })) // PODTYOSOVO

  // F3: README export
  console.log('F3 getOceanAreas exported:', 'getOceanAreas' in oa) // false

  // F4: empty types
  console.log(
    'F4',
    await oa.countOceanAreas([]),
    (await oa.matchOceanAreas('', { types: [] })).length
  ) // 0 24740

  // F5: distance inside a polygon
  const polys = {
    type: 'FeatureCollection',
    features: data.features.filter((f) => ['eez', 'fao', 'rfmo'].includes(f.properties.type)),
  }
  console.log(
    'F5',
    oa
      .getAreasByDistance(polys, { latitude: 43.5, longitude: -9 })
      .slice(0, 2)
      .map((f) => [f.properties.name, Math.round(f.distance)])
  ) // Spain 54

  // F6: shared objects
  const [jordan] = await oa.matchOceanAreas('Jordan', { types: ['eez'] })
  jordan.properties.name = 'MUTATED'
  console.log('F6', (await oa.matchOceanAreas('MUTATED')).length) // 1

  // D-limit, D-locale-search
  console.log('limit -1', (await oa.searchOceanAreas('a', { limit: -1 })).length) // all matches but one
  console.log('es spain', (await oa.searchOceanAreas('spain', { locale: 'es' }))[0].properties.name)

  // Held: bounds shift by 360
  vi.resetModules()
  const fresh = await import(`${ROOT}/ocean-areas.ts`)
  const ids = (r) =>
    r
      .map((f) => `${f.properties.type}:${f.properties.area}`)
      .sort()
      .join()
  const a = await fresh.matchOceanAreas('', { types: ['eez'], bounds: [170, -30, 190, 0] })
  const b = await fresh.matchOceanAreas('', { types: ['eez'], bounds: [-190, -30, -170, 0] })
  console.log('bounds shift equal', ids(a) === ids(b)) // true
})
```

The ocean-name distribution (D1) and the vertex-versus-edge count (F5) used turf's
`pointToPolygonDistance` as an independent reference, on a 10° grid.

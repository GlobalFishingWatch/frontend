---
name: ssr-preload-public-dataviews
description: How a route preloads public dataviews/datasets into redux on the server — anonymous nitro-cached fetch, upsert into the router store, shipped via dehydrated slices
paths:
  - 'apps/platform/features/_places/**'
  - 'apps/platform/features/_map/workspace/default-workspace-preload.*'
  - 'apps/platform/routes/_platform/_map/map/index.tsx'
  - 'apps/platform/routes/_platform/_map/map/$category/$workspaceId/index.tsx'
  - 'apps/platform/store/store.dehydrated-state.ts'
  - 'apps/platform/**/*.server.ts'
---

# Preloading public dataviews and datasets on the server

Added 2026-10-13 for the places pages (`/ports`, `/areas/$placeType`). Since 2026-12-07 the `/map`
index and `/map/$category/default-public` do the same for the default workspace
(`features/_map/workspace/default-workspace-preload.*`).

1. A `.server.ts` helper fetches with `GFWAPI.fetch(url, { token: '' })` and wraps it in nitro
   `defineCachedFunction` (`features/_places/places-map.server.ts`).
2. A `createServerFn` validates the cache-key parts against a static config and calls it.
3. The route loader passes `context` and upserts the response into the router's redux store
   (`upsertDataviews`, `upsertDatasets`). On the server it awaits; on the client it does not.
4. `dataviews` and `datasets` are already in `SSR_DEHYDRATED_SLICES`
   (`store/store.dehydrated-state.ts`), so the client store starts with them. No extra wiring.
5. Request datasets with `includes: ['I18N']` only, never `DESCRIPTION`: see the size note under
   `/map` below. Readers of `description` fetch it on demand.

**Why:**

- `token: ''` makes the fetch stateless and anonymous. The gateway grants anonymous access by
  referer (`SSR_HEADERS`). A cached response is shared by every user, so it must never be fetched
  with a user's token, which `GFWAPI` would otherwise read from the request cookie.
- The dehydration snapshot is taken once loaders settle. Data that has not reached the store by
  then is not shipped, which is why the server path awaits.
- Validating the key parts keeps the nitro key space bounded. Use `Object.hasOwn`, because
  `config['__proto__']` is truthy.

**How to apply:**

- This only fits **public** data. Anything permission-scoped (VMS and other private datasets,
  private workspaces) cannot share an anonymous cache entry. Fetch it per request with the user's
  token, or leave it to the client.
- Cold cache costs one API round trip on the server: about 0.6s of TTFB measured on dev on
  2026-10-13. Warm, the whole page took 40–55ms. `swr: true` keeps cold hits rare.
- The client fetch thunks skip ids already in the store. A dataset preloaded anonymously is never
  refetched with the user's token. Check that the anonymous and logged-in payloads match before
  you preload a dataset that a logged-in user sees differently.

## `/map` default workspace

- The preloaded dataview ids come from `getWorkspaceDataviewIds` (`workspace.slice.ts`),
  the same function `fetchWorkspaceThunk` uses, called with guest permissions. Change the dataview
  list there, never in one caller only: if the two drift, the browser requests `/dataviews` again.
- Logged users start from the same anonymous set; the thunk fetches only their extras (GFW staff,
  VMS groups, permission-gated library layers).
- The workspace itself is also set (`setServerRenderedWorkspace`), for every user: the default
  workspace is static, so the sidebar is server rendered instead of a spinner. Logged users' extra
  dataviews and datasets arrive with the client run below. The client then runs `fetchWorkspaceThunk({ isServerRendered: true })`
  once (`useEnsureWorkspaceLoad`): it keeps `status` Finished and does the client-only follow-ups
  (related/user datasets, vessel groups, viewport, time range). Map and Timebar wait for
  `useIsClientHydrated`, since the workspace can now be ready on the server. Sidebar components must
  not read `window`/`document` during render.
- Skipped on the Vite dev server and with `VITE_USE_LOCAL_DATAVIEWS`/`DATASETS`: the thunks merge
  `dataviews.mock.ts`/`datasets.mock.ts` only when they hit the API, so a preload would hide them.
- Cost: the HTML grew by about 66 KB gzip with full datasets, measured 2026-12-07. It removed the
  two serial requests (plus their CORS preflights) from LCP.
- The `/datasets` request omits the `DESCRIPTION` include, so the API leaves `description` out
  (absent, not empty). It was ~78% of the gzipped datasets (49.6 → 11.1 KB on 79 datasets) and
  only `DatasetInfoContainer` reads it, which fetches it on open with `fetchDatasetByIdThunk` when
  it is `undefined`. A new reader of a public dataset's `description` must do the same.

See [[platform-testing]] for verification. `apps/platform-e2e/src/tests/Map.e2e.spec.ts` (`@smoke`)
fails if `/map` makes a browser `/dataviews` request. Places pages have no spec yet (as of
2026-12-07): check by hand that they make no browser `/dataviews` or `/datasets` request.

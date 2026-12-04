---
name: deck-raise-error-wraps-cause
description: A sublayer's onError receives a new Error wrapping the fetch rejection; HTTP status is on error.cause
paths:
  - 'libs/deck-layers/src/layers/vessel/**'
  - 'libs/deck-layers/src/layers/user/**'
  - 'apps/platform/features/_vessels/**'
---

# A sublayer's `onError` gets a wrapper, the HTTP status is on `error.cause`

When a sublayer's `fetch` rejects, deck does not pass the rejection to `onError` as-is.
`Layer.raiseError` wraps it:

```js
// node_modules/@deck.gl/core/dist/lib/layer.js (9.4)
raiseError(error, message) {
  if (message) {
    error = new Error(`${message}: ${error.message}`, { cause: error })
  }
  ...
}
```

`fetchWithGFWAPI` rethrows an HTTP failure as `Error('<status> <statusText>')` carrying `.status`,
with the raw `Response` as its `cause` (since 2026-11). deck wraps that error again, so in a
sublayer's `onError` the status sits on `error.cause.status`, and `error.status` is `undefined`.
A TileLayer's `onTileError` is not wrapped: there `error.status` is set, which is what
`getTileErrorMessage` reads to skip empty (404) tiles.

**Why:** found 2026-10-26. The vessel panel checked `errors.track.status === 429` to show the
rate-limit message and always fell back to the generic "error loading the vessel details"
tooltip. Nothing fails loudly; the check is simply never true.

**How to apply:** read a sublayer error's status as `error.status ?? error.cause?.status`, as
`getErrorStatus` in `VesselLayer.ts` does. `VesselLayerState.errors` holds these `Error` objects,
keyed by sublayer id (since 2026-12-03), so an error stops counting once its chunk is no longer
rendered.

A sublayer that errored is not refetched while its `id` and `data` stay the same.
`VesselLayer.reloadErroredSublayers` adds a per-type reload counter to the chunk ids to force a
refetch of only the errored sublayers.

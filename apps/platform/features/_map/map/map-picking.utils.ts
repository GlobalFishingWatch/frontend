import type { Deck, PickingInfo } from '@deck.gl/core'

type PickMultipleOptions = { x: number; y: number; radius?: number; depth?: number }

// deck 10 has no public pickMultipleObjectsAsync, but its async picker already loops
// `depth` times; `pickObjectAsync` keeps only the first info. Switch to the public method once
// deck exposes one.
type DeckAsyncPicker = {
  _pickAsync: (
    method: 'pickObjectAsync',
    statKey: string,
    opts: Required<PickMultipleOptions>
  ) => Promise<{ result: PickingInfo[] }>
}

// A depth pick disables each picked index in its layer and restores them at the end, across
// awaits. Two picks in flight at once would see each other's disabled indices, so run one at a time.
let pickQueue: Promise<unknown> = Promise.resolve()

/**
 * Async counterpart of `deck.pickMultipleObjects`, which only runs on WebGL.
 * Resolves `null` without picking when `isOutdated` is already true by the pick's turn in the queue.
 */
export function pickMultipleObjectsAsync(
  deck: Deck<any>,
  { x, y, radius = 0, depth = 10 }: PickMultipleOptions,
  isOutdated?: () => boolean
): Promise<PickingInfo[] | null> {
  const pick = pickQueue.then(async () => {
    if (isOutdated?.()) {
      return null
    }
    if (!deck.isInitialized) {
      return []
    }
    const { result } = await (deck as unknown as DeckAsyncPicker)._pickAsync(
      'pickObjectAsync',
      'pickMultipleObjects Time',
      { x, y, radius, depth }
    )
    return result
  })
  // a failed pick must not block the ones queued after it
  pickQueue = pick.catch(() => undefined)
  return pick
}

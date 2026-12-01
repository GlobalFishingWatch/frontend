import { useCallback, useMemo } from 'react'
import type { MapView, ViewStateMap } from '@deck.gl/core'
import { throttle } from 'es-toolkit'
import { useAtomValue, useStore } from 'jotai'

import { boundsAtom, mapInstanceAtom, viewStateAtom } from 'features/_map/map/map.atoms'
import { useDeckMap } from 'features/_map/map/map-context.hooks'

// Web Mercator is only defined up to ±85.051129°; at ±90 the projection goes to infinity.
export const MAX_MERCATOR_LATITUDE = 85.051129

export const getSafeViewState = (coordinates: Partial<ViewStateMap<MapView>>) => {
  const entries: [string, unknown][] = []
  for (const [key, value] of Object.entries(coordinates)) {
    if (value === undefined) continue
    if (typeof value !== 'number') {
      entries.push([key, value])
      continue
    }
    if (!Number.isFinite(value)) continue
    entries.push([
      key,
      key === 'latitude'
        ? Math.min(Math.max(value, -MAX_MERCATOR_LATITUDE), MAX_MERCATOR_LATITUDE)
        : value,
    ])
  }
  return Object.fromEntries(entries)
}

type JotaiStore = ReturnType<typeof useStore>
type SetViewState = (coordinates: Partial<ViewStateMap<MapView>>) => void

// One throttled writer per store, shared by every caller. With a throttle per hook instance, a
// trailing call queued by one writer (deck's onViewStateChange echoing its initial viewState)
// fired after a newer write from another (a report fitting its area) and put the old viewport
// back. Calls made inside the throttle window are merged in call order rather than replaced, so
// the result is the same as applying every write in sequence: a later write wins per field, and
// fields only an earlier call set (a fitBounds transition, say) are kept.
const viewStateSetters = new WeakMap<JotaiStore, SetViewState>()
const getViewStateSetter = (store: JotaiStore): SetViewState => {
  let setter = viewStateSetters.get(store)
  if (!setter) {
    let pending: Partial<ViewStateMap<MapView>> | null = null
    const flush = throttle(() => {
      const next = pending
      pending = null
      if (next) {
        store.set(viewStateAtom, (prev) => ({ ...prev, ...next }))
      }
    }, 1)
    setter = (coordinates) => {
      pending = { ...pending, ...getSafeViewState(coordinates) }
      flush()
    }
    viewStateSetters.set(store, setter)
  }
  return setter
}

export const useMapSetViewState = () => {
  const store = useStore()
  return useMemo(() => getViewStateSetter(store), [store])
}

/** useSetMapCoordinates outside React, e.g. from the assistant's navigate tool */
export function setMapCoordinates(
  jotaiStore: JotaiStore,
  coordinates: Partial<ViewStateMap<MapView>>
) {
  if (jotaiStore.get(boundsAtom).isTransitioning) {
    return
  }
  jotaiStore.set(viewStateAtom, (prev) => ({ ...prev, ...getSafeViewState(coordinates) }))
  const viewState = jotaiStore.get(viewStateAtom) as ViewStateMap<MapView>
  jotaiStore.get(mapInstanceAtom)?.setProps({ viewState })
}

// Hook to set only the map coordinates (longitude, latitude and zoom)
// this doesn't update any of the deckgl view state properties
export function useSetMapCoordinates() {
  const setMapViewState = useMapSetViewState()
  const { isTransitioning } = useAtomValue(boundsAtom)
  const deckMap = useDeckMap()
  const store = useStore()
  return useCallback(
    (coordinates: Partial<ViewStateMap<MapView>>) => {
      if (!isTransitioning) {
        setMapViewState(coordinates)
        if (deckMap) {
          // Deck needs a full viewState: a partial one (e.g. only `zoom` from the zoom buttons)
          // makes MapState assert on the missing longitude/latitude
          const viewState = {
            ...store.get(viewStateAtom),
            ...getSafeViewState(coordinates),
          } as ViewStateMap<MapView>
          // Can't find why this is needed to properly update the view state
          deckMap.setProps({ viewState })
        }
      }
    },
    [deckMap, isTransitioning, setMapViewState, store]
  )
}

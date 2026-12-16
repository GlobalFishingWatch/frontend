import { useCallback } from 'react'
import type { MapView, ViewStateMap } from '@deck.gl/core'
import { useAtomValue, useSetAtom, useStore } from 'jotai'

import { boundsAtom, mapInstanceAtom, viewStateAtom } from 'features/_map/map/map.atoms'
import { useDeckMap } from 'features/_map/map/map-context.hooks'

// Web Mercator is only defined up to ±85.051129°; at ±90 the projection goes to infinity.
export const MAX_MERCATOR_LATITUDE = 85.051129

// Deck only defaults `undefined` camera values, so a null or string one (e.g. a workspace viewport
// with `latitude: null`) reaches math.gl and throws "invalid latitude" on the next resize (FRONTEND-10W)
const CAMERA_KEYS = new Set(['latitude', 'longitude', 'zoom', 'pitch', 'bearing'])

export const getSafeViewState = (coordinates: Partial<ViewStateMap<MapView>>) => {
  const entries: [string, unknown][] = []
  for (const [key, value] of Object.entries(coordinates)) {
    if (value === undefined) continue
    if (typeof value !== 'number') {
      if (!CAMERA_KEYS.has(key)) {
        entries.push([key, value])
      }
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

// Synchronous on purpose. A throttled or debounced writer can fire a queued (older) viewState
// after a newer write from another caller and put the old camera back.
export const useMapSetViewState = () => {
  const setViewState = useSetAtom(viewStateAtom)
  return useCallback(
    (coordinates: Partial<ViewStateMap<MapView>>) => {
      setViewState((prev) => ({ ...prev, ...getSafeViewState(coordinates) }))
    },
    [setViewState]
  )
}

/** useSetMapCoordinates outside React, e.g. from the assistant's navigate tool */
export function setMapCoordinates(
  jotaiStore: ReturnType<typeof useStore>,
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

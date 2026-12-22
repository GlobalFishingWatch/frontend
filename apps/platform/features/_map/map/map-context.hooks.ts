import { useCallback } from 'react'
import type { Deck, MapView } from '@deck.gl/core'
import { useAtomValueRawSync, useSetAtom } from 'jotai'
import { selectAtom } from 'jotai/utils'

import { mapInstanceAtom } from 'features/_map/map/map.atoms'

const mapInstanceAtomSelector = (map: typeof mapInstanceAtom) => map
const selectMapInstance = selectAtom(mapInstanceAtom, mapInstanceAtomSelector as any)

export function useSetMapInstance() {
  const setMapInstance = useSetAtom(mapInstanceAtom)
  return useCallback(
    (deck: Deck<MapView> | null) => setMapInstance(deck ?? undefined),
    [setMapInstance]
  )
}

export function useDeckMap(): Deck {
  return useAtomValueRawSync(selectMapInstance) as Deck
}

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { atom, useAtomValue, useSetAtom } from 'jotai'

import type { AnyDeckLayer } from '@globalfishingwatch/deck-layers'

import { DECK_LAYER_LIFECYCLE } from '../types'

// Atom used to have all the layer instances loading state available
type DeckLayerLoaded = {
  loaded: boolean
  ready: boolean
  /**
   * `get cacheHash()` needs to be defined internally into the layer instance and is used
   * to detect if the layer has a change that needs to be reflected in react lifecycle
   */
  cacheHash: string
}
type DeckLayerState = Record<string, DeckLayerLoaded>
export const deckLayersStateAtom = atom<DeckLayerState>({})

export const useDeckLayerLoadedState = () => {
  return useAtomValue(deckLayersStateAtom)
}

// deck's `isLoaded` getters reach into layer state
// we read this one frame late (rAF), by which time a layer can have been finalized or replaced
function getIsLayerLoaded(layer: AnyDeckLayer, fallback: boolean) {
  try {
    return layer.isLoaded
  } catch {
    return fallback
  }
}

function isDeckLayerReady(lifecycle: string | undefined) {
  return (
    lifecycle !== undefined &&
    lifecycle !== DECK_LAYER_LIFECYCLE.NO_STATE &&
    lifecycle !== DECK_LAYER_LIFECYCLE.INITIALIZED
  )
}

export const useSetDeckLayerLoadedState = () => {
  const setDeckLayerLoadedState = useSetAtom(deckLayersStateAtom)
  const frameRef = useRef<number | null>(null)
  const latestLayersRef = useRef<AnyDeckLayer[] | null>(null)

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
      }
    }
  }, [])

  return useCallback(
    (layers: AnyDeckLayer[]) => {
      if (!layers?.length) {
        return
      }
      latestLayersRef.current = layers
      if (frameRef.current !== null) {
        return
      }
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null
        const currentLayers = latestLayersRef.current
        if (!currentLayers?.length) {
          return
        }
        setDeckLayerLoadedState((loadedState) => {
          const newLoadedState = {} as DeckLayerState
          currentLayers.forEach((layer) => {
            const hasCacheHash = 'cacheHash' in layer
            const cacheHash = hasCacheHash && layer.cacheHash ? (layer.cacheHash as string) : ''
            if (hasCacheHash && !cacheHash && loadedState[layer.id]) {
              newLoadedState[layer.id] = loadedState[layer.id]
              return
            }
            newLoadedState[layer.id] = {
              loaded: getIsLayerLoaded(layer, loadedState[layer.id]?.loaded ?? false),
              ready: isDeckLayerReady(layer.lifecycle),
              cacheHash,
            }
          })
          if (
            Object.keys(newLoadedState).length !== Object.keys(loadedState).length ||
            Object.keys(newLoadedState).some(
              (key) =>
                newLoadedState[key]?.loaded !== loadedState[key]?.loaded ||
                newLoadedState[key]?.ready !== loadedState[key]?.ready ||
                newLoadedState[key]?.cacheHash !== loadedState[key]?.cacheHash
            )
          ) {
            return newLoadedState
          }
          return loadedState
        })
      })
    },
    [setDeckLayerLoadedState]
  )
}

export const isDeckLayersLoadingAtom = atom((get) => {
  const layersState = get(deckLayersStateAtom)
  return layersState && Object.values(layersState).some((layer) => !layer.loaded)
})

export const useIsDeckLayersLoading = () => {
  return useAtomValue(isDeckLayersLoadingAtom)
}

const hasDeckLayersAtom = atom((get) => Object.keys(get(deckLayersStateAtom)).length > 0)

export const useHasDeckLayers = () => {
  return useAtomValue(hasDeckLayersAtom)
}

export const useDeckLayerLoaded = (layerId?: string) => {
  const layerLoadedAtom = useMemo(
    () => atom((get) => (layerId ? get(deckLayersStateAtom)[layerId]?.loaded : undefined)),
    [layerId]
  )
  return useAtomValue(layerLoadedAtom)
}

// Derived atom to track layer state changes for specific layers
export const getLayersStateHashAtom = (layerIds: string[]) =>
  atom((get) => {
    const layersState = get(deckLayersStateAtom)
    return layerIds
      .map((id) => {
        const state = layersState[id]
        return state ? `${id}:${state.loaded}:${state.cacheHash || ''}` : ''
      })
      .filter(Boolean)
      .join('|')
  })

import { useMemo } from 'react'
import type { Atom } from 'jotai'
import { atom, useAtomValue } from 'jotai'

import type { AnyDeckLayer } from '@globalfishingwatch/deck-layers'
import {
  ContextLayer,
  FourwingsClustersLayer,
  FourwingsLayer,
  FourwingsVectorsTileLayer,
  UserContextTileLayer,
  UserPointsTileLayer,
  UserTracksLayer,
  VesselLayer,
} from '@globalfishingwatch/deck-layers'

import { deckLayerInstancesAtom } from './deck-layers-composer.hooks'
import { deckLayersStateAtom } from './deck-layers-state.hooks'

export type DeckLayerAtom<L = AnyDeckLayer> = {
  id: string
  instance: L
  loaded: boolean
  ready: boolean
}

export const deckLayersAtom: Atom<DeckLayerAtom<AnyDeckLayer>[]> = atom<DeckLayerAtom[]>((get) => {
  const layerInstances = get(deckLayerInstancesAtom)
  const layerStatus = get(deckLayersStateAtom)
  return layerInstances.map((layer) => ({
    id: layer.id,
    instance: layer,
    loaded: layerStatus[layer.id]?.loaded ?? false,
    ready: layerStatus[layer.id]?.ready ?? false,
  }))
})

export const useDeckLayers = () => {
  return useAtomValue(deckLayersAtom)
}

type LayerClass = abstract new (...args: any[]) => AnyDeckLayer
type InstanceOf<K extends readonly LayerClass[]> = InstanceType<K[number]>

/** Checks the instance class at runtime, so the narrowed type is true, not asserted */
const isLayerOf = <const K extends readonly LayerClass[]>(
  layer: DeckLayerAtom,
  classes: K
): layer is DeckLayerAtom<InstanceOf<K>> => classes.some((C) => layer.instance instanceof C)

/** Undefined until the layer is ready, or when it holds another class */
function useDeckLayerOf<const K extends readonly LayerClass[]>(id: string | undefined, classes: K) {
  const layer = useDeckLayers().find((layer) => layer.id === id)
  return layer?.ready && isLayerOf(layer, classes) ? layer : undefined
}

/** Keeps the order of `ids`, skipping missing ids and layers of other classes */
function useDeckLayersOf<const K extends readonly LayerClass[]>(ids: string[], classes: K) {
  const deckLayers = useDeckLayers()
  const uniqIds = Array.from(new Set(ids))
  // memo key only: merged dataview ids contain commas, so never split it back into ids
  const uniqIdsHash = uniqIds.join(',')
  return useMemo(
    () =>
      uniqIds.flatMap((id) => {
        const layer = deckLayers.find((layer) => id === layer.id)
        return layer && isLayerOf(layer, classes) ? layer : []
      }),
    // uniqIds is covered by uniqIdsHash; classes are the module-level tuples below
    // eslint-disable-next-line @eslint-react/exhaustive-deps
    [deckLayers, uniqIdsHash]
  )
}

/**
 * Subscribes to one value derived from a layer. Re-renders only when that value changes
 * (`Object.is`), unlike the named hooks below, which re-render on every new instance (each
 * timebar frame). `select` must be module-level and return a primitive or a stable value.
 */
export const useDeckLayerValue = <T>(
  id: string | undefined,
  select: (layer: DeckLayerAtom | undefined) => T
): T => {
  const valueAtom = useMemo(
    () => atom((get) => select(get(deckLayersAtom).find((layer) => layer.id === id))),
    [id, select]
  )
  return useAtomValue(valueAtom)
}

const FOURWINGS = [FourwingsLayer] as const
const ENVIRONMENT = [FourwingsLayer, FourwingsVectorsTileLayer] as const
const CLUSTERS = [FourwingsClustersLayer] as const
const VESSEL = [VesselLayer] as const
const TRACKS = [VesselLayer, UserTracksLayer] as const
const CONTEXT_AREA = [ContextLayer, UserContextTileLayer] as const
const USER = [UserContextTileLayer, UserPointsTileLayer, UserTracksLayer, FourwingsLayer] as const
const USER_TRACKS = [UserTracksLayer] as const
const USER_POINTS = [UserPointsTileLayer] as const
const REPORT = [
  FourwingsLayer,
  FourwingsVectorsTileLayer,
  UserPointsTileLayer,
  UserContextTileLayer,
  ContextLayer,
] as const
/** Context layers reach reports through the "others" category; only their features are read */
export type ReportDeckLayer = InstanceOf<typeof REPORT>
const ERROR_LAYERS = [
  FourwingsLayer,
  FourwingsClustersLayer,
  FourwingsVectorsTileLayer,
  UserContextTileLayer,
  UserPointsTileLayer,
  UserTracksLayer,
] as const

// Named hooks for callers that need the instance (layer methods, effects reading viewport data)
export const useFourwingsLayer = (id: string | undefined) => useDeckLayerOf(id, FOURWINGS)
/** Environment ids hold a heatmap (`FourwingsLayer`) or a vectors layer */
export const useEnvironmentLayer = (id: string | undefined) => useDeckLayerOf(id, ENVIRONMENT)
export const useEnvironmentLayers = (ids: string[]) => useDeckLayersOf(ids, ENVIRONMENT)
export const useFourwingsClustersLayers = (ids: string[]) => useDeckLayersOf(ids, CLUSTERS)
export const useVesselLayer = (id: string | undefined) => useDeckLayerOf(id, VESSEL)
export const useVesselLayers = (ids: string[]) => useDeckLayersOf(ids, VESSEL)
/** Vessel tracks and user-uploaded tracks */
export const useTrackLayers = (ids: string[]) => useDeckLayersOf(ids, TRACKS)
/** Context areas and user-uploaded polygons */
export const useContextAreaLayer = (id: string | undefined) => useDeckLayerOf(id, CONTEXT_AREA)
/** Any user-uploaded dataset: polygons, points, tracks or a BigQuery heatmap */
export const useUserLayer = (id: string | undefined) => useDeckLayerOf(id, USER)
export const useUserTracksLayer = (id: string | undefined) => useDeckLayerOf(id, USER_TRACKS)
export const useUserPointsLayers = (ids: string[]) => useDeckLayersOf(ids, USER_POINTS)

/** Layers a report reads its timeseries from: activity/environment, user points and polygons */
export const useReportLayers = (ids: string[]) => useDeckLayersOf(ids, REPORT)

// Selectors for useDeckLayerValue
export const selectDeckLayerError = (layer?: DeckLayerAtom) =>
  layer && isLayerOf(layer, ERROR_LAYERS) ? layer.instance.getError() : undefined
export const selectIsPositionsAvailable = (layer?: DeckLayerAtom) =>
  !!layer?.ready && isLayerOf(layer, FOURWINGS) && layer.instance.getIsPositionsAvailable()
export const selectDeckLayerInstanceLoaded = (layer?: DeckLayerAtom) =>
  !!layer?.ready && layer.instance.isLoaded

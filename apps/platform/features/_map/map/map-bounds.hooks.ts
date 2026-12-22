import { useCallback, useEffect, useMemo } from 'react'
import { FlyToInterpolator, TRANSITION_EVENTS, WebMercatorViewport } from '@deck.gl/core'
import { fitBounds } from '@math.gl/geospatial/web-mercator'
import { useAtom, useAtomValue } from 'jotai'

import { useDebounce } from '@globalfishingwatch/react-hooks'
import type { MiniglobeBounds } from '@globalfishingwatch/ui-components'
import { MAP_CANVAS_ID } from '@platform/config/selectors/map'

import { FOOTER_HEIGHT } from 'features/_map/footer/Footer'
import { boundsAtom, mapSizeAtom } from 'features/_map/map/map.atoms'
import { useMapSetViewState } from 'features/_map/map/map-view-state.hooks'
import { useMapViewport, useMapViewState } from 'features/_map/map/map-viewport.hooks'
import { DEFAULT_TIMEBAR_HEIGHT } from 'features/_map/timebar/timebar.config'
import type { Bbox } from 'types'
import { getIsBrowser, getSafeElementById } from 'utils/dom'

export const useMapBounds = (): { bounds: MiniglobeBounds } => {
  const [bounds, setBounds] = useAtom(boundsAtom)
  const viewport = useMapViewport()
  const debouncedViewport = useDebounce(viewport, 16)

  useEffect(() => {
    if (debouncedViewport) {
      const wn = debouncedViewport.unproject([0, 0])
      const es = debouncedViewport.unproject([debouncedViewport.width, debouncedViewport.height])
      setBounds({
        north: wn[1],
        south: es[1],
        west: wn[0],
        east: es[0],
      })
    }
  }, [setBounds, debouncedViewport])

  return useMemo(() => ({ bounds }), [bounds])
}

export const useMapBoundsLive = (): { bounds: MiniglobeBounds | undefined } => {
  const viewState = useMapViewState()
  const mapSize = useAtomValue(mapSizeAtom)
  const { longitude, latitude, zoom } = viewState
  const { width, height } = mapSize || {}
  return useMemo(() => {
    if (!width || !height) return { bounds: undefined }
    const viewport = new WebMercatorViewport({ longitude, latitude, zoom, width, height })
    const wn = viewport.unproject([0, 0])
    const es = viewport.unproject([width, height])
    return { bounds: { north: wn[1], south: es[1], west: wn[0], east: es[0] } }
  }, [longitude, latitude, zoom, width, height])
}

export type FitBoundsParams = {
  mapDOMId?: string
  mapWidth?: number
  mapHeight?: number
  maxZoom?: number
  padding?: number
  fitZoom?: boolean
  flyTo?: boolean
}

export const getMapCoordinatesFromBounds = (bounds: Bbox, params: FitBoundsParams = {}) => {
  const { mapDOMId = MAP_CANVAS_ID, mapWidth, mapHeight, padding = 60 } = params
  const map = getSafeElementById(mapDOMId)
  const mapRect = map?.getBoundingClientRect()
  const isBrowser = getIsBrowser()
  const width = mapWidth || mapRect?.width || (isBrowser ? window.innerWidth / 2 : 800)
  const height =
    mapHeight ||
    mapRect?.height ||
    (isBrowser ? window.innerHeight - DEFAULT_TIMEBAR_HEIGHT - FOOTER_HEIGHT : 600)
  const safePadding = Math.max(0, Math.min(padding, (Math.min(width, height) - 1) / 2))
  const { latitude, longitude, zoom } = fitBounds({
    bounds: [
      [bounds[0], bounds[1]],
      [bounds[2], bounds[3]],
    ],
    width: Math.max(width, 1),
    height: Math.max(height, 1),
    padding: safePadding,
  })
  const wrappedLongitude = ((((longitude + 180) % 360) + 360) % 360) - 180
  return { latitude, longitude: wrappedLongitude, zoom }
}

export const FLY_TO_TRANSITION = 2000
const transitionInterpolator = new FlyToInterpolator({
  speed: 2,
  maxDuration: FLY_TO_TRANSITION,
})
export function useMapFitBounds() {
  const setMapViewState = useMapSetViewState()
  const [{ isTransitioning }, setIsTransitioning] = useAtom(boundsAtom)
  const fitBounds = useCallback(
    (bounds: Bbox, params: FitBoundsParams = {}) => {
      const newViewport = getMapCoordinatesFromBounds(bounds, params)
      setMapViewState({
        latitude: newViewport.latitude,
        longitude: newViewport.longitude,
        ...(params.fitZoom && {
          zoom: params.maxZoom ? Math.min(newViewport.zoom, params.maxZoom) : newViewport.zoom,
        }),
        ...(params.flyTo &&
          !isTransitioning && {
            transitionInterpolator,
            transitionDuration: 'auto',
            // onViewStateChange echoes reach deck a frame late; with the default BREAK a stale echo
            // re-targets the flight to the start (cluster click didn't zoom). Drags wait for the end.
            transitionInterruption: TRANSITION_EVENTS.IGNORE,
            onTransitionEnd: () => {
              setMapViewState({
                transitionInterpolator: undefined,
                transitionDuration: 0,
                transitionInterruption: undefined,
                onTransitionEnd: undefined,
              })
              setIsTransitioning((prev) => ({ ...prev, isTransitioning: false }))
            },
          }),
      })
    },
    [isTransitioning, setIsTransitioning, setMapViewState]
  )
  return fitBounds
}

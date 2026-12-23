import { DataviewCategory, DataviewType } from '@globalfishingwatch/api-types'
import type { InteractionEvent } from '@globalfishingwatch/deck-layer-composer'
import type {
  DeckLayerPickingObject,
  FourwingsClusterPickingObject,
} from '@globalfishingwatch/deck-layers'
import type { VesselDeckLayersEventData } from '@globalfishingwatch/deck-loaders'

import { getContextValue } from 'features/_map/map/popups/map-popups.utils'
import { TrackCategory } from 'features/app/analytics.hooks'

import type { SliceExtendedFeature, SliceInteractionEvent } from './map.slice'

export const getSliceInteractionEvent = (deckEvent: InteractionEvent): SliceInteractionEvent =>
  ({
    features: deckEvent.features?.map((feature: any) => {
      if (feature.tile) {
        const { x, y, z } = feature.tile
        if (feature.sublayers && feature.properties) {
          // Fourwings cells hold per-frame typed-array views into the tile's buffers. They are not
          // serializable, nothing reads them off a clicked feature, and they would pin the buffers.
          const { values, sums, counts, nonZeroCounts, ...properties } = feature.properties
          return { ...feature, properties, tile: { x, y, z } }
        }
        return { ...feature, tile: { x, y, z } }
      }
      return feature
    }),
    latitude: deckEvent.latitude,
    longitude: deckEvent.longitude,
    zoom: deckEvent.viewport?.zoom,
    point: { x: deckEvent.point?.x, y: deckEvent.point?.y },
  }) as SliceInteractionEvent

// ~0.1m. Both the URL write and the restore's dedup guard go through this, so they can never
// disagree about what "the same clicked point" means.
const CLICKED_COORDINATES_PRECISION = 1e6

export const getClickedCoordinatesParam = (
  longitude?: number,
  latitude?: number
): [number, number] | undefined => {
  if (longitude === undefined || latitude === undefined) {
    return undefined
  }
  const round = (value: number) =>
    Math.round(value * CLICKED_COORDINATES_PRECISION) / CLICKED_COORDINATES_PRECISION
  return [round(longitude), round(latitude)]
}

/**
 * Moves a clicked event to the position of its icon.
 *
 * Fixes the popup not restored from the url: icons have a fixed size in pixels, so the clicked point
 * of an icon can be out of it once the zoom changes, and picking that point again found nothing.
 * To reproduce: click near the edge of an event icon, zoom in and refresh the page.
 */
export const getEventAnchoredToIcon = (event: SliceInteractionEvent): SliceInteractionEvent => {
  for (const feature of event.features || []) {
    const coordinates =
      feature.kind === 'vessel-event'
        ? (feature as unknown as VesselDeckLayersEventData).coordinates
        : feature.kind === 'fourwings-cluster'
          ? feature.geometry?.coordinates
          : undefined
    if (coordinates) {
      return { ...event, longitude: coordinates[0]!, latitude: coordinates[1]! }
    }
  }
  return event
}

const getClickedFeatureKey = (feature: SliceExtendedFeature) =>
  `${feature.layerId}-${feature.id}-${
    ((feature.kind === 'fourwings-cell' || feature.kind === 'fourwings-position') &&
      feature.sublayers?.map(({ id }) => id).join(',')) ||
    ''
  }`

export const getNewClickedFeatures = (
  features: SliceExtendedFeature[] = [],
  previousFeatures: SliceExtendedFeature[] = []
) => {
  const previousKeys = previousFeatures.map(getClickedFeatureKey)
  return features.filter((feature) => !previousKeys.includes(getClickedFeatureKey(feature)))
}

export const getUpdatedClickedFeatures = (
  features: SliceExtendedFeature[] = [],
  previousFeatures: SliceExtendedFeature[] = []
) =>
  features.map((feature) => {
    const key = getClickedFeatureKey(feature)
    return previousFeatures.find((previous) => getClickedFeatureKey(previous) === key) || feature
  })

export const isTilesClusterLayer = (pickingObject: DeckLayerPickingObject) =>
  pickingObject.subcategory === DataviewType.FourwingsTileCluster

export const isTilesClusterLayerCluster = (pickingObject: FourwingsClusterPickingObject) =>
  pickingObject?.properties?.value > 1 && pickingObject?.properties?.cluster_id !== undefined

export const isRulerLayerPoint = (pickingObject: DeckLayerPickingObject) =>
  pickingObject.kind === 'ruler' && pickingObject.properties?.order !== 'center'

export const isRulerLayerLabel = (pickingObject: DeckLayerPickingObject) =>
  pickingObject.kind === 'ruler' && pickingObject.properties?.order === 'center'

export const isTrackSegment = (pickingObject: DeckLayerPickingObject) =>
  pickingObject.kind === 'vessel-track' && pickingObject.interactionType === 'segment'

export const getAnalyticsEvent = (feature: DeckLayerPickingObject) => {
  const category = feature.category
  let eventLabel = ''
  switch (category) {
    case DataviewCategory.Activity:
    case DataviewCategory.Detections:
      if (feature.kind === 'fourwings-position') {
        eventLabel = `visualization_mode: positions | vessel_name: ${feature.title} | vessel_id: ${feature.properties.id}`
      } else if (feature.kind === 'fourwings-cell') {
        eventLabel = `visualization_mode: ${feature.visualizationMode} | time_interval: ${feature.interval}`
      }
      break
    case DataviewCategory.Vessels:
      if (feature.kind === 'vessel-event' || feature.kind === 'vessel-track') {
        const eventType = feature.kind === 'vessel-event' ? feature.type : undefined
        eventLabel = `event_type: ${eventType} | vessel_id: ${feature.vesselId}`
      }
      break
    case DataviewCategory.Events:
      if (feature.kind === 'fourwings-cluster') {
        eventLabel = `event_type: ${feature.eventType} | datasetId : ${feature.datasetId}`
      }
      break
    case DataviewCategory.Context:
    case DataviewCategory.User:
      if (feature.kind === 'context' || feature.kind === 'user') {
        eventLabel = `${getContextValue(feature)}`
      }
      break
    case DataviewCategory.Workspaces:
      if (feature.kind === 'workspace') {
        eventLabel = `${feature.properties.category} | ${feature.properties.label}`
      }
      break
    default:
      break
  }
  return {
    category: `Map click on ${feature.category}`,
    action: TrackCategory.MapInteraction,
    label: eventLabel,
  }
}

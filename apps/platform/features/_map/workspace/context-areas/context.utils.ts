import type { Dataset } from '@globalfishingwatch/api-types'
import { getDatasetConfiguration } from '@globalfishingwatch/datasets-client'
import type { ContextFeature, UserLayerFeature } from '@globalfishingwatch/deck-layers'
import { getAreasByDistance } from '@globalfishingwatch/ocean-areas'
import {
  BASEMAP_LABELS_DATAVIEW_INSTANCE_ID,
  EEZ_DATAVIEW_INSTANCE_ID,
  MPA_DATAVIEW_INSTANCE_ID,
  PROTECTED_SEAS_DATAVIEW_INSTANCE_ID,
} from '@platform/config/map/dataviews'

import type { MapCoordinates } from 'types'

export const CONTEXT_FEATURES_LIMIT = 5

export const DATAVIEWS_WARNING = [
  EEZ_DATAVIEW_INSTANCE_ID,
  MPA_DATAVIEW_INSTANCE_ID,
  BASEMAP_LABELS_DATAVIEW_INSTANCE_ID,
  PROTECTED_SEAS_DATAVIEW_INSTANCE_ID,
]

type FilterFeaturesByCenterDistanceParams = {
  viewport: MapCoordinates
  limit?: number
}
export const filterFeaturesByDistance = (
  // context areas list user context layers too
  features: (ContextFeature | UserLayerFeature)[],
  {
    viewport,
    limit = CONTEXT_FEATURES_LIMIT,
  }: FilterFeaturesByCenterDistanceParams = {} as FilterFeaturesByCenterDistanceParams
) => {
  if (!features?.length || !viewport?.latitude || !viewport?.latitude) {
    return []
  }
  const featureCollection = {
    type: 'FeatureCollection' as const,
    features,
  }
  const closerAreas = getAreasByDistance(featureCollection, viewport)
  return closerAreas.slice(0, limit)
}

export const parseContextFeatures = (features: any[], dataset: Dataset) => {
  const { idProperty = 'gfw_id' } =
    getDatasetConfiguration(dataset, 'contextLayerV1') ||
    getDatasetConfiguration(dataset, 'userContextLayerV1')
  return features.map((feature) => {
    const gfw_id = feature.properties[idProperty] || feature.properties.gfw_id
    return {
      ...feature,
      promoteId: idProperty,
      properties: {
        ...feature.properties,
        gfw_id,
      },
    }
  })
}

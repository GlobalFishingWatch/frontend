import type { PickingInfo } from '@deck.gl/core'
import type { Feature } from 'geojson'

import { DEFAULT_ID_PROPERTY } from '#config/layers.config'

import { HIDDEN_RFMO_IDS } from './context.config'
import type {
  ContextFeature,
  ContextLayerConfigFilter,
  ContextPickingObject,
  ContextSubLayerConfig,
} from './context.types'
import { ContextLayerId } from './context.types'

export const getContextId = (feature: ContextFeature, idProperty = DEFAULT_ID_PROPERTY): string => {
  if (!feature) return ''
  return (
    feature.properties?.[idProperty] ||
    feature.properties?.[idProperty.toLowerCase()] ||
    feature.properties?.gfw_id ||
    feature.properties?.id ||
    // Precomputed tilesets aggregate the polygons too small to survive simplification into one
    // feature, which by construction has no source id. Without this they all share a falsy key
    // and groupPickedFeatures collapses every one of them into a single feature.
    feature.properties?.featureId
  )
}

export const getContextFiltersHash = (filters: ContextSubLayerConfig['filters']) => {
  return Object.values(filters || {})
    .flatMap((value) => value || [])
    .join('-')
}

export const getContextFilterOperatorsHash = (
  filterOperators: ContextSubLayerConfig['filterOperators']
) => {
  return Object.entries(filterOperators || {})
    .map(([key, operator]) => `${key}:${operator}`)
    .join('-')
}

/** Everything about the sublayers a `renderSubLayers` closure draws with */
export const getContextSublayersHash = (sublayers: ContextSubLayerConfig[] = []) =>
  sublayers
    .map(
      (s) =>
        `${s.id}:${s.dataviewId}:${s.color}:${s.thickness}:${getContextFiltersHash(s.filters)}:${getContextFilterOperatorsHash(s.filterOperators)}`
    )
    .join(',')

export function getValidSublayerFilters(sublayer: ContextSubLayerConfig) {
  const filters: ContextLayerConfigFilter = {}
  Object.entries(sublayer.filters || {}).forEach(([key, value]) => {
    if (key !== undefined && key !== '' && value !== undefined) {
      filters[key] = value
    }
  })
  return filters
}

export function hasSublayerFilters(sublayer: ContextSubLayerConfig) {
  return sublayer?.filters ? Object.keys(getValidSublayerFilters(sublayer)).length > 0 : false
}

const HIDDEN_FEATURE_IDS: Partial<Record<string, string[]>> = {
  [ContextLayerId.TunaRfmo]: HIDDEN_RFMO_IDS,
}

const isHiddenFeature = (feature: ContextFeature | undefined, layerId: string) =>
  HIDDEN_FEATURE_IDS[layerId]?.includes(feature?.properties?.ID) ?? false

const filteredDataCache = new WeakMap<object, unknown>()

export function filterHiddenFeatures<T>(data: T, layerId: string): T {
  if (!HIDDEN_FEATURE_IDS[layerId] || !data || typeof data !== 'object') return data
  const cached = filteredDataCache.get(data)
  if (cached) return cached as T
  let filtered: T = data
  if (Array.isArray(data)) {
    filtered = data.filter((feature) => !isHiddenFeature(feature, layerId)) as T
  } else {
    const features = (data as { features?: ContextFeature[] }).features
    if (features) {
      filtered = {
        ...data,
        features: features.filter((feature) => !isHiddenFeature(feature, layerId)),
      }
    }
  }
  filteredDataCache.set(data, filtered)
  return filtered
}

const RFMO_LINKS: Record<string, string> = {
  'CCSBT Primary Area': 'https://www.ccsbt.org/',
  AIDCP: 'https://www.iattc.org/en-US/AIDCP/About-AIDCP',
  CCAMLR: 'https://www.ccamlr.org/',
  CCBSP: 'https://www.fao.org/fishery/en/organization/rfb/ccbsp',
  CCSBT: 'https://www.ccsbt.org/',
  CPPS: 'http://www.cpps-int.org/',
  FFA: 'https://www.ffa.int/',
  GFCM: 'https://www.fao.org/gfcm/en/',
  IATTC: 'https://www.iattc.org/',
  ICCAT: 'https://www.iccat.int/en/',
  ICES: 'https://www.ices.dk/',
  IOTC: 'https://www.iotc.org/',
  NAFO: 'https://www.nafo.int/',
  NAMMCO: 'https://nammco.no/',
  NASCO: 'https://www.nasco.int/',
  NEAFC: 'https://www.neafc.org/',
  NPAFC: 'https://npafc.org/',
  NPFC: 'https://www.npfc.int/',
  PICES: 'https://meetings.pices.int/',
  SEAFDEC: 'https://www.seafdec.org/',
  SEAFO: 'https://www.seafo.org/',
  SIOFA: 'https://www.apsoi.org/',
  SPC: 'https://www.spc.int/',
  SPRFMO: 'https://www.sprfmo.int/',
  WCPFC: 'https://www.wcpfc.int/',
}

export const getContextLink = (feature: ContextPickingObject) => {
  if (!feature?.layerId) {
    return ''
  }
  switch (feature.layerId) {
    case ContextLayerId.MPA:
    case ContextLayerId.MPANoTake:
    case ContextLayerId.MPARestricted: {
      const id = feature.properties?.SITE_PID || feature.properties?.WDPA_PID || feature.id
      return `https://www.protectedplanet.net/${id}`
    }
    case ContextLayerId.MPAtlas: {
      const id = feature.properties.id
      return id ? `https://mpatlas.org/zones/${id}` : ''
    }
    case ContextLayerId.TunaRfmo: {
      const id = feature.properties.ID || feature.id
      return RFMO_LINKS[id]
    }
    case ContextLayerId.EEZ: {
      const id = feature.properties?.MRGID_EEZ || feature.id
      return `https://www.marineregions.org/eezdetails.php?mrgid=${id}`
    }
    case ContextLayerId.ProtectedSeas: {
      const id = feature.properties?.polygon_id || feature.id
      return `https://map.navigatormap.org/site-detail?site_id=${id}`
    }
    case ContextLayerId.FAO: {
      const id = feature.properties?.F_CODE || feature.id
      return `https://www.fao.org/fishery/en/area/${id}`
    }
    default:
      return undefined
  }
}

/**
 * Groups the parts of each feature that tiling split apart, without merging them, so the
 * expensive geometry union can run off the main thread (see mergeFeatureParts).
 */
export function groupPickedFeatures<T extends Feature>(
  { pickedFeatures, idProperty = DEFAULT_ID_PROPERTY, layers } = {} as {
    pickedFeatures: PickingInfo[]
    idProperty: string
    layers: { id: string }[]
  }
): T[][] {
  const featureGroups = new Map<string, T[]>()

  for (const f of pickedFeatures) {
    if (!f.object) continue
    const layerId = layers.find((l) => f.layer?.id.startsWith(l.id))?.id
    const obj = layerId
      ? {
          ...(f.object as T),
          properties: { ...((f.object as T).properties || {}), layerId },
        }
      : (f.object as T)
    const featureId = getContextId(f.object as ContextFeature, idProperty)
    // Include layerId in cache key so features from different layers aren't deduplicated against each other
    const cacheKey = layerId !== undefined ? `${layerId}:${featureId}` : featureId

    if (!featureGroups.has(cacheKey)) featureGroups.set(cacheKey, [])
    featureGroups.get(cacheKey)!.push(obj)
  }

  return [...featureGroups.values()]
}

/**
 * Ids of the EEZ areas to highlight, read from features that belong to the areas layer.
 * Mirrors getPickedFeatureToHighlight: the feature id, plus the areaIds of multi-area reports
 * whose datasetIds entry is the areas dataset.
 */
export function getEEZBoundaryHighlightIds(
  highlightedFeatures: ContextPickingObject[],
  { datasetId }: { datasetId?: string } = {}
): string[] {
  const ids = new Set<string>()
  for (const feature of highlightedFeatures) {
    if (feature.id != null) {
      ids.add(String(feature.id))
    }
    const datasetIds = feature.properties?.datasetIds as string[] | undefined
    const areaIds = feature.properties?.areaIds as string[] | undefined
    datasetIds?.forEach((id, index) => {
      if (datasetId && id === datasetId && areaIds?.[index] != null) {
        ids.add(String(areaIds[index]))
      }
    })
  }
  return [...ids]
}

/** A boundary line belongs to every EEZ listed in its comma-separated MRGID_EEZ property */
export function isEEZBoundaryHighlighted(
  properties: ContextFeature['properties'] | undefined,
  highlightedIds: Set<string>
): boolean {
  if (!highlightedIds.size) {
    return false
  }
  const eezIds = properties?.MRGID_EEZ
  if (eezIds == null) {
    return false
  }
  return String(eezIds)
    .split(',')
    .some((id) => highlightedIds.has(id.trim()))
}

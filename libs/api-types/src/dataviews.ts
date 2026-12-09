import type { Dataset } from './datasets'
import type { Locale } from './i18n'
import type { VesselGroup } from './vesselGroups'
import type { ApiAppName } from './workspaces'

export type ColorCyclingType = 'fill' | 'line'
export const INCLUDE_FILTER_ID = 'include'
export const EXCLUDE_FILTER_ID = 'exclude'
export type FilterOperator = typeof INCLUDE_FILTER_ID | typeof EXCLUDE_FILTER_ID
export type FilterOperators = Record<string, FilterOperator>

/** Determines which deck.gl layer class gets instantiated for a dataview */
export enum DataviewType {
  Annotation = 'ANNOTATION',
  Background = 'BACKGROUND',
  Basemap = 'BASEMAP',
  BasemapImage = 'BASEMAP_IMAGE',
  BasemapLabels = 'BASEMAP_LABELS',
  /** Use for static polygon layers as EEZ, Tuna RFMO areas, MPAs, FAO areas, protected-seas, mpatlas */
  Context = 'CONTEXT',
  /** Use for layers such as currents or winds (uo + uv datasets) */
  FourwingsVector = 'FOURWINGS_VECTORS',
  /** Use for events layers like encounters or port_visits or loitering or gaps */
  FourwingsTileCluster = 'FOURWINGS_TILE_CLUSTER',
  Graticules = 'GRATICULES',
  /** Use for specific contours bathymetry layer */
  Bathymetry = 'BATHYMETRY',
  Heatmap = 'HEATMAP',
  /** Use for gridded heatmap layers such as activity or detections or environment
   * eg: fishing-effort-ais, fishing-effort-vms, presence, viirs, sar, nitrate, chlorophyl, salinity
   */
  HeatmapAnimated = 'HEATMAP_ANIMATED',
  /** Use for gridded heatmap layers without any temporal aspect like bathymetry  */
  HeatmapStatic = 'HEATMAP_STATIC',
  Polygons = 'POLYGONS',
  Rulers = 'RULERS',
  /** Use for vessel or user tracks  */
  Track = 'TRACK',
  UserContext = 'USER_CONTEXT',
  UserPoints = 'USER_POINTS',
  VesselEvents = 'VESSEL_EVENTS',
  VesselEventsShapes = 'VESSEL_EVENTS_SHAPES',
  VesselPositions = 'VESSEL_POSITIONS',
  Workspaces = 'WORKSPACES',
}

export type DataviewContexLayerConfig = {
  id: string
  dataset: string
}

export type FourwingsGeolocation = 'country' | 'port' | 'default'

/** Used to define the max zoom level for each geolocation (all levels must be below 12) */
export type ClusterMaxZoomLevelConfig = Partial<Record<FourwingsGeolocation, number>>

export type DataviewConfigVessel = {
  /** Vessel datasets */
  info?: string
  track?: string
  trackRealTime?: string
  events?: string[]
  relatedVesselIds?: string[]

  /** Vessels to override the globalconfig start and end */
  startDate?: string
  endDate?: string

  /** Vessels to override the globalconfig start and end */
  highlightEventStartTime?: string
  highlightEventEndTime?: string
  showVesselIcon?: boolean

  /** Used to store the vessel name */
  name?: string

  /** Used to store the real time id */
  ssvid?: string

  /** Time in hours to mark two points segment as a gap  */
  gapSegmentThreshold?: number
}

export type DataviewConfig<Type = DataviewType> = DataviewConfigVessel & {
  /** Type to define what kind of layer to render, ex: fourwings, context, draw... */
  type?: Type
  /** Used in buffers report to store the geometry, normally a FeatureCollection */
  data?: any
  /** Used in activity or detections layers to define which layers are active in all the options available */
  datasets?: string[]
  color?: string
  thickness?: number
  colorRamp?: string
  colorCyclingType?: ColorCyclingType
  /** Fourwings modes: 'compare' | 'bivariate' */
  comparisonMode?: string
  /** FourwingsVisualizationMode = 'heatmap' | 'heatmap-high-res' | 'positions' */
  visualizationMode?: string
  /** Property used when a layer can use white as last step in its color ramp */
  colorRampWhiteEnd?: boolean
  /** Property used when a track layer can use white as the color for its vessel events */
  singleTrack?: boolean
  auxiliarLayerActive?: boolean
  debug?: boolean
  visible?: boolean
  /** Used to limit the available FourwingsIntervals */
  interval?: string
  intervals?: string[]
  /** Basemap for deck layers, see libs/deck-layers/src/layers/basemap/BasemapLayer.ts */
  basemap?: string
  /** LayerGroup for deck layers z-index, see libs/deck-layers/src/utils/sort.ts */
  group?: string
  /** String encoded for url from filters like: flag IN ('ESP') AND geartype IN ('fishing') */
  filter?: string
  /** Record with id filter as key and filters as values used as source for the string encoded filter
   * eg: Fishing effort { "distance_from_port_km": "3", "flag": [ "ESP" ], "geartype": [ "fishing" ] }
   * Presence { "speed": [ "2-4" ] }
   * Detections { "matched": [true], "radiance": ["0", "326"] }
   * Encounter events { "encounter_type": [ "FISHING-CARRIER", "CARRIER-FISHING", "FISHING-SUPPORT", "SUPPORT-FISHING" ] }
   */
  filters?: DataviewDatasetFilter
  /** Used to filter the positions by id */
  filterIds?: string[]
  /** Satellite scene whose detections are highlighted in positions mode, see getDetectionSceneId */
  highlightedSceneId?: string
  'vessel-groups'?: string[]
  /** Used to include or exlude options
   * eg: { "geartype": "exclude", flag: "include" }
   */
  filterOperators?: Record<string, FilterOperator>
  /** Min value for filters in environmental layers to perform frontend data filtering */
  minVisibleValue?: number
  /** Max value for filters in environmental layers to perform frontend data filtering */
  maxVisibleValue?: number
  /** Fourwings dataset without temporal data */
  static?: boolean
  /** Initial breaks for fourwings datasets */
  breaks?: number[]
  locale?: Locale
  dynamicBreaks?: boolean
  maxZoom?: number
  clusterMaxZoomLevels?: ClusterMaxZoomLevelConfig
  maxZoomCluster?: number
  layers?: DataviewContexLayerConfig[]
  /** Legacy for duplicated events in the API */
  duplicatedEventsWorkaround?: boolean
  /** Stats calculated for environmental layers reports */
  stats?: {
    max: number
    min: number
    mean: number
  }

  /** Used to store the property for aggregating user datasets values in report */
  aggregateByProperty?: string
  event?: string
  pointsToSegmentsSwitchLevel?: number
  showIcons?: boolean
  showAuthorizationStatus?: boolean
  aggregationOperation?: string
  breaksMultiplier?: number

  /** Requests fourwings events datasets aggregated  */
  eventsTemporalAggregation?: boolean

  pickable?: boolean
  trackThinningZoomConfig?: Record<number, string>

  /** Tile size for basemap image layer */
  tileSize?: number

  /** Migramar layer selection, persisted in the url */
  migramarSpecies?: string
  migramarIndicator?: string

  /** Fill colour per feature, keyed by the value of `featureColorProperty` (user polygons only) */
  featureColors?: Record<string, string>
  featureColorProperty?: string
}

export type DataviewDatasetConfigParam = {
  id: string
  value: string | number | boolean | string[] | number[]
}

/**
 */
export type DataviewDatasetFilter = Record<string, any>
export type DatasetsMigration = Record<string, string>
export type DataviewDatasetConfig = {
  datasetId: string
  endpoint: string
  params: DataviewDatasetConfigParam[]
  query?: DataviewDatasetConfigParam[]
  filters?: DataviewDatasetFilter
  metadata?: Record<string, any>
}

export type DataviewCreation<T = any> = {
  name: string
  app: ApiAppName
  description: string
  config?: DataviewConfig<T>
  datasetsConfig?: DataviewDatasetConfig[]
}

export type DataviewInfoConfigField = {
  id: string
  type: 'flag' | 'number' | 'date' | 'fleet' | 'string'
  mandatory?: boolean
  guest?: boolean
}

export type DataviewInfoConfig = {
  fields: DataviewInfoConfigField[]
}

export type DataviewEventsConfig = {
  showIcons: boolean
  showAuthorizationStatus: boolean
  pointsToSegmentsSwitchLevel: boolean
}

export type IncomatibleFilterConfig = {
  id: string // id of the filter
  value?: boolean | string // value to match
  valueNot?: boolean | string // value to match
  disabled: string[] // disabled filter on matches
}

export type DataviewFiltersConfig = {
  order: string[]
  // Dictionary for datasets filters selection not allowed
  incompatibility: Record<string, IncomatibleFilterConfig[]>
}

/** Groups dataviews by domain, used to sort/filter workspace layers and pick resolver logic within a DataviewType */
export enum DataviewCategory {
  Activity = 'activity',
  Basemap = 'basemap',
  Buffer = 'buffer',
  Comparison = 'comparison',
  Context = 'context',
  Detections = 'detections',
  Environment = 'environment',
  Events = 'events',
  User = 'user',
  UserPoints = 'points',
  UserPolygons = 'polygons',
  UserTracks = 'tracks',
  VesselGroups = 'vesselGroups',
  Vessels = 'vessels',
  Workspaces = 'workspaces',
}

/** Base layer definition template that any DataviewInstance is going to extend to be used in a workspace  */
export type Dataview<Type = any, Category = DataviewCategory> = {
  id: number
  slug: string
  // This can be defined in the API configurationor added at runtime when one of its dataset is deprecated
  deprecated?: boolean
  name: string
  app: ApiAppName
  description: string
  category?: Category
  createdAt?: string
  updatedAt?: string
  config: DataviewConfig<Type>
  datasets?: Dataset[]
  vesselGroup?: VesselGroup
  infoConfig?: DataviewInfoConfig
  eventsConfig?: DataviewEventsConfig
  filtersConfig?: DataviewFiltersConfig
  datasetsConfig?: DataviewDatasetConfig[]
}

export type DataviewInstanceOrigin = 'workspace' | 'vesselProfile' | 'report' | 'comparison'

/** Instance of a dataview that supports overriding the default configuration and customization by the user in the url  */
export type DataviewInstance<Type = any> = Partial<Omit<Dataview<Type>, 'id' | 'config'>> & {
  id: string
  dataviewId: Dataview['id'] | Dataview['slug']
  config?: DataviewConfig<Type>
  datasetsConfig?: DataviewDatasetConfig[]
  datasetsConfigMigration?: DatasetsMigration
  injected?: boolean
  origin?: DataviewInstanceOrigin
  deleted?: boolean
}

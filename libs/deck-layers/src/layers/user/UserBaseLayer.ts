import type { DefaultProps, LayerContext, PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { ClipExtension, DataFilterExtension } from '@deck.gl/extensions'
import type {
  _Tile2DHeader as Tile2DHeader,
  GeoBoundingBox,
  TileLayerProps,
} from '@deck.gl/geo-layers'
import { PMTiles } from 'pmtiles'

import { GFWAPI } from '@globalfishingwatch/api-client'
import type { Bbox } from '@globalfishingwatch/data-transforms'
import { mergeFeatureParts, unwrapFeatureLongitudes } from '@globalfishingwatch/data-transforms'
import { getFilterProperties, isFeatureInFilters } from '@globalfishingwatch/deck-loaders'

import { DEFAULT_ID_PROPERTY } from '#config/layers.config'
import { fetchWithGFWAPI, getTileErrorMessage } from '#layers/_shared/api'
import {
  getSelectedTilesFeatures,
  isPMTilesUrl,
  transformTileCoordsToWGS84,
} from '#layers/_shared/tiles.utils'
import {
  getContextFilterOperatorsHash,
  getContextFiltersHash,
  getContextId,
  getValidSublayerFilters,
  groupPickedFeatures,
  hasSublayerFilters,
} from '#layers/context/context.utils'
import type { ContextFeature, ContextSubLayerConfig } from '#layers/context/index'
import type { DeckLayerProps } from '#types'

import type {
  BaseUserLayerProps,
  FilterExtensionProps,
  UserLayerFeature,
  UserLayerPickingInfo,
  UserLayerPickingObject,
  UserPointsLayerProps,
  UserPolygonsLayerProps,
  UserTrackLayerProps,
} from './user.types'

type _UserBaseLayerProps =
  (TileLayerProps & UserPointsLayerProps) | UserTrackLayerProps | UserPointsLayerProps

const defaultProps: DefaultProps<_UserBaseLayerProps> = {
  pickable: true,
  maxRequests: 100,
  debounceTime: 500,
}

// update this in Sat Nov 20 2286 as deck gl does not support Infinity
const INFINITY_TIMERANGE_LIMIT = 9999999999999

export type BoundsResponse = {
  bbox: Bbox
  minStartTime?: string
  maxEndTime?: string
}

export type UserBaseLayerState = {
  highlightedFeatures?: UserLayerPickingObject[]
  /** Every tile of the viewport loaded since the last tile request */
  viewportLoaded?: boolean
  error?: string
}

type UserBaseLayerProps = DeckLayerProps<BaseUserLayerProps>

const emptyHighlightedFeatures = [] as UserLayerPickingObject[]
export abstract class UserBaseLayer<
  PropsT extends UserBaseLayerProps,
> extends CompositeLayer<PropsT> {
  static layerName = 'UserBaseLayer'
  static defaultProps = defaultProps
  declare state: UserBaseLayerState

  initializeState(context: LayerContext) {
    super.initializeState(context)
    this.state = {
      highlightedFeatures: [],
      viewportLoaded: false,
      error: '',
    }
  }

  /** Filters and operators of every sublayer, so any filter change gives a new hash */
  get filtersHash(): string {
    return (this.props.layers || [])
      .flatMap((layer) =>
        layer.sublayers.map(
          (sublayer) =>
            `-${getContextFiltersHash(sublayer.filters)}:${getContextFilterOperatorsHash(sublayer.filterOperators)}`
        )
      )
      .join('')
  }

  get aggregatedPropertyHash(): string {
    return (this.props.layers || [])
      .flatMap((layer) => layer.sublayers.flatMap((sublayer) => sublayer.aggregateByProperty || []))
      .map((property) => `-${property}`)
      .join('')
  }

  get cacheHash(): string {
    const { id, startTime, endTime } = this.props
    return `${id}-${startTime}-${endTime}${this.filtersHash}${this.aggregatedPropertyHash}-${this.viewportLoaded}`
  }

  get viewportLoaded(): boolean {
    return this.state?.viewportLoaded ?? false
  }

  getError() {
    return this.state?.error
  }

  _onViewportLoad = (tiles: Tile2DHeader[]) => {
    this.setState({ viewportLoaded: true })
    ;(this.props as Partial<TileLayerProps>).onViewportLoad?.(tiles)
  }

  /** `fetchWithGFWAPI` that marks the viewport as loading, so `cacheHash` changes on every load */
  _fetchTile = (url: string, context: Parameters<typeof fetchWithGFWAPI>[1]) => {
    if (this.state?.viewportLoaded) {
      this.setState({ viewportLoaded: false })
    }
    return fetchWithGFWAPI(url, context)
  }

  _onLayerError = (error: Error) => {
    const message = getTileErrorMessage(error)
    if (message) {
      this.setState({ error: message })
    }
    return true
  }

  async getBbox(
    sublayerDataviewId: string,
    options?: { startDate?: number; endDate?: number }
  ): Promise<BoundsResponse | null> {
    const boundsUrl = this.props.layers?.find((l) => l.boundsUrl)?.boundsUrl

    if (!boundsUrl) {
      const pmTilesUrl = this.props.layers?.find((l) => isPMTilesUrl(l.tilesUrl))?.tilesUrl
      if (!pmTilesUrl) {
        return null
      }
      try {
        const { minLon, minLat, maxLon, maxLat } = await new PMTiles(pmTilesUrl).getHeader()
        return { bbox: [minLon, minLat, maxLon, maxLat] }
      } catch (error) {
        this.setState({ error: (error as Error).message })
        return null
      }
    }

    const boundsFilter = this.props.layers?.flatMap((l) =>
      (l.sublayers || [])?.flatMap((sl) => (sl.dataviewId === sublayerDataviewId ? sl.filter : []))
    )?.[0]

    const { startTimeProperty, endTimeProperty, timeFilterType } = this.props
    const timeFilterParts: string[] = []
    if (options !== undefined) {
      if (timeFilterType === 'date') {
        if (startTimeProperty) {
          if (options.startDate !== undefined)
            timeFilterParts.push(`${startTimeProperty} >= ${options.startDate}`)
          if (options.endDate !== undefined)
            timeFilterParts.push(`${startTimeProperty} < ${options.endDate}`)
        }
      } else if (timeFilterType === 'dateRange') {
        if (startTimeProperty && endTimeProperty) {
          if (options.startDate !== undefined)
            timeFilterParts.push(`${endTimeProperty} >= ${options.startDate}`)
          if (options.endDate !== undefined)
            timeFilterParts.push(`${startTimeProperty} < ${options.endDate}`)
        } else if (endTimeProperty) {
          if (options.startDate !== undefined)
            timeFilterParts.push(`${endTimeProperty} >= ${options.startDate}`)
        } else if (startTimeProperty) {
          if (options.endDate !== undefined)
            timeFilterParts.push(`${startTimeProperty} < ${options.endDate}`)
        }
      }
    }
    const timeFilter = timeFilterParts.join(' AND ')
    const combinedFilter = [boundsFilter, timeFilter].filter(Boolean).join(' AND ')

    const urlWithFilters = combinedFilter
      ? `${boundsUrl}${boundsUrl.includes('?') ? '&' : '?'}filter=${encodeURIComponent(combinedFilter)}`
      : boundsUrl

    try {
      const data = await GFWAPI.fetch<BoundsResponse>(urlWithFilters)
      return data
    } catch (error) {
      this.setState({ error: (error as Error).message })
      return null
    }
  }

  _getHighlightedFeatures() {
    return this.state.highlightedFeatures || emptyHighlightedFeatures
  }

  setHighlightedFeatures(highlightedFeatures: ContextFeature[]) {
    if (!this.state) {
      return
    }
    this.setState({ highlightedFeatures })
  }

  getPickingInfo = ({
    info,
  }: {
    info: PickingInfo<
      UserLayerFeature,
      {
        tile?: Tile2DHeader
        sourceLayer?: any
        sourceTileSubLayer?: any
      }
    >
  }): UserLayerPickingInfo => {
    if (!info.object) {
      return { ...info, object: undefined }
    }
    const layerId = info.sourceLayer?.props.layerId
    const layer = this.props.layers.find((l) => l.id === layerId) || this.props.layers[0]
    if (!layer) {
      return { ...info, object: undefined }
    }
    const sublayerDataviewId = info.sourceTileSubLayer?.props.dataviewId
    const sublayer =
      layer?.sublayers.find((sublayer) => sublayer.dataviewId === sublayerDataviewId) ||
      layer?.sublayers?.[0]
    const idProperty = layer.idProperty || DEFAULT_ID_PROPERTY
    const valueProperties = layer.valueProperties || []

    const object = {
      ...(info.tile && {
        // TODO-ANTIMERIDIAN: Review if this is needed and why
        ...unwrapFeatureLongitudes(
          // pm-tiles features are already parsed in wgs84
          isPMTilesUrl(layer.tilesUrl)
            ? (info.object as UserLayerFeature)
            : transformTileCoordsToWGS84(
                info.object as UserLayerFeature,
                info.tile.bbox as GeoBoundingBox,
                this.context.viewport
              )
        ),
      }),
      kind: 'user',
      id: getContextId(info.object as ContextFeature, idProperty),
      value: info.object?.properties.value,
      valueProperties,
      color: sublayer?.color,
      layerId: this.props.id,
      datasetId: layer.datasetId,
      dataviewId: sublayer?.dataviewId,
      category: this.props.category,
      subcategory: this.props.subcategory,
    } as UserLayerPickingObject

    return { ...info, object }
  }

  getRenderedFeatures(maxFeatures: number | null = null): UserLayerFeature[] {
    return this.getRenderedFeatureGroups(maxFeatures).map(mergeFeatureParts)
  }

  getRenderedFeatureGroups(maxFeatures: number | null = null): UserLayerFeature[][] {
    const { viewport } = this.context
    const idProperty = this.props.layers[0]?.idProperty || DEFAULT_ID_PROPERTY
    if (!viewport) return []

    const pickedFeatures: PickingInfo[] = []
    this.getSubLayers().forEach((tileLayer) => {
      const layerId = (tileLayer.props as { layerId?: string }).layerId
      const layer = this.props.layers.find((l) => l.id === layerId) || this.props.layers[0]
      if (!layer) return
      const valueProperties = layer.valueProperties || []
      const features = getSelectedTilesFeatures<UserLayerFeature>(tileLayer, viewport, {
        wgs84: isPMTilesUrl(layer.tilesUrl),
      })
      for (const feature of features) {
        if (maxFeatures !== null && pickedFeatures.length >= maxFeatures) break
        // Tile content is not filtered by the DataFilterExtension the way picked features are,
        // so the sublayer filters have to be applied here. First match wins, mirroring picking.
        const sublayer = layer.sublayers?.find(
          (s) => !hasSublayerFilters(s) || isFeatureInFilters(feature, s.filters, s.filterOperators)
        )
        if (!sublayer) continue
        const object = {
          ...feature,
          kind: 'user',
          id: getContextId(feature as ContextFeature, idProperty),
          value: feature.properties?.value,
          valueProperties,
          color: sublayer.color,
          layerId: this.props.id,
          datasetId: layer.datasetId,
          dataviewId: sublayer.dataviewId,
          category: this.props.category,
          subcategory: this.props.subcategory,
        } as UserLayerPickingObject
        pickedFeatures.push({ object, layer: { id: layer.id } } as unknown as PickingInfo)
      }
    })

    return groupPickedFeatures<UserLayerFeature>({
      pickedFeatures,
      idProperty,
      layers: this.props.layers,
    })
  }

  _getTilesUrl(tilesUrl: string) {
    const { startTimeProperty, endTimeProperty, layers } = this.props
    const valueProperties = layers.flatMap((l) => l.valueProperties || [])
    const filters = layers.flatMap((l) =>
      l.sublayers?.flatMap((s) => Object.keys(s.filters || {}).flatMap(getFilterProperties))
    )
    const aggregatedProperty = layers.flatMap((l) =>
      l.sublayers?.flatMap((s) => s.aggregateByProperty || [])
    )
    const featureColorProperties = layers.flatMap((l) =>
      l.sublayers?.flatMap((s) => s.featureColorProperty || [])
    )
    const stepsPickValue = (this.props as UserPolygonsLayerProps)?.stepsPickValue
    const circleRadiusProperty = (this.props as UserPointsLayerProps)?.circleRadiusProperty
    const tilesUrlObject = new URL(tilesUrl)
    // Needed for invalidate caches on user changes
    const properties = [
      ...(valueProperties || []),
      startTimeProperty || '',
      endTimeProperty || '',
      stepsPickValue || '',
      circleRadiusProperty || '',
      ...filters,
      ...aggregatedProperty,
      ...featureColorProperties,
    ].filter((p) => !!p)
    const uniqProperties = Array.from(new Set([...properties]))
    if (uniqProperties.length) {
      uniqProperties.forEach((property, index) => {
        tilesUrlObject.searchParams.set(`properties[${index}]`, property)
      })
    }
    // Decode the url is needed to keep the {x|y|z} format in the coordinates tiles
    return decodeURI(tilesUrlObject.toString())
  }

  /** The props the time filter accessor reads (startTime and endTime only move its range) */
  _getTimeFilterHash() {
    const { startTimeProperty, endTimeProperty, timeFilterType } = this.props
    return `${startTimeProperty ?? ''}|${endTimeProperty ?? ''}|${timeFilterType ?? ''}`
  }

  _getTimeFilterProps(): Partial<FilterExtensionProps> {
    const { startTime, endTime, startTimeProperty, endTimeProperty, timeFilterType } = this.props
    if (!timeFilterType || (!startTime && !endTime && !startTimeProperty && !endTimeProperty)) {
      return {}
    }
    // https://deck.gl/docs/api-reference/extensions/data-filter-extension#limitations
    // When using very large filter values, most commonly Epoch timestamps, 32-bit float representation could lead to an error margin of >1 minute.
    const offsetPrecision = 1000 * 60 * 30 // 30 minutes
    const startMatchRange = [0, endTime! - offsetPrecision] as [number, number]
    const endMatchRange = [startTime!, INFINITY_TIMERANGE_LIMIT] as [number, number]
    if (timeFilterType === 'date') {
      if (startTimeProperty) {
        return {
          getFilterValue: (d: UserLayerFeature) => parseInt(d.properties[startTimeProperty]),
          filterRange: [startTime!, endTime! - offsetPrecision],
          extensions: [new DataFilterExtension({ filterSize: 1 })],
        }
      }
    } else if (timeFilterType === 'dateRange') {
      if (startTimeProperty && endTimeProperty) {
        return {
          getFilterValue: (d: UserLayerFeature) => {
            const start = d.properties[startTimeProperty]
            const end = d.properties[endTimeProperty]
            return [
              start ? parseInt(start) : -INFINITY_TIMERANGE_LIMIT,
              end ? parseInt(end) : INFINITY_TIMERANGE_LIMIT,
            ]
          },
          filterRange: [startMatchRange, endMatchRange],
          extensions: [new DataFilterExtension({ filterSize: 2 })],
        }
      } else if (endTimeProperty) {
        return {
          getFilterValue: (d: UserLayerFeature) => parseInt(d.properties[endTimeProperty]),
          filterRange: endMatchRange,
          extensions: [new DataFilterExtension({ filterSize: 1 })],
        }
      } else if (startTimeProperty) {
        return {
          getFilterValue: (d: UserLayerFeature) => parseInt(d.properties[startTimeProperty]),
          filterRange: startMatchRange,
          extensions: [new DataFilterExtension({ filterSize: 1 })],
        }
      }
    }
    return {}
  }

  _getSublayerFilterExtensionProps(sublayer: ContextSubLayerConfig): Partial<FilterExtensionProps> {
    if (hasSublayerFilters(sublayer)) {
      const validFilters = getValidSublayerFilters(sublayer)
      return {
        extensions: [new DataFilterExtension({ filterSize: 1 })],
        filterRange: [1, 1] as [number, number],
        getFilterValue: (d: UserLayerFeature) =>
          isFeatureInFilters(d, validFilters, sublayer.filterOperators) ? 1 : 0,
      }
    }
    return {}
  }

  /** One DataFilterExtension for the time and sublayer filters: deck allows one per layer */
  _combineFilterExtensionProps(...filters: Partial<FilterExtensionProps>[]): FilterExtensionProps {
    const parts = filters.filter((f) => f.getFilterValue && f.filterRange)
    if (!parts.length) {
      return { extensions: [], filterRange: undefined, getFilterValue: undefined }
    }
    const ranges = parts.flatMap((f) =>
      Array.isArray(f.filterRange![0])
        ? (f.filterRange as [number, number][])
        : [f.filterRange as [number, number]]
    )
    const filterSize = ranges.length as 1 | 2 | 3 | 4
    const getters = parts.map((f) => f.getFilterValue as (d: unknown) => number | number[])
    return {
      extensions: [new DataFilterExtension({ filterSize })],
      filterRange: filterSize === 1 ? ranges[0] : ranges,
      getFilterValue: (d: unknown) => {
        const values = getters.flatMap((get) => get(d))
        return filterSize === 1 ? values[0] : values
      },
    }
  }

  _getExtensionFilterProps(
    sublayer: ContextSubLayerConfig,
    { clip = true } = {}
  ): {
    extensionFilterProps: FilterExtensionProps
    updateTrigger: { getFilterValue?: string[] }
  } {
    const extensionFilterProps = this._combineFilterExtensionProps(
      this._getTimeFilterProps(),
      this._getSublayerFilterExtensionProps(sublayer)
    )
    if (clip) {
      extensionFilterProps.extensions.push(new ClipExtension())
    }
    // startTime and endTime only move filterRange, a uniform: no accessor reads them
    const updateTrigger = extensionFilterProps.getFilterValue
      ? {
          getFilterValue: [
            getContextFiltersHash(sublayer.filters),
            getContextFilterOperatorsHash(sublayer.filterOperators),
            this._getTimeFilterHash(),
          ],
        }
      : {}
    return { extensionFilterProps, updateTrigger }
  }
}

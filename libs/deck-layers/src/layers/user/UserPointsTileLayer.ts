import type { Accessor, DefaultProps, Position, UpdateParameters } from '@deck.gl/core'
import type { TileLayerProps } from '@deck.gl/geo-layers'
import { TileLayer } from '@deck.gl/geo-layers'
import { ScatterplotLayer } from '@deck.gl/layers'
import type { ScalePower } from 'd3-scale'
import { scaleSqrt } from 'd3-scale'
import type { Feature, GeoJsonProperties, Point } from 'geojson'

import { isFeatureInFilters } from '@globalfishingwatch/deck-loaders'

import { COLOR_HIGHLIGHT_LINE, DEFAULT_LINE_COLOR } from '#config/colors.config'
import { LayerGroup } from '#config/sort.config'
import { GFW_MVT_LOADERS } from '#layers/_shared/api'
import { getMVTSublayerProps, getSelectedTilesFeatures } from '#layers/_shared/tiles.utils'
import {
  getContextFiltersHash,
  getContextSublayersHash,
  hasSublayerFilters,
} from '#layers/context/context.utils'
import { filteredPositionsByViewport } from '#layers/fourwings/index'
import { getLayerGroupOffset, hexToDeckColor } from '#utils'

import type { UserLayerFeature, UserPointsLayerProps } from './user.types'
import type { IsFeatureInRangeParams } from './user.utils'
import { DEFAULT_USER_TILES_MAX_ZOOM, isFeatureInRange } from './user.utils'
import type { UserBaseLayerState } from './UserBaseLayer'
import { UserBaseLayer } from './UserBaseLayer'

type _UserPointsLayerProps = TileLayerProps & UserPointsLayerProps

export const DEFAULT_POINT_RADIUS = 6
const defaultProps: DefaultProps<_UserPointsLayerProps> = {
  minPointSize: 3,
  maxPointSize: 15,
  maxZoom: DEFAULT_USER_TILES_MAX_ZOOM,
}

type GetUserPointsDataParams = {
  skipTemporalFilter?: boolean
  includeNonTemporalFeatures?: boolean
}

type UserPointsLayerState = UserBaseLayerState & {
  scale?: ScalePower<number, number, never>
}

export class UserPointsTileLayer<PropsT = Record<string, unknown>> extends UserBaseLayer<
  _UserPointsLayerProps & PropsT
> {
  static layerName = 'UserPointsTileLayer'
  static defaultProps = defaultProps
  declare state: UserPointsLayerState

  get debounceTime(): number {
    return this.props.debounceTime ?? 0
  }

  updateState({ props, oldProps }: UpdateParameters<this>) {
    const { minPointSize, maxPointSize, circleRadiusRange } = props
    const newPointRange =
      circleRadiusRange?.[0] !== oldProps.circleRadiusRange?.[0] ||
      circleRadiusRange?.[1] !== oldProps.circleRadiusRange?.[1]
    const newPointSize =
      minPointSize !== oldProps.minPointSize || maxPointSize !== oldProps.maxPointSize
    if (newPointRange || newPointSize) {
      this.setState({
        scale: circleRadiusRange?.length
          ? scaleSqrt(circleRadiusRange as [number, number], [
              minPointSize as number,
              maxPointSize as number,
            ])
          : undefined,
      })
    }
  }

  _getPosition: Accessor<GeoJsonProperties, Position> = (d) => {
    return d?.geometry?.coordinates
  }

  _getZoomLevel = () => {
    const { zoom } = this.context.viewport
    return Math.floor(zoom)
  }

  _getPointRadiusByZoom = () => {
    const zoom = this._getZoomLevel()
    if (zoom < 2) {
      return 2
    } else if (zoom < DEFAULT_POINT_RADIUS) {
      return zoom
    }
    return DEFAULT_POINT_RADIUS
  }

  _getPointRadiusValue = (d: GeoJsonProperties) => {
    const { staticPointRadius, circleRadiusProperty, circleRadiusRange } = this.props

    if (staticPointRadius) {
      return staticPointRadius
    }

    const pointRadius = this._getPointRadiusByZoom()
    const { scale } = this.state
    const value = d?.properties?.[circleRadiusProperty!]
    if (!value) {
      return circleRadiusRange && scale ? scale(circleRadiusRange[0]) : pointRadius
    }
    if (circleRadiusRange && scale) {
      return scale(value)
    }
    return pointRadius
  }

  /** Every prop `_getPointRadiusValue` reads, through the props or the scale */
  _getRadiusHash() {
    const {
      staticPointRadius,
      circleRadiusProperty,
      circleRadiusRange,
      minPointSize,
      maxPointSize,
    } = this.props
    return [
      staticPointRadius,
      circleRadiusProperty,
      circleRadiusRange?.join(','),
      minPointSize,
      maxPointSize,
      this._getZoomLevel(),
    ].join('|')
  }

  getLayerInstance() {
    // TODO: support multiple sublayers
    return this.getSubLayers()?.[0] as TileLayer<UserLayerFeature>
  }

  _getData = (): Feature<Point>[] => {
    const viewport = this.context?.viewport
    if (!viewport) {
      return []
    }
    return getSelectedTilesFeatures<Feature<Point>>(this.getLayerInstance(), viewport)
  }

  // ponytail: `includeNonTemporalFeatures` never changed the result (an out-of-range feature always
  // got 0 values and was dropped). Kept in the type for callers; give it a meaning or delete it.
  getData = ({ skipTemporalFilter = false }: GetUserPointsDataParams = {}): Feature<Point>[] => {
    const sublayers = this.props.layers?.[0]?.sublayers || []
    return this._getData().flatMap((feature) => {
      const matchesTimeFilter = skipTemporalFilter
        ? true
        : isFeatureInRange(feature, this.props as IsFeatureInRangeParams)
      const values = sublayers.map(({ aggregateByProperty, filters, filterOperators }, index) => {
        if (!matchesTimeFilter) {
          return 0
        }
        const matchesFilters = hasSublayerFilters(sublayers[index])
          ? isFeatureInFilters(feature, filters, filterOperators)
          : true
        if (!matchesFilters) {
          return 0
        }
        return aggregateByProperty ? Number(feature.properties?.[aggregateByProperty] ?? 0) : 1
      })
      if (values.every((value) => value === 0)) {
        return []
      }
      return { ...feature, properties: { ...feature.properties, values } }
    })
  }

  getViewportData = (params: GetUserPointsDataParams = {}) => {
    const viewport = this.context?.viewport
    if (!viewport) {
      return []
    }
    return filteredPositionsByViewport(this.getData(params), viewport)
  }

  getColor() {
    return this.props.layers?.[0]?.sublayers?.[0]?.color
  }

  renderLayers() {
    const { layers, pickable, maxPointSize, maxZoom, startTime, endTime } = this.props
    const highlightedFeatures = this._getHighlightedFeatures()
    const radiusHash = this._getRadiusHash()
    const pointsLayers = layers.map((layer) => {
      return new TileLayer<TileLayerProps<UserLayerFeature>, { layerId: string }>({
        id: `${layer.id}-base-layer`,
        layerId: layer.id,
        data: this._getTilesUrl(layer.tilesUrl),
        loaders: GFW_MVT_LOADERS,
        maxZoom,
        fetch: this._fetchTile,
        onTileError: this._onLayerError,
        onViewportLoad: this._onViewportLoad,
        // deck keeps each tile's sublayers until a trigger changes: list everything the
        // closure below reads. startTime and endTime move the filterRange.
        updateTriggers: {
          renderSubLayers: [
            getContextSublayersHash(layer.sublayers),
            startTime,
            endTime,
            this._getTimeFilterHash(),
            radiusHash,
            pickable,
            layer.pickable,
          ],
        },
        renderSubLayers: (props) => {
          const mvtSublayerProps = {
            ...props,
            ...getMVTSublayerProps({ tile: props.tile, extensions: props.extensions }),
          }
          return layer.sublayers.map((sublayer) => {
            const filtersHash = getContextFiltersHash(sublayer.filters)
            const { extensionFilterProps, updateTrigger } = this._getExtensionFilterProps(sublayer)
            return [
              new ScatterplotLayer<GeoJsonProperties, { data: any; dataviewId: string }>(
                mvtSublayerProps,
                {
                  id: `${props.id}-${sublayer.dataviewId}-points-${filtersHash}`,
                  dataviewId: sublayer.dataviewId,
                  pickable: layer.pickable ?? pickable,
                  radiusMinPixels: 0,
                  radiusMaxPixels: maxPointSize,
                  filled: true,
                  stroked: true,
                  radiusUnits: 'pixels',
                  getPosition: this._getPosition,
                  ...extensionFilterProps,
                  getPolygonOffset: (params) => getLayerGroupOffset(LayerGroup.Default, params),
                  getRadius: this._getPointRadiusValue,
                  lineWidthUnits: 'pixels',
                  lineWidthMinPixels: 1,
                  getLineWidth: 1,
                  getLineColor: DEFAULT_LINE_COLOR,
                  getFillColor: hexToDeckColor(sublayer.color, 0.7),
                  updateTriggers: {
                    getRadius: [radiusHash],
                    ...updateTrigger,
                  },
                }
              ),
            ]
          })
        },
      })
    })
    const interactionLayer = new ScatterplotLayer<GeoJsonProperties, { data: any }>(this.props, {
      id: `${this.props.id}-highlight-points`,
      pickable: false,
      data: highlightedFeatures,
      visible: highlightedFeatures.length > 0,
      radiusMinPixels: 0,
      radiusMaxPixels: maxPointSize,
      filled: true,
      radiusUnits: 'pixels',
      getPosition: this._getPosition,
      getPolygonOffset: (params) =>
        getLayerGroupOffset(LayerGroup.OutlinePolygonsHighlighted, params),
      getRadius: this._getPointRadiusValue,
      getFillColor: COLOR_HIGHLIGHT_LINE,
      updateTriggers: { getRadius: [radiusHash] },
    })
    return [...pointsLayers, interactionLayer]
  }
}

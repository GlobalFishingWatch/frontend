import type { Color, UpdateParameters } from '@deck.gl/core'
import type { TileLayerProps } from '@deck.gl/geo-layers'
import { GeoJsonLayer } from '@deck.gl/layers'
import type { ScaleLinear } from 'd3-scale'
import { scaleLinear } from 'd3-scale'
import type { Feature, GeoJsonProperties, Geometry } from 'geojson'

import { COLOR_HIGHLIGHT_FILL, COLOR_TRANSPARENT } from '#config/colors.config'
import { DEFAULT_ID_PROPERTY } from '#config/layers.config'
import { LayerGroup } from '#config/sort.config'
import { getHighlightLineLayers } from '#layers/_shared/highlight.utils'
import { getPickedFeatureToHighlight } from '#layers/_shared/picking.utils'
import { getTileSourceProps } from '#layers/_shared/tiles.utils'
import type { ContextSublayerCallbackParams } from '#layers/context/context.types'
import { getContextFiltersHash, getContextSublayersHash } from '#layers/context/context.utils'
import {
  getColorRampByOpacitySteps,
  getLayerGroupOffset,
  hexToDeckColor,
  rgbaStringToComponents,
} from '#utils'

import type { UserLayerFeature, UserPolygonsLayerProps } from './user.types'
import { DEFAULT_USER_TILES_MAX_ZOOM } from './user.utils'
import type { UserBaseLayerState } from './UserBaseLayer'
import { UserBaseLayer } from './UserBaseLayer'

type _UserContextLayerProps = TileLayerProps & UserPolygonsLayerProps

type UserPolygonsLayerState = UserBaseLayerState & {
  scale?: ScaleLinear<string, string, never>
}

/** Out-of-range values keep the edge colour */
function getStepsScale(steps: number[] | undefined, color: string) {
  return steps?.length
    ? scaleLinear(steps, getColorRampByOpacitySteps(color)).clamp(true)
    : undefined
}

export class UserContextTileLayer<PropsT = Record<string, unknown>> extends UserBaseLayer<
  _UserContextLayerProps & PropsT
> {
  static layerName = 'UserContextTileLayer'
  declare state: UserPolygonsLayerState

  updateState({ props, oldProps }: UpdateParameters<this>) {
    // TODO: support multiple sublayers
    const color = props.layers?.[0]?.sublayers?.[0]?.color
    const oldColor = oldProps.layers?.[0]?.sublayers?.[0]?.color
    if (color !== oldColor || props.steps !== oldProps.steps) {
      this.setState({ scale: getStepsScale(props.steps, color) })
    }
  }

  _isHighlighted(d: GeoJsonProperties, { layer }: Pick<ContextSublayerCallbackParams, 'layer'>) {
    return getPickedFeatureToHighlight(d, this._getHighlightedFeatures(), {
      idProperty: layer.idProperty || DEFAULT_ID_PROPERTY,
      datasetId: layer.datasetId,
    })
  }

  _getHighlightLineWidth = (
    d: Feature<Geometry, GeoJsonProperties>,
    { layer, sublayer, lineWidth }: ContextSublayerCallbackParams<{ lineWidth: number }>
  ) => {
    return this._isHighlighted(d, { layer }) ? Math.max(sublayer.thickness || 1, lineWidth) : 0
  }

  _getFillColor = (d: GeoJsonProperties, { layer }: ContextSublayerCallbackParams): Color => {
    return this._isHighlighted(d, { layer }) ? COLOR_HIGHLIGHT_FILL : COLOR_TRANSPARENT
  }

  _getFillStepsColor = (d: GeoJsonProperties, { layer }: ContextSublayerCallbackParams): Color => {
    if (this._isHighlighted(d, { layer })) {
      return COLOR_HIGHLIGHT_FILL
    }
    const value = d?.properties?.[this.props.stepsPickValue!]
    if (!value) {
      return COLOR_TRANSPARENT
    }
    const fillColor = this.state.scale?.(value)
    return fillColor ? (rgbaStringToComponents(fillColor) as Color) : COLOR_TRANSPARENT
  }

  renderLayers() {
    const { layers, steps, stepsPickValue, pickable, maxZoom, startTime, endTime } = this.props

    const highlightedFeatures = this._getHighlightedFeatures()
    const hasColorSteps = steps !== undefined && steps.length > 0 && stepsPickValue !== undefined
    const highlightedFeaturesHash = highlightedFeatures.map((f) => f.id).join(',')
    const stepsHash = `${steps?.join(',')}|${stepsPickValue}`
    return layers.map((layer) => {
      const { TilesLayer, getSublayerProps, loaderProps } = getTileSourceProps(
        layer.tilesUrl,
        this._getTilesUrl(layer.tilesUrl)
      )
      return new TilesLayer<TileLayerProps<UserLayerFeature>, { layerId: string }>({
        id: `${layer.id}-base-layer`,
        layerId: layer.id,
        ...loaderProps,
        ...(loaderProps.fetch && { fetch: this._fetchTile }),
        maxZoom: maxZoom || DEFAULT_USER_TILES_MAX_ZOOM,
        onTileError: this._onLayerError,
        onViewportLoad: this._onViewportLoad,
        // deck keeps each tile's sublayers until a trigger changes: list everything the
        // closure below reads. startTime and endTime move the filterRange.
        updateTriggers: {
          renderSubLayers: [
            highlightedFeaturesHash,
            getContextSublayersHash(layer.sublayers),
            startTime,
            endTime,
            this._getTimeFilterHash(),
            stepsHash,
            pickable,
            layer.pickable,
          ],
        },
        renderSubLayers: (props) => {
          const mvtSublayerProps = {
            ...props,
            ...getSublayerProps({ tile: props.tile, extensions: props.extensions }),
          }
          return layer.sublayers.map((sublayer) => {
            const filtersHash = getContextFiltersHash(sublayer.filters)
            const sublayerPrefix = `${props.id}-${sublayer.dataviewId}`
            const { extensionFilterProps, updateTrigger } = this._getExtensionFilterProps(sublayer)
            return [
              new GeoJsonLayer<GeoJsonProperties, { data: any; dataviewId: string }>(
                mvtSublayerProps,
                {
                  id: `${sublayerPrefix}-highlight-fills-${filtersHash}`,
                  dataviewId: sublayer.dataviewId,
                  stroked: false,
                  pickable: layer?.pickable ?? pickable,
                  ...extensionFilterProps,
                  getPolygonOffset: (params) =>
                    getLayerGroupOffset(LayerGroup.OutlinePolygonsBackground, params),
                  getFillColor: (d) =>
                    hasColorSteps
                      ? this._getFillStepsColor(d, { layer, sublayer })
                      : this._getFillColor(d, { layer, sublayer }),
                  updateTriggers: {
                    getFillColor: [highlightedFeatures, stepsHash, sublayer.color],
                    ...updateTrigger,
                  },
                }
              ),
              new GeoJsonLayer<GeoJsonProperties, { data: any }>(mvtSublayerProps, {
                id: `${sublayerPrefix}-lines-${filtersHash}`,
                lineWidthMinPixels: 0,
                lineWidthUnits: 'pixels',
                filled: false,
                ...extensionFilterProps,
                getPolygonOffset: (params) => getLayerGroupOffset(LayerGroup.CustomLayer, params),
                getLineColor: hexToDeckColor(sublayer.color),
                getLineWidth: sublayer.thickness || 1,
                updateTriggers: updateTrigger,
              }),
              ...getHighlightLineLayers(mvtSublayerProps, {
                idPrefix: sublayerPrefix,
                idSuffix: `-${filtersHash}`,
                visible: highlightedFeatures.length > 0,
                getLineWidth: (d, lineWidth) =>
                  this._getHighlightLineWidth(d, { layer, sublayer, lineWidth }),
                lineWidthTriggers: [highlightedFeatures, sublayer.thickness],
                props: { ...extensionFilterProps, updateTriggers: updateTrigger },
              }),
            ]
          })
        },
      })
    })
  }
}

import type { Color, UpdateParameters } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { CollisionFilterExtension } from '@deck.gl/extensions'
import type { TileLayerProps } from '@deck.gl/geo-layers'
import { TileLayer } from '@deck.gl/geo-layers'

import { Locale } from '@globalfishingwatch/api-types'

import { LayerGroup } from '#config/sort.config'
import { isPMTilesUrl } from '#layers/_shared/tiles.utils'
import { LabelLayer } from '#layers/labels/LabelLayer'
import { PMTilesLayer } from '#layers/pm-tiles/index'
import { getLayerGroupOffset } from '#utils'

import type { _BasemapLabelsLayerProps, BasemapLayerFeature } from './basemap.types'

export type BaseMapLabelsLayerProps = Omit<TileLayerProps, 'data'> & _BasemapLabelsLayerProps

/** Below this zoom, country names near the antimeridian are shifted west to stay whole */
const ANTIMERIDIAN_OFFSET_MAX_ZOOM = 5

export class BaseMapLabelsLayer extends CompositeLayer<BaseMapLabelsLayerProps> {
  static layerName = 'BasemapLabelsLayer'
  static defaultProps = {
    locale: Locale.en,
    labelSizeScale: 1,
  }
  declare state: { isLowZoom?: boolean }

  _getIsLowZoom = () => this.context.viewport.zoom < ANTIMERIDIAN_OFFSET_MAX_ZOOM

  // getPixelOffset depends on the zoom: re-render when it crosses the threshold, not every frame
  shouldUpdateState(params: UpdateParameters<this>) {
    return super.shouldUpdateState(params) || this._getIsLowZoom() !== this.state?.isLowZoom
  }

  updateState() {
    this.setState({ isLowZoom: this._getIsLowZoom() })
  }

  _getColor(d: BasemapLayerFeature): Color {
    if (d.properties?.type === 'sea') {
      return [7, 119, 142]
    } else if (d.properties?.type === 'place') {
      return [106, 152, 184]
    } else if (d.properties?.type === 'state') {
      return [120, 168, 200]
    }
    // country
    return [157, 203, 226]
  }

  renderLayers() {
    if (!this.props.tilesUrl?.length) {
      return []
    }
    const labelSizeScale = this.props.labelSizeScale ?? 1
    const isLowZoom = this._getIsLowZoom()
    const Layer = isPMTilesUrl(this.props.tilesUrl)
      ? this.getSubLayerClass('pmTiles', PMTilesLayer)
      : this.getSubLayerClass('tile', TileLayer)

    return [
      new Layer({
        id: BaseMapLabelsLayer.layerName,
        data: this.props.tilesUrl,
        minZoom: 0,
        maxZoom: 12,
        maxRequests: 100,
        debounceTime: 200,
        updateTriggers: {
          renderSubLayers: [this.props.locale, labelSizeScale, isLowZoom],
        },
        renderSubLayers: (props: any) => {
          return [
            new LabelLayer<BasemapLayerFeature>({
              id: `${props.id}-labels`,
              data: props.data?.features,
              getText: (d) =>
                d.properties?.[`name_${this.props.locale as Locale}`] || d.properties?.name,
              getPolygonOffset: (params: any) =>
                getLayerGroupOffset(LayerGroup.BasemapFill, params),
              pickable: false,
              extensions: [new CollisionFilterExtension()],
              transitions: {},
              getPixelOffset: (d) => {
                if (
                  isLowZoom &&
                  d.properties.type === 'country' &&
                  d.geometry.coordinates[0] + Math.min(d.properties.name?.length, 8) / 2 >= 175
                ) {
                  // Fixes countries antimeridian cutted off names
                  return [-d.properties.name?.length * 3, 0]
                }
                return [0, 0]
              },
              // sizeScale is a uniform, so changing it doesn't recompute label attributes;
              // the collision boxes are scaled by the same factor to stay in step with the text
              sizeScale: labelSizeScale,
              collisionTestProps: { sizeScale: 5 * labelSizeScale },
              getColor: (d) => this._getColor(d),
              maxWidth: 8,
              getSize: (d) => d.properties?.size,
              getCollisionPriority: (d) => d.properties?.populationRank || 0,
              updateTriggers: {
                getText: [this.props.locale],
                getPixelOffset: [isLowZoom],
              },
            }),
          ]
        },
      }),
    ]
  }
}

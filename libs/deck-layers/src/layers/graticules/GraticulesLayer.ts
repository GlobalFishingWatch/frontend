import type {
  Accessor,
  AccessorFunction,
  DefaultProps,
  LayerContext,
  Position,
  UpdateParameters,
} from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { PathLayer, TextLayer } from '@deck.gl/layers'
import type { GeoJsonProperties } from 'geojson'

import { BLEND_BACKGROUND } from '#config/colorRamps.config'
import { LayerGroup } from '#config/sort.config'
import { getLayerGroupOffset, getViewportHash, hexToDeckColor } from '#utils'

import { generateGraticulesFeatures } from './graticules.data'
import type {
  GraticulesFeature,
  GraticulesLayerProps,
  GraticulesLayerState,
} from './graticules.types'
import { checkScaleRankByBounds } from './graticules.utils'

const defaultProps: DefaultProps<GraticulesLayerProps> = {
  color: '#fff',
}

export class GraticulesLayer<PropsT = Record<string, unknown>> extends CompositeLayer<
  GraticulesLayerProps & PropsT
> {
  static layerName = 'GraticulesLayer'
  static defaultProps = defaultProps
  declare state: GraticulesLayerState

  initializeState(context: LayerContext) {
    super.initializeState(context)
    this.state = {
      viewportHash: getViewportHash({ viewport: context.viewport }),
      bounds: context.viewport.getBounds(),
      data: generateGraticulesFeatures(),
    }
  }

  shouldUpdateState({ context, oldProps, props }: UpdateParameters<this>) {
    const viewportHash = getViewportHash({ viewport: context.viewport })
    return (
      this.state.viewportHash !== viewportHash ||
      oldProps.color !== props.color ||
      oldProps.thickness !== props.thickness
    )
  }

  updateState({ context }: UpdateParameters<this>) {
    this.setState({
      viewportHash: getViewportHash({ viewport: context.viewport }),
      bounds: context.viewport.getBounds(),
    })
  }

  _getLineWidth: Accessor<GeoJsonProperties, number> = (d) => {
    return checkScaleRankByBounds(d as GraticulesFeature, this.state.bounds)
      ? this.props.thickness || 1
      : 0
  }

  _getLabel: AccessorFunction<GeoJsonProperties, string> = (d) => {
    if (d?.properties.label === '0') {
      const { bounds } = this.state
      const lonDelta = Math.abs(bounds[0] - bounds[2])
      return lonDelta >= 360 && d?.properties.type === 'lat' ? '' : d?.properties.label
    }
    return checkScaleRankByBounds(d as GraticulesFeature, this.state.bounds)
      ? d?.properties.label
      : ''
  }

  _getLabelPosition: AccessorFunction<GeoJsonProperties, Position> = (d) => {
    const { bounds } = this.state
    return d?.properties.type === 'lat'
      ? [bounds[0], d?.geometry.coordinates[0][1]]
      : [d?.geometry.coordinates[0][0], bounds[3]]
  }

  _getTextAnchor: AccessorFunction<GeoJsonProperties, 'start' | 'middle' | 'end'> = (d) => {
    return d?.properties.type === 'lat' ? 'start' : 'middle'
  }

  _getAlignmentBaseline: AccessorFunction<GeoJsonProperties, 'top' | 'center' | 'bottom'> = (d) => {
    return d?.properties.type === 'lat' ? 'center' : 'top'
  }

  _getPixelOffset: AccessorFunction<GeoJsonProperties, [number, number]> = (d) => {
    return d?.properties.type === 'lat' ? [5, 0] : [0, 5]
  }

  renderLayers() {
    const { color, thickness } = this.props
    const { viewportHash, data } = this.state
    return [
      new PathLayer<GraticulesFeature>({
        id: `${this.props.id}-lines`,
        data: data,
        widthUnits: 'pixels',
        getPath: (d) => d.geometry.coordinates as unknown as Position[],
        getPolygonOffset: (params) => getLayerGroupOffset(LayerGroup.Overlay, params),
        getWidth: this._getLineWidth,
        getColor: hexToDeckColor(color, 0.3),
        updateTriggers: {
          getWidth: [viewportHash, thickness],
          getColor: [color],
        },
      }),
      new TextLayer<GraticulesFeature>({
        id: `${this.props.id}-labels`,
        data: data,
        getText: this._getLabel,
        getPosition: this._getLabelPosition,
        getColor: hexToDeckColor(color, 0.5),
        outlineColor: hexToDeckColor(BLEND_BACKGROUND, 0.7),
        fontFamily: 'Roboto',
        outlineWidth: 200,
        fontSettings: { sdf: true, smoothing: 0.2, buffer: 10 },
        sizeUnits: 'pixels',
        getPolygonOffset: (params) => getLayerGroupOffset(LayerGroup.Overlay, params),
        getSize: 12,
        getTextAnchor: this._getTextAnchor,
        getAlignmentBaseline: this._getAlignmentBaseline,
        getPixelOffset: this._getPixelOffset,
        updateTriggers: {
          getText: [viewportHash],
          getPosition: [viewportHash],
          getColor: [color],
        },
      }),
    ]
  }
}

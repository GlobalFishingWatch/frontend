import type { LayersList, PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { PathStyleExtension } from '@deck.gl/extensions'
import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'

import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'

import { COLOR_HIGHLIGHT_LINE } from '#config/colors.config'
import { LayerGroup } from '#config/sort.config'
import { FOOTPRINT_ID } from '#layers/fourwings/fourwings.config'
import type {
  FourwingsHeatmapPickingInfo,
  FourwingsPickingObject,
} from '#layers/fourwings/fourwings.types'
import { FourwingsAggregationOperation } from '#layers/fourwings/fourwings.types'
import { getCellLayerFrames, getCellPickingInfo } from '#layers/fourwings/fourwings-tile.utils'
import { aggregateCell, EMPTY_CELL_COLOR } from '#layers/fourwings/heatmap/fourwings-heatmap.utils'
import { getLayerGroupOffset, hexToDeckColor } from '#utils'

import type { FourwingsFootprintLayerProps } from './fourwings-footprint.types'

export class FourwingsFootprintLayer extends CompositeLayer<FourwingsFootprintLayerProps> {
  static layerName = 'FourwingsFootprintLayer'
  startFrame!: number
  endFrame!: number

  getPickingInfo = ({
    info,
  }: {
    info: PickingInfo<FourwingsFeature>
  }): FourwingsHeatmapPickingInfo =>
    getCellPickingInfo({
      info,
      props: this.props,
      layerId: this.root.id,
      object: {
        title: (this.props.sublayers?.[0].vesselGroups as string) || this.props.id,
        visualizationMode: FOOTPRINT_ID,
      },
      // a footprint cell counts presence, so 0 means nothing to show
      isValueVisible: (value) => Boolean(value),
    })

  _getFillColor = (feature: FourwingsFeature) => {
    const { color } = this.props
    const aggregatedCellValues = aggregateCell({
      cell: feature.properties,
      startFrame: this.startFrame,
      endFrame: this.endFrame,
      aggregationOperation: FourwingsAggregationOperation.Sum,
      target: feature.aggregatedValues,
    })
    feature.aggregatedValues = aggregatedCellValues

    const value = aggregatedCellValues[0] ?? 0
    return value > 0 ? hexToDeckColor(color!, Math.min(0.5 + value * 0.01, 1)) : EMPTY_CELL_COLOR
  }

  renderLayers() {
    const { data, endTime, startTime, tilesCache, highlightedFeatures, color } = this.props

    if (!data || !tilesCache) {
      return []
    }

    const { startFrame, endFrame } = getCellLayerFrames(this.props)

    this.startFrame = startFrame
    this.endFrame = endFrame

    const layers = [
      new SolidPolygonLayer<FourwingsFeature>(
        this.getSubLayerProps({
          data: this.props.data,
          id: `fourwings-tile`,
          pickable: true,
          material: false,
          _normalize: false,
          positionFormat: 'XY',
          getFillColor: this._getFillColor,
          getPolygon: (d: FourwingsFeature) => d.coordinates,
          getPolygonOffset: (params: any) =>
            getLayerGroupOffset(LayerGroup.HeatmapFootprint, params),
          updateTriggers: {
            getFillColor: [startTime, endTime, color],
          },
        })
      ),
    ] as LayersList

    const layerHighlightedFeatures = highlightedFeatures?.filter((f) => f.layerId === this.root.id)
    if (layerHighlightedFeatures) {
      layerHighlightedFeatures.forEach((highlightedFeature, index) => {
        layers.push(
          new PathLayer<FourwingsPickingObject>(
            this.getSubLayerProps({
              material: false,
              _normalize: false,
              positionFormat: 'XY',
              data: [highlightedFeature],
              id: `fourwings-cell-highlight-${index}`,
              widthUnits: 'pixels',
              widthMinPixels: 4,
              getPath: (d: FourwingsFeature) => d.coordinates,
              getColor: COLOR_HIGHLIGHT_LINE,
              getOffset: 0.5,
              getPolygonOffset: (params: any) => getLayerGroupOffset(LayerGroup.Default, params),
              extensions: [new PathStyleExtension({ offset: true })],
            })
          )
        )
      })
    }
    return layers
  }

  getData(): FourwingsFeature[] {
    return this.props.data
  }
}

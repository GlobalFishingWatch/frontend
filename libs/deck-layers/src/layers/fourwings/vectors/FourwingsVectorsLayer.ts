import type { LayerContext, LayersList, PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { PathStyleExtension } from '@deck.gl/extensions'
import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'
import type { Feature } from 'geojson'

import { DataviewCategory, DataviewType } from '@globalfishingwatch/api-types'
import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'

import { COLOR_TRANSPARENT } from '#config/colors.config'
import { PICK_ONLY_LAYER_ID_SUFFIX } from '#config/layers.config'
import { LayerGroup } from '#config/sort.config'
import { HEATMAP_ID } from '#layers/fourwings/fourwings.config'
import type {
  FourwingsVectorDirection,
  FourwingsVectorsLayerProps,
} from '#layers/fourwings/fourwings.types'
import { getCellLayerFrames, getCellPickingInfo } from '#layers/fourwings/fourwings-tile.utils'
import { FourwingsAggregationOperation } from '#layers/fourwings/heatmap/fourwings-heatmap.types'
import {
  aggregateSublayerValues,
  getSublayersVisibleValuesHash,
  isSublayerValueVisible,
  sliceCellValues,
} from '#layers/fourwings/heatmap/fourwings-heatmap.utils'
import { getLayerGroupOffset, hexToDeckColor } from '#utils'

import type { VectorsLayerProps } from './VectorsLayer'
import VectorsLayer from './VectorsLayer'

type VectorMeasure = 'velocity' | 'direction'

/** Where each measure lives in the cell: `index` is also its sublayer (u first, then v) */
const VECTOR_MEASURES = {
  velocity: {
    index: 0,
    values: 'velocities',
    aggregationOperation: FourwingsAggregationOperation.Avg,
  },
  direction: {
    index: 1,
    values: 'directions',
    aggregationOperation: FourwingsAggregationOperation.AvgDegrees,
  },
} as const

export class FourwingsVectorsLayer extends CompositeLayer<FourwingsVectorsLayerProps> {
  static layerName = 'FourwingsVectorsLayer'
  startFrame!: number
  endFrame!: number

  initializeState(context: LayerContext) {
    super.initializeState(context)
    this.startFrame = 0
    this.endFrame = 0
  }

  getSublayerByVector = (vector: FourwingsVectorDirection) => {
    return this.props.sublayers?.find((sublayer) => sublayer.vector === vector)
  }

  getPickingInfo = ({ info }: { info: PickingInfo<FourwingsFeature> }) =>
    getCellPickingInfo({
      info,
      props: this.props,
      layerId: this.root.id,
      object: {
        category: this.props.category || DataviewCategory.Environment,
        subcategory: this.props.subcategory || DataviewType.FourwingsVector,
        visualizationMode: HEATMAP_ID,
      },
    })

  /** Also stored in `aggregatedValues` at the measure's index, for picking */
  _getVectorValue(feature: FourwingsFeature, measure: VectorMeasure) {
    const { index, values: valuesKey, aggregationOperation } = VECTOR_MEASURES[measure]
    const { properties } = feature
    const values = properties[valuesKey]
    let value = 0
    if (this.props.temporalAggregation) {
      value = values?.[0] ?? 0
    } else if (values?.length) {
      value =
        aggregateSublayerValues(
          sliceCellValues({
            values,
            startFrame: this.startFrame,
            endFrame: this.endFrame,
            startOffset: properties.startOffsets[index] ?? 0,
          }),
          aggregationOperation
        ) ?? 0
    }
    if (!feature.aggregatedValues) {
      feature.aggregatedValues = []
    }
    feature.aggregatedValues[index] = value
    return value
  }

  getVelocity = (feature: FourwingsFeature) => {
    const value = this._getVectorValue(feature, 'velocity')
    return value && !isSublayerValueVisible(value, this.getSublayerByVector('u')) ? 0 : value
  }

  getDirection = (feature: FourwingsFeature) => this._getVectorValue(feature, 'direction')

  renderLayers() {
    const { data, endTime, startTime, tilesCache, highlightedFeatures, sublayers, tile } =
      this.props
    const color = hexToDeckColor(sublayers?.[0]?.color || '#ffffff')

    if (!data || !tilesCache) {
      return []
    }

    const frames = getCellLayerFrames(this.props)
    if (!frames) return []
    const { startFrame, endFrame } = frames
    this.startFrame = startFrame
    this.endFrame = endFrame

    // every visible tile renders this layer, so each draws only the highlighted cells of its own tile
    const tileHighlightedFeatures = highlightedFeatures?.filter(
      (f) =>
        f.layerId === this.root.id &&
        'tile' in f &&
        f.tile.x === tile.index.x &&
        f.tile.y === tile.index.y &&
        f.tile.z === tile.index.z
    )
    const vectorLayerProps: VectorsLayerProps<FourwingsFeature> = {
      id: `fourwings-vectors`,
      data,
      getFillColor: color,
      getRadius: (d: FourwingsFeature) => {
        // Calculate cell size to ensure arrow covers the cell
        const cellWidth = d.coordinates[2] - d.coordinates[0]
        const cellHeight = d.coordinates[5] - d.coordinates[1]
        const latitude = (d.coordinates[1] + d.coordinates[5]) / 2
        const metersPerDegreeLon = 111000 * Math.cos((latitude * Math.PI) / 180)
        return Math.min(cellWidth * metersPerDegreeLon, cellHeight * 111000) * 1.5
      },
      radiusUnits: 'meters',
      stroked: false,
      positionFormat: 'XY',
      filled: true,
      billboard: false,
      antialiasing: true,
      getPolygonOffset: (params: any) => getLayerGroupOffset(LayerGroup.CustomLayer, params),
      getVelocity: this.getVelocity,
      getDirection: this.getDirection,
      maxVelocity: this.props.maxVelocity,
      getPosition: (d: FourwingsFeature) => {
        return [
          (d.coordinates[0] + d.coordinates[2]) / 2,
          (d.coordinates[1] + d.coordinates[5]) / 2,
        ]
      },
      updateTriggers: {
        getDirection: [startTime, endTime],
        getVelocity: [startTime, endTime, getSublayersVisibleValuesHash(sublayers)],
      },
    }

    return [
      new SolidPolygonLayer(
        this.props,
        this.getSubLayerProps({
          id: `fourwings-vectors${PICK_ONLY_LAYER_ID_SUFFIX}`,
          data,
          pickable: true,
          material: false,
          _normalize: false,
          positionFormat: 'XY',
          getFillColor: () => COLOR_TRANSPARENT,
          getPolygon: (d: FourwingsFeature) => d.coordinates,
          getPolygonOffset: (params: any) => getLayerGroupOffset(LayerGroup.HeatmapStatic, params),
        })
      ),
      new VectorsLayer(
        this.props,
        this.getSubLayerProps({
          ...vectorLayerProps,
          pickable: false,
        })
      ),
      ...(tileHighlightedFeatures?.length
        ? [
            new VectorsLayer(
              this.props,
              this.getSubLayerProps({
                ...vectorLayerProps,
                pickable: false,
                id: `fourwings-vectors-highlighted`,
                data: tileHighlightedFeatures,
                getVelocity: (d: FourwingsFeature) => d.aggregatedValues?.[0] || 0,
                getDirection: (d: FourwingsFeature) => d.aggregatedValues?.[1] || 0,
              })
            ),
          ]
        : []),
      ...(this.props.debugTiles
        ? [
            new PathLayer(
              this.props,
              this.getSubLayerProps({
                pickable: false,
                material: false,
                _normalize: false,
                positionFormat: 'XY',
                id: `fourwings-cell-borders`,
                widthUnits: 'pixels',
                widthMinPixels: 1,
                getPath: (feature: FourwingsFeature | Feature) =>
                  (feature as FourwingsFeature).coordinates
                    ? (feature as FourwingsFeature).coordinates
                    : (feature as Feature<any>).geometry.coordinates[0].flat(),
                getColor: [255, 255, 255, 50],
                getOffset: 0.5,
                getPolygonOffset: (params: any) => getLayerGroupOffset(LayerGroup.Default, params),
                extensions: [new PathStyleExtension({ offset: true })],
              })
            ),
          ]
        : []),
    ] as LayersList
  }

  getData(): FourwingsFeature[] {
    return this.props.data
  }
}

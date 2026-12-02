import type { Color, LayersList, PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { PathStyleExtension } from '@deck.gl/extensions'
import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'
import { screen } from 'color-blend'

import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'
import { getTimeRangeKey } from '@globalfishingwatch/deck-loaders'

import { COLOR_HIGHLIGHT_LINE } from '#config/colors.config'
import { LayerGroup } from '#config/sort.config'
import { EMPTY_RGBA_COLOR, getLayerGroupOffset } from '#utils'

import type {
  FourwingsHeatmapLayerProps,
  FourwingsHeatmapPickingInfo,
  FourwingsHeatmapPickingObject,
} from './fourwings-heatmap.types'
import { FourwingsAggregationOperation, FourwingsComparisonMode } from './fourwings-heatmap.types'
import {
  aggregateCell,
  compareCell,
  EMPTY_CELL_COLOR,
  getColorStops,
  getIntervalFrames,
  getSublayersVisibleValuesHash,
  getVisualizationModeByResolution,
  isSublayerValueVisible,
  writeScaleColor,
} from './fourwings-heatmap.utils'
import { FourwingsHeatmapCellsLayer } from './FourwingsHeatmapCellsLayer'

export class FourwingsHeatmapLayer extends CompositeLayer<FourwingsHeatmapLayerProps> {
  static layerName = 'FourwingsHeatmapLayer'
  timeRangeKey!: string
  startFrame!: number
  endFrame!: number

  getPickingInfo = ({
    info,
  }: {
    info: PickingInfo<FourwingsFeature>
  }): FourwingsHeatmapPickingInfo => {
    const {
      id,
      tile,
      startTime,
      endTime,
      availableIntervals,
      category,
      subcategory,
      resolution,
      sublayers,
      tilesCache,
      comparisonMode,
    } = this.props

    const { interval } = getIntervalFrames({
      startTime,
      endTime,
      availableIntervals,
      bufferedStart: tilesCache.bufferedStart,
    })
    const object: FourwingsHeatmapPickingObject = {
      ...(info.object || ({} as FourwingsFeature)),
      layerId: this.root.id,
      id: id,
      title: id,
      tile: tile.index,
      category,
      subcategory,
      sublayers,
      startTime,
      endTime,
      interval,
      comparisonMode,
      visualizationMode: getVisualizationModeByResolution(resolution),
    }
    if (info.object) {
      this._ensureAggregatedValues(info.object)
      object.sublayers = object.sublayers?.map((sublayer, i) => ({
        ...sublayer,
        value: info.object?.aggregatedValues?.[i],
      }))
      // the accessors overwrite aggregatedValues in place on the next timebar step
      object.aggregatedValues = info.object.aggregatedValues?.slice()
      if (
        !object.sublayers?.filter((sublayer) => isSublayerValueVisible(sublayer.value, sublayer))
          .length
      ) {
        return { ...info, object: undefined }
      }
    }
    return { ...info, object }
  }

  /**
   * The CPU accessors leave each cell's window aggregation on `aggregatedValues` as a side effect;
   * the GPU path computes colors without it. Fills it on read for the consumers (picking, color
   * domain, reports, histograms), from the running totals: two reads per sublayer
   */
  _ensureAggregatedValues(feature: FourwingsFeature) {
    if (
      this.props.comparisonMode === FourwingsComparisonMode.TimeCompare ||
      feature.aggregatedValuesKey === this.timeRangeKey
    ) {
      return
    }
    feature.aggregatedValues = aggregateCell({
      cell: feature.properties,
      startFrame: this.startFrame,
      endFrame: this.endFrame,
      aggregationOperation: this.props.aggregationOperation,
      target: feature.aggregatedValues,
    })
    feature.aggregatedValuesKey = this.timeRangeKey
  }

  _getUseGpuColors() {
    const { gpuColors, comparisonMode, aggregationOperation, colorDomain, scales, data } =
      this.props
    const sublayerCount = data[0]?.properties.sums.length ?? 0
    return (
      !!gpuColors &&
      comparisonMode === FourwingsComparisonMode.Compare &&
      aggregationOperation !== FourwingsAggregationOperation.AvgDegrees &&
      !!colorDomain?.length &&
      scales.length >= sublayerCount &&
      // the shader only implements the clamped ascending polylinear scale
      scales.every((scale) => getColorStops(scale))
    )
  }

  getTimeCompareFillColor = (feature: FourwingsFeature, { target }: { target: Color }) => {
    const { compareStart, compareEnd, colorDomain, colorRanges, aggregationOperation, scales } =
      this.props

    if (
      !colorDomain?.length ||
      !colorRanges?.length ||
      !compareStart ||
      !compareEnd ||
      !scales.length
    ) {
      target = EMPTY_CELL_COLOR
      return target
    }

    const aggregatedCellValues = compareCell({ cell: feature.properties, aggregationOperation })
    feature.aggregatedValues = aggregatedCellValues
    feature.aggregatedValuesKey = undefined
    if (!aggregatedCellValues.length) {
      target = EMPTY_CELL_COLOR
      return target
    }
    const chosenValue = aggregatedCellValues[0]

    if (scales[0] && writeScaleColor(scales[0], chosenValue, target)) {
      return target
    }
    return EMPTY_CELL_COLOR
  }

  getCompareFillColor = (feature: FourwingsFeature, { target }: { target: Color }) => {
    const {
      colorDomain,
      colorRanges,
      aggregationOperation,
      scales,
      sublayers,
      // zoomOffset = 0,
    } = this.props
    if (
      !colorDomain?.length ||
      !colorRanges?.length
      // TODO research if we can restore this to avoid rendering two zoom levels at the same time
      // || Math.round(this.context.viewport.zoom) + zoomOffset !== this.props.tile.index.z
    ) {
      target = EMPTY_CELL_COLOR
      return target
    }
    const aggregatedCellValues = aggregateCell({
      cell: feature.properties,
      startFrame: this.startFrame,
      endFrame: this.endFrame,
      aggregationOperation,
      target: feature.aggregatedValues,
    })
    let chosenValueIndex = 0
    let chosenValue: number | undefined

    feature.aggregatedValues = aggregatedCellValues
    feature.aggregatedValuesKey = this.timeRangeKey
    for (let index = 0; index < aggregatedCellValues.length; index++) {
      const value = aggregatedCellValues[index]
      if (!isSublayerValueVisible(value, sublayers?.[index])) {
        continue
      }
      if (chosenValue === undefined || value > chosenValue) {
        chosenValue = value
        chosenValueIndex = index
      }
    }
    if (chosenValue === undefined) {
      target = EMPTY_CELL_COLOR
      return target
    }
    if (scales[chosenValueIndex]) {
      if (writeScaleColor(scales[chosenValueIndex], chosenValue, target)) {
        return target
      }
    } else {
      const colorIndex = (colorDomain as number[]).findIndex((d, i) =>
        (chosenValue as number) <= d || i === colorRanges[0].length - 1 ? i : 0
      )
      const color = colorRanges[chosenValueIndex]?.[colorIndex]
      if (color) {
        target = [color.r, color.g, color.b, color.a * 255]
        return target
      }
    }
    target = EMPTY_CELL_COLOR
    return target
  }

  getBivariateFillColor = (feature: FourwingsFeature, { target }: { target: Color }) => {
    const { colorDomain, colorRanges, aggregationOperation, scales, sublayers } = this.props
    if (!colorDomain || !colorRanges) {
      target = EMPTY_CELL_COLOR
      return target
    }
    const aggregatedCellValues = aggregateCell({
      cell: feature.properties,
      startFrame: this.startFrame,
      endFrame: this.endFrame,
      aggregationOperation,
      target: feature.aggregatedValues,
    })
    feature.aggregatedValues = aggregatedCellValues
    feature.aggregatedValuesKey = this.timeRangeKey

    if (!scales.length) {
      target = EMPTY_CELL_COLOR
      return target
    }

    const colors = scales.map((s, i) =>
      isSublayerValueVisible(aggregatedCellValues[i], sublayers?.[i])
        ? s(aggregatedCellValues[i])
        : undefined
    )
    const color = screen(colors[0] || EMPTY_RGBA_COLOR, colors[1] || EMPTY_RGBA_COLOR)
    target = color ? [color.r, color.g, color.b, color.a * 255] : EMPTY_CELL_COLOR
    return target
  }

  renderLayers(): LayersList {
    const {
      data,
      endTime,
      startTime,
      colorDomain,
      colorRanges,
      scales,
      highlightedFeatures,
      availableIntervals,
      comparisonMode,
      tilesCache,
      sublayers,
      aggregationOperation,
      compareStart,
      compareEnd,
      group = LayerGroup.Heatmap,
    } = this.props

    if (!data || !colorDomain || !colorRanges || !tilesCache) {
      return []
    }
    const sublayersVisibleValues = getSublayersVisibleValuesHash(sublayers)
    const { startFrame, endFrame } = getIntervalFrames({
      startTime,
      endTime,
      availableIntervals,
      bufferedStart: tilesCache.bufferedStart,
    })

    this.timeRangeKey = getTimeRangeKey(startFrame, endFrame)
    this.startFrame = startFrame
    this.endFrame = endFrame

    const layerHighlightedFeatures = highlightedFeatures?.filter((f) => f.layerId === this.root.id)
    const cellsLayerProps = {
      id: `fourwings-tile`,
      pickable: true,
      material: false,
      _normalize: false,
      positionFormat: 'XY' as const,
      getPickingInfo: this.getPickingInfo,
      getPolygon: (d: FourwingsFeature) => d.coordinates,
      getPolygonOffset: (params: any) => getLayerGroupOffset(group, params),
    }
    return [
      this._getUseGpuColors()
        ? new FourwingsHeatmapCellsLayer(
            this.props,
            this.getSubLayerProps({
              ...cellsLayerProps,
              // its own id: deck must not hand the CPU layer's state to another class
              id: `fourwings-tile-gpu`,
              startFrame,
              endFrame,
              aggregationOperation,
              scales,
              sublayers,
            })
          )
        : new SolidPolygonLayer(
            this.props,
            this.getSubLayerProps({
              ...cellsLayerProps,
              getFillColor:
                comparisonMode === FourwingsComparisonMode.TimeCompare
                  ? this.getTimeCompareFillColor
                  : comparisonMode === FourwingsComparisonMode.Bivariate
                    ? this.getBivariateFillColor
                    : this.getCompareFillColor,
              updateTriggers: {
                // This tells deck.gl to recalculate fillColor on changes
                getFillColor: [
                  startTime,
                  endTime,
                  colorDomain,
                  colorRanges,
                  scales,
                  comparisonMode,
                  compareStart,
                  compareEnd,
                  sublayersVisibleValues,
                ],
              },
            })
          ),
      new PathLayer(
        this.props,
        this.getSubLayerProps({
          pickable: false,
          material: false,
          _normalize: false,
          positionFormat: 'XY',
          data: layerHighlightedFeatures?.length ? layerHighlightedFeatures : [],
          visible: layerHighlightedFeatures && layerHighlightedFeatures?.length > 0,
          id: `fourwings-cell-highlight`,
          widthUnits: 'pixels',
          widthMinPixels: 4,
          getPath: (d: FourwingsFeature) => d.coordinates,
          getColor: COLOR_HIGHLIGHT_LINE,
          getOffset: 0.5,
          getPolygonOffset: (params: any) => getLayerGroupOffset(LayerGroup.Default, params),
          extensions: [new PathStyleExtension({ offset: true })],
        })
      ),
    ]
  }

  getData(): FourwingsFeature[] {
    const data = this.props.data as FourwingsFeature[]
    for (const feature of data) {
      this._ensureAggregatedValues(feature)
    }
    return data
  }
}

import type { AccessorContext, LayersList, PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { PathStyleExtension } from '@deck.gl/extensions'
import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'
import { screen } from 'color-blend'

import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'
import { getTimeRangeKey } from '@globalfishingwatch/deck-loaders'

import { COLOR_HIGHLIGHT_LINE } from '#config/colors.config'
import { LayerGroup } from '#config/sort.config'
import type { FourwingsPickingObject } from '#layers/fourwings/fourwings.types'
import { getCellLayerFrames, getCellPickingInfo } from '#layers/fourwings/fourwings-tile.utils'
import { EMPTY_RGBA_COLOR, getLayerGroupOffset } from '#utils'

import type {
  FourwingsHeatmapLayerProps,
  FourwingsHeatmapPickingInfo,
} from './fourwings-heatmap.types'
import { FourwingsComparisonMode } from './fourwings-heatmap.types'
import {
  aggregateCell,
  compareCell,
  EMPTY_CELL_COLOR,
  getSublayersVisibleValuesHash,
  getVisualizationModeByResolution,
  isSublayerValueVisible,
  setCellColor,
} from './fourwings-heatmap.utils'

// Tile layer props that feed `getFillColor`'s update triggers below: a hidden tile keeps the
// ones it last rendered with (see FourwingsTileLayer), so a ramp update only recolours the
// tiles the user sees. Keep in sync with those triggers
export const HEATMAP_DEFERRED_PROPS = ['scales', 'colorDomain', 'colorRanges'] as const

export class FourwingsHeatmapLayer extends CompositeLayer<FourwingsHeatmapLayerProps> {
  static layerName = 'FourwingsHeatmapLayer'
  timeRangeKey!: string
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
        comparisonMode: this.props.comparisonMode,
        visualizationMode: getVisualizationModeByResolution(this.props.resolution),
      },
    })

  getTimeCompareFillColor = (
    feature: FourwingsFeature,
    { target }: AccessorContext<FourwingsFeature>
  ) => {
    const { compareStart, compareEnd, colorDomain, colorRanges, aggregationOperation, scales } =
      this.props

    if (
      !colorDomain?.length ||
      !colorRanges?.length ||
      !compareStart ||
      !compareEnd ||
      !scales.length
    ) {
      return EMPTY_CELL_COLOR
    }

    const aggregatedCellValues = compareCell({ cell: feature.properties, aggregationOperation })
    feature.aggregatedValues = aggregatedCellValues
    feature.aggregatedValuesKey = undefined
    if (!aggregatedCellValues.length) {
      return EMPTY_CELL_COLOR
    }
    const chosenValue = aggregatedCellValues[0]

    if (scales[0]) {
      const color = scales[0](chosenValue)
      if (color) {
        return setCellColor(target, color)
      }
    }
    return EMPTY_CELL_COLOR
  }

  getCompareFillColor = (
    feature: FourwingsFeature,
    { target }: AccessorContext<FourwingsFeature>
  ) => {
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
      return EMPTY_CELL_COLOR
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
      return EMPTY_CELL_COLOR
    }
    if (scales[chosenValueIndex]) {
      const colorChosen = scales[chosenValueIndex](chosenValue)
      if (colorChosen) {
        return setCellColor(target, colorChosen)
      }
    } else {
      // first step at or above the value, the last one past the top of the domain
      const stepIndex = (colorDomain as number[]).findIndex((d) => chosenValue <= d)
      const colorIndex = stepIndex === -1 ? colorDomain.length - 1 : stepIndex
      const color = colorRanges[chosenValueIndex]?.[colorIndex]
      if (color) {
        return setCellColor(target, color)
      }
    }
    return EMPTY_CELL_COLOR
  }

  getBivariateFillColor = (
    feature: FourwingsFeature,
    { target }: AccessorContext<FourwingsFeature>
  ) => {
    const { colorDomain, colorRanges, aggregationOperation, scales, sublayers } = this.props
    if (!colorDomain || !colorRanges) {
      return EMPTY_CELL_COLOR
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
      return EMPTY_CELL_COLOR
    }

    const colors = scales.map((s, i) =>
      isSublayerValueVisible(aggregatedCellValues[i], sublayers?.[i])
        ? s(aggregatedCellValues[i])
        : undefined
    )
    const color = screen(colors[0] || EMPTY_RGBA_COLOR, colors[1] || EMPTY_RGBA_COLOR)
    return color ? setCellColor(target, color) : EMPTY_CELL_COLOR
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
      comparisonMode,
      tilesCache,
      sublayers,
      compareStart,
      compareEnd,
      group = LayerGroup.Heatmap,
    } = this.props

    if (!data || !colorDomain || !colorRanges || !tilesCache) {
      return []
    }
    const sublayersVisibleValues = getSublayersVisibleValuesHash(sublayers)
    const { startFrame, endFrame } = getCellLayerFrames(this.props)

    this.timeRangeKey = getTimeRangeKey(startFrame, endFrame)
    this.startFrame = startFrame
    this.endFrame = endFrame

    const layerHighlightedFeatures = highlightedFeatures?.filter((f) => f.layerId === this.root.id)
    return [
      new SolidPolygonLayer<FourwingsFeature>(
        this.getSubLayerProps({
          data: this.props.data,
          id: `fourwings-tile`,
          pickable: true,
          material: false,
          _normalize: false,
          positionFormat: 'XY',
          getFillColor:
            comparisonMode === FourwingsComparisonMode.TimeCompare
              ? this.getTimeCompareFillColor
              : comparisonMode === FourwingsComparisonMode.Bivariate
                ? this.getBivariateFillColor
                : this.getCompareFillColor,
          getPolygon: (d: FourwingsFeature) => d.coordinates,
          getPolygonOffset: (params: any) => getLayerGroupOffset(group, params),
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
      new PathLayer<FourwingsPickingObject>(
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
    return this.props.data
  }
}

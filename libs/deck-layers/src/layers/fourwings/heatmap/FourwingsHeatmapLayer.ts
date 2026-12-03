import type { Color, LayersList, PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { PathStyleExtension } from '@deck.gl/extensions'
import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'
import { screen } from 'color-blend'

import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'
import { getTimeRangeKey } from '@globalfishingwatch/deck-loaders'

import { COLOR_HIGHLIGHT_LINE } from '#config/colors.config'
import { LayerGroup } from '#config/sort.config'
import { getIntervalFrames } from '#layers/fourwings/fourwings.utils'
import { EMPTY_RGBA_COLOR, getLayerGroupOffset } from '#utils'

import type {
  FourwingsHeatmapLayerProps,
  FourwingsHeatmapPickingInfo,
  FourwingsHeatmapPickingObject,
} from './fourwings-heatmap.types'
import { FourwingsComparisonMode } from './fourwings-heatmap.types'
import {
  aggregateCell,
  compareCell,
  EMPTY_CELL_COLOR,
  getSublayersVisibleValuesHash,
  getVisualizationModeByResolution,
  isSublayerValueVisible,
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

    if (scales[0]) {
      const color = scales[0](chosenValue)
      if (color) {
        target = [color.r, color.g, color.b, color.a * 255]
        return target
      }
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
      const colorChosen = scales[chosenValueIndex](chosenValue)
      if (colorChosen) {
        target = [colorChosen.r, colorChosen.g, colorChosen.b, colorChosen.a * 255]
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
    return [
      new SolidPolygonLayer(
        this.props,
        this.getSubLayerProps({
          id: `fourwings-tile`,
          pickable: true,
          material: false,
          _normalize: false,
          positionFormat: 'XY',
          getPickingInfo: this.getPickingInfo,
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
    return this.props.data as FourwingsFeature[]
  }
}

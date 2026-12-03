import type { Color, DefaultProps, LayerContext, PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { DataFilterExtension } from '@deck.gl/extensions'
import type {
  _Tile2DHeader as Tile2DHeader,
  GeoBoundingBox,
  TileLayerProps,
} from '@deck.gl/geo-layers'
import { GeoJsonLayer } from '@deck.gl/layers'
import type { GeoJsonProperties } from 'geojson'

import { mergeFeatureParts, unwrapFeatureLongitudes } from '@globalfishingwatch/data-transforms'

import { COLOR_HIGHLIGHT_FILL, COLOR_TRANSPARENT } from '#config/colors.config'
import { DEFAULT_ID_PROPERTY } from '#config/layers.config'
import { LayerGroup } from '#config/sort.config'
import { onTileError } from '#layers/_shared/api'
import { getHighlightLineLayers } from '#layers/_shared/highlight.utils'
import { getPickedFeatureToHighlight } from '#layers/_shared/picking.utils'
import {
  getSelectedTilesFeatures,
  getTileSourceProps,
  isPMTilesUrl,
  transformTileCoordsToWGS84,
} from '#layers/_shared/tiles.utils'
import { getLayerGroupOffset, hexToDeckColor } from '#utils'

import type {
  ContextFeature,
  ContextLayerProps,
  ContextPickingInfo,
  ContextPickingObject,
  ContextSublayerCallbackParams,
} from './context.types'
import { ContextLayerId } from './context.types'
import {
  filterHiddenFeatures,
  getContextFiltersHash,
  getContextId,
  getContextLink,
  getContextSublayersHash,
  getEEZBoundaryHighlightIds,
  groupPickedFeatures,
} from './context.utils'
import { EEZBoundariesLayer } from './EEZBoundariesLayer'

type _ContextLayerProps = TileLayerProps & ContextLayerProps

type ContextLayerState = {
  highlightedFeatures?: ContextPickingObject[]
}

const defaultProps: DefaultProps<_ContextLayerProps> = {
  pickable: true,
  maxRequests: 100,
  debounceTime: 500,
}
const emptyHighlightedFeatures = [] as ContextPickingObject[]
export class ContextLayer<PropsT = Record<string, unknown>> extends CompositeLayer<
  _ContextLayerProps & PropsT
> {
  static layerName = 'ContextLayer'
  static defaultProps = defaultProps

  declare state: ContextLayerState

  initializeState(context: LayerContext) {
    super.initializeState(context)
    this.state = {
      highlightedFeatures: [],
    }
  }

  get filtersHash(): string {
    return (
      this.props.layers
        ?.flatMap((layer) =>
          layer.sublayers.map((sublayer) => getContextFiltersHash(sublayer.filters))
        )
        .join('-') ?? ''
    )
  }

  get cacheHash(): string {
    return `${this.props.id}${this.filtersHash}-${this.isLoaded}`
  }

  _getHighlightedFeatures() {
    return this.state.highlightedFeatures || emptyHighlightedFeatures
  }

  getHighlightLineWidth(
    d: ContextFeature,
    {
      layer,
      sublayer,
      lineWidth,
    }: ContextSublayerCallbackParams<{
      lineWidth: number
    }>
  ): number {
    if (!layer || !sublayer) return 0
    const highlightedFeatures = this._getHighlightedFeatures()
    return getPickedFeatureToHighlight(d, highlightedFeatures, {
      idProperty: layer.idProperty || DEFAULT_ID_PROPERTY,
      datasetId: layer.datasetId,
    })
      ? Math.max(sublayer.thickness || 1, lineWidth)
      : 0
  }

  getFillColor(d: ContextFeature, { layer, sublayer }: ContextSublayerCallbackParams): Color {
    if (!layer || !sublayer) return COLOR_TRANSPARENT

    const highlightedFeatures = this._getHighlightedFeatures()
    return getPickedFeatureToHighlight(d, highlightedFeatures, {
      idProperty: layer.idProperty || DEFAULT_ID_PROPERTY,
      datasetId: layer.datasetId,
    })
      ? COLOR_HIGHLIGHT_FILL
      : COLOR_TRANSPARENT
  }

  getPickingInfo = ({
    info,
  }: {
    info: PickingInfo<ContextFeature, { tile?: Tile2DHeader }>
  }): ContextPickingInfo => {
    if (!info.object) return { ...info, object: undefined }
    const sourceId: string = (info as any).sourceTileSubLayer?.props.id ?? ''
    const layer = this.props.layers.find((l) =>
      l.sublayers.some((s) => sourceId.includes(s.dataviewId))
    )
    const sublayer = layer?.sublayers.find((s) => sourceId.includes(s.dataviewId))
    if (!layer || !sublayer) return { ...info, object: undefined }
    const { idProperty, valueProperties } = layer

    // TODO-ANTIMERIDIAN: Review if this is needed and why
    const feature = unwrapFeatureLongitudes(
      isPMTilesUrl(layer.tilesUrl)
        ? info.object
        : transformTileCoordsToWGS84(
            info.object,
            info.tile!.bbox as GeoBoundingBox,
            this.context.viewport
          )
    )
    const object = {
      ...feature,
      kind: 'context',
      color: sublayer.color,
      layerId: sublayer.dataviewId,
      datasetId: layer.datasetId,
      dataviewId: sublayer.dataviewId,
      category: this.props.category,
      id: getContextId(info.object, idProperty),
      value: info.object?.properties?.value,
      valueProperties,
      link: getContextLink({
        ...info.object,
        layerId: layer.id,
      } as ContextPickingObject),
    } as ContextPickingObject
    return { ...info, object }
  }

  getRenderedFeatures(maxFeatures: number | null = null): ContextFeature[] {
    return this.getRenderedFeatureGroups(maxFeatures).map(mergeFeatureParts)
  }

  getRenderedFeatureGroups(maxFeatures: number | null = null): ContextFeature[][] {
    const { viewport } = this.context
    // groupPickedFeatures takes one id property for every layer
    const idProperty = this.props.layers[0]?.idProperty || DEFAULT_ID_PROPERTY
    if (!viewport) return []

    const pickedFeatures: PickingInfo[] = []
    this.getSubLayers().forEach((tileLayer, index) => {
      const layer = this.props.layers[index] || this.props.layers[0]
      // Boundary lines are not areas: never list, count or report them
      if (layer?.id === ContextLayerId.EEZBoundaries) {
        return
      }
      const sublayer = layer?.sublayers?.[0]
      if (!sublayer) return
      // Tile content is not filtered by the DataFilterExtension the way rendered features are,
      // so mirror its category filter here: first filter key, any of the filter values.
      const filterKey = Object.keys(sublayer.filters || {})[0]
      const filterCategories = Object.values(sublayer.filters || {}).flatMap((value) => value || [])
      const features = filterHiddenFeatures(
        getSelectedTilesFeatures<ContextFeature>(tileLayer, viewport, {
          wgs84: isPMTilesUrl(layer.tilesUrl),
        }),
        layer.id
      )
      for (const feature of features) {
        if (maxFeatures !== null && pickedFeatures.length >= maxFeatures) break
        if (
          filterKey &&
          filterCategories.length &&
          !filterCategories.includes(feature.properties?.[filterKey])
        ) {
          continue
        }
        const object = {
          ...feature,
          kind: 'context',
          color: sublayer.color,
          layerId: sublayer.dataviewId,
          datasetId: layer.datasetId,
          dataviewId: sublayer.dataviewId,
          category: this.props.category,
          id: getContextId(feature, layer.idProperty || DEFAULT_ID_PROPERTY),
          value: feature.properties?.value,
          valueProperties: layer.valueProperties,
          link: getContextLink({ ...feature, layerId: layer.id } as ContextPickingObject),
        } as ContextPickingObject
        pickedFeatures.push({ object, layer: { id: layer.id } } as unknown as PickingInfo)
      }
    })

    return groupPickedFeatures<ContextFeature>({
      pickedFeatures,
      idProperty,
      layers: this.props.layers,
    })
  }

  renderLayers() {
    const { visible, layers, pickable, debounceTime, maxRequests } = this.props

    if (!visible) return []

    const highlightedFeatures = this._getHighlightedFeatures()
    const highlightedFeaturesHash = highlightedFeatures.map((f) => f.id).join(',')
    // EEZ boundary lines draw the EEZ highlight so it keeps their dashed/solid style
    const hasEEZBoundaries = layers.some((l) => l.id === ContextLayerId.EEZBoundaries)
    const eezBoundaryHighlightIds = hasEEZBoundaries
      ? getEEZBoundaryHighlightIds(highlightedFeatures, {
          datasetId: layers.find((l) => l.id === ContextLayerId.EEZ)?.datasetId,
        })
      : []
    return layers.map((layer) => {
      const { TilesLayer, getSublayerProps, loaderProps } = getTileSourceProps(layer.tilesUrl)

      if (layer.id === ContextLayerId.EEZBoundaries) {
        return new EEZBoundariesLayer(
          this.getSubLayerProps({
            id: `${layer.id}-boundaries-layer`,
            layer,
            highlightedIds: eezBoundaryHighlightIds,
            debounceTime,
            maxRequests,
          })
        )
      }

      const showOutlineHighlight =
        highlightedFeatures.length > 0 && !(layer.id === ContextLayerId.EEZ && hasEEZBoundaries)
      return new TilesLayer<ContextFeature>({
        id: `${layer.id}-base-layer`,
        ...loaderProps,
        debounceTime,
        maxRequests,
        maxZoom: 8,
        onViewportLoad: this.props.onViewportLoad,
        onTileError,
        // deck keeps each tile's sublayers until a trigger changes: list everything the
        // closure below reads
        updateTriggers: {
          renderSubLayers: [
            highlightedFeaturesHash,
            getContextSublayersHash(layer.sublayers),
            showOutlineHighlight,
            pickable,
            layer.pickable,
          ],
        },
        renderSubLayers: (props) => {
          const mvtSublayerProps = {
            ...props,
            data: filterHiddenFeatures(props.data, layer.id),
            ...getSublayerProps({ tile: props.tile, extensions: props.extensions }),
          }
          return layer.sublayers.map((sublayer) => {
            const filterCategories = Object.values(sublayer.filters || {}).flatMap(
              (value) => value || []
            )

            const filterKeys = Object.keys(sublayer.filters || {})
            const hasValidFilters = filterCategories.length > 0 && filterKeys.length > 0
            const filtersHash = getContextFiltersHash(sublayer.filters)
            const extensions = [
              ...mvtSublayerProps.extensions,
              ...(hasValidFilters ? [new DataFilterExtension({ categorySize: 1 })] : []),
            ]
            const filterProperties = hasValidFilters
              ? {
                  getFilterCategory: (d: ContextFeature) => {
                    // TODO: do we need to handle multiple filters?
                    if (filterKeys.length === 0) return 0
                    const propertyValue = d.properties[filterKeys[0]]
                    return propertyValue !== undefined ? propertyValue : 0
                  },
                  filterCategories: filterCategories.length > 0 ? filterCategories : [0],
                }
              : {}
            return [
              new GeoJsonLayer<GeoJsonProperties, { data: any }>(mvtSublayerProps, {
                id: `${props.id}-${sublayer.dataviewId}-highlight-fills-${filtersHash}`,
                stroked: false,
                pickable: layer?.pickable ?? pickable,
                extensions,
                ...filterProperties,
                getPolygonOffset: (params) =>
                  getLayerGroupOffset(LayerGroup.OutlinePolygonsBackground, params),
                getFillColor: (d) => this.getFillColor(d as ContextFeature, { layer, sublayer }),
                pointType: '',
                updateTriggers: {
                  getFillColor: [highlightedFeatures],
                  ...(hasValidFilters && {
                    getFilterCategory: [filtersHash],
                    filterCategories: [filtersHash],
                  }),
                },
              }),
              ...(layer.id !== ContextLayerId.EEZ && layer.id !== ContextLayerId.EEZBoundaries
                ? [
                    new GeoJsonLayer<GeoJsonProperties, { data: any }>(mvtSublayerProps, {
                      id: `${props.id}-${sublayer.dataviewId}-lines-${filtersHash}`,
                      lineWidthUnits: 'pixels',
                      extensions,
                      ...filterProperties,
                      lineWidthMinPixels: 0,
                      filled: false,
                      lineJointRounded: true,
                      lineCapRounded: true,
                      getPolygonOffset: (params) =>
                        getLayerGroupOffset(LayerGroup.OutlinePolygons, params),
                      getLineWidth: sublayer.thickness || 1,
                      pointType: '',
                      getLineColor: hexToDeckColor(sublayer.color),
                      updateTriggers: {
                        getLineWidth: [filtersHash, sublayer.thickness],
                        ...(hasValidFilters && {
                          getFilterCategory: [filtersHash],
                          filterCategories: [filtersHash],
                        }),
                      },
                    }),
                  ]
                : []),
              ...getHighlightLineLayers(mvtSublayerProps, {
                idPrefix: `${props.id}-${sublayer.dataviewId}`,
                visible: showOutlineHighlight,
                getLineWidth: (d, lineWidth) =>
                  this.getHighlightLineWidth(d as ContextFeature, { layer, sublayer, lineWidth }),
                lineWidthTriggers: [highlightedFeatures],
                props: { pointType: '' },
              }),
            ]
          })
        },
      })
    })
  }

  setHighlightedFeatures(highlightedFeatures: ContextFeature[]) {
    if (!this.state) {
      return
    }
    this.setState({ highlightedFeatures })
  }
}

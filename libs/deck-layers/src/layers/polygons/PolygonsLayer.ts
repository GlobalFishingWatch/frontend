import type {
  Color,
  DefaultProps,
  LayerContext,
  PickingInfo,
  UpdateParameters,
} from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { GeoJsonLayer } from '@deck.gl/layers'
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson'

import { GFWAPI } from '@globalfishingwatch/api-client'

import { COLOR_HIGHLIGHT_FILL, COLOR_TRANSPARENT } from '#config/colors.config'
import { PREVIEW_BUFFER_GENERATOR_ID } from '#config/layers.config'
import { LayerGroup } from '#config/sort.config'
import { getHighlightLineLayers } from '#layers/_shared/highlight.utils'
import { getPickedFeatureToHighlight } from '#layers/_shared/picking.utils'
import { getLayerGroupOffset, hexToDeckColor } from '#utils'

import type {
  PolygonFeature,
  PolygonPickingInfo,
  PolygonPickingObject,
  PolygonsLayerProps,
} from './polygons.types'

const DEFAULT_DEBOUNCE_TIME = 1000
const defaultProps: DefaultProps<PolygonsLayerProps> = {
  pickable: true,
  debounceTime: DEFAULT_DEBOUNCE_TIME,
}

type PolygonsLayerState = {
  error: string
  highlightedFeatures?: PolygonPickingObject[]
  debouncedDataUrl?: string
  // Single request shared by every sublayer: deck skips its resourceManager dedup
  // when loadOptions are set, so passing the url to each sublayer fetched it once per sublayer
  dataPromise?: Promise<FeatureCollection>
  /** What `dataPromise` resolved to, to read the `highlighted` flags from */
  loadedData?: FeatureCollection
  _dataDebounceId?: ReturnType<typeof setTimeout>
}

const EMPTY_HIGHLIGHTED_FEATURES: PolygonPickingObject[] = []

export class PolygonsLayer<PropsT = Record<string, unknown>> extends CompositeLayer<
  PolygonsLayerProps & PropsT
> {
  static layerName = 'PolygonsLayer'
  static defaultProps = defaultProps
  declare state: PolygonsLayerState

  // No constructor: deck wipes constructor-set state, and writing callbacks onto the props made
  // the composer see new props, so it created a new instance on every recompute
  initializeState(context: LayerContext): void {
    super.initializeState(context)
    this.setState({ error: '', highlightedFeatures: EMPTY_HIGHLIGHTED_FEATURES })
    const { dataUrl } = this.props
    if (dataUrl && typeof dataUrl === 'string') {
      this._loadDataUrl(dataUrl)
    }
  }

  updateState({ props, oldProps, changeFlags }: UpdateParameters<this>): void {
    super.updateState?.({ props, oldProps, changeFlags } as UpdateParameters<this>)
    const { dataUrl, debounceTime = DEFAULT_DEBOUNCE_TIME } = props
    const { debouncedDataUrl, _dataDebounceId } = this.state

    if (!dataUrl) {
      if (_dataDebounceId != null) {
        clearTimeout(_dataDebounceId)
        this.setState({ _dataDebounceId: undefined })
      }
      return
    }

    if (dataUrl === debouncedDataUrl) {
      return
    }

    if (_dataDebounceId != null) {
      clearTimeout(_dataDebounceId)
    }

    const id = setTimeout(() => {
      this._loadDataUrl(this.props.dataUrl as string)
      this.setState({ _dataDebounceId: undefined })
    }, debounceTime)
    this.setState({ _dataDebounceId: id })
  }

  _loadDataUrl(dataUrl: string) {
    // a newer url may have replaced this request by the time it settles
    const isCurrent = () => this.state.debouncedDataUrl === dataUrl
    const dataPromise: Promise<FeatureCollection> = GFWAPI.fetch<FeatureCollection>(dataUrl).then(
      (loadedData) => {
        if (isCurrent()) this.setState({ error: '', loadedData })
        return loadedData
      },
      (error: Error) => {
        if (isCurrent()) this.setState({ error: error.message, loadedData: undefined })
        throw error
      }
    )
    this.setState({ debouncedDataUrl: dataUrl, dataPromise })
  }

  finalizeState(context: LayerContext): void {
    const { _dataDebounceId } = this.state
    if (_dataDebounceId != null) {
      clearTimeout(_dataDebounceId)
    }
    super.finalizeState(context)
  }

  get cacheHash(): string {
    return `${this.props.id}-${this.state.error}-${this.isLoaded}`
  }

  getPickingInfo = ({ info }: { info: PickingInfo<PolygonFeature> }): PolygonPickingInfo => {
    if (!info.object) return { ...info, object: undefined }

    const object = {
      ...info.object,
      kind: 'polygon',
      color: this.props.color,
      layerId: this.props.id,
      category: this.props.category,
      title: info.object?.properties?.label || info.object?.properties?.title || this.props.id,
    } as PolygonPickingObject

    return { ...info, object }
  }

  getFillColor(d: PolygonFeature): Color {
    if (!this.props.pickable) {
      return COLOR_TRANSPARENT
    }
    const highlightedFeatures = this._getHighlightedFeatures()
    return d.properties?.highlighted || getPickedFeatureToHighlight(d, highlightedFeatures)
      ? COLOR_HIGHLIGHT_FILL
      : COLOR_TRANSPARENT
  }

  getHighlightLineWidth(d: PolygonFeature, lineWidth = 2): number {
    if (!this.props.pickable) {
      return 0
    }
    const highlightedFeatures = this._getHighlightedFeatures()
    return d.properties?.highlighted || getPickedFeatureToHighlight(d, highlightedFeatures)
      ? lineWidth
      : 0
  }

  _getHighlightedFeatures() {
    return this.state.highlightedFeatures || EMPTY_HIGHLIGHTED_FEATURES
  }

  renderLayers() {
    const {
      id,
      color,
      data,
      dataUrl,
      pickable,
      group = LayerGroup.OutlinePolygonsBackground,
    } = this.props
    const highlightedFeatures = this._getHighlightedFeatures()

    const dataToRender =
      dataUrl && typeof dataUrl === 'string'
        ? this.state.dataPromise
        : (data as FeatureCollection<Geometry, GeoJsonProperties>)

    const loadedData =
      dataUrl && typeof dataUrl === 'string'
        ? this.state.loadedData
        : (dataToRender as FeatureCollection)
    const showHighlight =
      loadedData?.features?.some((d) => d.properties?.highlighted) || highlightedFeatures.length > 0

    const baseLineWidth = id === PREVIEW_BUFFER_GENERATOR_ID ? 2 : 1

    return [
      new GeoJsonLayer<GeoJsonProperties, { data: any }>({
        id: `${id}-lines`,
        data: dataToRender,
        lineWidthUnits: 'pixels',
        lineWidthMinPixels: baseLineWidth,
        lineWidthMaxPixels: 2,
        stroked: true,
        filled: false,
        getPolygonOffset: (params) => getLayerGroupOffset(group, params),
        getLineWidth: baseLineWidth,
        getLineColor: hexToDeckColor(color),
      }),
      new GeoJsonLayer<GeoJsonProperties, { data: any }>({
        id: `${id}-highlight-fills`,
        stroked: false,
        data: dataToRender,
        pickable: pickable,
        getPolygonOffset: (params) => getLayerGroupOffset(group, params),
        getFillColor: (d) => this.getFillColor(d as PolygonFeature),
        updateTriggers: {
          getFillColor: [highlightedFeatures, pickable],
        },
      }),
      ...getHighlightLineLayers(
        { data: dataToRender },
        {
          idPrefix: id,
          visible: showHighlight,
          getLineWidth: (d, lineWidth) =>
            this.getHighlightLineWidth(d as PolygonFeature, lineWidth),
          lineWidthTriggers: [highlightedFeatures, pickable],
        }
      ),
    ]
  }

  setHighlightedFeatures(highlightedFeatures: PolygonPickingObject[]) {
    if (!this.state) {
      return
    }
    this.setState({ highlightedFeatures })
  }
}

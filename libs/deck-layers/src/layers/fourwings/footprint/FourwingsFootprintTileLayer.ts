import type { DefaultProps, Layer, LayerContext, LayersList, UpdateParameters } from '@deck.gl/core'
import type {
  _Tile2DHeader as Tile2DHeader,
  _TileLoadProps as TileLoadProps,
} from '@deck.gl/geo-layers'

import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'
import { getFourwingsInterval } from '@globalfishingwatch/deck-loaders'

import { FOURWINGS_MAX_ZOOM, HEATMAP_API_TILES_URL } from '#layers/fourwings/fourwings.config'
import type { FourwingsTileLayerColorScale } from '#layers/fourwings/fourwings.types'
import { FourwingsAggregationOperation } from '#layers/fourwings/fourwings.types'
import { getFourwingsChunk, getIntervalFrames } from '#layers/fourwings/fourwings.utils'
import {
  getAreTilePositionsAvailable,
  getSublayersCacheKey,
} from '#layers/fourwings/fourwings-tile.utils'
import { FourwingsBaseTileLayer } from '#layers/fourwings/FourwingsBaseTileLayer'
import { FourwingsTileLayer } from '#layers/fourwings/FourwingsTileLayer'
import { fetchFourwingsTileData } from '#layers/fourwings/heatmap/fourwings-heatmap.fetch'
import {
  getTileDataCache,
  getZoomOffsetByResolution,
} from '#layers/fourwings/heatmap/fourwings-heatmap.utils'

import type {
  FourwingsFootprintTileLayerProps,
  FourwingsFootprintTileLayerState,
} from './fourwings-footprint.types'
import { FourwingsFootprintLayer } from './FourwingsFootprintLayer'

const defaultProps: DefaultProps<FourwingsFootprintTileLayerProps> = {
  maxRequests: 100,
  debounceTime: 500,
  color: '#FFFFFF',
  tilesUrl: HEATMAP_API_TILES_URL,
}

export class FourwingsFootprintTileLayer extends FourwingsBaseTileLayer<
  FourwingsFootprintTileLayerProps,
  FourwingsFootprintTileLayerState
> {
  static layerName = 'FourwingsFootprintTileLayer'
  static defaultProps = defaultProps

  initializeState(context: LayerContext) {
    super.initializeState(context)
    this.state = {
      error: '',
      tilesCache: this._getTilesCache(),
      viewportLoaded: false,
    }
  }

  get cacheHash(): string {
    return `${this._getTileDataCacheKey()}|${this.viewportLoaded}`
  }

  _getTilesCache = () => {
    const { startTime, endTime, availableIntervals } = this.props
    return getTileDataCache({
      zoom: Math.round(this.context.viewport.zoom),
      startTime,
      endTime,
      availableIntervals,
    })
  }

  _onViewportLoad = (tiles: Tile2DHeader[]) => {
    this.setState({ viewportLoaded: true })
    this.props.onViewportLoad?.(tiles)
  }

  _fetchTileData = async (tile: TileLoadProps): Promise<unknown> => {
    const { startTime, endTime, sublayers, availableIntervals, tilesUrl, extentStart } = this.props
    const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
    return await fetchFourwingsTileData({
      tile,
      chunk: this.getChunk(),
      interval,
      sublayers,
      aggregationOperation: FourwingsAggregationOperation.Sum,
      tilesUrl,
      extentStart,
    })
  }

  _getTileDataCacheKey = (): string => {
    // zoom is left out, deck.gl already refetches on zoom changes
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { zoom, ...tilesCache } = this.state.tilesCache || {}
    const dataCache = Object.values(tilesCache).join(',')
    return `${dataCache}-${getSublayersCacheKey(this.props.sublayers)}`
  }

  updateState({ props }: UpdateParameters<this>) {
    const { startTime, endTime, availableIntervals } = props
    const { tilesCache } = this.state
    const needsCacheKeyUpdate =
      startTime < tilesCache.start ||
      endTime > tilesCache.end ||
      getFourwingsInterval(startTime, endTime, availableIntervals) !== tilesCache.interval
    if (needsCacheKeyUpdate) {
      this.setState({ tilesCache: this._getTilesCache() })
    }
  }

  renderLayers(): Layer<Record<string, unknown>> | LayersList {
    const { tilesCache } = this.state
    const { resolution = 'default' } = this.props
    const cacheKey = this._getTileDataCacheKey()

    return new FourwingsTileLayer<FourwingsFeature[]>(
      this.props,
      this.getSubLayerProps({
        id: `tiles-footprint`,
        tilesCache,
        onTileError: this._onLayerError,
        onViewportLoad: this._onViewportLoad,
        maxZoom: FOURWINGS_MAX_ZOOM,
        zoomOffset: getZoomOffsetByResolution(resolution, this.context.viewport.zoom),
        opacity: 1,
        maxRequests: this.props.maxRequests,
        debounceTime: this.props.debounceTime,
        getTileData: this._getTileData,
        updateTriggers: {
          getTileData: [cacheKey],
        },
        renderSubLayers: (props: any) => {
          return new FourwingsFootprintLayer(props)
        },
      })
    )
  }

  getIsPositionsAvailable() {
    const { startTime, endTime, availableIntervals } = this.props
    const { startFrame, endFrame } = getIntervalFrames({
      startTime,
      endTime,
      availableIntervals,
      bufferedStart: this.state.tilesCache?.bufferedStart ?? 0,
    })
    return getAreTilePositionsAvailable({
      tilesData: this.getTilesData(),
      viewport: this.context.viewport,
      startFrame,
      endFrame,
      maxPositions: this.props.maxPositionsPerTile,
      sublayers: this.props.sublayers,
    })
  }

  getFourwingsLayers() {
    return this.props.sublayers
  }

  getInterval = () => this.getChunk().interval

  getChunk = () => {
    const { startTime, endTime, availableIntervals } = this.props
    return getFourwingsChunk({ start: startTime, end: endTime, availableIntervals })
  }

  getColorDomain = () => {
    return undefined
  }

  getColorRange = () => {
    return undefined
  }

  getColorScale = () => {
    return {} as FourwingsTileLayerColorScale
  }
}

import { CompositeLayer } from '@deck.gl/core'
import type { _TileLoadProps as TileLoadProps, TileLayerProps } from '@deck.gl/geo-layers'

import type { GetViewportDataParams } from './fourwings.types'
import { EMPTY_FOURWINGS_TILE_DATA, getViewportFeatures } from './fourwings-tile.utils'
import type { FourwingsTileLayer } from './FourwingsTileLayer'

export type FourwingsBaseTileLayerState = {
  error: string
  viewportLoaded: boolean
}

/**
 * Shared by the fourwings layers that render a `FourwingsTileLayer`: heatmap, static heatmap,footprint and vectors.
 * Subclasses fetch the tile data and say what keys it; this class owns
 * error and viewport-loaded state, stale-response handling and reading back the loaded data.
 */
export abstract class FourwingsBaseTileLayer<
  PropsT extends Partial<TileLayerProps> = Partial<TileLayerProps>,
  StateT extends FourwingsBaseTileLayerState = FourwingsBaseTileLayerState,
> extends CompositeLayer<PropsT> {
  static layerName = 'FourwingsBaseTileLayer'
  declare state: StateT

  /** Fetches and parses one tile */
  abstract _fetchTileData: (tile: TileLoadProps) => Promise<unknown>
  /** Everything the tile data depends on: a change refetches every tile */
  abstract _getTileDataCacheKey: () => string

  get debounceTime(): number {
    return this.props.debounceTime ?? 0
  }

  get viewportLoaded(): boolean {
    return this.state?.viewportLoaded ?? false
  }

  getError(): string {
    return this.state?.error
  }

  _onLayerError = (error: Error) => {
    console.warn(error.message)
    this.setState({ error: error.message })
    return true
  }

  _getTileData: TileLayerProps['getTileData'] = (tile) => {
    if (tile.signal?.aborted) {
      return EMPTY_FOURWINGS_TILE_DATA
    }
    if (this.state.viewportLoaded) {
      this.setState({ viewportLoaded: false })
    }
    const cacheKey = this._getTileDataCacheKey()
    return this._fetchTileData(tile).then((data) => {
      // discard results landing after the cache key moved on (a new chunk, filter or dataset)
      // so their features are never committed as tile content
      if (tile.signal?.aborted || this._getTileDataCacheKey() !== cacheKey) {
        return null
      }
      return data
    })
  }

  getLayerInstance() {
    return this.getSubLayers()[0] as FourwingsTileLayer | undefined
  }

  getTilesData() {
    return this.getLayerInstance()?.getVisibleTilesData() ?? []
  }

  getData() {
    return this.getTilesData().flat()
  }

  getViewportData(params = {} as GetViewportDataParams) {
    return getViewportFeatures(this.context.viewport, this.getData(), params)
  }
}

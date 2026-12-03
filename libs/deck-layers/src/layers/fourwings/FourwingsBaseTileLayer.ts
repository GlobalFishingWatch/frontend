import { CompositeLayer } from '@deck.gl/core'
import type { _TileLoadProps as TileLoadProps, TileLayerProps } from '@deck.gl/geo-layers'

import type {
  FourwingsFeature,
  FourwingsValuesAndStartFrameFeature,
} from '@globalfishingwatch/deck-loaders'

import type { GetViewportDataParams } from './fourwings.types'
import { EMPTY_FOURWINGS_TILE_DATA, getViewportFeatures } from './fourwings-tile.utils'
import type { FourwingsTileLayer } from './FourwingsTileLayer'

export type FourwingsBaseTileLayerState = {
  error: string
  viewportLoaded: boolean
}

/**
 * Shared by the fourwings layers that fetch their own tiles: heatmap, static heatmap, footprint,
 * vectors and clusters. Subclasses fetch the tile data and say what keys it; this class owns
 * error and viewport-loaded state, stale-response handling and reading back the loaded data.
 * Clusters keeps its data in state, so it overrides the readers.
 */
export abstract class FourwingsBaseTileLayer<
  PropsT extends Partial<TileLayerProps> = Partial<TileLayerProps>,
  StateT extends FourwingsBaseTileLayerState = FourwingsBaseTileLayerState,
  /** What the readers return: cells, or the clusters' points */
  FeatureT = FourwingsFeature,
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

  getData(): FeatureT[] {
    return this.getTilesData().flat() as FeatureT[]
  }

  /** Only for layers whose features are cells: the `this` type rejects the clusters layer */
  // props and state do not matter here, only the feature type
  getViewportCells(this: FourwingsBaseTileLayer<any, any, FourwingsFeature>) {
    return getViewportFeatures(this.context.viewport, this.getData())
  }

  getViewportData(
    params = {} as GetViewportDataParams
  ): FeatureT[] | FourwingsValuesAndStartFrameFeature[] {
    return getViewportFeatures(
      this.context.viewport,
      this.getData() as FourwingsFeature[],
      params
    ) as FeatureT[] | FourwingsValuesAndStartFrameFeature[]
  }
}

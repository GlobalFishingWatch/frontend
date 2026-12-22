import type { DefaultProps, LayerProps, Viewport } from '@deck.gl/core'
import type { _Tile2DHeader as Tile2DHeader, TileLayerProps } from '@deck.gl/geo-layers'
import { _Tileset2D as Tileset2D, TileLayer } from '@deck.gl/geo-layers'

import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'

import { FOURWINGS_MAX_CACHE_BYTE_SIZE, FOURWINGS_TILE_SIZE } from './fourwings.config'
import { fourwingsRefinementStrategy } from './fourwings-tile.utils'

// The props the fourwings sublayers key their per-cell accessors on (`getFillColor`,
// `getVelocity`, …): a change to any of them reruns the accessor for every cell of the tile
const TIME_PROPS = ['startTime', 'endTime', 'compareStart', 'compareEnd'] as const

// Lives outside the layer: deck recreates the layer instance on every render, the tiles persist
const deferredPropsByTile = new WeakMap<Tile2DHeader, Partial<LayerProps>>()

export type FourwingsTileLayerExtraProps = {
  /**
   * Props a hidden tile keeps from its last render, on top of the time props. Only list props
   * that feed per-cell accessor update triggers, e.g. the heatmap color scales
   */
  deferredProps?: readonly string[]
}

export type FourwingsTileLayerProps = TileLayerProps & FourwingsTileLayerExtraProps

class DebounceUpdatingTileset2D<DataT = any, ViewStateT = Viewport> extends Tileset2D<
  DataT,
  ViewStateT
> {
  setOptions(...args: Parameters<Tileset2D<DataT, ViewStateT>['setOptions']>) {
    super.setOptions(...args)
    const [opts] = args
    const scheduler = (this as unknown as { _requestScheduler?: RequestSchedulerLike })
      ._requestScheduler
    if (opts.debounceTime !== undefined) {
      scheduler?.setProps({ debounceTime: opts.debounceTime })
    }
  }
}
type RequestSchedulerLike = { setProps: (props: { debounceTime: number }) => void }

const defaultProps: DefaultProps<FourwingsTileLayerProps> = {
  tileSize: FOURWINGS_TILE_SIZE,
  refinementStrategy: fourwingsRefinementStrategy,
  // Bounds bytes retained in the tileset cache during long sessions,
  // using the byteLength the fourwings loader stamps on parsed tiles
  maxCacheByteSize: FOURWINGS_MAX_CACHE_BYTE_SIZE,
  deferredProps: [],
  TilesetClass: DebounceUpdatingTileset2D,
}

/**
 * On any prop change deck's TileLayer rebuilds the sublayers of every cached tile, visible or
 * not, so a timebar step reran the cell accessors for the whole 256 MB cache. Hidden tiles keep
 * the time props (and `deferredProps`) they last rendered with: their sublayer sees unchanged
 * update triggers and skips the attribute update. When a tile becomes visible again the tileset
 * frame changes, `renderLayers` runs, and the clone in TileLayer brings it up to date.
 */
export class FourwingsTileLayer<DataT = any, ExtraPropsT extends {} = {}> extends TileLayer<
  DataT,
  ExtraPropsT & FourwingsTileLayerExtraProps
> {
  static layerName = 'FourwingsTileLayer'
  static defaultProps: DefaultProps<FourwingsTileLayerProps> = defaultProps

  getSubLayerPropsByTile(tile: Tile2DHeader): Partial<LayerProps> | null {
    const snapshot = deferredPropsByTile.get(tile)
    if (snapshot && !tile.isVisible) {
      return snapshot
    }
    const props = this.props as Record<string, unknown>
    const { deferredProps = [] } = this.props
    // every key, undefined included, so leaving compare mode clears compareStart/compareEnd
    const tileProps = Object.fromEntries(
      [...TIME_PROPS, ...deferredProps].map((name) => [name, props[name]])
    ) as Partial<LayerProps>
    deferredPropsByTile.set(tile, tileProps)
    return tileProps
  }

  /** Data of every tile the user sees, one array per tile */
  getVisibleTilesData(): FourwingsFeature[][] {
    const tiles = this.state?.tileset?.selectedTiles ?? []
    return tiles.flatMap((tile) => {
      if (!tile.isSelected || !tile.isVisible || !tile.isLoaded) {
        return []
      }
      const subLayer = tile.layers?.[0] as unknown as { getData?: () => FourwingsFeature[] }
      const data = subLayer?.getData?.() ?? []
      return data.length ? [data] : []
    })
  }
}

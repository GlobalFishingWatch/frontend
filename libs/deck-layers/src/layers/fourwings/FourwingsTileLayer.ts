import type { LayerProps } from '@deck.gl/core'
import type { _Tile2DHeader as Tile2DHeader } from '@deck.gl/geo-layers'
import { TileLayer } from '@deck.gl/geo-layers'

// The props the fourwings sublayers key their per-cell accessors on (`getFillColor`,
// `getVelocity`, …): a change to any of them reruns the accessor for every cell of the tile
const TIME_PROPS = ['startTime', 'endTime', 'compareStart', 'compareEnd'] as const

// Lives outside the layer: deck recreates the layer instance on every render, the tiles persist
const timePropsByTile = new WeakMap<Tile2DHeader, Partial<LayerProps>>()

/**
 * On any prop change deck's TileLayer rebuilds the sublayers of every cached tile, visible or
 * not, so a timebar step reran the cell accessors for the whole 256 MB cache. Hidden tiles keep
 * the time props they last rendered with: their sublayer sees unchanged update triggers and
 * skips the attribute update. When a tile becomes visible again the tileset frame changes,
 * `renderLayers` runs, and the clone in TileLayer brings it to the current time.
 */
export class FourwingsTileLayer<DataT = any, ExtraPropsT extends {} = {}> extends TileLayer<
  DataT,
  ExtraPropsT
> {
  static layerName = 'FourwingsTileLayer'

  getSubLayerPropsByTile(tile: Tile2DHeader): Partial<LayerProps> | null {
    const snapshot = timePropsByTile.get(tile)
    if (snapshot && !tile.isVisible) {
      return snapshot
    }
    const props = this.props as Record<string, unknown>
    // every key, undefined included, so leaving compare mode clears compareStart/compareEnd
    const timeProps = Object.fromEntries(
      TIME_PROPS.map((name) => [name, props[name]])
    ) as Partial<LayerProps>
    timePropsByTile.set(tile, timeProps)
    return timeProps
  }
}

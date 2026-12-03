import { BitmapLayer } from '@deck.gl/layers'

/** `renderSubLayers` for raster tiles: draws the tile image over the tile bbox */
export function renderBitmapTile(props: any) {
  const { west, south, east, north } = props.tile.bbox
  return new BitmapLayer(props, {
    data: undefined,
    image: props.data,
    bounds: [west, south, east, north],
  })
}

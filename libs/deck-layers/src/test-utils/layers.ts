/**
 * Test-only helpers for running deck layers outside deck's lifecycle. Excluded from the build in
 * tsconfig.lib.json.
 */

type LayerClass = new (props: any) => any

/**
 * Instance outside deck's lifecycle: enough for every method that reads props, state and
 * context. `setState` merges like deck's does, without scheduling a redraw.
 */
export function makeLayer(
  Layer: LayerClass,
  props: Record<string, unknown> = {},
  context: Record<string, unknown> = {}
) {
  const layer = new Layer({ id: 'test', ...props })
  layer.context = context
  // deck's _initialize resets state right before initializeState
  layer.state = {}
  layer.setState = (partial: object) => Object.assign(layer.state, partial)
  layer.initializeState(layer.context)
  return layer
}

/** Swaps props the way a deck update would, keeping the class defaults */
export function setProps(layer: any, partial: Record<string, unknown>) {
  const next = Object.create(Object.getPrototypeOf(layer.props))
  Object.assign(next, layer.props, partial)
  const oldProps = layer.props
  layer.props = next
  return { props: next, oldProps }
}

/** A stand-in TileLayer whose tileset selected these tiles */
export function makeTileLayer(selectedTiles: object[], props: Record<string, unknown> = {}) {
  return { props, state: { tileset: { selectedTiles, tiles: selectedTiles } } }
}

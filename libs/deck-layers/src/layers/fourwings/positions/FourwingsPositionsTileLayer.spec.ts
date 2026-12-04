import { afterEach, describe, expect, it, vi } from 'vitest'

import { FourwingsPositionsTileLayer } from './FourwingsPositionsTileLayer'

const startTime = Date.UTC(2023, 0, 1)
const endTime = Date.UTC(2023, 5, 1)

const baseProps = {
  id: 'fourwings-positions-test',
  startTime,
  endTime,
  category: 'activity',
  sublayers: [
    { id: 'ais', visible: true, datasets: ['ds-a'], colorRamp: 'teal', color: '#ff0000' },
  ],
} as any

// identity projection, so a tile-local coordinate lerps straight into the bbox range
const viewport = {
  projectFlat: ([x, y]: [number, number]) => [x, y],
  unprojectFlat: ([x, y]: [number, number]) => [x, y],
  getBounds: () => [-180, -90, 180, 90],
  zoom: 4,
} as any

// bare instance: enough for every method that only reads props/state/context
const makeLayer = () => {
  const layer = new FourwingsPositionsTileLayer(baseProps)
  ;(layer as any).context = { viewport }
  layer.state = {
    error: '',
    viewportDirty: false,
    viewportLoaded: false,
    lastViewport: '',
    positions: [],
    lastPositions: [],
    lastPositionsData: [],
    vesselTracks: [],
    lastPositionFeatures: new Set(),
    highlightedFeatureIds: new Set<string>(),
    highlightedVesselIds: new Set<string>(),
    lastTileContents: [],
  } as any
  return layer
}

const position = (id: string, stime: number, lon: number) => ({
  geometry: { type: 'Point', coordinates: [lon, 0.5] },
  properties: { id, stime, layer: 0, value: stime, shipname: `VESSEL ${id}` },
})

const makeTile = (contents: any[]) => ({
  content: contents,
  bbox: { west: 0, east: 1, north: 1, south: 0 },
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('FourwingsPositionsTileLayer', () => {
  // TileLayer fires onViewportLoad on every tileset frame change, not only on new data. Rebuilding
  // then gives every layer a new data identity, which reuploads all attributes and — before
  // `transitions: {}` on the label layer — animated the labels across the map.
  it('does not rebuild state when the tiles carry the same parsed content', () => {
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => cb())
    const layer = makeLayer()
    const tile = makeTile([position('a', 10, 0.2), position('a', 20, 0.4), position('b', 30, 0.6)])

    layer._onViewportLoad([tile] as any)
    const { positions, lastPositions, vesselTracks, colorScale } = layer.state
    expect(positions).toHaveLength(3)
    // 0, not 1: tracks are off while `VESSEL_TRACKS_ENABLED` is false. Restore to 1 once enabled.
    expect(vesselTracks).toHaveLength(0)
    expect(lastPositions).toHaveLength(2)

    layer._onViewportLoad([tile] as any)
    expect(layer.state.positions).toBe(positions)
    expect(layer.state.lastPositions).toBe(lastPositions)
    expect(layer.state.vesselTracks).toBe(vesselTracks)
    expect(layer.state.colorScale).toBe(colorScale)

    layer._onViewportLoad([makeTile([position('a', 10, 0.2)])] as any)
    expect(layer.state.positions).not.toBe(positions)
    expect(layer.state.positions).toHaveLength(1)
  })

  it('still reports the viewport as loaded when a redundant load is skipped', () => {
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => cb())
    const layer = makeLayer()
    const tile = makeTile([position('a', 10, 0.2)])

    layer._onViewportLoad([tile] as any)
    layer.setState({ viewportLoaded: false })
    layer._onViewportLoad([tile] as any)

    expect(layer.state.viewportLoaded).toBe(true)
  })

  it('picks a position as a fourwings-position with its sublayer', () => {
    const { object } = makeLayer().getPickingInfo({
      info: { object: position('a', startTime, 0.5) } as any,
    })
    expect(object).toMatchObject({
      kind: 'fourwings-position',
      id: 'a',
      layerId: 'fourwings-positions-test',
      title: 'VESSEL a',
      sublayers: [{ id: 'ais' }],
    })
  })

  it('colors the lowest positions with the bottom of the ramp', () => {
    const layer = makeLayer()
    const ramp = [1, 2, 3].map((v) => ({ r: v, g: v, b: v, a: 1 }))
    layer.state.colorScale = { colorDomain: [10, 20, 30], colorRange: [ramp] }
    const colorOf = (value: number) =>
      layer._getFillColor({ properties: { layer: 0, value } } as any)
    expect(colorOf(5)).toEqual([1, 1, 1, 255])
    expect(colorOf(25)).toEqual([2, 2, 2, 255])
    expect(colorOf(50)).toEqual([3, 3, 3, 255])
  })

  // deck builds a new layer instance on every render and hands it the old `state`, so anything
  // the layer must remember between renders lives there, not on the instance
  describe('across layer instances', () => {
    it('skips a redundant load on the instance that took over the state', () => {
      vi.stubGlobal('requestAnimationFrame', (cb: () => void) => cb())
      const tile = makeTile([position('a', 10, 0.2)])
      const first = makeLayer()
      first._onViewportLoad([tile] as any)
      const { positions } = first.state

      const next = makeLayer()
      next.state = first.state
      next._onViewportLoad([tile] as any)
      expect(next.state.positions).toBe(positions)
    })

    it('clears the viewport dirty flag once, from the latest instance', () => {
      vi.useFakeTimers()
      const first = makeLayer()
      first.updateViewportDirty()
      const next = makeLayer()
      next.state = first.state
      vi.advanceTimersByTime(400)
      next.updateViewportDirty()
      // the first timer would have fired at 500ms
      vi.advanceTimersByTime(200)
      expect(next.state.viewportDirty).toBe(true)
      vi.advanceTimersByTime(300)
      expect(next.state.viewportDirty).toBe(false)
      vi.useRealTimers()
    })

    it('stops the viewport dirty timer when the layer is removed', () => {
      vi.useFakeTimers()
      const layer = makeLayer()
      ;(layer as any).context.resourceManager = { unsubscribe: () => {} }
      const setState = vi.spyOn(layer, 'setState')
      layer.updateViewportDirty()
      setState.mockClear()
      layer.finalizeState((layer as any).context)
      vi.advanceTimersByTime(1000)
      expect(setState).not.toHaveBeenCalled()
      vi.useRealTimers()
    })
  })

  it('renders the vessel labels as a sublayer that keeps its id and gets the parent opacity', () => {
    const layer = new FourwingsPositionsTileLayer({ ...baseProps, opacity: 0.5 })
    ;(layer as any).context = { viewport }
    layer.state = { ...makeLayer().state, lastPositions: [position('a', 10, 0.2)] } as any
    const labels = (layer.renderLayers() as any[]).find((l) => l.id.endsWith('lastPositionsNames'))
    expect(labels.id).toBe('fourwings-positions-test-lastPositionsNames')
    expect(labels.props.opacity).toBe(0.5)
    expect(labels.props.pickable).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'

import { FourwingsTileLayer } from './FourwingsTileLayer'

const layerAt = (startTime: number, endTime: number) =>
  new FourwingsTileLayer({ id: 'tiles', startTime, endTime } as any)

describe('FourwingsTileLayer.getSubLayerPropsByTile', () => {
  it('gives visible tiles the current time', () => {
    const tile = { isVisible: true } as any
    expect(layerAt(1, 2).getSubLayerPropsByTile(tile)).toMatchObject({ startTime: 1, endTime: 2 })
    expect(layerAt(3, 4).getSubLayerPropsByTile(tile)).toMatchObject({ startTime: 3, endTime: 4 })
  })

  // a timebar step must not rerun the cell accessors of tiles nobody sees
  it('keeps a hidden tile on the time it last rendered with', () => {
    const tile = { isVisible: true } as any
    layerAt(1, 2).getSubLayerPropsByTile(tile)
    tile.isVisible = false
    expect(layerAt(3, 4).getSubLayerPropsByTile(tile)).toMatchObject({ startTime: 1, endTime: 2 })
  })

  it('catches a tile up to the current time when it becomes visible', () => {
    const tile = { isVisible: false } as any
    layerAt(1, 2).getSubLayerPropsByTile(tile)
    expect(layerAt(3, 4).getSubLayerPropsByTile(tile)).toMatchObject({ startTime: 1, endTime: 2 })
    tile.isVisible = true
    expect(layerAt(5, 6).getSubLayerPropsByTile(tile)).toMatchObject({ startTime: 5, endTime: 6 })
  })

  it('clears the compare range when compare mode is off', () => {
    const tile = { isVisible: true } as any
    const props = layerAt(1, 2).getSubLayerPropsByTile(tile) as Record<string, unknown>
    expect(props).toHaveProperty('compareStart', undefined)
    expect(props).toHaveProperty('compareEnd', undefined)
  })
})

describe('FourwingsTileLayer deferredProps', () => {
  const scalesA = [() => 'a']
  const scalesB = [() => 'b']
  const layerWith = (scales: unknown) =>
    new FourwingsTileLayer({
      id: 'tiles',
      startTime: 1,
      endTime: 2,
      scales,
      deferredProps: ['scales'],
    } as any)

  // a ramp update must not recolour every cached tile
  it('keeps a hidden tile on the deferred props it last rendered with', () => {
    const tile = { isVisible: true } as any
    expect(layerWith(scalesA).getSubLayerPropsByTile(tile)).toMatchObject({ scales: scalesA })
    tile.isVisible = false
    expect(layerWith(scalesB).getSubLayerPropsByTile(tile)).toMatchObject({ scales: scalesA })
    tile.isVisible = true
    expect(layerWith(scalesB).getSubLayerPropsByTile(tile)).toMatchObject({ scales: scalesB })
  })

  it('defers only the time props by default', () => {
    const tile = { isVisible: true } as any
    const props = new FourwingsTileLayer({
      id: 'tiles',
      scales: scalesA,
    } as any).getSubLayerPropsByTile(tile) as Record<string, unknown>
    expect(props).not.toHaveProperty('scales')
  })
})

describe('FourwingsTileLayer.getVisibleTilesData', () => {
  const tileWith = (data: unknown[], overrides: Record<string, boolean> = {}) => ({
    isSelected: true,
    isVisible: true,
    isLoaded: true,
    layers: [{ getData: () => data }],
    ...overrides,
  })

  it('returns one array per selected, visible and loaded tile with data', () => {
    const layer = new FourwingsTileLayer({ id: 'tiles' } as any)
    ;(layer as any).state = {
      tileset: {
        selectedTiles: [
          tileWith([1, 2]),
          tileWith([3], { isVisible: false }),
          tileWith([4], { isLoaded: false }),
          tileWith([5], { isSelected: false }),
          tileWith([]),
          tileWith([6]),
        ],
      },
    }
    expect(layer.getVisibleTilesData()).toEqual([[1, 2], [6]])
  })

  it('returns no tiles before the tileset exists', () => {
    expect(new FourwingsTileLayer({ id: 'tiles' } as any).getVisibleTilesData()).toEqual([])
  })
})

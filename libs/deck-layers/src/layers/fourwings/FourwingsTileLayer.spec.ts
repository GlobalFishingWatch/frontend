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

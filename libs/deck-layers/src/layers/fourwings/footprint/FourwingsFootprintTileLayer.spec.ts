import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getFourwingsInterval } from '@globalfishingwatch/deck-loaders'

import { getFourwingsChunk } from '#layers/fourwings/fourwings.utils'

import { FourwingsAggregationOperation } from '../fourwings.types'
import { FourwingsTileLayer } from '../FourwingsTileLayer'
import { fetchFourwingsTileData } from '../heatmap/fourwings-heatmap.fetch'

import { FourwingsFootprintTileLayer } from './FourwingsFootprintTileLayer'

vi.mock('../heatmap/fourwings-heatmap.fetch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchFourwingsTileData: vi.fn(),
}))

const startTime = Date.UTC(2023, 1, 1)
const endTime = Date.UTC(2023, 4, 1)
const sublayers = [{ id: 'ais', visible: true, datasets: ['ds-a'], colorRamp: 'teal' }]
const baseProps = {
  id: 'footprint-test',
  startTime,
  endTime,
  sublayers,
  tilesUrl: 'https://gateway.test/{z}/{x}/{y}',
  extentStart: Date.UTC(2020, 0, 1),
} as any

const viewport = {
  zoom: 3,
  width: 100,
  height: 100,
  getBounds: () => [-10, -10, 10, 10],
}

function makeLayer(props: Record<string, unknown> = {}) {
  const layer = new FourwingsFootprintTileLayer({ ...baseProps, ...props }) as any
  layer.context = { viewport }
  layer.setState = (partial: object) => Object.assign(layer.state, partial)
  layer.initializeState(layer.context)
  return layer as FourwingsFootprintTileLayer
}

const tile = { index: { x: 1, y: 2, z: 3 }, id: '1-2-3', signal: { aborted: false } } as any

beforeEach(() => {
  vi.mocked(fetchFourwingsTileData).mockResolvedValue([])
})

describe('FourwingsFootprintTileLayer', () => {
  it('requests the tile with the layer chunk and sums the sublayers', async () => {
    const layer = makeLayer()
    await layer._getTileData!(tile)
    expect(fetchFourwingsTileData).toHaveBeenCalledWith(
      expect.objectContaining({
        tile,
        chunk: layer.getChunk(),
        interval: layer.getInterval(),
        sublayers,
        aggregationOperation: FourwingsAggregationOperation.Sum,
        tilesUrl: baseProps.tilesUrl,
        extentStart: baseProps.extentStart,
      })
    )
  })

  describe('updateState', () => {
    const keyAfter = (props: Record<string, unknown>) => {
      const layer = makeLayer() as any
      const key = layer._getTileDataCacheKey()
      // deck has already swapped this.props when updateState runs
      const oldProps = layer.props
      const next = Object.create(Object.getPrototypeOf(oldProps))
      Object.assign(next, oldProps, props)
      layer.props = next
      layer.updateState({ props: next, oldProps })
      return { key, next: layer._getTileDataCacheKey() }
    }

    it('keeps the tiles while the time range stays inside the loaded chunk', () => {
      const { key, next } = keyAfter({
        startTime: Date.UTC(2023, 1, 10),
        endTime: Date.UTC(2023, 3, 20),
      })
      expect(next).toBe(key)
    })

    it('reloads the tiles when the start leaves the loaded chunk', () => {
      const { key, next } = keyAfter({ startTime: Date.UTC(2021, 0, 1) })
      expect(next).not.toBe(key)
    })

    it('reloads the tiles when the end leaves the loaded chunk', () => {
      const { key, next } = keyAfter({ endTime: Date.UTC(2025, 0, 1) })
      expect(next).not.toBe(key)
    })

    it('reloads the tiles when the interval changes', () => {
      const short = { startTime: Date.UTC(2023, 1, 1), endTime: Date.UTC(2023, 1, 3) }
      expect(getFourwingsInterval(short.startTime, short.endTime)).not.toBe(
        getFourwingsInterval(startTime, endTime)
      )
      const { key, next } = keyAfter(short)
      expect(next).not.toBe(key)
    })
  })

  it('cacheHash is the tile data cache key plus whether the viewport loaded', () => {
    const layer = makeLayer()
    const key = layer._getTileDataCacheKey()
    expect(layer.cacheHash).toBe(`${key}|false`)
    layer._onViewportLoad([tile])
    expect(layer.cacheHash).toBe(`${key}|true`)
  })

  it('getChunk and getInterval follow the time range', () => {
    const layer = makeLayer()
    expect(layer.getInterval()).toBe(getFourwingsInterval(startTime, endTime))
    expect(layer.getChunk()).toEqual(getFourwingsChunk({ start: startTime, end: endTime }))
  })

  it('getFourwingsLayers returns the sublayers', () => {
    expect(makeLayer().getFourwingsLayers()).toBe(sublayers)
  })

  it('has no color scale', () => {
    const layer = makeLayer()
    expect(layer.getColorDomain()).toBeUndefined()
    expect(layer.getColorRange()).toBeUndefined()
    expect(layer.getColorScale()).toEqual({})
  })

  it('_onViewportLoad marks the viewport as loaded and forwards the tiles', () => {
    const onViewportLoad = vi.fn()
    const layer = makeLayer({ onViewportLoad })
    layer._onViewportLoad([tile])
    expect(layer.viewportLoaded).toBe(true)
    expect(onViewportLoad).toHaveBeenCalledWith([tile])
  })

  it('getIsPositionsAvailable is true while the visible tiles are under the limit', () => {
    const layer = makeLayer() as any
    const tileLayer = new FourwingsTileLayer({ id: 'tiles' } as any) as any
    tileLayer.state = { tileset: { selectedTiles: [] } }
    layer.getSubLayers = () => [tileLayer]
    expect(layer.getIsPositionsAvailable()).toBe(true)
  })
})

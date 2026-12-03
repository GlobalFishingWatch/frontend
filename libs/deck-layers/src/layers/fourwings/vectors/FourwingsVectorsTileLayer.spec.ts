import { WebMercatorViewport } from '@deck.gl/core'
import { testLayer } from '@deck.gl/test-utils/vitest'
import { parse } from '@loaders.gl/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getFourwingsChunk } from '#layers/fourwings/fourwings.utils'

import { FourwingsAggregationOperation } from '../fourwings.types'
import { fetchFourwingsTileBuffers } from '../heatmap/fourwings-heatmap.fetch'

import { FourwingsVectorsTileLayer } from './FourwingsVectorsTileLayer'

vi.mock('../heatmap/fourwings-heatmap.fetch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchFourwingsTileBuffers: vi.fn(),
}))

vi.mock('@loaders.gl/core', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  parse: vi.fn(),
}))

const startTime = Date.UTC(2023, 1, 1)
const endTime = Date.UTC(2023, 4, 1)
// 'v' first on purpose: the request must still list 'u' first
const sublayers = [
  { id: 'v', vector: 'v', datasets: ['ds-v'], color: '#ff0000' },
  { id: 'u', vector: 'u', datasets: ['ds-u'], color: '#ff0000' },
]
const baseProps = {
  id: 'vectors-test',
  startTime,
  endTime,
  sublayers,
  tilesUrl: 'https://gateway.test/{z}/{x}/{y}',
} as any

const viewport = {
  zoom: 3,
  width: 100,
  height: 100,
  unproject: ([x]: number[]) => (x === 0 ? [-10, 10] : [10, -10]),
}

function makeLayer(props: Record<string, unknown> = {}, zoom = viewport.zoom) {
  const layer = new FourwingsVectorsTileLayer({ ...baseProps, ...props }) as any
  layer.context = { viewport: { ...viewport, zoom } }
  layer.setState = (partial: object) => Object.assign(layer.state, partial)
  layer.initializeState(layer.context)
  return layer as FourwingsVectorsTileLayer
}

const tile = { index: { x: 1, y: 2, z: 3 }, id: '1-2-3', signal: { aborted: false } } as any

beforeEach(() => {
  vi.mocked(fetchFourwingsTileBuffers).mockResolvedValue({
    buffers: [new ArrayBuffer(1)],
    headers: {},
  } as any)
  vi.mocked(parse).mockResolvedValue([])
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('FourwingsVectorsTileLayer', () => {
  describe('tile request', () => {
    it('sends u and v in one request, u first', async () => {
      await makeLayer()._getTileData!(tile)
      const { urls } = vi.mocked(fetchFourwingsTileBuffers).mock.calls[0][0]
      expect(urls).toHaveLength(1)
      expect(urls[0].indexOf('ds-u')).toBeGreaterThan(-1)
      expect(urls[0].indexOf('ds-u')).toBeLessThan(urls[0].indexOf('ds-v'))
    })

    it('does not reorder the sublayers prop', async () => {
      const layer = makeLayer()
      await layer._getTileData!(tile)
      expect(layer.props.sublayers.map((s) => s.id)).toEqual(['v', 'u'])
    })

    it('parses with the frame base of the chunk getChunk reports', async () => {
      const layer = makeLayer()
      await layer._getTileData!(tile)
      const options = (vi.mocked(parse).mock.calls[0] as unknown[])[2] as any
      expect(options.fourwingsVectors.bufferedStartDate).toBe(layer.getChunk().bufferedStart)
    })
  })

  describe('getChunk', () => {
    it('loads no extra chunks around the time range', () => {
      expect(makeLayer().getChunk()).toEqual(
        getFourwingsChunk({ start: startTime, end: endTime, chunksBuffer: 0 })
      )
    })

    it('uses the exact time range with temporal aggregation', () => {
      expect(makeLayer({ temporalAggregation: true }).getChunk()).toMatchObject({
        start: startTime,
        end: endTime,
        bufferedStart: startTime,
        bufferedEnd: endTime,
      })
    })
  })

  describe('updateState', () => {
    const keyAfter = (props: Record<string, unknown>, zoom = viewport.zoom) => {
      const layer = makeLayer() as any
      const key = layer._getTileDataCacheKey()
      layer.context.viewport = { ...viewport, zoom }
      // deck has already swapped this.props when updateState runs
      const oldProps = layer.props
      const next = Object.create(Object.getPrototypeOf(oldProps))
      Object.assign(next, oldProps, props)
      layer.props = next
      layer.updateState({ props: next, oldProps })
      return { key, next: layer._getTileDataCacheKey(), layer }
    }

    it('keeps the tiles while the time range stays inside the loaded chunk', () => {
      const { key, next } = keyAfter({
        startTime: Date.UTC(2023, 1, 10),
        endTime: Date.UTC(2023, 3, 20),
      })
      expect(next).toBe(key)
    })

    it('reloads the tiles when the time range leaves the loaded chunk', () => {
      expect(keyAfter({ startTime: Date.UTC(2021, 0, 1) }).next).not.toBe(keyAfter({}).key)
    })

    it('reloads the tiles when temporal aggregation toggles', () => {
      const { key, next } = keyAfter({ temporalAggregation: true })
      expect(next).not.toBe(key)
    })

    it('tracks the zoom in the tiles cache without changing the key', () => {
      const { key, next, layer } = keyAfter({}, 5)
      expect(layer.state.tilesCache.zoom).toBe(5)
      expect(next).toBe(key)
    })
  })

  describe('max velocity', () => {
    it('getColorScale is empty until there is a max velocity', () => {
      expect(makeLayer().getColorScale()).toEqual({
        colorDomain: [],
        colorRange: [],
        colorDomainFits: undefined,
        colorDomainExtents: undefined,
      })
    })

    it('getColorScale splits the max velocity in quarters of the sublayer color', () => {
      const layer = makeLayer()
      layer.setState({ maxVelocity: 8 })
      expect(layer.getMaxVelocity()).toBe(8)
      expect(layer.getColorScale()).toEqual({
        colorDomain: [2, 4, 6, 8],
        colorRange: [
          'rgba(255, 0, 0, 0.25)',
          'rgba(255, 0, 0, 0.5)',
          'rgba(255, 0, 0, 0.75)',
          'rgba(255, 0, 0, 1)',
        ],
        colorDomainFits: undefined,
        colorDomainExtents: undefined,
      })
    })

    it('updateMaxVelocity sets the first max velocity and marks the viewport loaded', () => {
      const layer = makeLayer() as any
      layer._calculateMaxVelocity = () => 10
      layer.setState({ rampDirty: true })
      layer.updateMaxVelocity()
      layer.updateMaxVelocity.flush()
      expect(layer.state).toMatchObject({ maxVelocity: 10, rampDirty: false, viewportLoaded: true })
    })

    it('updateMaxVelocity keeps the max velocity when it barely changes', () => {
      const layer = makeLayer() as any
      layer.setState({ maxVelocity: 1000 })
      layer._calculateMaxVelocity = () => 1005
      layer.updateMaxVelocity()
      layer.updateMaxVelocity.flush()
      expect(layer.state.maxVelocity).toBe(1000)
      expect(layer.state.viewportLoaded).toBe(true)
    })

    it('updateMaxVelocity replaces the max velocity when it changes past the threshold', () => {
      const layer = makeLayer() as any
      layer.setState({ maxVelocity: 1000 })
      layer._calculateMaxVelocity = () => 1500
      layer.updateMaxVelocity()
      layer.updateMaxVelocity.flush()
      expect(layer.state.maxVelocity).toBe(1500)
    })

    it('_onViewportLoad recalculates the max velocity and forwards the tiles', () => {
      const onViewportLoad = vi.fn()
      const layer = makeLayer({ onViewportLoad }) as any
      layer._calculateMaxVelocity = () => 3
      layer._onViewportLoad([tile])
      layer.updateMaxVelocity.flush()
      expect(onViewportLoad).toHaveBeenCalledWith([tile])
      expect(layer.state.maxVelocity).toBe(3)
    })
  })

  describe('cacheHash', () => {
    const hashOf = (layer: FourwingsVectorsTileLayer) => layer.cacheHash

    it('changes with the time range, colors and visible values', () => {
      const hash = hashOf(makeLayer())
      expect(hashOf(makeLayer({ startTime: Date.UTC(2023, 1, 2) }))).not.toBe(hash)
      expect(
        hashOf(makeLayer({ sublayers: sublayers.map((s) => ({ ...s, color: '#00ff00' })) }))
      ).not.toBe(hash)
      expect(
        hashOf(makeLayer({ sublayers: sublayers.map((s) => ({ ...s, minVisibleValue: 1 })) }))
      ).not.toBe(hash)
    })

    it('changes with the ramp and viewport state', () => {
      const layer = makeLayer()
      const hash = layer.cacheHash
      layer.setState({ rampDirty: true })
      expect(layer.cacheHash).not.toBe(hash)
      layer.setState({ rampDirty: false, viewportLoaded: true })
      expect(layer.cacheHash).not.toBe(hash)
    })
  })

  it('getZoomOffset requests lower zoom tiles as the map zooms in', () => {
    expect(makeLayer({}, 0.4).getZoomOffset()).toBe(0)
    expect(makeLayer({}, 1).getZoomOffset()).toBe(-1)
    expect(makeLayer({}, 3).getZoomOffset()).toBe(-2)
  })

  it('exposes vectors metadata', () => {
    const layer = makeLayer()
    expect(layer.getAggregationOperation()).toBe(FourwingsAggregationOperation.Avg)
    expect(layer.getVisualizationMode()).toBe('vectors')
  })

  it('getFourwingsLayers reports the u sublayer, the first one in the request', async () => {
    const layer = makeLayer()
    // before any fetch, so the result never depends on a fetch having run
    expect(layer.getFourwingsLayers().map((s) => s.vector)).toEqual(['u'])
    await layer._getTileData!(tile)
    expect(layer.getFourwingsLayers().map((s) => s.vector)).toEqual(['u'])
  })

  it('stores the highlighted features', () => {
    const layer = makeLayer()
    expect(layer._getHighlightedFeatures()).toEqual([])
    const features = [{ id: 'cell' }] as any
    layer.setHighlightedFeatures(features)
    expect(layer._getHighlightedFeatures()).toBe(features)
  })

  it('renders nothing before the map has a real viewport', () => {
    testLayer({
      Layer: FourwingsVectorsTileLayer,
      viewport: new WebMercatorViewport({
        width: 100,
        height: 100,
        longitude: 0,
        latitude: 0,
        zoom: 0,
      }),
      onError: (error) => {
        throw error
      },
      testCases: [
        {
          title: 'initialize',
          props: baseProps,
          onAfterUpdate: ({ subLayers }) => {
            expect(subLayers).toHaveLength(0)
          },
        },
      ],
    })
  })
})

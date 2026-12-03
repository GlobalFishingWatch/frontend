import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeLayer } from '#test-utils/layers'

import { getSegmentsFromData } from './vessel.utils'
import { VesselLayer } from './VesselLayer'

const props = {
  id: 'vessel-1',
  startTime: Date.UTC(2023, 0, 1),
  endTime: Date.UTC(2023, 5, 1),
  color: [255, 0, 0, 255],
  visible: true,
  events: [],
}

function makeVesselLayer(zoom: number, patch: Record<string, unknown> = {}) {
  const layer = makeLayer(VesselLayer, { ...props, ...patch }, { viewport: { zoom } })
  layer.getSubLayers = () => []
  return layer
}

/** One deck update the way deck runs it: updateState, then renderLayers */
function update(layer: any) {
  layer.updateState()
  layer.renderLayers()
}

describe('VesselLayer viewport updates', () => {
  it.each([
    ['without a track url (guests)', {}],
    ['while hidden', { trackUrl: 'https://gateway.test/track', visible: false }],
    ['with a track', { trackUrl: 'https://gateway.test/track' }],
  ])('settles after one update %s', (_, patch) => {
    const layer = makeVesselLayer(5, patch)
    update(layer)
    expect(layer.shouldUpdateState({ changeFlags: { viewportChanged: true } })).toBe(false)
  })

  it('updates when the zoom crosses a thinning level', () => {
    const layer = makeVesselLayer(1)
    update(layer)
    layer.context.viewport = { zoom: 20 }
    expect(layer.shouldUpdateState({ changeFlags: { viewportChanged: true } })).toBe(true)
  })
})

describe('getSegmentsFromData', () => {
  const track = (longitude: number) => ({
    startIndices: [0],
    attributes: {
      getPath: { value: new Float32Array([longitude, 0, longitude + 1, 1]), size: 2 },
      getTimestamp: { value: new Float32Array([1, 2]), size: 1 },
    },
  })

  it('never hands one track the segments of another with the same layout', () => {
    const params = { includeCoordinates: true }
    const first = getSegmentsFromData(track(10) as any, params)
    const second = getSegmentsFromData(track(50) as any, params)
    expect(first[0][0].longitude).toBe(10)
    expect(second[0][0].longitude).toBe(50)
  })

  it('reuses the result for the same track and params', () => {
    const data = track(10) as any
    expect(getSegmentsFromData(data, { includeCoordinates: true })).toBe(
      getSegmentsFromData(data, { includeCoordinates: true })
    )
  })
})

describe('VesselLayer errors', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  /** deck wraps the fetch error, keeping the response status on the cause */
  const httpError = (status: number) =>
    new Error(`Error loading data: ${status}`, { cause: { status } })

  function withSublayers(layer: any, ids: string[]) {
    layer.getSubLayers = () => ids.map((id) => ({ id }))
  }

  it('belong to the chunk that failed, not to every later chunk of its type', () => {
    const layer = makeVesselLayer(5)
    withSublayers(layer, ['track-2022'])
    layer.onSublayerError('track', 'track-2022', httpError(500))
    expect(layer.getVesselLayersError('track')).toBe(true)
    withSublayers(layer, ['track-2023'])
    expect(layer.getVesselLayersError('track')).toBe(false)
  })

  it('reads the rate limit status from the cause, and drops it with its chunk', () => {
    const layer = makeVesselLayer(5)
    withSublayers(layer, ['fishing-2022'])
    layer.onSublayerError('fishing', 'fishing-2022', httpError(429))
    expect(layer.getVesselLayersRateLimited()).toBe(true)
    expect(layer.getVesselLayersError('events')).toBe(true)
    expect(layer.getVesselLayersError('track')).toBe(false)
    withSublayers(layer, ['fishing-2023'])
    expect(layer.getVesselLayersRateLimited()).toBe(false)
  })

  it('reloads only the types with a current error', () => {
    const layer = makeVesselLayer(5)
    withSublayers(layer, ['track-2022', 'fishing-2022'])
    layer.onSublayerError('fishing', 'fishing-2022', httpError(429))
    layer.reloadErroredSublayers()
    expect(layer.state.reloads).toEqual({ fishing: 1 })
    expect(layer.getVesselLayersError('events')).toBe(false)
  })
})

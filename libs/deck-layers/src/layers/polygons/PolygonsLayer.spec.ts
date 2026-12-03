import { describe, expect, it, vi } from 'vitest'

import { GFWAPI } from '@globalfishingwatch/api-client'

import { makeLayer } from '#test-utils/layers'

import { PolygonsLayer } from './PolygonsLayer'

const collection = (highlighted = false) => ({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { highlighted },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
    },
  ],
})

const baseProps = { id: 'polygons', color: '#ffffff' }

const highlightLayer = (layer: any) =>
  layer.renderLayers().find((l: any) => l.id === 'polygons-highlight-lines-bg')

describe('PolygonsLayer', () => {
  it('leaves the props it was given untouched, so the composer can reuse the instance', () => {
    const props = { ...baseProps, data: collection() }
    new PolygonsLayer(props as any)
    expect(props).toEqual({ ...baseProps, data: collection() })
  })

  it('keeps one empty highlight list, so the accessors do not rerun every render', () => {
    const layer = makeLayer(PolygonsLayer, baseProps)
    expect(layer._getHighlightedFeatures()).toBe(layer._getHighlightedFeatures())
    expect(layer.state.error).toBe('')
  })

  it('shows the highlight outline of loaded dataUrl data', async () => {
    vi.spyOn(GFWAPI, 'fetch').mockResolvedValue(collection(true) as any)
    const layer = makeLayer(PolygonsLayer, { ...baseProps, dataUrl: 'https://gateway.test/p' })
    await layer.state.dataPromise
    expect(highlightLayer(layer).props.visible).toBe(true)
  })

  it('keeps the load error in state', async () => {
    vi.spyOn(GFWAPI, 'fetch').mockRejectedValue(new Error('500 Boom'))
    const layer = makeLayer(PolygonsLayer, { ...baseProps, dataUrl: 'https://gateway.test/p' })
    await layer.state.dataPromise.catch(() => {})
    expect(layer.state.error).toBe('500 Boom')
  })
})

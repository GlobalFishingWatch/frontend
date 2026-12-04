import { describe, expect, it, vi } from 'vitest'

import { makeLayer, setProps } from '#test-utils/layers'

import { GraticulesLayer } from './graticules/GraticulesLayer'
import { LabelLayer } from './labels/LabelLayer'
import { getRulerStartAndEndPoints } from './rulers/rulers.utils'

describe('GraticulesLayer', () => {
  it('reads the viewport bounds once per update, not once per feature', () => {
    const getBounds = vi.fn(() => [-10, -10, 10, 10])
    const viewport = { zoom: 3, longitude: 0, latitude: 0, width: 100, height: 100, getBounds }
    const layer = makeLayer(GraticulesLayer, { id: 'graticules' } as any, { viewport })
    layer.updateState({ context: layer.context } as any)
    getBounds.mockClear()

    layer.state.data.forEach((feature: any) => {
      ;(layer as any)._getLineWidth(feature)
      ;(layer as any)._getLabel(feature)
      ;(layer as any)._getLabelPosition(feature)
    })

    expect(layer.state.data.length).toBeGreaterThan(1)
    expect(getBounds).not.toHaveBeenCalled()
  })
})

describe('LabelLayer', () => {
  it('prefixes its text sublayer id once', () => {
    const layer = makeLayer(LabelLayer, { id: 'labels', data: [] } as any)
    layer.state.fontLoaded = true
    setProps(layer, {})
    const [text] = layer.renderLayers() as any[]
    expect(text.id).toBe('labels-text')
  })
})

describe('getRulerStartAndEndPoints', () => {
  it('labels the start and end with the length of the line it is given', () => {
    const ruler = {
      id: 1,
      start: { longitude: 0, latitude: 0 },
      end: { longitude: 50, latitude: 0 },
    } as any
    // A 1 degree line along the equator, about 111 km, while the ruler itself is about 5560 km
    const line = {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 0],
        ],
      },
    } as any
    const [start] = getRulerStartAndEndPoints(ruler, line, 'km')
    expect(start.properties.lengthLabel).toBe('111km')
  })
})

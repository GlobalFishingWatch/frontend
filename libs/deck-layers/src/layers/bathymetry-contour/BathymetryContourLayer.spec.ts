import { describe, expect, it } from 'vitest'

import { makeLayer } from '#test-utils/layers'

import { BathymetryContourLayer } from './BathymetryContourLayer'

const line = (elevation: number) => ({
  type: 'Feature',
  properties: { elevation },
  geometry: {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [1, 1],
    ],
  },
})

describe('BathymetryContourLayer visible data', () => {
  const props = { tilesUrl: 'https://gateway.test/{z}/{x}/{y}', color: '#ffffff' }
  const features = [line(-100), line(-200)] as any
  const matchesDepth = () => true

  it('hands every instance the same data for the same tile, so deck keeps the tessellation', () => {
    const first = makeLayer(BathymetryContourLayer, props)._getVisibleData(
      features,
      'all',
      matchesDepth
    )
    const second = makeLayer(BathymetryContourLayer, props)._getVisibleData(
      features,
      'all',
      matchesDepth
    )
    expect(second).toBe(first)
    expect(second.paths).toHaveLength(2)
  })

  it('recomputes when the depths change', () => {
    const layer = makeLayer(BathymetryContourLayer, props)
    const all = layer._getVisibleData(features, 'all', matchesDepth)
    const deep = layer._getVisibleData(features, '-200', (e: number) => e === -200)
    expect(deep).not.toBe(all)
    expect(deep.paths).toHaveLength(1)
  })
})

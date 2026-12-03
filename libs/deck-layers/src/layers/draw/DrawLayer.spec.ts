import { describe, expect, it } from 'vitest'

import { makeLayer } from '#test-utils/layers'

import { DrawLayer } from './DrawLayer'

const point = (id: string) => ({
  type: 'Feature' as const,
  properties: { id },
  geometry: { type: 'Point' as const, coordinates: [0, 0] },
})

const collection = (...ids: string[]) => ({
  type: 'FeatureCollection' as const,
  features: ids.map(point),
})

const remainingIds = (layer: any) => layer.getData().features.map((f: any) => f.properties.id)

describe('DrawLayer deletes', () => {
  it.each([
    ['ascending', [0, 1]],
    ['descending', [1, 0]],
    ['duplicated', [0, 1, 1]],
  ])('deletes exactly the selected features, %s', (_, selectedFeatureIndexes) => {
    const layer = makeLayer(DrawLayer, { featureType: 'points' })
    layer.setState({ data: collection('a', 'b', 'c'), selectedFeatureIndexes })
    layer.deleteSelectedFeature()
    expect(remainingIds(layer)).toEqual(['c'])
  })

  it('deletes every selected point, not only the last', () => {
    const layer = makeLayer(DrawLayer, { featureType: 'points' })
    layer.setState({ data: collection('a', 'b', 'c'), selectedFeatureIndexes: [0, 2] })
    layer.deleteSelectedPosition()
    expect(remainingIds(layer)).toEqual(['b'])
  })
})

import { describe, expect, it } from 'vitest'

import { makeLayer } from '#test-utils/layers'

import { BaseMapLabelsLayer } from './BasemapLabelsLayer'

const props = { tilesUrl: 'https://storage.test/labels.pmtiles' }

describe('BaseMapLabelsLayer', () => {
  it('rebuilds the labels when the zoom crosses the antimeridian offset threshold', () => {
    const layer = makeLayer(BaseMapLabelsLayer, props, { viewport: { zoom: 3 } })
    layer.updateState()
    const before = layer.renderLayers()[0].props.updateTriggers.renderSubLayers
    expect(layer.shouldUpdateState({ changeFlags: {} })).toBe(false)

    layer.context.viewport = { zoom: 6 }
    expect(layer.shouldUpdateState({ changeFlags: {} })).toBe(true)
    layer.updateState()
    expect(layer.renderLayers()[0].props.updateTriggers.renderSubLayers).not.toEqual(before)
  })
})

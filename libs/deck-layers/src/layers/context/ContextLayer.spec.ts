import { describe, expect, it } from 'vitest'

import { makeLayer, setProps } from '#test-utils/layers'

import { ContextLayerId } from './context.types'
import { ContextLayer } from './ContextLayer'

const TILES_URL = 'https://gateway.test/tiles/{z}/{x}/{y}'

const contextLayer = (id: string, patch: Record<string, unknown> = {}, sublayerPatch = {}) => ({
  id,
  datasetId: `${id}-dataset`,
  tilesUrl: TILES_URL,
  idProperty: `${id}_id`,
  valueProperties: [`${id}_value`],
  sublayers: [{ id: `${id}-sub`, dataviewId: `${id}-dv`, color: '#ff0000', ...sublayerPatch }],
  ...patch,
})

const baseProps = { id: 'context', visible: true, layers: [contextLayer('rfmo')] }

const tileLayers = (layer: any) => layer.renderLayers()
const trigger = (layer: any, index = 0) =>
  tileLayers(layer)[index].props.updateTriggers.renderSubLayers

describe('ContextLayer tile triggers', () => {
  it('passes the same loaders array every render', () => {
    const layer = makeLayer(ContextLayer, baseProps)
    expect(tileLayers(layer)[0].props.loaders).toBe(tileLayers(layer)[0].props.loaders)
  })

  it.each([
    ['pickable', { pickable: false }],
    ['layer pickable', { layers: [contextLayer('rfmo', { pickable: false })] }],
    ['colour', { layers: [contextLayer('rfmo', {}, { color: '#00ff00' })] }],
    [
      'EEZ boundaries toggle, which hides the EEZ outline highlight',
      { layers: [contextLayer(ContextLayerId.EEZ), contextLayer(ContextLayerId.EEZBoundaries)] },
    ],
  ])('rebuilds the sublayers when the %s changes', (_, patch) => {
    const layer = makeLayer(ContextLayer, {
      ...baseProps,
      layers: [contextLayer(ContextLayerId.EEZ)],
    })
    layer.setState({ highlightedFeatures: [{ id: 'x' }] })
    const before = trigger(layer)
    setProps(layer, patch)
    expect(trigger(layer)).not.toEqual(before)
  })
})

describe('ContextLayer per-layer config', () => {
  const props = { ...baseProps, layers: [contextLayer('rfmo'), contextLayer('mpa')] }

  it('picks with the config of the layer the feature belongs to', () => {
    const layer = makeLayer(ContextLayer, props, {
      viewport: { projectFlat: (xy: number[]) => xy, unprojectFlat: (xy: number[]) => xy },
    })
    const { object } = layer.getPickingInfo({
      info: {
        object: {
          type: 'Feature',
          properties: { mpa_id: 'm1', mpa_value: 3 },
          geometry: { type: 'Point', coordinates: [0, 0] },
        },
        sourceTileSubLayer: { props: { id: 'mpa-base-layer-0-0-0-mpa-dv-highlight-fills-' } },
        tile: { bbox: { west: 0, north: 1, east: 1, south: 0 } },
      },
    })
    expect(object).toMatchObject({
      id: 'm1',
      datasetId: 'mpa-dataset',
      valueProperties: ['mpa_value'],
    })
  })

  it('lists rendered features with the config of their layer', () => {
    const layer = makeLayer(ContextLayer, props, { viewport: {} })
    const tile = (properties: object) => ({
      content: {
        features: [
          {
            type: 'Feature',
            properties,
            geometry: { type: 'Point', coordinates: [0, 0] },
          },
        ],
      },
    })
    const pmtilesLayer = (tiles: object[]) => ({ state: { tileset: { selectedTiles: tiles } } })
    layer.props.layers.forEach((l: any) => (l.tilesUrl = 'https://storage.test/a.pmtiles'))
    layer.getSubLayers = () => [
      pmtilesLayer([tile({ rfmo_id: 'r1' })]),
      pmtilesLayer([tile({ mpa_id: 'm1' })]),
    ]
    const [rfmo, mpa] = layer.getRenderedFeatureGroups().map((group: any[]) => group[0])
    expect(rfmo).toMatchObject({ datasetId: 'rfmo-dataset', valueProperties: ['rfmo_value'] })
    expect(mpa).toMatchObject({ datasetId: 'mpa-dataset', valueProperties: ['mpa_value'] })
  })
})

describe('ContextLayer sublayers', () => {
  it('keeps the sublayer ids, so deck never re-tessellates on a refactor', () => {
    const layer = makeLayer(ContextLayer, baseProps)
    const sublayers = tileLayers(layer)[0]
      .props.renderSubLayers({
        id: 'rfmo-base-layer-0-0-0',
        tile: { index: { x: 0, y: 0, z: 0 } },
        extensions: [],
        data: [],
      })
      .flat()
    expect(sublayers.map((l: any) => l.id)).toEqual([
      'rfmo-base-layer-0-0-0-rfmo-dv-highlight-fills-',
      'rfmo-base-layer-0-0-0-rfmo-dv-lines-',
      'rfmo-base-layer-0-0-0-rfmo-dv-highlight-lines-bg',
      'rfmo-base-layer-0-0-0-rfmo-dv-highlight-lines-fg',
    ])
  })
})

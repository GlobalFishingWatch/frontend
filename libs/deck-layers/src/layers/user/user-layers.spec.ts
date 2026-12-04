/**
 * User points, polygons and tracks outside deck's lifecycle: what reaches each TileLayer, and
 * what the instance reports back to the app (data, hashes, picks).
 */
import type { Viewport } from '@deck.gl/core'
import { parse } from '@loaders.gl/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GFWAPI } from '@globalfishingwatch/api-client'
import { USER_TRACK_LOD_LEVELS } from '@globalfishingwatch/deck-loaders'

import { fetchWithGFWAPI } from '#layers/_shared/api'
import { makeLayer, makeTileLayer, setProps } from '#test-utils/layers'

import { clearCache, getCachedResponse, setCachedResponse } from './user.cache'
import { UserPointsTileLayer } from './UserPointsTileLayer'
import { UserContextTileLayer } from './UserPolygonsTileLayer'
import { UserTracksLayer } from './UserTracksLayer'

// spied before any import runs, to catch a timer started at module load
const setIntervalSpy = vi.hoisted(() => vi.spyOn(globalThis, 'setInterval'))

vi.mock('#layers/_shared/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchWithGFWAPI: vi.fn(async () => []),
}))

vi.mock('@loaders.gl/core', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  parse: vi.fn(),
}))

// module code runs after every import, so this counts the timers the imports started
const timersStartedAtImport = setIntervalSpy.mock.calls.length

const TILES_URL = 'https://gateway.test/tiles/{z}/{x}/{y}'
const PMTILES_URL = 'https://storage.test/areas.pmtiles'

const sublayer = (patch: Record<string, unknown> = {}) => ({
  id: 'sub',
  dataviewId: 'dv',
  color: '#ff0000',
  thickness: 1,
  ...patch,
})

const userLayer = (patch: Record<string, unknown> = {}, sublayerPatch = {}) => ({
  id: 'user-layer',
  datasetId: 'ds',
  tilesUrl: TILES_URL,
  sublayers: [sublayer(sublayerPatch)],
  ...patch,
})

const viewport = {
  zoom: 4,
  getBounds: () => [-180, -90, 180, 90],
  projectFlat: (xy: number[]) => xy,
  unprojectFlat: (xy: number[]) => xy,
} as unknown as Viewport

const baseProps = {
  id: 'user',
  startTime: Date.UTC(2023, 0, 1),
  endTime: Date.UTC(2023, 5, 1),
  layers: [userLayer()],
}

/** Instance with its first updateState run, as deck does right after initializeState */
function makeUserLayer(Layer: any, props: Record<string, unknown> = {}) {
  const layer = makeLayer(Layer, { ...baseProps, ...props }, { viewport })
  layer.updateState({ props: layer.props, oldProps: {}, changeFlags: {} })
  return layer
}

/** Moves the props on, running updateState like deck would */
function update(layer: any, patch: Record<string, unknown>) {
  const params = setProps(layer, patch)
  layer.updateState({ ...params, changeFlags: {} })
}

const tileLayerOf = (layer: any) => layer.renderLayers()[0]
const renderTrigger = (layer: any) => tileLayerOf(layer).props.updateTriggers.renderSubLayers

const point = (lon: number, lat: number, properties: Record<string, unknown> = {}) => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: [lon, lat] },
})

describe.each([
  ['UserPointsTileLayer', UserPointsTileLayer],
  ['UserContextTileLayer', UserContextTileLayer],
])('%s tile layer', (_, Layer) => {
  it('passes the same loaders array every render, so deck keeps the cached tiles', () => {
    const layer = makeUserLayer(Layer)
    expect(tileLayerOf(layer).props.loaders).toBe(tileLayerOf(layer).props.loaders)
  })

  it('keeps the sublayers while nothing they draw changes', () => {
    const layer = makeUserLayer(Layer)
    const before = renderTrigger(layer)
    update(layer, { layers: [userLayer()] })
    expect(renderTrigger(layer)).toEqual(before)
  })

  it.each([
    ['colour', { layers: [userLayer({}, { color: '#00ff00' })] }],
    ['thickness', { layers: [userLayer({}, { thickness: 3 })] }],
    ['filters', { layers: [userLayer({}, { filters: { type: ['b'] } })] }],
    [
      'filter operators',
      {
        layers: [userLayer({}, { filters: { type: ['a'] }, filterOperators: { type: 'exclude' } })],
      },
    ],
    ['time range', { startTime: Date.UTC(2023, 1, 1) }],
    ['time property', { startTimeProperty: 'start', timeFilterType: 'date' }],
    ['layer pickable', { layers: [userLayer({ pickable: false })] }],
  ])('rebuilds the sublayers when the %s changes', (_, patch) => {
    const layer = makeUserLayer(Layer, {
      layers: [userLayer({}, { filters: { type: ['a'] } })],
    })
    const before = renderTrigger(layer)
    update(layer, patch)
    expect(renderTrigger(layer)).not.toEqual(before)
  })

  it('does not rerun the filter accessor when only the time range moves', () => {
    const layer = makeUserLayer(Layer, {
      startTimeProperty: 'start',
      timeFilterType: 'date',
      layers: [userLayer({}, { filters: { type: ['a'] } })],
    })
    const sublayer = layer.props.layers[0].sublayers[0]
    const before = layer._getExtensionFilterProps(sublayer).updateTrigger
    update(layer, { startTime: Date.UTC(2023, 2, 1), endTime: Date.UTC(2023, 3, 1) })
    expect(layer._getExtensionFilterProps(sublayer).updateTrigger).toEqual(before)
  })

  it('hashes the filter operators, so the timebar refreshes on an include/exclude switch', () => {
    const filters = { type: ['a'] }
    const layer = makeUserLayer(Layer, { layers: [userLayer({}, { filters })] })
    const before = layer.filtersHash
    update(layer, {
      layers: [userLayer({}, { filters, filterOperators: { type: 'exclude' } })],
    })
    expect(layer.filtersHash).not.toBe(before)
  })

  it('marks the viewport as loading on each tile request, loaded on viewport load', async () => {
    const layer = makeUserLayer(Layer)
    const { fetch, onViewportLoad } = tileLayerOf(layer).props
    onViewportLoad([])
    expect(layer.viewportLoaded).toBe(true)
    const loadedHash = layer.cacheHash
    await fetch(TILES_URL, {})
    expect(layer.viewportLoaded).toBe(false)
    expect(layer.cacheHash).not.toBe(loadedHash)
    expect(fetchWithGFWAPI).toHaveBeenCalled()
  })

  it('keeps 404s (empty tiles) out of the error state', () => {
    const layer = makeUserLayer(Layer)
    const { onTileError } = tileLayerOf(layer).props
    onTileError(Object.assign(new Error('404 Not Found'), { status: 404 }))
    expect(layer.getError()).toBe('')
    onTileError(Object.assign(new Error('500 Boom'), { status: 500 }))
    expect(layer.getError()).toBe('500 Boom')
  })

  it('picks nothing on hover-out', () => {
    const layer = makeUserLayer(Layer)
    expect(layer.getPickingInfo({ info: { index: -1 } }).object).toBeUndefined()
  })

  it('renders no features without layers', () => {
    const layer = makeUserLayer(Layer, { layers: [] })
    layer.getSubLayers = () => []
    expect(layer.getRenderedFeatureGroups()).toEqual([])
  })
})

describe('UserPointsTileLayer', () => {
  it.each([
    ['static radius', { staticPointRadius: 4 }],
    ['radius property', { circleRadiusProperty: 'size' }],
    ['radius range', { circleRadiusRange: [0, 10] }],
    ['min point size', { minPointSize: 1 }],
    ['max point size', { maxPointSize: 30 }],
  ])('recomputes the radius when the %s changes', (_, patch) => {
    const layer = makeUserLayer(UserPointsTileLayer)
    const radiusTrigger = () => layer._getRadiusHash()
    const before = radiusTrigger()
    update(layer, patch)
    expect(radiusTrigger()).not.toBe(before)
    expect(renderTrigger(layer)).toContain(radiusTrigger())
  })

  it('reads the selected tiles, whatever the max zoom', () => {
    const layer = makeUserLayer(UserPointsTileLayer, { maxZoom: 12 })
    const tile = {
      zoom: 12,
      bbox: { west: 0, north: 1, east: 1, south: 0 },
      content: [point(0.5, 0.5, { value: 1 })],
    }
    layer.getSubLayers = () => [makeTileLayer([tile])]
    expect(layer.getData({ skipTemporalFilter: true })).toHaveLength(1)
  })

  it('uses the layer pickable over the parent one', () => {
    const layer = makeUserLayer(UserPointsTileLayer, { layers: [userLayer({ pickable: false })] })
    const tileLayer = tileLayerOf(layer)
    const [[scatterplot]] = tileLayer.props.renderSubLayers({
      id: 'tile',
      tile: { index: { x: 0, y: 0, z: 0 } },
      extensions: [],
      data: [],
    })
    expect(scatterplot.props.pickable).toBe(false)
  })
})

describe('UserContextTileLayer', () => {
  it('rebuilds the sublayers when the steps change', () => {
    const layer = makeUserLayer(UserContextTileLayer, { steps: [0, 10], stepsPickValue: 'v' })
    const before = renderTrigger(layer)
    update(layer, { steps: [0, 20] })
    expect(renderTrigger(layer)).not.toEqual(before)
  })

  it('keeps the edge colour for values out of the steps range, after an update too', () => {
    const layer = makeUserLayer(UserContextTileLayer, { steps: [0, 10], stepsPickValue: 'v' })
    update(layer, { steps: [0, 20] })
    expect(layer.state.scale(100)).toBe(layer.state.scale(20))
  })

  it('reacts to edits on PMTiles polygons, which have no loaders to hide a missing trigger', () => {
    const layer = makeUserLayer(UserContextTileLayer, {
      layers: [userLayer({ tilesUrl: PMTILES_URL })],
    })
    const before = renderTrigger(layer)
    update(layer, { layers: [userLayer({ tilesUrl: PMTILES_URL }, { color: '#0000ff' })] })
    expect(renderTrigger(layer)).not.toEqual(before)
  })
})

describe('UserTracksLayer', () => {
  const trackProps = { layers: [userLayer({}, { filters: { type: ['a'] } })] }
  const parsed = (id: string) => ({
    data: { features: [] },
    // one lod per level, as the loader builds them
    lods: USER_TRACK_LOD_LEVELS.map((level) => ({ ...level, binary: id })),
  })

  beforeEach(() => {
    clearCache()
  })

  it('drops a response that a filter change made stale', async () => {
    let resolveFetch: (buffer: ArrayBuffer) => void = () => {}
    vi.spyOn(GFWAPI, 'fetch').mockReturnValue(
      new Promise((resolve) => (resolveFetch = resolve)) as any
    )
    vi.mocked(parse).mockResolvedValue(parsed('stale') as any)
    const layer = makeUserLayer(UserTracksLayer, trackProps)
    const pending = layer._fetch('https://gateway.test/track', {})
    update(layer, { layers: [userLayer({}, { filters: { type: ['b'] } })] })
    resolveFetch(new ArrayBuffer(1))
    await pending
    expect(layer.state.rawData).toBeUndefined()
    expect(layer.state.lods).toBeUndefined()
  })

  it('keeps a response that is still current', async () => {
    vi.spyOn(GFWAPI, 'fetch').mockResolvedValue(new ArrayBuffer(1) as any)
    vi.mocked(parse).mockResolvedValue(parsed('fresh') as any)
    const layer = makeUserLayer(UserTracksLayer, trackProps)
    await layer._fetch('https://gateway.test/track', {})
    expect(layer.state.lods?.[0].binary).toBe('fresh')
  })
})

describe('user.cache', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearCache()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts no timer, at import or on write', () => {
    expect(timersStartedAtImport).toBe(0)
    setCachedResponse('a', new ArrayBuffer(1))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('expires an entry on read after 20 minutes', () => {
    setCachedResponse('a', new ArrayBuffer(2))
    expect(getCachedResponse('a')?.byteLength).toBe(2)
    vi.advanceTimersByTime(20 * 60 * 1000)
    expect(getCachedResponse('a')).toBeNull()
  })

  it('returns a copy, so a parser detaching it leaves the cache intact', () => {
    const buffer = new ArrayBuffer(2)
    setCachedResponse('a', buffer)
    expect(getCachedResponse('a')).not.toBe(getCachedResponse('a'))
  })
})

describe('UserContextTileLayer sublayers', () => {
  it('keeps the sublayer ids, so deck never re-tessellates on a refactor', () => {
    const layer = makeUserLayer(UserContextTileLayer, {
      layers: [userLayer({}, { filters: { type: ['a'] } })],
    })
    const sublayers = tileLayerOf(layer)
      .props.renderSubLayers({
        id: 'tile',
        tile: { index: { x: 0, y: 0, z: 0 } },
        extensions: [],
        data: [],
      })
      .flat()
    expect(sublayers.map((l: any) => l.id)).toEqual([
      'tile-dv-highlight-fills-a',
      'tile-dv-lines-a',
      'tile-dv-highlight-lines-bg-a',
      'tile-dv-highlight-lines-fg-a',
    ])
  })
})

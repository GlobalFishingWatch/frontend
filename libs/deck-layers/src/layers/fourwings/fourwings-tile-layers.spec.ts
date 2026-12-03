/**
 * Behaviour every fourwings layer that renders a tile layer shares: heatmap, static heatmap,
 * footprint and vectors. Each case runs against all four classes, so a shared implementation
 * can replace the per-class copies without changing what any of them does.
 */
import { WebMercatorViewport } from '@deck.gl/core'
import { TileLayer } from '@deck.gl/geo-layers'
import { testLayer } from '@deck.gl/test-utils/vitest'
import { parse } from '@loaders.gl/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { filterFeaturesByBounds } from '@globalfishingwatch/data-transforms'

import { FourwingsFootprintTileLayer } from './footprint/FourwingsFootprintTileLayer'
import {
  fetchFourwingsTileBuffers,
  fetchFourwingsTileData,
} from './heatmap/fourwings-heatmap.fetch'
import { HEATMAP_DEFERRED_PROPS } from './heatmap/FourwingsHeatmapLayer'
import { FourwingsHeatmapStaticLayer } from './heatmap/FourwingsHeatmapStaticLayer'
import { FourwingsHeatmapTileLayer } from './heatmap/FourwingsHeatmapTileLayer'
import { FourwingsVectorsTileLayer } from './vectors/FourwingsVectorsTileLayer'
import {
  FOURWINGS_MAX_CACHE_BYTE_SIZE,
  FOURWINGS_MAX_ZOOM,
  FOURWINGS_TILE_SIZE,
  VECTORS_MAX_ZOOM,
} from './fourwings.config'
import { EMPTY_FOURWINGS_TILE_DATA, fourwingsRefinementStrategy } from './fourwings-tile.utils'
import { FourwingsTileLayer } from './FourwingsTileLayer'

vi.mock('./heatmap/fourwings-heatmap.fetch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchFourwingsTileData: vi.fn(),
  fetchFourwingsTileBuffers: vi.fn(),
}))

vi.mock('@loaders.gl/core', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  parse: vi.fn(),
}))

const startTime = Date.UTC(2023, 0, 1)
const endTime = Date.UTC(2023, 5, 1)
const TILE_DATA = [{ id: 'parsed-cell' }]

const heatmapSublayers = [
  { id: 'ais', visible: true, datasets: ['ds-a'], colorRamp: 'teal', color: '#00ffff' },
]
const vectorSublayers = [
  { id: 'v', vector: 'v', datasets: ['ds-v'], color: '#ffffff' },
  { id: 'u', vector: 'u', datasets: ['ds-u'], color: '#ffffff' },
]

type LayerCase = {
  name: string
  Layer: any
  props: Record<string, any>
  /** sublayer fields that reach the tile request, so changing them must refetch */
  requestFields: string[]
  /** whether the tile data follows the timebar (static data has no time dimension) */
  timed: boolean
  tileLayerProps: Record<string, unknown>
  /** tile layer opacity under a parent with opacity 0.5 */
  fadedTileOpacity: number
}

const CASES: LayerCase[] = [
  {
    name: 'FourwingsHeatmapTileLayer',
    Layer: FourwingsHeatmapTileLayer,
    props: { startTime, endTime, sublayers: heatmapSublayers },
    requestFields: ['datasets', 'filter', 'vesselGroups', 'vesselGroupsLength'],
    timed: true,
    tileLayerProps: {
      minZoom: -1,
      maxZoom: FOURWINGS_MAX_ZOOM,
      refinementStrategy: fourwingsRefinementStrategy,
      deferredProps: HEATMAP_DEFERRED_PROPS,
    },
    fadedTileOpacity: 1,
  },
  {
    name: 'FourwingsFootprintTileLayer',
    Layer: FourwingsFootprintTileLayer,
    props: { startTime, endTime, sublayers: heatmapSublayers },
    requestFields: ['datasets', 'filter', 'vesselGroups', 'vesselGroupsLength'],
    timed: true,
    tileLayerProps: {
      minZoom: 0,
      maxZoom: FOURWINGS_MAX_ZOOM,
      refinementStrategy: fourwingsRefinementStrategy,
      deferredProps: [],
    },
    fadedTileOpacity: 1,
  },
  {
    name: 'FourwingsVectorsTileLayer',
    Layer: FourwingsVectorsTileLayer,
    props: { startTime, endTime, sublayers: vectorSublayers },
    requestFields: ['datasets'],
    timed: true,
    tileLayerProps: {
      minZoom: 0,
      maxZoom: VECTORS_MAX_ZOOM,
      refinementStrategy: 'never',
      deferredProps: [],
    },
    fadedTileOpacity: 1,
  },
  {
    name: 'FourwingsHeatmapStaticLayer',
    Layer: FourwingsHeatmapStaticLayer,
    props: {
      sublayers: heatmapSublayers,
      tilesUrl: 'https://gateway.test/v3/4wings/tile/heatmap/{z}/{x}/{y}',
    },
    requestFields: ['datasets', 'filter'],
    timed: false,
    tileLayerProps: {
      minZoom: 0,
      maxZoom: FOURWINGS_MAX_ZOOM,
      refinementStrategy: fourwingsRefinementStrategy,
      deferredProps: HEATMAP_DEFERRED_PROPS,
    },
    // the static layer never forced an opaque tile layer
    fadedTileOpacity: 0.5,
  },
]

// covers lon -10..10 and lat -10..10
const viewport = {
  zoom: 3,
  width: 100,
  height: 100,
  latitude: 1,
  longitude: 1,
  unproject: ([x]: number[]) => (x === 0 ? [-10, 10] : [10, -10]),
}

/** Instance outside deck's lifecycle: enough for every method that reads props, state and context */
function makeLayer(layerCase: LayerCase, props: Record<string, unknown> = {}) {
  const layer = new layerCase.Layer({ id: 'test', ...layerCase.props, ...props })
  layer.context = { viewport }
  layer.setState = (partial: object) => Object.assign(layer.state, partial)
  layer.initializeState(layer.context)
  return layer
}

/** Swaps props the way a deck update would, keeping the class defaults */
function setProps(layer: any, partial: Record<string, unknown>) {
  const next = Object.create(Object.getPrototypeOf(layer.props))
  Object.assign(next, layer.props, partial)
  layer.props = next
}

const withFirstSublayer = (layerCase: LayerCase, patch: Record<string, unknown>) => ({
  sublayers: layerCase.props.sublayers.map((s: object, i: number) =>
    i === 0 ? { ...s, ...patch } : s
  ),
})

const makeTile = (aborted = false) =>
  ({ index: { x: 1, y: 2, z: 3 }, id: '1-2-3', signal: { aborted } }) as any

/** Lets a test decide when the request resolves */
function deferFetch() {
  let resolve: (data: unknown) => void = () => {}
  const pending = new Promise((r) => (resolve = r))
  vi.mocked(fetchFourwingsTileData).mockReturnValue(pending as any)
  vi.mocked(fetchFourwingsTileBuffers).mockReturnValue(
    pending.then(() => ({ buffers: [new ArrayBuffer(1)], headers: {} })) as any
  )
  return () => resolve(TILE_DATA)
}

const cell = (lon: number, lat: number) =>
  ({ coordinates: [lon, lat], properties: { values: [[1]], startOffsets: [0] } }) as any

/** Hands the layer a tile layer whose tileset holds these tiles */
function withTiles(layer: any, tiles: object[]) {
  const tileLayer = new FourwingsTileLayer({ id: 'tiles' } as any)
  ;(tileLayer as any).state = { tileset: { selectedTiles: tiles } }
  layer.getSubLayers = () => [tileLayer]
}

const tileWith = (data: unknown[], overrides: Record<string, boolean> = {}) => ({
  isSelected: true,
  isVisible: true,
  isLoaded: true,
  layers: [{ getData: () => data }],
  ...overrides,
})

beforeEach(() => {
  vi.mocked(fetchFourwingsTileData).mockResolvedValue(TILE_DATA as any)
  vi.mocked(fetchFourwingsTileBuffers).mockResolvedValue({
    buffers: [new ArrayBuffer(1)],
    headers: {},
  } as any)
  vi.mocked(parse).mockResolvedValue(TILE_DATA)
})

describe.each(CASES)('$name', (layerCase) => {
  describe('_getTileData', () => {
    it('resolves the parsed tile data', async () => {
      await expect(makeLayer(layerCase)._getTileData(makeTile())).resolves.toEqual(TILE_DATA)
    })

    it('skips the request for an aborted tile', () => {
      expect(makeLayer(layerCase)._getTileData(makeTile(true))).toBe(EMPTY_FOURWINGS_TILE_DATA)
      expect(fetchFourwingsTileData).not.toHaveBeenCalled()
      expect(fetchFourwingsTileBuffers).not.toHaveBeenCalled()
    })

    it('marks the viewport as loading while a tile loads', () => {
      const layer = makeLayer(layerCase)
      layer.setState({ viewportLoaded: true })
      layer._getTileData(makeTile())
      expect(layer.viewportLoaded).toBe(false)
    })

    // features of an old chunk, filter or dataset must never become tile content
    it('drops a response that lands after the request changed', async () => {
      const layer = makeLayer(layerCase)
      const resolve = deferFetch()
      const result = layer._getTileData(makeTile())
      setProps(layer, withFirstSublayer(layerCase, { datasets: ['ds-other'] }))
      resolve()
      await expect(result).resolves.toBeNull()
    })

    it('keeps a response when nothing changed while it loaded', async () => {
      const layer = makeLayer(layerCase)
      const resolve = deferFetch()
      const result = layer._getTileData(makeTile())
      resolve()
      await expect(result).resolves.toEqual(TILE_DATA)
    })
  })

  describe('_getTileDataCacheKey', () => {
    it('is stable across calls', () => {
      const layer = makeLayer(layerCase)
      expect(layer._getTileDataCacheKey()).toBe(layer._getTileDataCacheKey())
    })

    it('changes when a sublayer id changes', () => {
      const key = makeLayer(layerCase)._getTileDataCacheKey()
      const other = makeLayer(layerCase, withFirstSublayer(layerCase, { id: 'other' }))
      expect(other._getTileDataCacheKey()).not.toBe(key)
    })

    const requestFieldChanges: [string, unknown][] = [
      ['datasets', ['ds-other']],
      ['filter', "flag IN ('ESP')"],
      ['vesselGroups', ['vg-1']],
      ['vesselGroupsLength', 3],
    ]
    it.each(requestFieldChanges.filter(([field]) => layerCase.requestFields.includes(field)))(
      'changes when the sublayer %s changes',
      (field, value) => {
        const key = makeLayer(layerCase)._getTileDataCacheKey()
        const other = makeLayer(layerCase, withFirstSublayer(layerCase, { [field]: value }))
        expect(other._getTileDataCacheKey()).not.toBe(key)
      }
    )

    // deck.gl already refetches the tiles of a new zoom level
    it('ignores the zoom the layer was created at', () => {
      const key = makeLayer(layerCase)._getTileDataCacheKey()
      const layer = new layerCase.Layer({ id: 'test', ...layerCase.props })
      layer.context = { viewport: { ...viewport, zoom: 7 } }
      layer.setState = (partial: object) => Object.assign(layer.state, partial)
      layer.initializeState(layer.context)
      expect(layer._getTileDataCacheKey()).toBe(key)
    })

    it.runIf(layerCase.timed)('changes when the time range leaves the loaded chunk', () => {
      const key = makeLayer(layerCase)._getTileDataCacheKey()
      const later = makeLayer(layerCase, {
        startTime: Date.UTC(2024, 0, 1),
        endTime: Date.UTC(2024, 5, 1),
      })
      expect(later._getTileDataCacheKey()).not.toBe(key)
    })
  })

  describe('errors', () => {
    it('stores the tile error and tells deck it was handled', () => {
      const layer = makeLayer(layerCase)
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect(layer._onLayerError(new Error('500 Internal Server Error'))).toBe(true)
      expect(layer.getError()).toBe('500 Internal Server Error')
    })

    it('starts without an error', () => {
      expect(makeLayer(layerCase).getError()).toBe('')
    })
  })

  describe('getters', () => {
    it('debounceTime defaults to 500 and follows the prop', () => {
      expect(makeLayer(layerCase).debounceTime).toBe(500)
      expect(makeLayer(layerCase, { debounceTime: 100 }).debounceTime).toBe(100)
    })

    it('viewportLoaded reads the state and is false without it', () => {
      const layer = makeLayer(layerCase)
      expect(layer.viewportLoaded).toBe(false)
      layer.setState({ viewportLoaded: true })
      expect(layer.viewportLoaded).toBe(true)
      expect(new layerCase.Layer({ id: 'test', ...layerCase.props }).viewportLoaded).toBe(false)
    })
  })

  describe('loaded data', () => {
    it('getData returns the cells of the selected, visible and loaded tiles', () => {
      const layer = makeLayer(layerCase)
      withTiles(layer, [
        tileWith([1, 2]),
        tileWith([3], { isVisible: false }),
        tileWith([4], { isLoaded: false }),
        tileWith([5], { isSelected: false }),
        tileWith([6]),
      ])
      expect(layer.getData()).toEqual([1, 2, 6])
    })

    it('getData is empty before any tile loads', () => {
      const layer = makeLayer(layerCase)
      withTiles(layer, [])
      expect(layer.getData()).toEqual([])
    })

    it.runIf(layerCase.timed)('getTilesData keeps one array per tile', () => {
      const layer = makeLayer(layerCase)
      withTiles(layer, [tileWith([1, 2]), tileWith([]), tileWith([3])])
      expect(layer.getTilesData()).toEqual([[1, 2], [3]])
    })

    it('getViewportData keeps only the cells inside the viewport', () => {
      const layer = makeLayer(layerCase)
      const inside = cell(1, 1)
      const outside = cell(50, 50)
      withTiles(layer, [tileWith([inside, outside])])
      expect(layer.getViewportData()).toEqual([inside])
    })

    it('getViewportData passes onlyValuesAndStartFrame through', () => {
      const layer = makeLayer(layerCase)
      const features = [cell(1, 1), cell(50, 50)]
      withTiles(layer, [tileWith(features)])
      expect(layer.getViewportData({ onlyValuesAndStartFrame: true })).toEqual(
        filterFeaturesByBounds({
          features,
          bounds: { west: -10, north: 10, east: 10, south: -10 },
          onlyValuesAndStartFrame: true,
        })
      )
    })

    it('getViewportData is empty without loaded tiles', () => {
      const layer = makeLayer(layerCase)
      withTiles(layer, [])
      expect(layer.getViewportData()).toEqual([])
    })
  })

  describe('renderLayers', () => {
    it('renders one tile layer configured for fourwings tiles', () => {
      testLayer({
        Layer: layerCase.Layer,
        viewport: new WebMercatorViewport({
          width: 100,
          height: 100,
          longitude: 1,
          latitude: 1,
          zoom: 3,
        }),
        onError: (error) => {
          throw error
        },
        testCases: [
          {
            title: 'initialize',
            props: { id: 'test', ...layerCase.props },
            onAfterUpdate: ({ layer, subLayers }) => {
              expect(subLayers).toHaveLength(1)
              const [tileLayer] = subLayers as any[]
              expect(tileLayer).toBeInstanceOf(TileLayer)
              expect(tileLayer.props).toMatchObject({
                tileSize: FOURWINGS_TILE_SIZE,
                maxCacheByteSize: FOURWINGS_MAX_CACHE_BYTE_SIZE,
                ...layerCase.tileLayerProps,
              })
              expect(tileLayer.props.getTileData).toBe((layer as any)._getTileData)
              expect(tileLayer.props.onTileError).toBe((layer as any)._onLayerError)
            },
          },
        ],
      })
    })

    it('sets the tile layer opacity under a faded parent', () => {
      testLayer({
        Layer: layerCase.Layer,
        viewport: new WebMercatorViewport({
          width: 100,
          height: 100,
          longitude: 1,
          latitude: 1,
          zoom: 3,
        }),
        onError: (error) => {
          throw error
        },
        testCases: [
          {
            title: 'faded',
            props: { id: 'test', ...layerCase.props, opacity: 0.5 },
            onAfterUpdate: ({ subLayers }) => {
              expect((subLayers as any[])[0].props.opacity).toBe(layerCase.fadedTileOpacity)
            },
          },
        ],
      })
    })
  })
})

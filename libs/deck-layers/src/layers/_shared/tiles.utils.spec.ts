import type { Viewport } from '@deck.gl/core'
import { WebMercatorViewport } from '@deck.gl/core'
import { describe, expect, it } from 'vitest'

import { makeTileLayer } from '#test-utils/layers'

import { getSelectedTilesFeatures, getViewportBounds, getViewportFeatures } from './tiles.utils'

const fourwingsCell = (lon: number, lat: number) =>
  ({ coordinates: [lon, lat], properties: { values: [[1]], startOffsets: [0] } }) as any

describe('getViewportBounds', () => {
  it('reads the bounds of a north-up viewport', () => {
    const viewport = new WebMercatorViewport({
      width: 800,
      height: 400,
      longitude: 0,
      latitude: 0,
      zoom: 2,
    })
    const [west, south, east, north] = viewport.getBounds()
    expect(getViewportBounds(viewport)).toEqual({ north, south, west, east })
  })

  it('covers every corner when the map is rotated', () => {
    const viewport = new WebMercatorViewport({
      width: 800,
      height: 400,
      longitude: 0,
      latitude: 0,
      zoom: 3,
      bearing: 45,
    })
    const bounds = getViewportBounds(viewport)
    const corners = [
      [0, 0],
      [800, 0],
      [0, 400],
      [800, 400],
    ].map((corner) => viewport.unproject(corner))
    for (const [lon, lat] of corners) {
      expect(lon).toBeGreaterThanOrEqual(bounds.west - 1e-9)
      expect(lon).toBeLessThanOrEqual(bounds.east + 1e-9)
      expect(lat).toBeGreaterThanOrEqual(bounds.south - 1e-9)
      expect(lat).toBeLessThanOrEqual(bounds.north + 1e-9)
    }
  })
})

describe('getViewportFeatures', () => {
  const viewport = { getBounds: () => [-10, -10, 10, 10] } as unknown as Viewport

  it('keeps only the cells inside the viewport', () => {
    const inside = fourwingsCell(1, 1)
    const outside = fourwingsCell(50, 50)
    expect(getViewportFeatures(viewport, [inside, outside])).toEqual([inside])
  })

  it('is empty without features', () => {
    expect(getViewportFeatures(viewport, undefined)).toEqual([])
    expect(getViewportFeatures(viewport, [])).toEqual([])
  })
})

describe('getSelectedTilesFeatures', () => {
  const point = (lon: number, lat: number) => ({
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'Point' as const, coordinates: [lon, lat] },
  })

  it('is empty without a tileset', () => {
    expect(getSelectedTilesFeatures(undefined, {} as Viewport)).toEqual([])
    expect(getSelectedTilesFeatures({ state: {} }, {} as Viewport)).toEqual([])
  })

  it('reads PMTiles geojson-table content as is when wgs84', () => {
    const tileLayer = makeTileLayer([
      { content: { features: [point(1, 2), null] } },
      { content: [point(3, 4)] },
      { content: null },
    ])
    expect(
      getSelectedTilesFeatures<ReturnType<typeof point>>(tileLayer, {} as Viewport, {
        wgs84: true,
      }).map((f) => f.geometry.coordinates)
    ).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it('moves MVT tile-local coordinates to WGS84', () => {
    const viewport = new WebMercatorViewport({
      width: 512,
      height: 512,
      longitude: 0,
      latitude: 0,
      zoom: 0,
    })
    const tileLayer = makeTileLayer([
      {
        bbox: { west: 0, north: 10, east: 10, south: 0 },
        content: [point(0, 0), point(1, 1)],
      },
    ])
    const [nw, se] = getSelectedTilesFeatures<ReturnType<typeof point>>(tileLayer, viewport)
    expect(nw.geometry.coordinates[0]).toBeCloseTo(0)
    expect(nw.geometry.coordinates[1]).toBeCloseTo(10)
    expect(se.geometry.coordinates[0]).toBeCloseTo(10)
    expect(se.geometry.coordinates[1]).toBeCloseTo(0)
  })
})

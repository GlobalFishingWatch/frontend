import type { CoordinateSystem, Viewport } from '@deck.gl/core'
import { ClipExtension } from '@deck.gl/extensions'
import type {
  _Tile2DHeader as Tile2DHeader,
  GeoBoundingBox,
  TileLayerProps,
} from '@deck.gl/geo-layers'
import { TileLayer } from '@deck.gl/geo-layers'
import { lerp, Matrix4 } from '@math.gl/core/matrix'
import type { Feature } from 'geojson'

import type { Bounds } from '@globalfishingwatch/data-transforms'
import {
  filterFeaturesByBounds,
  unwrapFeatureLongitudes,
} from '@globalfishingwatch/data-transforms'
import type {
  FourwingsFeature,
  FourwingsValuesAndStartFrameFeature,
} from '@globalfishingwatch/deck-loaders'

import { fetchWithGFWAPI, GFW_MVT_LOADERS } from '#layers/_shared/api'
import { PMTilesLayer } from '#layers/pm-tiles/PMTilesLayer'

const WORLD_SIZE = 512

function Point([pointX, pointY]: [number, number], [nw, se]: number[][], viewport: Viewport) {
  const x = lerp(nw[0], se[0], pointX)
  const y = lerp(nw[1], se[1], pointY)

  return viewport.unprojectFlat([x, y])
}

function getPoints(geometry: any, bbox: number[][], viewport: Viewport) {
  return geometry.map((g: any) => Point(g, bbox, viewport))
}

function MultiPoint(multiPoint: any, bbox: number[][], viewport: Viewport) {
  return getPoints(multiPoint, bbox, viewport)
}

function LineString(line: any, bbox: number[][], viewport: Viewport) {
  return getPoints(line, bbox, viewport)
}

function MultiLineString(multiLineString: any, bbox: number[][], viewport: Viewport) {
  return multiLineString.map((lineString: any) => LineString(lineString, bbox, viewport))
}

function Polygon(polygon: any, bbox: number[][], viewport: Viewport) {
  return polygon.map((polygonRing: any) => getPoints(polygonRing, bbox, viewport))
}

function MultiPolygon(multiPolygon: any, bbox: number[][], viewport: Viewport) {
  return multiPolygon.map((polygon: any) => Polygon(polygon, bbox, viewport))
}

const availableTransformations: Record<any, any> = {
  Point,
  MultiPoint,
  LineString,
  MultiLineString,
  Polygon,
  MultiPolygon,
}

export function getMVTSublayerProps({
  tile,
  extensions,
}: {
  tile: Tile2DHeader
  extensions?: TileLayerProps['extensions']
}): {
  modelMatrix: Matrix4
  coordinateOrigin: [number, number, number]
  coordinateSystem: CoordinateSystem
  extensions: any[]
} {
  const { x, y, z } = tile.index
  const worldScale = Math.pow(2, z)
  const xScale = WORLD_SIZE / worldScale
  const yScale = -xScale
  const xOffset = (WORLD_SIZE * x) / worldScale
  const yOffset = WORLD_SIZE * (1 - y / worldScale)
  const modelMatrix = new Matrix4().scale([xScale, yScale, 1])
  return {
    modelMatrix: modelMatrix,
    coordinateOrigin: [xOffset, yOffset, 0],
    coordinateSystem: 'cartesian',
    extensions: [...(extensions || []), new ClipExtension()],
  }
}

export function isPMTilesUrl(url?: string): boolean {
  return url?.includes('.pmtile') ?? false
}

export function getPMTilesSublayerProps({
  tile,
  extensions,
}: {
  tile: Tile2DHeader
  extensions?: TileLayerProps['extensions']
}): {
  clipBounds: [number, number, number, number]
  extensions: any[]
} {
  const { west, south, east, north } = tile.bbox as GeoBoundingBox
  return {
    clipBounds: [west, south, east, north],
    extensions: [...(extensions || []), new ClipExtension()],
  }
}

/**
 * Tile layer class, sublayer placement and loading props for a tiles url: a PMTiles archive, or
 * GFW API MVT tiles loaded from `mvtUrl` (the url with any extra query params).
 */
export function getTileSourceProps(
  tilesUrl: string,
  mvtUrl = tilesUrl
): {
  TilesLayer: typeof TileLayer
  getSublayerProps: typeof getMVTSublayerProps | typeof getPMTilesSublayerProps
  loaderProps: Pick<TileLayerProps, 'data' | 'loaders' | 'fetch'>
} {
  if (isPMTilesUrl(tilesUrl)) {
    return {
      TilesLayer: PMTilesLayer as typeof TileLayer,
      getSublayerProps: getPMTilesSublayerProps,
      loaderProps: { data: tilesUrl },
    }
  }
  return {
    TilesLayer: TileLayer,
    getSublayerProps: getMVTSublayerProps,
    // Through GFWAPI so a 401/403 (e.g. expired token on a private dataset) refreshes and retries
    loaderProps: { data: mvtUrl, loaders: GFW_MVT_LOADERS, fetch: fetchWithGFWAPI },
  }
}

// copied from deck.gl geo-layers/src/mvt-layer/coordinate-transform as it not exported
export function transformCoordinates(geometry: any, bbox: GeoBoundingBox, viewport: Viewport) {
  const nw = viewport.projectFlat([bbox.west, bbox.north])
  const se = viewport.projectFlat([bbox.east, bbox.south])
  const projectedBbox = [nw, se]

  return {
    ...geometry,
    coordinates: availableTransformations[geometry.type](
      geometry.coordinates,
      projectedBbox,
      viewport
    ),
  }
}

export function transformTileCoordsToWGS84<T extends Feature>(
  object: T,
  bbox: GeoBoundingBox,
  viewport: Viewport
): T {
  const feature = {
    ...(object || {}),
    geometry: {
      type: object.geometry.type,
      coordinates: transformCoordinates(object.geometry, bbox, viewport).coordinates,
    },
  }

  return feature
}

/** Every feature of the tiles, from tile-local coordinates to WGS84, in tile order */
export function getTilesFeaturesInWGS84<T extends Feature>(
  tiles: Tile2DHeader[],
  viewport: Viewport
): T[] {
  return tiles.flatMap((tile) =>
    ((tile.content || []) as T[]).map((feature) =>
      transformTileCoordsToWGS84(feature, tile.bbox as GeoBoundingBox, viewport)
    )
  )
}

/**
 * Bounding box of everything the viewport shows. `getBounds` unprojects every corner, so it stays
 * right when the map is rotated or pitched, where the top-left and bottom-right corners are not
 * the extremes.
 */
export function getViewportBounds(viewport: Viewport): Bounds {
  const [west, south, east, north] = viewport.getBounds()
  return { north, south, west, east }
}

/** Whole cells, unless `onlyValuesAndStartFrame` asks for the slimmer shape */
export function getViewportFeatures(
  viewport: Viewport,
  features: FourwingsFeature[] | undefined,
  params?: { onlyValuesAndStartFrame?: false }
): FourwingsFeature[]
export function getViewportFeatures(
  viewport: Viewport,
  features: FourwingsFeature[] | undefined,
  params?: { onlyValuesAndStartFrame?: boolean }
): FourwingsFeature[] | FourwingsValuesAndStartFrameFeature[]
export function getViewportFeatures(
  viewport: Viewport,
  features: FourwingsFeature[] | undefined,
  params: { onlyValuesAndStartFrame?: boolean } = {}
) {
  if (!features?.length) {
    return []
  }
  return filterFeaturesByBounds({
    features,
    bounds: getViewportBounds(viewport),
    ...params,
  }) as FourwingsFeature[] | FourwingsValuesAndStartFrameFeature[]
}

/** Tiles the TileLayer selected for the current viewport */
export function getSelectedTiles(tileLayer: unknown): Tile2DHeader[] {
  return (
    (tileLayer as { state?: { tileset?: { selectedTiles?: Tile2DHeader[] } } })?.state?.tileset
      ?.selectedTiles || []
  )
}

/**
 * Reads the features of every tile the TileLayer selected for the current viewport, in WGS84.
 *
 * Deliberately not `deck.pickObjects`: GPU picking only sees a feature that rasterizes over a
 * pixel center, so any polygon smaller than a screen pixel is invisible to it. At zoom 4 a pixel
 * is ~10km, which silently dropped 6 of 11 features of a small-polygons dataset.
 */
export function getSelectedTilesFeatures<T extends Feature>(
  tileLayer: unknown,
  viewport: Viewport,
  { wgs84 = false } = {}
): T[] {
  return getSelectedTiles(tileLayer).flatMap((tile) => {
    // GFWMVTLoader emits a feature array in local tile coords, PMTilesSource a
    // geojson-table (`{features}`) already in wgs84
    const content = tile.content as T[] | { features?: T[] } | undefined
    const features = Array.isArray(content) ? content : (content?.features ?? [])
    if (!features.length) {
      return []
    }
    if (wgs84) {
      return features.filter(Boolean).map(unwrapFeatureLongitudes)
    }
    return features.flatMap((feature) =>
      feature
        ? unwrapFeatureLongitudes(
            transformTileCoordsToWGS84(feature, tile.bbox as GeoBoundingBox, viewport)
          )
        : []
    )
  })
}

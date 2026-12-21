import { parse } from '@loaders.gl/core'
import { MVTLoader } from '@loaders.gl/tiles/mvt/bundled'

import { GFWAPI } from '@globalfishingwatch/api-client'
import { toFiniteNumber } from '@globalfishingwatch/data-transforms'
import type { VesselTrackData } from '@globalfishingwatch/deck-loaders'
import { VESSEL_TRACKS_LOADER_ID } from '@globalfishingwatch/deck-loaders'

import { getEnv } from '#config/layers.config'

export const GFWMVTLoader = {
  ...MVTLoader,
  // TODO: match api response with standard to avoid this override
  mimeTypes: [...MVTLoader.mimeTypes, 'application/octet-stream'],
} as unknown as typeof MVTLoader

/**
 * Pass this, never a new `[GFWMVTLoader]`: deck compares array props item by item even with
 * `ignore: true`, so a new array every render invalidates every cached tile.
 */
export const GFW_MVT_LOADERS: (typeof MVTLoader)[] = [GFWMVTLoader]

type FetchWithGFWAPIContext = {
  signal?: AbortSignal
  layer?: {
    props?: {
      loaders?: unknown
      loadOptions?: unknown
    }
  }
}

/** Deck icon atlases served from the app public folder (e.g. vessel-sprite.png, events-color-sprite.png). */
const DECK_SPRITE_PATTERN = /-sprite\.png$/i

function isSpriteUrl(url: string): boolean {
  return DECK_SPRITE_PATTERN.test(url)
}

function getSpriteFilename(url: string): string {
  const match = url.match(/[^/]*-sprite\.png$/i)
  return match?.[0] ?? 'vessel-sprite.png'
}

function resolveLocalSpriteUrl(url: string): string {
  const filename = getSpriteFilename(url)
  const basename = getEnv('VITE_PUBLIC_URL') || getEnv('NEXT_PUBLIC_URL') || '/platform'
  const basePath = /^https?:\/\//i.test(basename)
    ? (() => {
        try {
          return new URL(basename).pathname || '/platform'
        } catch {
          return '/platform'
        }
      })()
    : basename
  const path = `${basePath.replace(/\/$/, '')}/${filename}`
  if (typeof window !== 'undefined' && window.location?.origin) {
    return new URL(path, window.location.origin).href
  }
  return path
}

async function fetchLocalSprite(url: string, signal?: AbortSignal): Promise<ImageBitmap> {
  const response = await fetch(resolveLocalSpriteUrl(url), { signal })
  if (!response.ok) {
    throw new Error(`Failed to load sprite ${getSpriteFilename(url)} (${response.status})`)
  }
  const blob = await response.blob()
  return createImageBitmap(blob)
}

type ResponseHeaderOptions = { response: Response; header: string }

function getResponseHeader(options: ResponseHeaderOptions & { type: 'number' }): number | null
function getResponseHeader(options: ResponseHeaderOptions & { type?: 'string' }): string | null
function getResponseHeader({
  response,
  header,
  type,
}: ResponseHeaderOptions & { type?: 'number' | 'string' }): number | string | null {
  const value = response.headers.get(header)
  if (value == null) {
    return null
  }
  if (type === 'number') {
    return toFiniteNumber(value) ?? null
  }
  return value
}

/**
 * `onTileError` message for a tile loaded with `fetchWithGFWAPI`, or `undefined` for a 404 (empty
 * tile). HTTP failures carry the `status`, see `fetchWithGFWAPI`.
 */
export function getTileErrorMessage(error: Error & { status?: number }): string | undefined {
  return error?.status === 404 ? undefined : error?.message
}

/** `onTileError` for a tile layer with no error state: an empty (404) tile is not an error */
export function onTileError(error: Error) {
  if (getTileErrorMessage(error)) {
    console.error(error)
  }
}

export async function fetchWithGFWAPI(
  url: string,
  { signal, layer }: FetchWithGFWAPIContext = {}
): Promise<unknown> {
  if (isSpriteUrl(url)) {
    return fetchLocalSprite(url, signal)
  }

  const response = await GFWAPI.fetch<Response>(url, {
    method: 'GET',
    signal,
    responseType: 'default',
  }).catch((error: unknown) => {
    if (error instanceof Response) {
      throw Object.assign(
        new Error(`${error.status} ${error.statusText}`.trim(), { cause: error }),
        {
          status: error.status,
        }
      )
    }
    throw error
  })

  const loaders = Array.isArray(layer?.props?.loaders) ? layer.props.loaders : []
  const loader = loaders[0]

  if (!loader) {
    return response
  }

  const loadOptions = layer?.props?.loadOptions as any
  if (loader.id !== VESSEL_TRACKS_LOADER_ID) {
    return parse(await response.arrayBuffer(), loader, loadOptions)
  }

  const timestampBase = getResponseHeader({ response, header: 'timestamp-base', type: 'number' })
  const track = (await parse(await response.arrayBuffer(), loader, {
    ...loadOptions,
    [VESSEL_TRACKS_LOADER_ID]: {
      ...(loadOptions?.[VESSEL_TRACKS_LOADER_ID] || {}),
      timestampBase: timestampBase ?? undefined,
    },
  })) as VesselTrackData

  if (timestampBase === null && track.length) {
    console.error(`Missing timestamp-base header for track chunk: ${url}`)
  }

  return track
}

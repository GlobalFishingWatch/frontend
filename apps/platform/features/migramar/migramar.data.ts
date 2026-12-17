import { useEffect, useSyncExternalStore } from 'react'

import { PATH_BASENAME } from 'data/map/config'

import type { MigramarOptionsApiResponse, MigramarRow } from './migramar.types'

export type MigramarData = Exclude<MigramarOptionsApiResponse, { success: false }> & {
  rows: MigramarRow[]
}

const EMPTY_MIGRAMAR_DATA: MigramarData = {
  rows: [],
  species: [],
  indicators: [],
  dispersionTypes: [],
  areas: [],
  models: [],
  analyses: [],
}

// Module cache, like utils/ports: plain functions (the dataview filter options) read it too
let data: MigramarData | null = null
let dataPromise: Promise<void> | null = null
const listeners = new Set<() => void>()

const fetchJson = (path: string) =>
  fetch(`${PATH_BASENAME}${path}`).then((res) => (res.ok ? res.json() : null))

/** Fetched once per page and shared by the layer panel, its filters, the map, popups and report */
export const loadMigramarData = (): Promise<void> => {
  if (!dataPromise) {
    dataPromise = Promise.all([fetchJson('/api/migramar'), fetchJson('/api/migramar/options')])
      .then(([rows, options]) => ({
        ...EMPTY_MIGRAMAR_DATA,
        ...(options && !('success' in options) && options),
        rows: Array.isArray(rows) ? rows : [],
      }))
      .catch((e) => {
        console.warn('Migramar data could not be loaded', e)
        return EMPTY_MIGRAMAR_DATA
      })
      .then((result) => {
        data = result
        listeners.forEach((l) => l())
      })
  }
  return dataPromise
}

export const getMigramarData = () => data

const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** Loads the data when enabled; undefined while loading or disabled */
export const useMigramarData = (enabled: boolean) => {
  const current = useSyncExternalStore(
    subscribe,
    () => data,
    () => null
  )
  useEffect(() => {
    if (enabled) {
      loadMigramarData()
    }
  }, [enabled])
  return { data: enabled ? current || undefined : undefined, loading: enabled && !current }
}

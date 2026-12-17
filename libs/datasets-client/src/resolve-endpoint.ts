import { camelCase } from 'es-toolkit'

import { GFWAPI } from '@globalfishingwatch/api-client'
import type { Dataset, DataviewDatasetConfig } from '@globalfishingwatch/api-types'
import { DATASET_TYPE_TO_CONFIG_TYPE } from '@globalfishingwatch/api-types'

import { getEndpointsByDatasetType } from './endpoints'

const TILE_COORDS = ['x', 'y', 'z']
// An empty param value falls back to the dataset configuration
const isEmpty = (value: unknown) => value === undefined || value === null || value === ''
const isDatasetParam = ({ id }: { id: string }) => id === 'dataset' || id === 'datasets'

// Generates an URL by interpolating a dataset endpoint template with a dataview datasetConfig
export const resolveEndpoint = (
  dataset: Dataset,
  datasetConfig = {} as DataviewDatasetConfig,
  { absolute = false } = {} as { absolute: boolean }
) => {
  const unresolved = (reason: string) => {
    console.error(`Endpoint ${datasetConfig.endpoint} of dataset ${dataset.type}: ${reason}`)
    return null
  }
  const endpoint = getEndpointsByDatasetType({ type: dataset.type }).find(
    (endpoint) => endpoint.id === datasetConfig.endpoint
  )
  if (!endpoint) return unresolved('not found')

  const params = [...(datasetConfig.params ?? [])]
  const query = [...(datasetConfig.query ?? [])]
  // This avoids duplicating query in every config when we already have the datasetId
  if (datasetConfig.datasetId && !params.some(isDatasetParam) && !query.some(isDatasetParam)) {
    const pathParam = endpoint.params.find(isDatasetParam)
    const queryParam = endpoint.query.find(isDatasetParam)
    if (pathParam) {
      params.push({ id: pathParam.id, value: datasetConfig.datasetId })
    } else if (queryParam) {
      const { datasetId } = datasetConfig
      query.push({ id: queryParam.id, value: queryParam.array ? [datasetId] : datasetId })
    }
  }

  const configType =
    DATASET_TYPE_TO_CONFIG_TYPE[dataset.type as keyof typeof DATASET_TYPE_TO_CONFIG_TYPE]
  // A type with no configuration type reads the legacy flat configuration
  const configuration = (
    configType ? dataset.configuration?.[configType] : dataset.configuration
  ) as Record<string, unknown> | undefined
  const values = new Map(
    params.map(({ id, value }) => [
      id,
      isEmpty(value) ? configuration?.[camelCase(id)] : (value as unknown),
    ])
  )
  // A replacer function inserts each value as itself: a replacement string would read `$&`,
  // `$'` and `` $` `` as patterns. Tile coordinates left unset become `{z}` for the tile loader.
  let missing: string | undefined
  const path = endpoint.pathTemplate.replace(/\{\{(\w+)\}\}/g, (slot, id: string) => {
    if (!values.has(id)) return TILE_COORDS.includes(id) ? `{${id}}` : slot
    const value = values.get(id)
    if (isEmpty(value)) missing = id
    return String(value)
  })
  if (missing) return unresolved(`no value for {{${missing}}}`)

  const search = new URLSearchParams()
  query.forEach(({ id, value }) => {
    const declaredArray = endpoint.query.find((q) => q.id === id)?.array === true
    if (Array.isArray(value) || declaredArray) {
      const items = Array.isArray(value) ? value : [value]
      items.forEach((item, i) => search.set(`${id}[${i}]`, String(item)))
    } else {
      search.set(id, String(value))
    }
  })
  const queryString = search.toString()

  // Sent as URLSearchParams encoded it: decoding it back (decodeURI) turned `%25` into a raw `%`
  return GFWAPI.generateUrl(queryString ? `${path}?${queryString}` : path, { absolute })
}

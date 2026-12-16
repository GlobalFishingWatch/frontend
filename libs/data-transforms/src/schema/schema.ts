import { uniq } from 'es-toolkit'
import type { FeatureCollection } from 'geojson'

import type {
  Dataset,
  DatasetFilter,
  DatasetFilterType,
  FrontendConfiguration,
} from '@globalfishingwatch/api-types'

import { getUTCDate } from '../dates'
import { COORDINATES_PROPERTIES_ID } from '../segments/segments.config'

import { GUESS_COLUMN_DICT } from './guess-columns'

type GetFieldFilterParams = {
  includeEnum?: boolean
  maxFilterEnumValues?: number
}

export const MAX_FILTERS_ENUM_VALUES = 100
export const MAX_FILTERS_ENUM_VALUES_EXCEEDED = 'maximum values exceeded'

// es-toolkit's word split (camelCase, acronyms, digit runs, emoji), plus runs of other numbers
// and symbols ('₂', '$', '°'), which snakeCase drops. Whitespace and punctuation separate words
const WORDS =
  /\p{Lu}?\p{Ll}+|[0-9]+|\p{Lu}+(?!\p{Ll})|\p{Emoji_Presentation}|\p{Extended_Pictographic}|\p{L}+|[\p{N}\p{S}]+/gu

const cleanId = (id: string): string => {
  if (id === COORDINATES_PROPERTIES_ID) return id
  const words = id.match(WORDS)
  // A name with no word ('%', '#') keeps its characters, so it never becomes ''
  return words ? words.map((w) => w.toLowerCase()).join('_') : id.replace(/\s+/g, '')
}

export function getFilterIdClean(id: string): string
export function getFilterIdClean(id: string[]): string[]
export function getFilterIdClean(id: string | string[]): string | string[] {
  // TODO review how backend handles characters like -
  // so we can parse the same here or before uploading the dataset
  return Array.isArray(id) ? id.map(cleanId) : cleanId(id)
}

/**
 * Renames the property names that would clean to an id an earlier name already has, so every
 * cleaner downstream gives each name its own id. A later name gets `<id>_<n>`, the smallest n
 * that no name of the collection has as its id (papaparse's rule for CSV headers). Names
 * without a collision keep their raw form, and so their labels.
 */
export const dedupeFeaturesPropertiesKeys = <T extends FeatureCollection>(geojson: T): T => {
  const names = uniq((geojson.features || []).flatMap((f) => Object.keys(f.properties || {})))
  const ids = names.map(cleanId)
  const reserved = new Set(ids)
  const used = new Set<string>()
  const renames = new Map<string, string>()
  names.forEach((name, i) => {
    let id = ids[i]
    if (used.has(id)) {
      const base = id
      for (let n = 1; used.has(id) || reserved.has(id); n++) id = `${base}_${n}`
      renames.set(name, id)
    }
    used.add(id)
  })
  if (!renames.size) return geojson
  return {
    ...geojson,
    features: geojson.features.map((f) =>
      f.properties
        ? {
            ...f,
            properties: Object.fromEntries(
              Object.entries(f.properties).map(([key, value]) => [renames.get(key) ?? key, value])
            ),
          }
        : f
    ),
  }
}

export const normalizePropertiesKeys = (object: Record<string, any> | null) => {
  return Object.entries(object || {}).reduce(
    (acc, [key, value]) => {
      const normalizedKey = getFilterIdClean(key) as string
      acc[normalizedKey] = value
      return acc
    },
    {} as Record<string, any>
  )
}

// null, undefined and '' are empty cells: they never decide a type or enter an enum
const isEmptyValue = (value: unknown) => value === null || value === undefined || value === ''

const NUMERIC_STRING = /^-?\d+(\.\d+)?$/
const isNumeric = (value: unknown) =>
  typeof value === 'number' || (typeof value === 'string' && NUMERIC_STRING.test(value))

// A full date in a format getUTCDate reads (ISO, SQL, RFC 2822, dd/MM/yyyy...), never a
// number string, which getUTCDate would read as epoch millis. Date.parse is too lenient:
// V8 reads 'Ocean 1' or 'A-1' as dates
const isDate = (value: unknown) =>
  value instanceof Date ||
  (typeof value === 'string' && isNaN(Number(value)) && !isNaN(getUTCDate(value).getTime()))

const toMillis = (value: Date | string) =>
  value instanceof Date ? value.getTime() : getUTCDate(value).getTime()

const isCoordinateField = (field: string) =>
  GUESS_COLUMN_DICT.latitude.includes(field) || GUESS_COLUMN_DICT.longitude.includes(field)

// One pass, no intermediate arrays, and no Math.min(...) spread that overflows the stack on
// large columns. NaN fails both comparisons, so it is skipped
const bounds = <T>(values: T[], toNumber: (value: T) => number): [number, number] => {
  let min = Infinity
  let max = -Infinity
  for (const value of values) {
    const n = toNumber(value)
    if (n < min) min = n
    if (n > max) max = n
  }
  return [min, max]
}

function getFilterType(field: string, values: unknown[]): DatasetFilterType | null {
  if (values.every((v) => typeof v === 'boolean')) {
    return 'boolean'
  }
  if (values.every(isNumeric)) {
    return isCoordinateField(field) ? 'coordinate' : 'range'
  }
  if (values.every(isDate)) {
    return 'timestamp'
  }
  return values.some((v) => typeof v === 'string') ? 'string' : null
}

function getFilterEnum(
  type: DatasetFilterType,
  values: unknown[],
  maxFilterEnumValues: number
): DatasetFilter['enum'] {
  switch (type) {
    case 'range':
    case 'coordinate': {
      return bounds(values, Number)
    }
    case 'timestamp': {
      return bounds(values as (Date | string)[], toMillis)
    }
    case 'boolean':
      return [true, false]
    default:
      return values.length < maxFilterEnumValues
        ? values.map((v) => String(v))
        : [MAX_FILTERS_ENUM_VALUES_EXCEEDED]
  }
}

export const getFieldFilter = (
  field: string,
  rawValues: any[],
  { includeEnum, maxFilterEnumValues = MAX_FILTERS_ENUM_VALUES } = {} as GetFieldFilterParams
): DatasetFilter | null => {
  const values = rawValues.filter((v) => !isEmptyValue(v))
  const type = values.length ? getFilterType(field, values) : null
  if (!type) {
    return null
  }
  const filter: DatasetFilter = { id: field, label: field, type, enabled: false }
  if (includeEnum && values.length > 1) {
    filter.enum = getFilterEnum(type, values, maxFilterEnumValues)
  }
  return filter
}

export const getDatasetFiltersClean = (filters?: DatasetFilter[]): DatasetFilter[] => {
  if (!filters || filters.length === 0) {
    return []
  }
  return filters.map((filter) => {
    return { ...filter, id: getFilterIdClean(filter.id), label: filter.label || filter.id }
  })
}

const CONFIGURATION_KEYS_TO_CLEAN: (keyof FrontendConfiguration)[] = [
  'startTime',
  'endTime',
  'timestamp',
  'pointName',
  'pointSize',
  'polygonColor',
  'lineId',
  'segmentId',
  'latitude',
  'longitude',
  'valueProperties',
]
export const getDatasetConfigurationClean = (
  configuration?: Dataset['configuration']
): Dataset['configuration'] => {
  if (!configuration) {
    return {} as Dataset['configuration']
  }
  const frontend = Object.fromEntries(
    Object.entries(configuration.frontend || {}).map(([key, value]) => [
      key,
      CONFIGURATION_KEYS_TO_CLEAN.includes(key as keyof FrontendConfiguration) &&
      (typeof value === 'string' || Array.isArray(value))
        ? getFilterIdClean(value as string)
        : value,
    ])
  ) as FrontendConfiguration
  return { ...configuration, frontend } as Dataset['configuration']
}

export const getDatasetFiltersFromGeojson = (
  geojson: FeatureCollection,
  getFieldFilterParams = {} as GetFieldFilterParams
): DatasetFilter[] => {
  const fields = uniq((geojson.features || []).flatMap((f) => Object.keys(f.properties || {})))
  if (!fields.length) {
    return []
  }
  const filters: DatasetFilter[] = fields.flatMap((field) => {
    const uniqDataValues = uniq(geojson.features.flatMap((d) => d.properties?.[field] ?? []))
    const filter = getFieldFilter(field, uniqDataValues, getFieldFilterParams)
    if (!filter) {
      return []
    }
    const cleanField = getFilterIdClean(field)
    return { ...filter, id: cleanField, label: filter.label || cleanField }
  })
  return filters
}

type ListedData = Record<string, any>[]
export const getDatasetFiltersFromList = (
  data: ListedData,
  getFieldFilterParams = {} as GetFieldFilterParams
): DatasetFilter[] => {
  const fields = uniq(data.flatMap((d) => Object.keys(d || {})))
  if (!fields.length) {
    return []
  }
  const filters: DatasetFilter[] = fields.flatMap((field) => {
    const uniqDataValues = uniq(data.flatMap((d) => d[field] ?? []))
    const filter = getFieldFilter(field, uniqDataValues, getFieldFilterParams)
    if (!filter) {
      return []
    }
    const cleanField = getFilterIdClean(field)
    return { ...filter, id: cleanField, label: filter.label || cleanField }
  })
  return filters
}

export const getDatasetFilters = (
  data: ListedData | FeatureCollection,
  getFieldFilterParams = {} as GetFieldFilterParams
): DatasetFilter[] => {
  return Array.isArray(data)
    ? getDatasetFiltersFromList(data, getFieldFilterParams)
    : getDatasetFiltersFromGeojson(data, getFieldFilterParams)
}

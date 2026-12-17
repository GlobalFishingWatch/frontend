import type { MigramarFilterId, SupportedDatasetFilter } from '@globalfishingwatch/datasets-client'
import {
  MIGRAMAR_INDICATOR_FILTER_ID,
  MIGRAMAR_SPECIES_FILTER_ID,
} from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'

import type { MigramarData } from './migramar.types'
import {
  getMigramarAreaType,
  getMigramarIndicatorLabel,
  getMigramarRowValue,
  hasLevels,
  hasYearData,
  isInverseIndicator,
} from './migramar.utils'
import { getMigramarSpeciesOption } from './migramarSpeciesOption'

type MigramarFilters = NonNullable<UrlDataviewInstance['config']>['filters']

export const isMigramarFilter = (filter: SupportedDatasetFilter): filter is MigramarFilterId =>
  filter === MIGRAMAR_SPECIES_FILTER_ID || filter === MIGRAMAR_INDICATOR_FILTER_ID

/** Single selection filters store their value as a one item array */
const getFilterValue = (filters: MigramarFilters, id: string): string | undefined => {
  const value = filters?.[id]
  return (Array.isArray(value) ? value[0] : value) || undefined
}

/**
 * Species with data, and the indicators with data for the selected species: indicator options
 * depend on the species. An id missing from the options (unset, or an indicator the new species
 * lacks) selects nothing, which means all. With an areaType, only rows of areas of that type
 * count, so each map layer lists what it can show
 */
export function getMigramarSelection(
  data:
    | (Pick<MigramarData, 'rows' | 'species' | 'indicators'> & Partial<Pick<MigramarData, 'areas'>>)
    | null
    | undefined,
  filters: MigramarFilters,
  areaType?: string
) {
  const areaIdsOfType = areaType
    ? new Set(data?.areas?.filter((a) => a.type === areaType).map((a) => a.id))
    : undefined
  const rows = (data?.rows || []).filter(
    (r) => hasYearData(r) && (!areaIdsOfType || areaIdsOfType.has(r.area))
  )
  const speciesList = (data?.species || []).filter((s) => rows.some((r) => r.species === s.id))
  const speciesId = getFilterValue(filters, MIGRAMAR_SPECIES_FILTER_ID)
  const species = speciesList.find((s) => s.id === speciesId)
  const indicators = (data?.indicators || []).filter((ind) =>
    rows.some((r) => r.indicator === ind.id && r.species === species?.id)
  )
  const indicatorId = getFilterValue(filters, MIGRAMAR_INDICATOR_FILTER_ID)
  const indicator = indicators.find((ind) => ind.id === indicatorId)
  return { rows, speciesList, indicators, species, indicator }
}

export const getLayerMigramarSelection = (
  dataview: Pick<UrlDataviewInstance, 'config' | 'datasets'>,
  data: MigramarData | null | undefined
) =>
  getMigramarSelection(
    data,
    dataview.config?.filters,
    getMigramarAreaType(dataview.datasets?.map((d) => d.id))
  )

/** Filter options of a Migramar layer, like ports: the spreadsheet is the source, not the dataset */
export function getMigramarFilterOptions(
  dataview: Pick<UrlDataviewInstance, 'config' | 'datasets'>,
  filter: MigramarFilterId,
  data: MigramarData | null | undefined,
  language: string
) {
  const { speciesList, indicators } = getLayerMigramarSelection(dataview, data)
  if (filter === MIGRAMAR_SPECIES_FILTER_ID) {
    return speciesList
      .map((s) => getMigramarSpeciesOption(s, language))
      .sort((a, b) => a.labelString.localeCompare(b.labelString))
  }
  return indicators
    .map((ind) => ({ id: ind.id, label: getMigramarIndicatorLabel(ind, language) }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

export type MigramarSelection = ReturnType<typeof getMigramarSelection>

/** Category legend and colours only make sense when the selected rows have P10-P75 thresholds */
export const hasMigramarSelectionLevels = ({ rows, species, indicator }: MigramarSelection) =>
  rows.some((r) => r.species === species?.id && r.indicator === indicator?.id && hasLevels(r))

/** Latest value of an area up to endYear for a layer selection; null without one */
export function getMigramarAreaValue(
  { rows, species, indicator }: MigramarSelection,
  area: string,
  endYear: number
) {
  if (!species || !indicator) return null
  const row = rows.find(
    (r) => r.area === area && r.species === species.id && r.indicator === indicator.id
  )
  const value = row && getMigramarRowValue(row, endYear, isInverseIndicator(indicator))
  return value ? { species, indicator, value } : null
}

export type MigramarAreaInfo = NonNullable<ReturnType<typeof getMigramarAreaValue>>

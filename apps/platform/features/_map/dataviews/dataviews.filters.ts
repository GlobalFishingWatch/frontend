import { intersection, uniq } from 'es-toolkit'

import type {
  Dataset,
  DatasetFilterOperation,
  DatasetFilterType,
  Dataview,
  FilterOperator,
  VesselIdentitySourceEnum,
} from '@globalfishingwatch/api-types'
import { DatasetTypes, DataviewCategory, INCLUDE_FILTER_ID } from '@globalfishingwatch/api-types'
import type { SupportedDatasetFilter } from '@globalfishingwatch/datasets-client'
import {
  datasetHasFilter,
  datasetHasFilterAllowed,
  getDatasetFilterItem,
  getDatasetFiltersAllowed,
  getDatasetSource,
  MIGRAMAR_SPECIES_FILTER_ID,
} from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { MultiSelectOption } from '@globalfishingwatch/ui-components'

import { getActiveDatasetsInDataview } from 'features/_map/datasets/datasets.utils'
import i18n, { t } from 'features/i18n/i18n'
import { formatI18nNumber } from 'features/i18n/i18nNumber.utils'
import { getMigramarFilterOptions, isMigramarFilter } from 'features/migramar/migramar.filters'
import type { MigramarData } from 'features/migramar/migramar.types'
import { getFlags, getFlagsByIds } from 'utils/flags'
import { formatInfoField, getVesselGearTypeLabel, getVesselShipTypeLabel } from 'utils/info'
import { getPorts, getPortsByIds } from 'utils/ports'
import { sortFields } from 'utils/shared'

import styles from 'features/_user/vessel-groups/VesselGroupModal.module.css'

export const VESSEL_GROUPS_MODAL_ID = 'vesselGroupsOpenModalId'

const EXPERIMENTAL_FIELDS_BY_FILTER: { [key in SupportedDatasetFilter]?: string[] } = {
  // encounter_type: ['FISHING-BUNKER', 'FISHING-FISHING', 'CARRIER-BUNKER'],
}

type FilterCompatibilityOperation = 'every' | 'some'
type FilterOriginParam = VesselIdentitySourceEnum | 'all'
export type GetFiltersInDataviewParams = {
  fieldsToInclude?: SupportedDatasetFilter[]
  vesselGroups?: MultiSelectOption[]
  /** source of the Migramar species and indicator options, from selectMigramarData */
  migramarData?: MigramarData | null
  compatibilityOperation?: FilterCompatibilityOperation
  filterOrigin?: FilterOriginParam
  isGuestUser?: boolean
}

export type DataviewWithFilters =
  UrlDataviewInstance | Pick<Dataview, 'category' | 'config' | 'datasets' | 'filtersConfig'>

export const getIncompatibleFilterSelection = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter
) => {
  return (dataview?.config?.datasets || [])?.flatMap((datasetId) => {
    const incompatibilityDict = dataview.filtersConfig?.incompatibility?.[datasetId]
    if (!incompatibilityDict?.length) {
      return []
    }
    return incompatibilityDict.filter(({ id, value, valueNot, disabled }) => {
      const selectedFilterValue = dataview.config?.filters?.[id]
      const isFilterValueNotSet =
        selectedFilterValue === undefined ||
        selectedFilterValue === null ||
        selectedFilterValue.length === 0
      if (value === 'undefined' && isFilterValueNotSet && valueNot === undefined) {
        return disabled.includes(filter)
      }

      const selectedFilterValues = Array.isArray(selectedFilterValue)
        ? selectedFilterValue
        : [selectedFilterValue]

      if (value !== undefined) {
        const matchedValue =
          selectedFilterValue?.length === 1 &&
          (selectedFilterValue?.includes(value) || selectedFilterValue?.includes(value.toString()))
        return matchedValue && disabled.includes(filter)
      }
      if (valueNot !== undefined) {
        const matchedValue = selectedFilterValue
          ? selectedFilterValues.some((f) => f !== value && f !== valueNot.toString())
          : true
        return matchedValue && disabled.includes(filter)
      }
      return false
    })
  })
}

export const isDataviewFilterSupported = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter
) => {
  const activeDatasets = dataview.config?.datasets
  const filtersSupported = dataview?.datasets
    ?.filter((dataset) => activeDatasets?.includes(dataset.id))
    .every((dataset) => {
      const filtersAllowed = getDatasetFiltersAllowed(dataset)
      const filterAllowed = filtersAllowed.includes(filter)
      const incompatibleSelection = getIncompatibleFilterSelection(dataview, filter)
      return filterAllowed && incompatibleSelection?.length === 0
    })
  return filtersSupported
}

const getDatasetI18nFilter = (dataset: Dataset, filter: SupportedDatasetFilter) => {
  return dataset?.i18n?.filters?.[filter]
}

export const getFilterLabel = (dataset: Dataset, filter: SupportedDatasetFilter) => {
  if (isMigramarFilter(filter)) {
    return filter === MIGRAMAR_SPECIES_FILTER_ID
      ? t((t) => t.analysis.migramar.species)
      : t((t) => t.analysis.migramar.indicator)
  }
  const datasetI18n = getDatasetI18nFilter(dataset, filter)
  if (datasetI18n && datasetI18n?.label) {
    const label = datasetI18n?.label
    if (label !== filter) {
      return label
    }
  }
  const vesselField = filter === 'ssvid' ? 'mmsi' : filter.replace(/^selfReportedInfo\./, '')
  if (i18n.exists(`vessel.${vesselField}`)) {
    const label = t((t) => (t.vessel as any)[vesselField] as string, {
      defaultValue: filter.toString(),
    })
    if (label !== filter) {
      return label
    }
  }
  return t((t) => (t.layer as any)[filter] as string, { defaultValue: filter.toString() })
}

export const getFilterEnumLabel = (
  dataset: Dataset,
  filter: SupportedDatasetFilter,
  filterKey: string
) => {
  const datasetI18n = getDatasetI18nFilter(dataset, filter)
  return datasetI18n?.enum?.[filterKey] || filterKey
}

const getSupportedFilterDatasets = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter
) => {
  const datasetsWithFiltersSupport = dataview?.datasets?.flatMap((dataset) => {
    const hasFilter = datasetHasFilter(dataset, filter)
    const hasFiltersAllowed = datasetHasFilterAllowed(dataset, filter)
    return hasFilter && hasFiltersAllowed ? dataset : []
  })
  return datasetsWithFiltersSupport
}

export const getNotSupportedFilterDatasets = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter
) => {
  const datasetsWithoutFiltersSupport = dataview?.datasets?.flatMap((dataset) => {
    const hasFilter = datasetHasFilter(dataset, filter)
    const datasetSelected = dataview.config?.datasets?.includes(dataset.id)
    if (!datasetSelected || hasFilter) {
      return []
    }
    return dataset
  })
  return datasetsWithoutFiltersSupport
}

const getInfoSource = (filterOrigin?: FilterOriginParam) =>
  filterOrigin === 'all' ? undefined : filterOrigin

const getCommonFilterTypeInDataview = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter,
  filterOrigin?: FilterOriginParam
) => {
  const activeDatasets = getActiveDatasetsInDataview(dataview as UrlDataviewInstance)
  const datasetFilters = activeDatasets
    ?.map((d) => getDatasetFilterItem(d, filter, getInfoSource(filterOrigin))?.type)
    .filter(Boolean)
  return datasetFilters?.[0]
}

type DataviewFilterSelection = {
  id: string
  label: any
  /** plain text for tags and placeholders when label is JSX */
  labelString?: string
}

export const getCommonFiltersInDataview = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter,
  {
    vesselGroups = [],
    migramarData,
    isGuestUser = true,
    compatibilityOperation = 'every',
    filterOrigin,
  } = {} as GetFiltersInDataviewParams
): DataviewFilterSelection[] => {
  const activeDatasets = getActiveDatasetsInDataview(dataview as UrlDataviewInstance)
  if (filter === 'flag') {
    return getFlags()
  } else if (filter === 'next_port_id') {
    // AIS events list AIS ports, VMS events VMS ports; a mixed selection lists them all
    const sources = uniq(activeDatasets?.map((d) => getDatasetSource(d.id)) || [])
    return getPorts(sources.length === 1 ? sources[0] : undefined)
  } else if (isMigramarFilter(filter)) {
    // indicator options depend on the selected species, so they are read from the dataview
    return getMigramarFilterOptions(dataview, filter, migramarData, i18n.language)
  } else if (filter === 'vessel-groups') {
    if (activeDatasets?.every((d) => getDatasetFiltersAllowed(d)?.includes(filter))) {
      if (isGuestUser) {
        return vesselGroups
      }
      const addNewGroup = {
        id: VESSEL_GROUPS_MODAL_ID,
        label: t((t) => t.vesselGroup.createNewGroup),
        disableSelection: true,
        className: styles.openModalLink,
      } as MultiSelectOption
      return [addNewGroup, ...vesselGroups]
    }
    return []
  }
  const filterType = getCommonFilterTypeInDataview(dataview, filter, filterOrigin)
  let filterFields = (activeDatasets || [])?.map((d) => {
    const filterConfig = getDatasetFilterItem(d, filter, getInfoSource(filterOrigin))
    const filterEnum = filterConfig?.enum || []
    return Array.isArray(filterEnum)
      ? filterEnum.filter((e) => e !== null && e !== undefined)
      : filterEnum
  })
  if (filterType === 'number' || filterType === 'range') {
    const filterConfig = getDatasetFilterItem(activeDatasets?.[0] as Dataset, filter)
    if (filterConfig && filterConfig.min && filterConfig.max) {
      filterFields = [[filterConfig?.min?.toString(), filterConfig?.max?.toString()]]
    }
  }
  const cleanFilterFields =
    compatibilityOperation === 'every'
      ? filterFields
          .slice(1)
          .reduce<(string | number | boolean)[]>(
            (acc, arr) => intersection(acc, arr),
            filterFields[0] ?? []
          )
      : uniq(filterFields.flat())
  const activeDataset = activeDatasets?.[0] as Dataset
  let commonFilters = filterFields
    ? cleanFilterFields.map((field) => {
        let label =
          filterType === 'range' || filterType === 'number'
            ? field
            : getFilterEnumLabel(activeDataset, filter, field.toString())
        if (EXPERIMENTAL_FIELDS_BY_FILTER[filter]?.includes(field as string)) {
          label += ' (Experimental)'
        }
        if (label === field) {
          const isShiptypeEventsFilter =
            // workaround needed because events datasets are using `type` as filter inestead of vessel_type like presence
            activeDatasets?.some((dataset) => dataset.id?.includes('events')) && filter === 'type'
          if (filter === 'geartypes' || filter === 'geartype') {
            // There is an fixed list of gearTypes independant of the dataset
            label = getVesselGearTypeLabel({ geartypes: field as string })
          } else if (isShiptypeEventsFilter || filter === 'vessel_type' || filter === 'shiptypes') {
            label = getVesselShipTypeLabel({ shiptypes: field as string })
          } else if (filter === 'fleet_code') {
            // Dataset i18n wins when present; otherwise reuse the vessel profile's vessel.fleetCodes
            label = formatInfoField(field.toString(), 'fleetCode') as string
          } else if (
            dataview.category !== DataviewCategory.Context &&
            filter !== 'vessel_id' &&
            filter !== 'speed' &&
            filter !== 'encounter_type'
          ) {
            const fallbackValue = typeof field === 'string' ? field : (field || '').toString()
            label = t((t) => (t.vessel as any)?.[filter]?.[field as string], {
              defaultValue: fallbackValue,
            })
          }
        }
        return { id: field?.toString(), label: label as string }
      })
    : []

  if (filter === 'encounter_type') {
    commonFilters = commonFilters.filter((field, index, self) => {
      const [first, second] = field.id.split('-')
      const reverseId = `${second}-${first}`
      const isReverse = !self.some((f, i) => i < index && f.id === reverseId)
      return isReverse
    })
  }

  if (filter === 'depth') {
    return commonFilters
  }

  return commonFilters.sort(sortFields)
}

const getFilterOptionsSelectedInDataview = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter,
  options: ReturnType<typeof getCommonFiltersInDataview>
) => {
  const filterType = getCommonFilterTypeInDataview(dataview, filter)
  if (filter === 'flag') {
    return getFlagsByIds(dataview.config?.filters?.flag || [])
  }
  if (filterType === 'range' && dataview.config?.filters?.[filter]) {
    return dataview.config?.filters?.[filter]?.map((o: string) => [
      {
        id: o.toString(),
        label: o.toString(),
      },
    ])
  }
  if (filter === 'visibleValues') {
    const { minVisibleValue, maxVisibleValue } = dataview.config || {}
    if (minVisibleValue === undefined && maxVisibleValue === undefined) {
      return []
    }
    // Activity and detections are counts and hours, so the decimals the ckmeans ramp breaks
    // carry are noise. Environmental and user-uploaded units can be genuinely fractional
    // (a gridded presence layer runs 0-0.5), so those keep them.
    const keepsDecimals =
      dataview.category === DataviewCategory.Environment ||
      dataview.category === DataviewCategory.User
    const format = (value: number) =>
      formatI18nNumber(keepsDecimals ? value : Math.round(value)) as string
    // The deck layers compare inclusively, hence ≥ / ≤ rather than > / <.
    // Only a bound actually present in the config gets a tag: environmental datasets do carry a
    // static range, and the unset side used to fall back to it, but since the legend brush landed
    // that rendered an untouched handle as a filter nobody applied
    return [
      ...(minVisibleValue !== undefined
        ? [{ id: `min-${minVisibleValue}`, label: `≥ ${format(minVisibleValue)}` }]
        : []),
      ...(maxVisibleValue !== undefined
        ? [{ id: `max-${maxVisibleValue}`, label: `≤ ${format(maxVisibleValue)}` }]
        : []),
    ]
  }

  if (filter === 'next_port_id' && dataview.config?.filters?.next_port_id) {
    const ports = getPortsByIds(dataview.config?.filters?.next_port_id || [])
    if (ports.length) {
      return ports
    }
    const nextPortIds = Array.isArray(dataview.config?.filters?.next_port_id)
      ? dataview.config?.filters?.next_port_id
      : [dataview.config?.filters?.next_port_id]
    return nextPortIds.map((id) => ({ id, label: id }))
  }

  return options?.filter((option) => {
    const filterValues = dataview.config?.filters?.[filter] as string | string[]
    return Array.isArray(filterValues)
      ? filterValues.map((f) => f.toString()).includes(option.id)
      : filterValues?.toString() === option.id
  })
}

export const getFiltersSelectedInDataview = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter,
  params = {} as Pick<GetFiltersInDataviewParams, 'vesselGroups' | 'migramarData' | 'isGuestUser'>
) => {
  const options = getCommonFiltersInDataview(dataview, filter, params)
  const optionsSelected = getFilterOptionsSelectedInDataview(dataview, filter, options)
  return optionsSelected
}

export const getFilterOperationInDataview = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter
) => {
  if (
    isMigramarFilter(filter) ||
    filter === 'neural_vessel_type' ||
    dataview.category === DataviewCategory.Context
  ) {
    return
  }
  return dataview.config?.filterOperators?.[filter] || INCLUDE_FILTER_ID
}

export const getFilterUnitInDataview = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter
) => {
  return getDatasetFilterItem(dataview.datasets?.[0] as Dataset, filter)?.unit
}

const getIsFilterSingleSelection = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter
) => {
  const filterConfig = getDatasetFilterItem(dataview.datasets?.[0] as Dataset, filter)
  return filterConfig?.singleSelection
}

const getFilterOperation = (dataview: DataviewWithFilters, filter: SupportedDatasetFilter) => {
  const filterConfig = getDatasetFilterItem(dataview.datasets?.[0] as Dataset, filter)
  return filterConfig?.operation
}
export type DataviewFilterConfig = {
  type: DatasetFilterType
  id: SupportedDatasetFilter
  label: string
  disabled: boolean
  options: ReturnType<typeof getCommonFiltersInDataview>
  optionsSelected: ReturnType<typeof getCommonFiltersInDataview>
  unit?: string
  operation?: DatasetFilterOperation
  filterOperator: FilterOperator
  singleSelection?: boolean
}

export const getDataviewFilterConfig = (
  dataview: DataviewWithFilters,
  filter: SupportedDatasetFilter,
  {
    vesselGroups = [],
    migramarData,
    compatibilityOperation = 'every',
    filterOrigin,
    isGuestUser,
  } = {} as GetFiltersInDataviewParams
): DataviewFilterConfig => {
  const options = getCommonFiltersInDataview(dataview, filter, {
    vesselGroups,
    migramarData,
    compatibilityOperation,
    filterOrigin,
    isGuestUser,
  })
  const type = getCommonFilterTypeInDataview(dataview, filter, filterOrigin) as DatasetFilterType
  const singleSelection = getIsFilterSingleSelection(dataview, filter)
  const operation = getFilterOperation(dataview, filter) as DatasetFilterOperation
  const filterOperator = getFilterOperationInDataview(dataview, filter) as FilterOperator
  const optionsSelected = getFilterOptionsSelectedInDataview(dataview, filter, options)
  const unit = getFilterUnitInDataview(dataview, filter)
  const datasetsWithFilter = getSupportedFilterDatasets(dataview, filter)?.map((d) => d.id)
  const activeDatasets = getActiveDatasetsInDataview(dataview as UrlDataviewInstance)?.map(
    (d) => d.id
  )
  const hasDatasetsWithFilter =
    compatibilityOperation === 'some'
      ? activeDatasets?.some((d) => (datasetsWithFilter as string[]).includes(d))
      : activeDatasets?.every((d) => (datasetsWithFilter as string[]).includes(d))

  const incompatibleFilterSelection = getIncompatibleFilterSelection(dataview, filter)
  const hasIncompatibleFilterSelection =
    incompatibleFilterSelection !== undefined && incompatibleFilterSelection?.length > 0
  const disabled = !hasDatasetsWithFilter || hasIncompatibleFilterSelection
  const activeDataset = getActiveDatasetsInDataview(dataview as UrlDataviewInstance)?.[0] as Dataset
  const label = getFilterLabel(activeDataset, filter)

  return {
    id: filter,
    label,
    unit,
    disabled,
    options,
    optionsSelected,
    type,
    operation,
    filterOperator,
    singleSelection,
  }
}

export const getFiltersInDataview = (
  dataview: DataviewWithFilters,
  { vesselGroups, migramarData, fieldsToInclude, isGuestUser } = {} as GetFiltersInDataviewParams
): { filtersAllowed: DataviewFilterConfig[]; filtersDisabled: DataviewFilterConfig[] } => {
  let fieldsIds = uniq(
    dataview.datasets?.flatMap((dataset) => getDatasetFiltersAllowed(dataset)) || []
  ) as SupportedDatasetFilter[]
  if (fieldsToInclude?.length) {
    fieldsIds = fieldsIds.filter((f) => fieldsToInclude.includes(f))
  }
  if (dataview.datasets?.some((t) => t.type === DatasetTypes.Fourwings)) {
    // This filter avoids to show the selector for the vessel ids in fourwings layers
    fieldsIds = fieldsIds.filter((f) => f !== 'vessel_id')
  }
  if (dataview.category === DataviewCategory.VesselGroups) {
    // The group is what the layer shows, changing it here would leave the layer without its group
    fieldsIds = fieldsIds.filter((f) => f !== 'vessel-groups')
  }

  const fieldsOrder = dataview.filtersConfig?.order as SupportedDatasetFilter[]
  const fieldsAllowed = fieldsIds.filter((f) => isDataviewFilterSupported(dataview, f))
  const fieldsDisabled = fieldsIds.filter((f) => !isDataviewFilterSupported(dataview, f))
  const fieldsAllowedOrdered =
    fieldsOrder && fieldsOrder.length > 0
      ? fieldsAllowed.sort((a, b) => {
          const aIndex = fieldsOrder.findIndex((f) => f === a)
          const bIndex = fieldsOrder.findIndex((f) => f === b)
          return aIndex - bIndex
        })
      : fieldsAllowed
  const filtersAllowed = fieldsAllowedOrdered.map((id) => {
    return getDataviewFilterConfig(dataview, id, {
      vesselGroups,
      migramarData,
      isGuestUser,
      compatibilityOperation: id === 'speed' || id === 'elevation' ? 'some' : 'every',
    })
  })
  const filtersDisabled = fieldsDisabled.map((id) => {
    return getDataviewFilterConfig(dataview, id, {
      vesselGroups,
      migramarData,
      isGuestUser,
      compatibilityOperation: id === 'speed' || id === 'elevation' ? 'some' : 'every',
    })
  })
  return {
    filtersAllowed,
    filtersDisabled,
  }
}

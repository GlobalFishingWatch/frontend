import { Fragment, useCallback, useMemo } from 'react'
import cx from 'classnames'

import type { FilterOperator } from '@globalfishingwatch/api-types'
import { EXCLUDE_FILTER_ID, INCLUDE_FILTER_ID } from '@globalfishingwatch/api-types'
import {
  MIGRAMAR_INDICATOR_FILTER_ID,
  MIGRAMAR_SPECIES_FILTER_ID,
  type SupportedDatasetFilter,
} from '@globalfishingwatch/datasets-client'
import { getOperationLabel } from '@globalfishingwatch/dataviews-client'
import { BATHYMETRY_DEPTH_GROUPS } from '@globalfishingwatch/deck-layers/config'
import type {
  ChoiceOption,
  MultiSelectOption,
  SliderRangeValues,
} from '@globalfishingwatch/ui-components'
import {
  Choice,
  MultiSelect,
  Select,
  Slider,
  SliderRange,
  Tooltip,
} from '@globalfishingwatch/ui-components'
import { getLayerSchemaFilterTestId } from '@platform/config/selectors/map'

import type { DataviewFilterConfig } from 'features/_map/dataviews/dataviews.filters'
import type { OnSelectFilterArgs } from 'features/_map/workspace/shared/LayerFilters.utils'
import {
  getFilterLabelById,
  getFilterValueTransform,
  getLabelWithUnit,
  getSchemaValueRounded,
  showSchemaFilter,
} from 'features/_map/workspace/shared/LayerSchemaFilter.utils'
import { t } from 'features/i18n/i18n'
import { getPlaceholderBySelections } from 'features/i18n/utils'

import styles from './LayerFilters.module.css'

type LayerSchemaFilterProps = {
  schemaFilter: DataviewFilterConfig
  onSelect: (args: OnSelectFilterArgs) => void
  onSelectOperation: (filterKey: string, filterOperator: FilterOperator) => void
  onIsOpenChange?: (open: boolean) => void
  onRemove: (filterKey: string, selection: MultiSelectOption[]) => void
  onClean: (filterKey: string) => void
}

type TransformationUnit = 'minutes' | 'hours' | 'km'

const EXPERIMENTAL_FILTERS: DataviewFilterConfig['id'][] = ['matched', 'neural_vessel_type']

type Transformation = {
  in?: (v: any) => number
  out?: (v: any) => number
  getLabel: () => string
}

const VALUE_TRANSFORMATIONS_BY_UNIT: Record<TransformationUnit, Transformation> = {
  minutes: {
    in: (v) => parseFloat(v) / 60,
    out: (v) => parseFloat(v) * 60,
    getLabel: () => t((t) => t.common.hours),
  },
  hours: {
    in: (v) => parseInt(v),
    out: (v) => parseInt(v),
    getLabel: () => t((t) => t.common.hours),
  },
  km: {
    getLabel: () => t((t) => t.common.km),
  },
}

const getValueByUnit = (
  value: string | number,
  { unit, id, transformDirection = 'in' } = {} as {
    unit?: string
    id?: DataviewFilterConfig['id']
    transformDirection?: 'in' | 'out'
  }
): number => {
  const transformConfig =
    getFilterValueTransform(id) || VALUE_TRANSFORMATIONS_BY_UNIT[unit as TransformationUnit]
  if (transformConfig?.[transformDirection]) {
    return transformConfig[transformDirection](value)
  }
  if (typeof value === 'number') return value
  return parseFloat(value)
}

const getFilterOperatorOptions = () => {
  return [
    {
      id: INCLUDE_FILTER_ID,
      label: t((t) => t.common.include),
    },
    {
      id: EXCLUDE_FILTER_ID,
      label: t((t) => t.common.exclude),
    },
  ] as ChoiceOption[]
}

const getSliderConfigBySchema = (schemaFilter: DataviewFilterConfig) => {
  const schemaMin =
    getValueByUnit(schemaFilter.options?.[0]?.id, {
      unit: schemaFilter.unit,
      id: schemaFilter.id,
    }) ?? 0
  const schemaMaxValue =
    schemaFilter.options.length === 2
      ? schemaFilter.options?.[1]?.id
      : schemaFilter.options?.[schemaFilter.options.length - 1]?.id
  const schemaMax =
    getValueByUnit(schemaMaxValue, { unit: schemaFilter.unit, id: schemaFilter.id }) ?? 1
  const supportsRounding = Math.abs(schemaMax - schemaMin) > 1
  const min = supportsRounding ? getSchemaValueRounded(schemaMin) : schemaMin
  const max = supportsRounding ? getSchemaValueRounded(schemaMax) : schemaMax
  if (min > max) {
    return {
      steps: [max, min],
      min: max,
      max: min,
    }
  }
  return {
    steps: [min, max],
    min,
    max,
  }
}

const getRangeLimitsBySchema = (schemaFilter: DataviewFilterConfig): number[] => {
  const { options, unit } = schemaFilter
  const optionValues = options
    .map(({ id }) => getValueByUnit(id, { unit, id: schemaFilter.id }))
    .sort((a, b) => a - b)

  if (optionValues.length === 1) {
    return optionValues
  }

  const min = optionValues[0]
  const max = optionValues[optionValues.length - 1]
  const supportsRounding = Math.abs(max - min) > 1

  return [
    supportsRounding ? getSchemaValueRounded(min) : min,
    supportsRounding ? getSchemaValueRounded(max) : max,
  ]
}

const getRangeBySchema = (schemaFilter: DataviewFilterConfig): number[] => {
  const { options, optionsSelected, unit } = schemaFilter
  const optionValues = options
    .map(({ id }) => getValueByUnit(id, { unit, id: schemaFilter.id }))
    .sort((a, b) => a - b)
  const { min, max } = getSliderConfigBySchema(schemaFilter)
  const rangeValues =
    optionsSelected?.length > 0
      ? optionsSelected
          .map((option) => {
            const value = Array.isArray(option) ? parseFloat(option[0].id) : parseFloat(option.id)
            return getValueByUnit(value, { unit, id: schemaFilter.id })
          })
          .sort((a, b) => a - b)
      : optionValues

  if (schemaFilter.type === 'number' || optionValues.length === 1) {
    return rangeValues
  }
  const minValue = rangeValues[0] < min ? min : rangeValues[0]
  const maxValue =
    rangeValues[rangeValues.length - 1] > max ? max : rangeValues[rangeValues.length - 1]
  const supportsRounding = Math.abs(maxValue - minValue) > 1
  const values = [
    supportsRounding ? getSchemaValueRounded(minValue) : minValue,
    supportsRounding ? getSchemaValueRounded(maxValue) : maxValue,
  ]

  if (values[0] > values[1]) {
    return [values[1], values[0]]
  }

  return values
}

const UNSORTED_FILTERS: SupportedDatasetFilter[] = [
  'speed',
  'elevation',
  'vessel-groups',
  'depth',
  MIGRAMAR_SPECIES_FILTER_ID,
  MIGRAMAR_INDICATOR_FILTER_ID,
]

const getDepthOptionsWithHeaders = (options: MultiSelectOption[]): MultiSelectOption[] => {
  const isGroup = (option: MultiSelectOption) => Object.hasOwn(BATHYMETRY_DEPTH_GROUPS, option.id)
  const getHeader = (id: string, label: string): MultiSelectOption => ({
    id,
    label,
    disableSelection: true,
    className: styles.optionsGroupHeader,
    height: 28,
  })
  return [
    getHeader(
      'depth-groups-header',
      t((t) => t.layer.depthLineGroups)
    ),
    ...options.filter(isGroup),
    getHeader(
      'depth-single-header',
      t((t) => t.layer.depthSingleLines)
    ),
    ...options.filter((option) => !isGroup(option)),
  ]
}

function LayerSchemaFilter({
  schemaFilter,
  onSelect,
  onRemove,
  onClean,
  onIsOpenChange,
  onSelectOperation,
}: LayerSchemaFilterProps) {
  const {
    id,
    label,
    type,
    disabled,
    options,
    optionsSelected,
    filterOperator,
    unit,
    singleSelection,
  } = schemaFilter
  const sortedOptions = useMemo(() => {
    if (UNSORTED_FILTERS.includes(id) || type === 'range') return options
    return options.sort((a, b) => a.label.localeCompare(b.label))
  }, [id, options, type])

  const onSliderChange = useCallback(
    (rangeSelected: SliderRangeValues | number) => {
      const filterRange = getRangeLimitsBySchema(schemaFilter)
      if (Array.isArray(rangeSelected)) {
        if (rangeSelected[0] === filterRange[0] && rangeSelected[1] === filterRange[1]) {
          onClean(id)
        } else if (rangeSelected.length === 1 && !Number.isNaN(rangeSelected[0])) {
          const selection = getValueByUnit(rangeSelected[0], {
            unit,
            id,
            transformDirection: 'out',
          })
          onSelect({ filterKey: id, selection, singleValue: true })
        } else {
          const selection = rangeSelected
            .map((range: number) => getValueByUnit(range, { unit, id, transformDirection: 'out' }))
            .sort((a, b) => a - b)
            .map((value) => ({
              // This id ideally would be a number but as the url parser always consider number as arrays
              // TODO: find a way to identify when a filter is a range so we can parse properly
              id: value.toString(),
              label: value.toString(),
            }))
          onSelect({ filterKey: id, selection })
        }
      } else {
        if (rangeSelected === filterRange[0]) {
          onClean(id)
        } else {
          onSelect({ filterKey: id, selection: rangeSelected, singleValue: type === 'number' })
        }
      }
    },
    [id, onClean, onSelect, schemaFilter, type, unit]
  )

  if (!showSchemaFilter(schemaFilter)) {
    return null
  }

  if (type === 'range') {
    const values = getRangeBySchema(schemaFilter)
    return (
      <div className={styles.rangeContainer}>
        <SliderRange
          thumbsSize="mini"
          range={values}
          className={cx(styles.multiSelect, styles.range)}
          initialRange={values}
          step={unit === 'hours' ? 1 : undefined}
          histogram={id === 'radiance'}
          onCleanClick={() => onClean(id)}
          label={getLabelWithUnit(getFilterLabelById(id, label), unit)}
          config={getSliderConfigBySchema(schemaFilter)}
          onChange={onSliderChange}
          showInputs
        />
      </div>
    )
  }

  if (type === 'number') {
    const initialValue = getValueByUnit(getRangeBySchema(schemaFilter)[0], { unit, id })
    const minValue = getValueByUnit(getRangeLimitsBySchema(schemaFilter)[0], { unit, id })
    const operationLabel = getOperationLabel(schemaFilter.operation)
    const maxValue = getValueByUnit(getRangeLimitsBySchema(schemaFilter)[1], { unit, id })
    return (
      <Slider
        className={styles.multiSelect}
        initialValue={initialValue}
        label={getLabelWithUnit(getFilterLabelById(id, label), unit)}
        operationLabel={operationLabel}
        config={{
          steps: [minValue, maxValue],
          min: minValue,
          max: maxValue,
        }}
        onChange={onSliderChange}
      />
    )
  }

  if (type === 'boolean') {
    return (
      <Fragment>
        <Tooltip
          content={EXPERIMENTAL_FILTERS.includes(id) ? t((t) => t.common.experimentalTooltip) : ''}
        >
          <label className={cx(styles.labelWithExperimental, 'experimental')}>
            {getLabelWithUnit(label, unit)}
          </label>
        </Tooltip>
        <Select
          key={id}
          disabled={disabled}
          placeholder={getPlaceholderBySelections({
            selection: optionsSelected.map(({ id }) => id),
            options,
          })}
          options={sortedOptions}
          selectedOption={optionsSelected?.[0]}
          containerClassName={cx(styles.multiSelect, {
            [styles.withLabel]: EXPERIMENTAL_FILTERS.includes(id),
          })}
          onSelect={(selection) => onSelect({ filterKey: id, selection: [selection] })}
          onRemove={() => onRemove(id, [])}
          onCleanClick={() => onClean(id)}
        />
      </Fragment>
    )
  }

  return (
    <div className={cx(styles.relative, styles.multiSelect)}>
      <div
        className={cx(styles.labelContainer, {
          experimentalLabel: EXPERIMENTAL_FILTERS.includes(id),
        })}
      >
        <label>{getLabelWithUnit(label, unit)}</label>
        {filterOperator && (
          <Choice
            size="tiny"
            options={getFilterOperatorOptions()}
            activeOption={filterOperator}
            onSelect={(option) => onSelectOperation(id, option.id as FilterOperator)}
          />
        )}
      </div>
      {singleSelection ? (
        <Select
          key={id}
          disabled={disabled}
          placeholder={getPlaceholderBySelections({
            selection: optionsSelected.map(({ id }) => id),
            options,
            filterOperator,
          })}
          options={sortedOptions}
          selectedOption={optionsSelected[0]}
          labelContainerClassName={styles.labelContainer}
          onSelect={(selection) => onSelect({ filterKey: id, selection, singleValue: true })}
          onCleanClick={() => onClean(id)}
        />
      ) : (
        <MultiSelect
          key={id}
          testId={getLayerSchemaFilterTestId(id)}
          disabled={disabled}
          placeholder={getPlaceholderBySelections({
            selection: optionsSelected.map(({ id }) => id),
            options,
            filterOperator,
          })}
          options={id === 'depth' ? getDepthOptionsWithHeaders(options) : options}
          selectedOptions={optionsSelected}
          onSelect={(selection) => onSelect({ filterKey: id, selection })}
          labelContainerClassName={styles.labelContainer}
          onRemove={(selection, rest) => onRemove(id, rest)}
          onIsOpenChange={onIsOpenChange}
          onCleanClick={() => onClean(id)}
        />
      )}
    </div>
  )
}

export default LayerSchemaFilter

import type { FilterOperator } from '@globalfishingwatch/api-types'
import { EXCLUDE_FILTER_ID } from '@globalfishingwatch/api-types'
import type { MultiSelectOption } from '@globalfishingwatch/ui-components/multi-select'

import { getDatasetLabel } from 'features/_map/datasets/datasets.utils'

import { t } from './i18n'

type PlaceholderBySelectionParams = {
  selection?: string | string[]
  options?: MultiSelectOption[]
  filterOperator?: FilterOperator
}
export const getPlaceholderBySelections = ({
  selection,
  options,
  filterOperator,
}: PlaceholderBySelectionParams): string => {
  if (!selection?.length) {
    return filterOperator === EXCLUDE_FILTER_ID
      ? t((t) => t.selects.noneSelected)
      : t((t) => t.selects.allSelected)
  }
  const isSelectionArray = Array.isArray(selection)
  const optionSelected = options?.filter((o) =>
    isSelectionArray ? selection.includes(o.id) : o.id === selection
  )
  const placeholder =
    isSelectionArray && selection.length > 1
      ? `${selection.length} ${t((t) => t.selects.selected)}`
      : ((optionSelected?.[0] as { labelString?: string } | undefined)?.labelString ??
        optionSelected?.[0]?.label)

  if (typeof placeholder === 'string') {
    return placeholder
  }
  // Otherwise we are using the DatasetLabelComponent
  return getDatasetLabel(placeholder?.props.dataset)
}

export const joinTranslatedList = (list: string[], condition: 'or' | 'and' = 'or') => {
  return list.reduce(function (acc, el, i) {
    return (
      acc +
      (i === list.length - 1
        ? ` ${t((t) => t.common[condition], { defaultValue: condition })} `
        : ', ') +
      el
    )
  })
}

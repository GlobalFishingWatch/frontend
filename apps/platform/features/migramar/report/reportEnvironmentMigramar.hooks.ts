import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'

import {
  MIGRAMAR_INDICATOR_FILTER_ID,
  MIGRAMAR_SPECIES_FILTER_ID,
} from '@globalfishingwatch/datasets-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'

import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import { getMigramarSelection } from 'features/migramar/migramar.filters'
import {
  selectReportMigramarAreaId,
  selectReportMigramarDataview,
  selectReportMigramarGraph,
  selectReportMigramarSelection,
} from 'features/migramar/migramar.selectors'
import { selectMigramarData, selectMigramarStatus } from 'features/migramar/migramar.slice'
import type { MigramarIndicator } from 'features/migramar/migramar.types'
import { getMigramarIndicatorLabel } from 'features/migramar/migramar.utils'
import { getMigramarSpeciesOption } from 'features/migramar/migramarSpeciesOption'
import { AsyncReducerStatus } from 'utils/async-slice'

/** Report graph of the area; its species and indicator are the filters of the area's map layer */
export function useMigramar() {
  const { i18n } = useTranslation()
  const { upsertDataviewInstance } = useDataviewInstancesConnect()
  const status = useSelector(selectMigramarStatus)
  const data = useSelector(selectMigramarData)
  const dataview = useSelector(selectReportMigramarDataview)
  const areaId = useSelector(selectReportMigramarAreaId)
  const selection = useSelector(selectReportMigramarSelection)
  const { row, dispersionType, model, analyses } = useSelector(selectReportMigramarGraph)
  const { speciesList, indicators, species, indicator } = selection
  const filters = dataview?.config?.filters

  const updateFilters = (update: Record<string, string[]>) => {
    if (!dataview) return
    upsertDataviewInstance({ id: dataview.id, config: { filters: { ...filters, ...update } } })
  }
  // An indicator the new species lacks would leave the graph empty: pick its first one instead
  const selectSpecies = (option: SelectOption) => {
    const speciesFilter = { [MIGRAMAR_SPECIES_FILTER_ID]: [option.id as string] }
    const next = getMigramarSelection(
      { rows: selection.rows, species: speciesList, indicators: data?.indicators || [] },
      { ...filters, ...speciesFilter }
    )
    updateFilters({
      ...speciesFilter,
      ...(!next.indicator &&
        next.indicators[0] && { [MIGRAMAR_INDICATOR_FILTER_ID]: [next.indicators[0].id] }),
    })
  }
  const selectIndicator = (option: SelectOption) =>
    updateFilters({ [MIGRAMAR_INDICATOR_FILTER_ID]: [option.id as string] })

  const toIndicatorOption = (ind: MigramarIndicator): SelectOption => ({
    id: ind.id,
    label: getMigramarIndicatorLabel(ind, i18n.language),
  })

  return {
    speciesOptions: speciesList.map((s) => getMigramarSpeciesOption(s, i18n.language)),
    indicatorOptions: indicators.map(toIndicatorOption),
    effectiveSpecies: species && getMigramarSpeciesOption(species, i18n.language),
    effectiveIndicator: indicator && toIndicatorOption(indicator),
    selectSpecies,
    selectIndicator,
    graphData: row,
    indicatorData: indicator,
    dispersionTypeData: dispersionType,
    models: analyses,
    modelData: model,
    migramarDataviewId: dataview?.id,
    // the report area loads apart from the spreadsheet; without it every area looks empty
    loading: !areaId || status === AsyncReducerStatus.Idle || status === AsyncReducerStatus.Loading,
  }
}

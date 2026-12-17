import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'

import {
  MIGRAMAR_INDICATOR_FILTER_ID,
  MIGRAMAR_SPECIES_FILTER_ID,
} from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'

import { PATH_BASENAME } from 'data/map/config'
import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import { selectReportDatasetId } from 'features/_reports/reports.current.selectors'
import { useMigramarData } from 'features/migramar/migramar.data'
import { getMigramarSelection } from 'features/migramar/migramar.filters'
import type { MigramarAnalysis, MigramarRow } from 'features/migramar/migramar.types'
import {
  getMigramarIndicatorLabel,
  isMigramarDataview,
  PREDICTED_ANALYSIS_ID,
} from 'features/migramar/migramar.utils'
import { getMigramarSpeciesOption } from 'features/migramar/migramarSpeciesOption'

export type RowModel = Pick<MigramarAnalysis, 'id'> & Partial<MigramarAnalysis>

/** Graph data of the report area; the species and indicator are the filters of its map layer */
export function useMigramar(areaId?: string) {
  const { i18n } = useTranslation()
  const { data, loading: dataLoading } = useMigramarData(true)

  const [rows, setRows] = useState<MigramarRow[]>([])
  // area id whose rows are loaded; differs from areaId while the report area or its rows load
  const [loadedAreaId, setLoadedAreaId] = useState<string | undefined>()

  const { upsertDataviewInstance } = useDataviewInstancesConnect()
  const dataviews = useSelector(selectDataviewInstancesResolved) as UrlDataviewInstance[]
  const reportDatasetIds = useSelector(selectReportDatasetId)?.split(',') || []
  const migramarDataviews = dataviews?.filter(isMigramarDataview) || []
  const migramarDataview =
    migramarDataviews.find((d) => d.datasets?.some((ds) => reportDatasetIds.includes(ds.id))) ||
    migramarDataviews[0]
  const filters = migramarDataview?.config?.filters

  useEffect(() => {
    if (!areaId) return
    const controller = new AbortController()
    fetch(`${PATH_BASENAME}/api/migramar/${encodeURIComponent(areaId)}`, {
      signal: controller.signal,
    })
      .then((res) => res.json())
      .then((data) => setRows(Array.isArray(data) ? data : []))
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedAreaId(areaId)
        }
      })
    return () => controller.abort()
  }, [areaId])

  const areaData = useMemo(
    () => ({ rows, species: data?.species || [], indicators: data?.indicators || [] }),
    [rows, data]
  )
  const { speciesList, indicators, species, indicator } = useMemo(
    () => getMigramarSelection(areaData, filters),
    [areaData, filters]
  )

  const updateFilters = (update: Record<string, string[]>) => {
    if (!migramarDataview) return
    upsertDataviewInstance({
      id: migramarDataview.id,
      config: { filters: { ...filters, ...update } },
    })
  }
  // An indicator the new species lacks would leave the graph empty: pick its first one instead
  const selectSpecies = (option: SelectOption) => {
    const next = getMigramarSelection(areaData, {
      ...filters,
      [MIGRAMAR_SPECIES_FILTER_ID]: [option.id as string],
    })
    updateFilters({
      [MIGRAMAR_SPECIES_FILTER_ID]: [option.id as string],
      ...(!next.indicator &&
        next.indicators[0] && { [MIGRAMAR_INDICATOR_FILTER_ID]: [next.indicators[0].id] }),
    })
  }
  const selectIndicator = (option: SelectOption) =>
    updateFilters({ [MIGRAMAR_INDICATOR_FILTER_ID]: [option.id as string] })

  const graphData = useMemo(
    () =>
      species && indicator
        ? rows.find((row) => row.species === species.id && row.indicator === indicator.id)
        : undefined,
    [rows, species, indicator]
  )

  const dispersionTypeData = data?.dispersionTypes.find(
    (type) => type.id === graphData?.dispersion_type?.trim()
  )
  const modelId = graphData?.model?.trim()
  const modelData: RowModel | undefined = modelId
    ? data?.models.find((model) => model.id === modelId) || { id: modelId }
    : undefined
  // A row can combine several analyses, e.g. `observado&predicho_por_modelo`. One missing from the
  // analysis tab still shows, as the raw id. The predicted one names its model, e.g. (GAMM)
  const rowModels: RowModel[] = (graphData?.analysis || '')
    .split('&')
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => {
      const analysis: RowModel = data?.analyses.find((a) => a.id === id) || { id }
      if (id !== PREDICTED_ANALYSIS_ID || !modelData) return analysis
      const suffix = (lang: 'en' | 'es') => modelData[`label_${lang}`] || modelData.id
      return {
        ...analysis,
        label_en: `${analysis.label_en || id} (${suffix('en')})`,
        label_es: `${analysis.label_es || id} (${suffix('es')})`,
        description_en: modelData.description_en,
        description_es: modelData.description_es,
      }
    })

  const toIndicatorOption = (ind: NonNullable<typeof indicator>): SelectOption => ({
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
    graphData,
    indicatorData: indicator,
    dispersionTypeData,
    models: rowModels,
    modelData,
    migramarDataviewId: migramarDataview?.id,
    loading: dataLoading || !areaId || loadedAreaId !== areaId,
  }
}

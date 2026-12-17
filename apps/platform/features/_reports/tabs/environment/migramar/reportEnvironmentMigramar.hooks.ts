import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'

import { PATH_BASENAME } from 'data/map/config'
import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import {
  getMigramarIndicatorUpdate,
  getMigramarSelection,
  getMigramarSpeciesUpdate,
  isMigramarDataview,
} from 'features/_map/workspace/environmental/migramar/migramar.hooks'
import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import { PREDICTED_ANALYSIS_ID } from 'features/_reports/tabs/environment/migramar/migramar.utils'
import type { MigramarRow } from 'routes/api/migramar/$areaId'
import type {
  MigramarAnalysis,
  MigramarDispersionType,
  MigramarIndicator,
  MigramarModel,
  MigramarSpecies,
} from 'routes/api/migramar/options'

// Stands in for the layer when it is not in the workspace; its selection is kept in local state
const LOCAL_MIGRAMAR_LAYER = { id: 'migramar-report' }

export type RowModel = Pick<MigramarAnalysis, 'id'> & Partial<MigramarAnalysis>

export function useMigramar(areaId?: string) {
  const { i18n } = useTranslation()

  const [species, setSpecies] = useState<MigramarSpecies[]>([])
  const [indicators, setIndicators] = useState<MigramarIndicator[]>([])
  const [dispersionTypes, setDispersionTypes] = useState<MigramarDispersionType[]>([])
  const [models, setModels] = useState<MigramarModel[]>([])
  const [analyses, setAnalyses] = useState<MigramarAnalysis[]>([])
  const [optionsLoading, setOptionsLoading] = useState(true)

  const [rows, setRows] = useState<MigramarRow[]>([])
  // area id whose rows are loaded; differs from areaId while the report area or its rows load
  const [loadedAreaId, setLoadedAreaId] = useState<string | undefined>()

  // The selection lives in the layer config; this is only used when the layer is not in the workspace
  const [localConfig, setLocalConfig] = useState<UrlDataviewInstance['config']>({})

  const { upsertDataviewInstance } = useDataviewInstancesConnect()
  const dataviews = useSelector(selectDataviewInstancesResolved) as UrlDataviewInstance[]
  const migramarDataview = dataviews?.find(isMigramarDataview)
  const config = migramarDataview ? migramarDataview.config : localConfig

  useEffect(() => {
    const controller = new AbortController()
    fetch(`${PATH_BASENAME}/api/migramar/options`, { signal: controller.signal })
      .then((res) => res.json())
      .then((data) => {
        setSpecies(data.species || [])
        setIndicators(data.indicators || [])
        setDispersionTypes(data.dispersionTypes || [])
        setModels(data.models || [])
        setAnalyses(data.analyses || [])
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) {
          setOptionsLoading(false)
        }
      })
    return () => controller.abort()
  }, [])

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

  const updateLayer = (update: Partial<UrlDataviewInstance>) => {
    if (migramarDataview) {
      upsertDataviewInstance(update)
    } else {
      setLocalConfig((prev) => ({ ...prev, ...update.config }))
    }
  }
  const selectSpecies = (option: SelectOption) =>
    updateLayer(getMigramarSpeciesUpdate(migramarDataview || LOCAL_MIGRAMAR_LAYER, option))
  const selectIndicator = (option: SelectOption) =>
    updateLayer(getMigramarIndicatorUpdate(migramarDataview || LOCAL_MIGRAMAR_LAYER, option))

  const {
    speciesOptions,
    indicatorOptions,
    indicatorData,
    species: effectiveSpecies,
    indicator: effectiveIndicator,
  } = useMemo(
    () => getMigramarSelection({ rows, species, indicators }, config, i18n.language),
    [rows, species, indicators, config, i18n.language]
  )

  const loading = optionsLoading || !areaId || loadedAreaId !== areaId
  const layerId = migramarDataview?.id
  const speciesId = effectiveSpecies?.id as string | undefined
  const indicatorId = effectiveIndicator?.id as string | undefined
  // The layer selection may have no data in this area and fall back to another species.
  // Save what the graph shows, or the map would hide the area of the report
  const isLayerOutOfSync =
    (speciesId && speciesId !== config?.migramarSpecies) ||
    (indicatorId && indicatorId !== config?.migramarIndicator)
  useEffect(() => {
    if (loading || !layerId || !isLayerOutOfSync) {
      return
    }
    upsertDataviewInstance({
      id: layerId,
      config: {
        ...(speciesId && { migramarSpecies: speciesId }),
        ...(indicatorId && { migramarIndicator: indicatorId }),
      },
    })
  }, [loading, layerId, isLayerOutOfSync, speciesId, indicatorId, upsertDataviewInstance])

  const graphData = useMemo(
    () =>
      effectiveSpecies && effectiveIndicator
        ? rows.find(
            (row) => row.species === effectiveSpecies.id && row.indicator === effectiveIndicator.id
          )
        : undefined,
    [rows, effectiveSpecies, effectiveIndicator]
  )

  const dispersionTypeData = dispersionTypes.find(
    (type) => type.id === graphData?.dispersion_type?.trim()
  )
  const modelId = graphData?.model?.trim()
  const modelData: RowModel | undefined = modelId
    ? models.find((model) => model.id === modelId) || { id: modelId }
    : undefined
  // A row can combine several analyses, e.g. `observado&predicho_por_modelo`. One missing from the
  // analysis tab still shows, as the raw id. The predicted one names its model, e.g. (GAMM)
  const rowModels: RowModel[] = (graphData?.analysis || '')
    .split('&')
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => {
      const analysis: RowModel = analyses.find((a) => a.id === id) || { id }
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

  return {
    speciesOptions,
    indicatorOptions,
    effectiveSpecies,
    effectiveIndicator,
    selectSpecies,
    selectIndicator,
    graphData,
    indicatorData,
    dispersionTypeData,
    models: rowModels,
    modelData,
    migramarDataviewId: migramarDataview?.id,
    loading,
  }
}

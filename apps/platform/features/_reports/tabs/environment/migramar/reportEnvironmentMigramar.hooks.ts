import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'

import { PATH_BASENAME } from 'data/map/config'
import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import { isMigramarDataview } from 'features/_map/workspace/environmental/migramar/migramar.hooks'
import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import type { MigramarRow } from 'routes/api/migramar/$areaId'
import type {
  MigramarDispersionType,
  MigramarIndicator,
  MigramarModel,
  MigramarSpecies,
} from 'routes/api/migramar/options'

import { hasYearData } from './migramar.utils'
import { getMigramarSpeciesOption } from './migramarSpeciesOption'

export function useMigramar(areaId?: string) {
  const { i18n } = useTranslation()

  const [species, setSpecies] = useState<MigramarSpecies[]>([])
  const [indicators, setIndicators] = useState<MigramarIndicator[]>([])
  const [dispersionTypes, setDispersionTypes] = useState<MigramarDispersionType[]>([])
  const [models, setModels] = useState<MigramarModel[]>([])
  const [optionsLoading, setOptionsLoading] = useState(true)

  const [rows, setRows] = useState<MigramarRow[]>([])
  // area id whose rows are loaded; differs from areaId while the report area or its rows load
  const [loadedAreaId, setLoadedAreaId] = useState<string | undefined>()

  const [selectedSpecies, setSelectedSpecies] = useState<SelectOption | undefined>()
  const [selectedIndicator, setSelectedIndicator] = useState<SelectOption | undefined>()

  const { upsertDataviewInstance } = useDataviewInstancesConnect()
  const dataviews = useSelector(selectDataviewInstancesResolved) as UrlDataviewInstance[]
  const migramarDataview = dataviews?.find(isMigramarDataview)
  const layerSpeciesId = migramarDataview?.config?.migramarSpecies
  const layerIndicatorId = migramarDataview?.config?.migramarIndicator

  useEffect(() => {
    const controller = new AbortController()
    fetch(`${PATH_BASENAME}/api/migramar/options`, { signal: controller.signal })
      .then((res) => res.json())
      .then((data) => {
        setSpecies(data.species || [])
        setIndicators(data.indicators || [])
        setDispersionTypes(data.dispersionTypes || [])
        setModels(data.models || [])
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

  const speciesOptions: SelectOption[] = useMemo(
    () =>
      species
        .filter((s) => rows.some((r) => r.species === s.id && hasYearData(r)))
        .map((s) => getMigramarSpeciesOption(s, i18n.language)),
    [species, rows, i18n.language]
  )

  const effectiveSpecies = useMemo(
    () =>
      (selectedSpecies && speciesOptions.find((s) => s.id === selectedSpecies.id)) ||
      speciesOptions.find((s) => s.id === layerSpeciesId) ||
      speciesOptions[0],
    [selectedSpecies, speciesOptions, layerSpeciesId]
  )

  const indicatorOptions: SelectOption[] = useMemo(
    () =>
      indicators
        .filter((ind) =>
          rows.some(
            (r) =>
              r.indicator === ind.id &&
              (effectiveSpecies ? r.species === effectiveSpecies.id : true) &&
              hasYearData(r)
          )
        )
        .map((ind) => ({
          id: ind.id,
          label: i18n.language === 'es' ? ind.label_es_long : ind.label_en_long,
        })),
    [indicators, rows, i18n.language, effectiveSpecies]
  )

  const effectiveIndicator = useMemo(
    () =>
      (selectedIndicator && indicatorOptions.find((i) => i.id === selectedIndicator.id)) ||
      indicatorOptions.find((i) => i.id === layerIndicatorId) ||
      indicatorOptions[0],
    [selectedIndicator, indicatorOptions, layerIndicatorId]
  )

  const indicatorData = indicators.find((ind) => ind.id === effectiveIndicator?.id)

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
  const modelData = models.find((model) => model.id === graphData?.analysis?.trim())

  const selectSpecies = (option: SelectOption) => {
    setSelectedSpecies(option)
    setSelectedIndicator(undefined)
    if (migramarDataview) {
      upsertDataviewInstance({
        id: migramarDataview.id,
        config: { migramarSpecies: option.id as string, migramarIndicator: undefined },
      })
    }
  }

  const selectIndicator = (option: SelectOption) => {
    setSelectedIndicator(option)
    if (migramarDataview) {
      upsertDataviewInstance({
        id: migramarDataview.id,
        config: { migramarIndicator: option.id as string },
      })
    }
  }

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
    modelData,
    migramarDataviewId: migramarDataview?.id,
    loading: optionsLoading || !areaId || loadedAreaId !== areaId,
  }
}

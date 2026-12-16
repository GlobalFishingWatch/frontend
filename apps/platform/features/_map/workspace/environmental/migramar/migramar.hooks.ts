import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { atom, useAtomValue } from 'jotai'
import { unwrap } from 'jotai/utils'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'

import { PATH_BASENAME } from 'data/map/config'
import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'
import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import {
  ALL_ID,
  getEndYear,
  getMigramarAreaColors,
  getMigramarRowValue,
  getMigramarText,
  hasLevels,
  hasYearData,
  isInverseIndicator,
  MIGRAMAR_DATASET_PREFIX,
  type MigramarRowValue,
} from 'features/_reports/tabs/environment/migramar/migramar.utils'
import { getMigramarSpeciesOption } from 'features/_reports/tabs/environment/migramar/migramarSpeciesOption'
import type { MigramarRow } from 'routes/api/migramar/$areaId'
import type { MigramarArea, MigramarIndicator, MigramarSpecies } from 'routes/api/migramar/options'

type MigramarData = {
  rows: MigramarRow[]
  species: MigramarSpecies[]
  indicators: MigramarIndicator[]
  areas: MigramarArea[]
}

const EMPTY_MIGRAMAR_DATA: MigramarData = { rows: [], species: [], indicators: [], areas: [] }

// Fetched once per page and shared by the layer panel and the map layer
const migramarDataAtom = atom(async (): Promise<MigramarData> => {
  try {
    const [rows, options] = await Promise.all([
      fetch(`${PATH_BASENAME}/api/migramar`).then((res) => res.json()),
      fetch(`${PATH_BASENAME}/api/migramar/options`).then((res) => res.json()),
    ])
    return {
      rows: Array.isArray(rows) ? rows : [],
      species: options?.species || [],
      indicators: options?.indicators || [],
      areas: options?.areas || [],
    }
  } catch (e) {
    // unwrap rethrows rejections, which would crash the panel and the map
    console.warn('Migramar data could not be loaded', e)
    return EMPTY_MIGRAMAR_DATA
  }
})
// undefined while loading
const migramarDataUnwrappedAtom = unwrap(migramarDataAtom)
// Read instead of the real atom when there is no Migramar layer, so nothing is fetched
const noMigramarDataAtom = atom<MigramarData | undefined>(undefined)

export const isMigramarDataview = (dataview?: UrlDataviewInstance) =>
  !!dataview?.datasets?.some((d) => d.id.startsWith(MIGRAMAR_DATASET_PREFIX))

const useMigramarData = (enabled: boolean) => {
  const data = useAtomValue(enabled ? migramarDataUnwrappedAtom : noMigramarDataAtom)
  return { data, loading: enabled && !data }
}

/**
 * Selection is sequential: indicator options depend on the species, so there are none until one is
 * selected. species and indicator are undefined when "All" is selected
 */
export function getMigramarSelection(
  data: Pick<MigramarData, 'rows' | 'species' | 'indicators'> | undefined,
  config: UrlDataviewInstance['config'],
  language: string
) {
  const rows = (data?.rows || []).filter(hasYearData)
  const speciesOptions: SelectOption[] = (data?.species || [])
    .filter((s) => rows.some((r) => r.species === s.id))
    .map((s) => getMigramarSpeciesOption(s, language))
  const species =
    config?.migramarSpecies === ALL_ID
      ? undefined
      : speciesOptions.find((s) => s.id === config?.migramarSpecies) || speciesOptions[0]

  const indicatorOptions: SelectOption[] = (data?.indicators || [])
    .filter((ind) => rows.some((r) => r.indicator === ind.id && r.species === species?.id))
    .map((ind) => ({
      id: ind.id,
      label: language === 'es' ? ind.label_es_long : ind.label_en_long,
    }))
  const indicator =
    config?.migramarIndicator === ALL_ID
      ? undefined
      : indicatorOptions.find((i) => i.id === config?.migramarIndicator) || indicatorOptions[0]
  const indicatorData = data?.indicators.find((ind) => ind.id === indicator?.id)

  return { speciesOptions, indicatorOptions, species, indicator, indicatorData }
}

/**
 * Area name from the areas tab in the UI language, or undefined for non-Migramar layers and ids
 * missing from the tab (callers keep the dataset's own name then)
 */
export function useMigramarAreaLabel(dataviews: (UrlDataviewInstance | undefined)[]) {
  const { i18n } = useTranslation()
  const { data } = useMigramarData(dataviews.some(isMigramarDataview))
  return useCallback(
    (areaId?: string) =>
      getMigramarText(
        data?.areas.find((a) => a.id === areaId),
        'label',
        i18n.language
      ),
    [data, i18n.language]
  )
}

export type MigramarAreaInfo = {
  species: SelectOption
  indicator: SelectOption
  value: MigramarRowValue
}

export type MigramarFeatureEntry = { id: string; dataview?: UrlDataviewInstance; area?: string }

/** Value used to colour each area (click tooltip), keyed by entry id; only areas with data */
export function useMigramarFeaturesValues(
  entries: MigramarFeatureEntry[]
): Record<string, MigramarAreaInfo> {
  const { i18n } = useTranslation()
  const { end } = useTimerangeConnect()
  const endYear = getEndYear(end)
  const enabled = entries.some((e) => isMigramarDataview(e.dataview))
  const { data } = useMigramarData(enabled)
  return useMemo(() => {
    const values: Record<string, MigramarAreaInfo> = {}
    if (!enabled || !data) return values
    entries.forEach(({ id, dataview, area }) => {
      if (!dataview || !area || !isMigramarDataview(dataview)) return
      const { species, indicator, indicatorData } = getMigramarSelection(
        data,
        dataview.config,
        i18n.language
      )
      if (!species || !indicator) return
      const row = data.rows.find(
        (r) => r.area === area && r.species === species.id && r.indicator === indicator.id
      )
      const value = row
        ? getMigramarRowValue(row, endYear, isInverseIndicator(indicatorData))
        : null
      if (value) values[id] = { species, indicator, value }
    })
    return values
  }, [enabled, data, entries, i18n.language, endYear])
}

/**
 * Species/indicator options and selection for a Migramar layer panel. Changes are applied to the
 * layer unless onChange is given (the filters panel keeps them until confirmed)
 */
export function useMigramarLayerSelection(
  dataview: UrlDataviewInstance,
  onChange?: (dataviewInstance: UrlDataviewInstance) => void
) {
  const { t, i18n } = useTranslation()
  const { upsertDataviewInstance } = useDataviewInstancesConnect()
  const updateDataview = onChange || upsertDataviewInstance
  const { data, loading } = useMigramarData(isMigramarDataview(dataview))
  const selection = useMemo(
    () => getMigramarSelection(data, dataview.config, i18n.language),
    [data, dataview.config, i18n.language]
  )
  const allOption: SelectOption = { id: ALL_ID, label: t((t) => t.selects.allSelected) }

  const selectSpecies = useCallback(
    (option: SelectOption) =>
      updateDataview({
        id: dataview.id,
        // indicator options depend on species, so reset it to the first one
        config: { migramarSpecies: option.id as string, migramarIndicator: undefined },
      }),
    [dataview.id, updateDataview]
  )
  const selectIndicator = useCallback(
    (option: SelectOption) =>
      updateDataview({
        id: dataview.id,
        config: { migramarIndicator: option.id as string },
      }),
    [dataview.id, updateDataview]
  )

  // Category legend only makes sense when the selected rows have P10-P75 thresholds
  const showLevels = useMemo(
    () =>
      !!data?.rows.some(
        (r) =>
          r.species === selection.species?.id &&
          r.indicator === selection.indicator?.id &&
          hasLevels(r)
      ),
    [data, selection.species, selection.indicator]
  )

  return {
    ...selection,
    ...(selection.speciesOptions.length > 0 && {
      speciesOptions: [allOption, ...selection.speciesOptions],
      species: selection.species || allOption,
    }),
    ...(selection.indicatorOptions.length > 0 && {
      indicatorOptions: [allOption, ...selection.indicatorOptions],
      indicator: selection.indicator || allOption,
    }),
    allOption,
    selectSpecies,
    selectIndicator,
    loading,
    showLevels,
  }
}

/**
 * Fills the Migramar polygons with their category colour and hides the ones without data in any
 * year. With "All" indicators there are no colours, and with "All" species no area is hidden either
 */
export function useMigramarDataviewsColors<D extends UrlDataviewInstance>(dataviews: D[]): D[] {
  const { i18n } = useTranslation()
  const { end } = useTimerangeConnect()
  const endYear = getEndYear(end)
  const hasMigramar = dataviews.some(isMigramarDataview)
  const { data } = useMigramarData(hasMigramar)

  return useMemo(() => {
    if (!hasMigramar || !data) return dataviews
    return dataviews.map((dataview) => {
      if (!isMigramarDataview(dataview)) return dataview
      const { speciesOptions, species, indicator, indicatorData } = getMigramarSelection(
        data,
        dataview.config,
        i18n.language
      )
      if (!speciesOptions.length) return dataview
      const featureColors =
        species && indicator
          ? getMigramarAreaColors(data.rows, {
              species: species.id as string,
              indicator: indicator.id as string,
              endYear,
              inverse: isInverseIndicator(indicatorData),
            })
          : {}
      const areasWithData = data.rows
        .filter(
          (r) =>
            r.species === species?.id &&
            (!indicator || r.indicator === indicator.id) &&
            hasYearData(r)
        )
        .map((r) => r.area)
      return {
        ...dataview,
        // area slug is the feature `id` property, the feature id itself is the numeric gfw_id
        config: {
          ...dataview.config,
          featureColors,
          featureColorProperty: 'id',
          ...(species && {
            filters: { ...dataview.config?.filters, id: areasWithData },
          }),
        },
      }
    })
  }, [dataviews, hasMigramar, data, endYear, i18n.language])
}

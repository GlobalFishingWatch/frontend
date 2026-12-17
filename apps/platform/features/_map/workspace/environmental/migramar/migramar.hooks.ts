import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { atom, useAtomValue } from 'jotai'
import { unwrap } from 'jotai/utils'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'

import { PATH_BASENAME } from 'data/map/config'
import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'
import {
  ALL_ID,
  getEndYear,
  getMigramarAreaColors,
  getMigramarAreaType,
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

const getLayerAreaType = (dataview: UrlDataviewInstance) =>
  getMigramarAreaType(dataview.datasets?.map((d) => d.id))

const useMigramarData = (enabled: boolean) => {
  const data = useAtomValue(enabled ? migramarDataUnwrappedAtom : noMigramarDataAtom)
  return { data, loading: enabled && !data }
}

/**
 * Selection is sequential: indicator options depend on the species, so there are none until one is
 * selected. species and indicator are undefined when "All" is selected or unset; an id with no
 * options (e.g. an indicator the new species lacks) falls back to the first option.
 * With an areaType, only rows of areas of that type count, so each map layer lists what it can show
 */
export function getMigramarSelection(
  data:
    | (Pick<MigramarData, 'rows' | 'species' | 'indicators'> & Partial<Pick<MigramarData, 'areas'>>)
    | undefined,
  config: UrlDataviewInstance['config'],
  language: string,
  areaType?: string
) {
  const areaIdsOfType =
    areaType && data?.areas
      ? new Set(data.areas.filter((a) => a.type === areaType).map((a) => a.id))
      : undefined
  const rows = (data?.rows || []).filter(
    (r) => hasYearData(r) && (!areaIdsOfType || areaIdsOfType.has(r.area))
  )
  const speciesOptions: SelectOption[] = (data?.species || [])
    .filter((s) => rows.some((r) => r.species === s.id))
    .map((s) => getMigramarSpeciesOption(s, language))
  const species =
    !config?.migramarSpecies || config.migramarSpecies === ALL_ID
      ? undefined
      : speciesOptions.find((s) => s.id === config.migramarSpecies) || speciesOptions[0]

  const indicatorOptions: SelectOption[] = (data?.indicators || [])
    .filter((ind) => rows.some((r) => r.indicator === ind.id && r.species === species?.id))
    .map((ind) => ({
      id: ind.id,
      label: language === 'es' ? ind.label_es_long : ind.label_en_long,
    }))
  const indicator =
    !config?.migramarIndicator || config.migramarIndicator === ALL_ID
      ? undefined
      : indicatorOptions.find((i) => i.id === config.migramarIndicator) || indicatorOptions[0]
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
        i18n.language,
        getLayerAreaType(dataview)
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
 * Layer updates for a species or indicator change, for upsertDataviewInstance or the filters panel
 * draft. An indicator missing for the new species falls back to the first one in
 * getMigramarSelection, so a species change keeps the indicator
 */
export const getMigramarSpeciesUpdate = (
  dataview: Pick<UrlDataviewInstance, 'id'>,
  option: SelectOption
) => ({
  id: dataview.id,
  config: { migramarSpecies: option.id as string },
})
export const getMigramarIndicatorUpdate = (
  dataview: Pick<UrlDataviewInstance, 'id'>,
  option: SelectOption
) => ({
  id: dataview.id,
  config: { migramarIndicator: option.id as string },
})

/** Species/indicator options and selection for a Migramar layer panel; read only */
export function useMigramarLayerSelection(dataview: UrlDataviewInstance) {
  const { t, i18n } = useTranslation()
  const { data, loading } = useMigramarData(isMigramarDataview(dataview))
  const selection = useMemo(
    () =>
      getMigramarSelection(
        data,
        dataview.config,
        i18n.language,
        getMigramarAreaType(dataview.datasets?.map((d) => d.id))
      ),
    [data, dataview.config, dataview.datasets, i18n.language]
  )
  const allOption: SelectOption = { id: ALL_ID, label: t((t) => t.selects.allSelected) }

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
        i18n.language,
        getLayerAreaType(dataview)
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

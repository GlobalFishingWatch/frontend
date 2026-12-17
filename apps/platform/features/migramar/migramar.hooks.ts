import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import {
  MIGRAMAR_INDICATOR_FILTER_ID,
  MIGRAMAR_SPECIES_FILTER_ID,
} from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'

import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'

import { useMigramarData } from './migramar.data'
import { getLayerMigramarSelection } from './migramar.filters'
import {
  getEndYear,
  getMigramarAreaColors,
  getMigramarIndicatorLabel,
  getMigramarRowValue,
  getMigramarText,
  hasLevels,
  hasYearData,
  isInverseIndicator,
  isMigramarDataview,
  type MigramarRowValue,
} from './migramar.utils'
import { getMigramarSpeciesOption } from './migramarSpeciesOption'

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
    if (!data) return values
    entries.forEach(({ id, dataview, area }) => {
      if (!dataview || !area || !isMigramarDataview(dataview)) return
      const { rows, species, indicator } = getLayerMigramarSelection(dataview, data)
      if (!species || !indicator) return
      const row = rows.find(
        (r) => r.area === area && r.species === species.id && r.indicator === indicator.id
      )
      const value = row && getMigramarRowValue(row, endYear, isInverseIndicator(indicator))
      if (value) {
        values[id] = {
          species: getMigramarSpeciesOption(species, i18n.language),
          indicator: {
            id: indicator.id,
            label: getMigramarIndicatorLabel(indicator, i18n.language),
          },
          value,
        }
      }
    })
    return values
  }, [data, entries, i18n.language, endYear])
}

/** Category legend only makes sense when the selected rows have P10-P75 thresholds */
export function useMigramarShowLevels(dataview: UrlDataviewInstance) {
  const { data } = useMigramarData(isMigramarDataview(dataview))
  return useMemo(() => {
    const { rows, species, indicator } = getLayerMigramarSelection(dataview, data)
    return rows.some(
      (r) => r.species === species?.id && r.indicator === indicator?.id && hasLevels(r)
    )
  }, [data, dataview])
}

/**
 * Fills the Migramar polygons with their category colour and hides the ones without data in any
 * year. With all indicators there are no colours, and with all species no area is hidden either.
 * The species and indicator filters are not polygon properties, so deck never gets them
 */
export function useMigramarDataviewsColors<D extends UrlDataviewInstance>(dataviews: D[]): D[] {
  const { end } = useTimerangeConnect()
  const endYear = getEndYear(end)
  const hasMigramar = dataviews.some(isMigramarDataview)
  const { data } = useMigramarData(hasMigramar)

  return useMemo(() => {
    if (!hasMigramar) return dataviews
    return dataviews.map((dataview) => {
      if (!isMigramarDataview(dataview)) return dataview
      const {
        [MIGRAMAR_SPECIES_FILTER_ID]: _species,
        [MIGRAMAR_INDICATOR_FILTER_ID]: _indicator,
        ...filters
      } = dataview.config?.filters || {}
      const { rows, species, indicator } = getLayerMigramarSelection(dataview, data)
      const featureColors =
        species && indicator
          ? getMigramarAreaColors(rows, {
              species: species.id,
              indicator: indicator.id,
              endYear,
              inverse: isInverseIndicator(indicator),
            })
          : {}
      const areasWithData = rows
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
          filters: species ? { ...filters, id: areasWithData } : filters,
        },
      }
    })
  }, [dataviews, hasMigramar, data, endYear])
}

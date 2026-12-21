import { createSelector } from '@reduxjs/toolkit'

import {
  MIGRAMAR_INDICATOR_FILTER_ID,
  MIGRAMAR_SPECIES_FILTER_ID,
} from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'

import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import { selectActiveActivityAndDetectionsDataviews } from 'features/_map/dataviews/selectors/dataviews.selectors'
import { selectTimeRange } from 'features/_map/workspace/selectors/app.timebar.selectors'
import { selectReportArea } from 'features/_reports/report-area/area-reports.selectors'
import { selectReportDatasetId } from 'features/_reports/reports.current.selectors'

import {
  getLayerMigramarSelection,
  getMigramarSelection,
  type MigramarSelection,
} from './migramar.filters'
import { selectMigramarData } from './migramar.slice'
import type { MigramarAnalysis, MigramarArea } from './migramar.types'
import {
  getEndYear,
  getMigramarAreaColors,
  hasYearData,
  isInverseIndicator,
  isMigramarDataview,
  PREDICTED_ANALYSIS_ID,
} from './migramar.utils'

const EMPTY_AREAS: MigramarArea[] = []

export const selectMigramarDataviews = createSelector(
  [selectDataviewInstancesResolved],
  (dataviews) => (dataviews || []).filter(isMigramarDataview) as UrlDataviewInstance[]
)

export const selectMigramarAreas = createSelector(
  [selectMigramarData],
  (data) => data?.areas || EMPTY_AREAS
)

// end is exclusive, so the colours show the latest year with data up to the year before it
export const selectMigramarEndYear = createSelector([selectTimeRange], ({ end }) => getEndYear(end))

/** A filled area would hide the activity and detections heatmaps under it */
export const selectMigramarFillDisabled = createSelector(
  [selectActiveActivityAndDetectionsDataviews],
  (dataviews) => dataviews.length > 0
)

/** Options and selected species and indicator of each Migramar layer, by dataview id */
export const selectMigramarSelectionByDataviewId = createSelector(
  [selectMigramarDataviews, selectMigramarData],
  (dataviews, data): Record<string, MigramarSelection> =>
    Object.fromEntries(dataviews.map((d) => [d.id, getLayerMigramarSelection(d, data)]))
)

/**
 * Config each Migramar layer adds for deck, by dataview id: polygons filled with their category
 * colour, and the ones without data in any year hidden. With all indicators there are no colours,
 * and with all species no area is hidden either. The species and indicator filters are not polygon
 * properties, so deck never gets them. The fill is transparent while activity or detections are
 * visible, the outlines keep their category colour
 */
export const selectMigramarLayersConfig = createSelector(
  [
    selectMigramarDataviews,
    selectMigramarSelectionByDataviewId,
    selectMigramarEndYear,
    selectMigramarFillDisabled,
  ],
  (dataviews, selections, endYear, fillDisabled) =>
    Object.fromEntries(
      dataviews.map((dataview) => {
        const {
          [MIGRAMAR_SPECIES_FILTER_ID]: _species,
          [MIGRAMAR_INDICATOR_FILTER_ID]: _indicator,
          ...filters
        } = dataview.config?.filters || {}
        const { rows, species, indicator } = selections[dataview.id]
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
        const config: UrlDataviewInstance['config'] = {
          featureColors,
          // area slug is the feature `id` property, the feature id itself is the numeric gfw_id
          featureColorProperty: 'id',
          ...(fillDisabled && { featureFillOpacity: 0 }),
          filters: species ? { ...filters, id: areasWithData } : filters,
        }
        return [dataview.id, config]
      })
    )
)

/** The layer of the report area, whose filters are the species and indicator of the graph */
export const selectReportMigramarDataview = createSelector(
  [selectMigramarDataviews, selectReportDatasetId],
  (dataviews, reportDatasetId) => {
    const datasetIds = reportDatasetId?.split(',') || []
    return (
      dataviews.find((d) => d.datasets?.some((ds) => datasetIds.includes(ds.id))) || dataviews[0]
    )
  }
)

// the area slug (`id` property) keys the data tab rows, not the numeric report area id
export const selectReportMigramarAreaId = createSelector(
  [selectReportArea],
  (reportArea) => reportArea?.properties?.id as string | undefined
)

/** Like a layer selection, with only the rows of the report area */
export const selectReportMigramarSelection = createSelector(
  [selectMigramarData, selectReportMigramarAreaId, selectReportMigramarDataview],
  (data, areaId, dataview) =>
    getMigramarSelection(
      data && { ...data, rows: data.rows.filter((r) => r.area === areaId) },
      dataview?.config?.filters
    )
)

export type RowModel = Pick<MigramarAnalysis, 'id'> & Partial<MigramarAnalysis>

/** The data tab row the report graph draws, with its labels from the other tabs */
export const selectReportMigramarGraph = createSelector(
  [selectMigramarData, selectReportMigramarSelection],
  (data, { rows, species, indicator }) => {
    const row =
      species && indicator
        ? rows.find((r) => r.species === species.id && r.indicator === indicator.id)
        : undefined
    const dispersionType = data?.dispersionTypes.find(
      (type) => type.id === row?.dispersion_type?.trim()
    )
    const modelId = row?.model?.trim()
    const model: RowModel | undefined = modelId
      ? data?.models.find((m) => m.id === modelId) || { id: modelId }
      : undefined
    // A row can combine several analyses, e.g. `observado&predicho_por_modelo`. One missing from
    // the analysis tab still shows, as the raw id. The predicted one names its model, e.g. (GAMM)
    const analyses: RowModel[] = (row?.analysis || '')
      .split('&')
      .map((id) => id.trim())
      .filter(Boolean)
      .map((id) => {
        const analysis: RowModel = data?.analyses.find((a) => a.id === id) || { id }
        if (id !== PREDICTED_ANALYSIS_ID || !model) {
          return analysis
        }
        const suffix = (lang: 'en' | 'es') => model[`label_${lang}`] || model.id
        return {
          ...analysis,
          label_en: `${analysis.label_en || id} (${suffix('en')})`,
          label_es: `${analysis.label_es || id} (${suffix('es')})`,
          description_en: model.description_en,
          description_es: model.description_es,
        }
      })
    return { row, dispersionType, model, analyses }
  }
)

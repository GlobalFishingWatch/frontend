import type { Dataset, DatasetConfigurationInterval } from '@globalfishingwatch/api-types'
import { DatasetSubCategory, DataviewCategory } from '@globalfishingwatch/api-types'
import {
  getDatasetConfigurationProperty,
  LATEST_DATASETS_VMS,
} from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { FourwingsInterval } from '@globalfishingwatch/deck-loaders'
import type { ChoiceOption } from '@globalfishingwatch/ui-components'
import { PRESENCE_DATAVIEW_INSTANCE_ID } from '@platform/config/map/dataviews'

import { GLOBAL_REPORT_DAYS_LIMIT, REPORT_DAYS_LIMIT } from 'data/map/config'
import { getActiveDatasetsInDataview } from 'features/_map/datasets/datasets.utils'
import { t } from 'features/i18n/i18n'
import { getUTCDateTime } from 'utils/dates'

import {
  getTemporalResolutionOptions,
  GroupBy,
  TemporalResolution,
} from './downloadActivity.config'

// VMS datasets that don't have gear type column, so don't support grouping by gearType on download
export const GEAR_TYPE_UNSUPPORTED_DATASET_IDS = [
  LATEST_DATASETS_VMS.per.fishing,
  LATEST_DATASETS_VMS.ecu.fishing,
  LATEST_DATASETS_VMS.pan.fishing,
  LATEST_DATASETS_VMS.png.fishing,
  LATEST_DATASETS_VMS.cri.fishing,
]

export function getDownloadReportSupported(start: string, end: string, isGlobalReport: boolean) {
  if (!start || !end) {
    return false
  }
  const startDateTime = getUTCDateTime(start)
  const endDateTime = getUTCDateTime(end)
  const daysLimit = isGlobalReport ? GLOBAL_REPORT_DAYS_LIMIT : REPORT_DAYS_LIMIT

  return endDateTime.diff(startDateTime, ['days']).days <= daysLimit
}

export function getSupportedGroupByOptions(
  options: ChoiceOption<GroupBy>[],
  vesselDatasets: Dataset[],
  dataviews: UrlDataviewInstance[]
): ChoiceOption<GroupBy>[] {
  if (!options?.length) {
    return []
  }
  const hasPresenceDataview = dataviews.some(
    (dataview) =>
      dataview.id.includes(DatasetSubCategory.Presence) ||
      dataview.id.includes(PRESENCE_DATAVIEW_INSTANCE_ID)
  )

  const gearTypeSupportedDatasets = dataviews.every((dataview) =>
    dataview.config?.datasets?.every((datasetId) => {
      const dataset = dataview.datasets?.find((dataset) => dataset.id === datasetId)
      return dataset?.filters.fourwings?.some((f) => f.id.includes('geartype'))
    })
  )

  const reportGroupings = getDatasetConfigurationProperty({
    dataset: vesselDatasets[0],
    property: 'reportGroupings',
    type: 'fourwingsV1',
  })
  const mmsiSupported = reportGroupings?.includes('mmsi')

  return options.map((option) => {
    if (option.id === GroupBy.MMSI && !mmsiSupported) {
      return {
        ...option,
        disabled: true,
        tooltip: t((t) => t.download.groupByNotSupported, {
          property: option.label as string,
        }),
        tooltipPlacement: 'top',
      }
    }
    if (
      (!gearTypeSupportedDatasets || hasPresenceDataview) &&
      (option.id === GroupBy.GearType || option.id === GroupBy.FlagAndGearType)
    ) {
      return {
        ...option,
        disabled: true,
        tooltip: t((t) => t.download.groupByNotSupported, {
          property: option.label as string,
        }),
        tooltipPlacement: 'top',
      }
    }
    return option
  })
}

const FALLBACK_HEATMAP_INTERVALS: FourwingsInterval[] = ['HOUR', 'DAY', 'MONTH', 'YEAR']
const FALLBACK_ENVIRONMENT_INTERVALS: FourwingsInterval[] = ['DAY', 'MONTH']

function hasDataviewWithIntervalSupported(
  dataviews: UrlDataviewInstance[],
  interval: DatasetConfigurationInterval
) {
  return dataviews.every((dataview) => {
    const datasets = getActiveDatasetsInDataview(dataview)
    return datasets?.every((dataset) => {
      const datasetIntervalsConfig = getDatasetConfigurationProperty({
        dataset,
        property: 'intervals',
        type: 'fourwingsV1',
      })
      const intervals = datasetIntervalsConfig?.length
        ? datasetIntervalsConfig
        : dataview.category === DataviewCategory.Environment
          ? FALLBACK_HEATMAP_INTERVALS
          : FALLBACK_ENVIRONMENT_INTERVALS
      return intervals.includes(interval) || intervals.includes(interval.toLowerCase() as any)
    })
  })
}

export function getSupportedTemporalResolutions(
  dataviews: UrlDataviewInstance[],
  { start, end }: { start: string; end: string }
): ChoiceOption<TemporalResolution>[] {
  if (!start || !end) {
    return []
  }
  const startDateTime = getUTCDateTime(start)
  const endDateTime = getUTCDateTime(end)
  const duration = {
    years: endDateTime.diff(startDateTime, ['years']).years,
    months: endDateTime.diff(startDateTime, ['months']).months,
    days: endDateTime.diff(startDateTime, ['days']).days,
  }

  return getTemporalResolutionOptions().flatMap((option) => {
    if (option.id === TemporalResolution.Full) {
      return option
    }
    if (option.id === TemporalResolution.Yearly) {
      if (duration?.years > 1) {
        return {
          ...option,
          disabled: true,
          tooltip: t((t) => t.download.yearlyNotAvailable),
          tooltipPlacement: 'top',
        }
      }
      const dataviewsWithIntervalSupported = hasDataviewWithIntervalSupported(dataviews, 'YEAR')
      return dataviewsWithIntervalSupported ? option : []
    }
    if (option.id === TemporalResolution.Monthly) {
      if (duration?.years < 1 && duration?.months < 1) {
        return {
          ...option,
          disabled: true,
          tooltip: t((t) => t.download.monthlyNotAvailable),
          tooltipPlacement: 'top',
        }
      }
      const dataviewsWithIntervalSupported = hasDataviewWithIntervalSupported(dataviews, 'MONTH')
      return dataviewsWithIntervalSupported ? option : []
    }
    if (option.id === TemporalResolution.Daily) {
      const dataviewsWithIntervalSupported = hasDataviewWithIntervalSupported(dataviews, 'DAY')
      return dataviewsWithIntervalSupported ? option : []
    }
    return option
  })
}

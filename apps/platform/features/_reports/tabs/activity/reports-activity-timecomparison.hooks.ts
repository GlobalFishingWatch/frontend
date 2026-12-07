import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { DateTime } from 'luxon'

import type { SelectOption } from '@globalfishingwatch/ui-components'

import { AVAILABLE_END, AVAILABLE_START } from 'data/map/config'
import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'
import { useFitAreaInViewport } from 'features/_reports/report-area/area-reports.hooks'
import {
  selectReportActivityGraph,
  selectReportTimeComparison,
} from 'features/_reports/reports.config.selectors'
import type { ReportActivityGraph } from 'features/_reports/reports.types'
import { formatI18nDate } from 'features/i18n/i18nDate.utils'
import { useReplaceQueryParams } from 'router/routes.hook'
import type { QueryParams } from 'types'
import { getUTCDateTime } from 'utils/dates'

import { MAX_DAYS_TO_COMPARE, MAX_MONTHS_TO_COMPARE } from './reports-activity.config'

// TODO get this from start and endDate from datasets
const MIN_DATE = AVAILABLE_START.slice(0, 10)
const MAX_DATE = AVAILABLE_END.slice(0, 10)

export const useReportTimeComparisonParams = () => {
  const timeComparison = useSelector(selectReportTimeComparison)
  const durationType = timeComparison?.durationType
  const duration = timeComparison?.duration
  const { start: timebarStart, end: timebarEnd } = useTimerangeConnect()

  const getTimeComparisonParams = useCallback(
    (activityType: ReportActivityGraph): Partial<QueryParams> => {
      if (timeComparison) {
        if (activityType === 'beforeAfter') {
          // make sure start is properly recalculated again in beforeAfter mode when coming from another mode
          const newStart = getUTCDateTime(timeComparison?.compareStart)
            .minus({ [durationType!]: duration })
            .toISO() as string
          return {
            start: timebarStart,
            end: timebarEnd,
            reportTimeComparison: {
              ...timeComparison,
              start: newStart,
            },
          }
        }
        return {}
      }
      const baseStart = timebarStart || AVAILABLE_START
      const baseEnd = timebarEnd || AVAILABLE_END
      const initialDuration = getUTCDateTime(baseEnd).diff(getUTCDateTime(baseStart), [
        'days',
        'months',
      ])
      const initialDurationType = initialDuration.as('days') >= 30 ? 'months' : 'days'
      const initialDurationValue =
        initialDurationType === 'days'
          ? Math.max(1, Math.round(initialDuration.days))
          : Math.min(
              MAX_MONTHS_TO_COMPARE,
              initialDuration.months ? Math.round(initialDuration.months) : 1
            )

      const baseStartMinusOffset =
        activityType === 'periodComparison'
          ? { years: 1 }
          : { [initialDurationType]: initialDurationValue }
      const initialStart = getUTCDateTime(baseStart).minus(baseStartMinusOffset).toISO() as string
      const initialCompareStart = baseStart

      return {
        reportTimeComparison: {
          start: initialStart,
          compareStart: initialCompareStart,
          duration: initialDurationValue,
          durationType: initialDurationType,
        },
      }
    },
    [duration, durationType, timeComparison, timebarEnd, timebarStart]
  )

  const getResetTimeComparisonParams = useCallback(
    (): Partial<QueryParams> => ({
      start: timebarStart,
      end: timebarEnd,
      reportTimeComparison: undefined,
    }),
    [timebarEnd, timebarStart]
  )

  return useMemo(
    () => ({ getTimeComparisonParams, getResetTimeComparisonParams }),
    [getResetTimeComparisonParams, getTimeComparisonParams]
  )
}

export const useReportTimeCompareConnect = (activityType: ReportActivityGraph) => {
  const { t } = useTranslation()
  const fitAreaInViewport = useFitAreaInViewport()
  const { replaceQueryParams } = useReplaceQueryParams()
  const [errorMsg, setErrorMsg] = useState('')
  const [durationDraft, setDurationDraft] = useState<string>()
  const timeComparison = useSelector(selectReportTimeComparison)
  const durationType = timeComparison?.durationType
  const duration = timeComparison?.duration

  const durationTypeOptions: SelectOption[] = useMemo(
    () => [
      {
        id: 'days',
        label: t((t) => t.common.days, {
          count: 2,
        }),
      },
      {
        id: 'months',
        label: t((t) => t.common.months, {
          count: 2,
        }),
      },
    ],
    [t]
  )

  const update = useCallback(
    ({ newStart, newCompareStart, newDuration, newDurationType, error }: any) => {
      const compareStart = getUTCDateTime(
        newCompareStart ? newCompareStart : (timeComparison?.compareStart as string)
      ).toISO() as string

      const duration = newDuration || timeComparison?.duration
      const durationType = newDurationType || timeComparison?.durationType

      const startFromCompareStart = getUTCDateTime(compareStart).minus({
        [durationType]: duration,
      })

      let start: string
      if (activityType === 'beforeAfter') {
        // In before/after mode, start of 1st period is calculated automatically depending on start of 2nd period (compareStart)
        start = startFromCompareStart.toISO() as string
      } else {
        start = getUTCDateTime(newStart ? newStart : timeComparison?.start).toISO() as string

        // If new duration is set, make sure there delta from start to compareStart is >= of new duration
        if (
          newDuration &&
          timeComparison?.start &&
          startFromCompareStart.toMillis() - getUTCDateTime(timeComparison?.start).toMillis() <= 0
        ) {
          start = startFromCompareStart.toISO() as string
        }
      }

      fitAreaInViewport()
      replaceQueryParams({
        reportTimeComparison: {
          start,
          compareStart,
          duration,
          durationType,
        },
      })
      if (error) {
        setErrorMsg(t((t) => t.analysis.errorPeriodComparisonDateRange))
      } else {
        setErrorMsg('')
      }
    },
    [
      timeComparison?.compareStart,
      timeComparison?.duration,
      timeComparison?.durationType,
      timeComparison?.start,
      activityType,
      fitAreaInViewport,
      t,
      replaceQueryParams,
    ]
  )

  const onStartChange = useCallback(
    (e: any) => {
      update({
        newStart: e.target.value,
        error: e.target.validity.rangeOverflow || e.target.validity.rangeUnderflow,
      })
    },
    [update]
  )

  const onCompareStartChange = useCallback(
    (e: any) => {
      update({
        newCompareStart: e.target.value,
        error: e.target.validity.rangeOverflow || e.target.validity.rangeUnderflow,
      })
    },
    [update]
  )

  const onDurationChange = useCallback(
    (e: any) => {
      const value = e.target.value
      if (
        (durationType === 'months' && value > MAX_MONTHS_TO_COMPARE) ||
        (durationType === 'days' && value > MAX_DAYS_TO_COMPARE)
      )
        return
      if (e.nativeEvent?.inputType || value === '') {
        setDurationDraft(value)
        return
      }
      setDurationDraft(undefined)
      update({ newDuration: value })
    },
    [durationType, update]
  )

  const onDurationTypeSelect = useCallback(
    (option: SelectOption) => {
      if (option.id === 'months' && duration && duration > MAX_MONTHS_TO_COMPARE) {
        update({ newDurationType: option.id, newDuration: MAX_MONTHS_TO_COMPARE })
      } else {
        update({ newDurationType: option.id })
      }
    },
    [duration, update]
  )

  const durationTypeOption = useMemo(() => {
    if (!timeComparison) return null
    return durationTypeOptions.find((o) => o.id === timeComparison?.durationType)
  }, [durationTypeOptions, timeComparison])

  const onDurationBlur = useCallback(() => {
    setDurationDraft(undefined)
    // an empty or 0 draft is dropped and the input goes back to the current duration
    if (durationDraft && Number(durationDraft) > 0 && Number(durationDraft) !== Number(duration)) {
      update({ newDuration: durationDraft })
    }
  }, [duration, durationDraft, update])

  const onDurationKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur()
  }, [])

  const durationValue = durationDraft ?? duration

  return useMemo(
    () => ({
      durationValue,
      onDurationBlur,
      onDurationKeyDown,
      onStartChange,
      onCompareStartChange,
      onDurationChange,
      onDurationTypeSelect,
      durationTypeOption,
      durationTypeOptions,
      errorMsg,
      MIN_DATE,
      MAX_DATE,
    }),
    [
      durationValue,
      onDurationBlur,
      onDurationKeyDown,
      durationTypeOption,
      durationTypeOptions,
      errorMsg,
      onCompareStartChange,
      onDurationChange,
      onDurationTypeSelect,
      onStartChange,
    ]
  )
}

export const useTimeCompareTimeDescription = (addPrefix = true) => {
  const { t } = useTranslation()
  const timeComparison = useSelector(selectReportTimeComparison)
  const reportGraph = useSelector(selectReportActivityGraph)
  if (!timeComparison) return undefined
  const startLabel = formatI18nDate(timeComparison?.start, {
    format: DateTime.DATE_MED_WITH_WEEKDAY,
  })
  const compareStartLabel = formatI18nDate(timeComparison?.compareStart, {
    format: DateTime.DATE_MED_WITH_WEEKDAY,
  })

  const durationTypeLabel: string = t((t) => t.common[timeComparison?.durationType], {
    count: parseInt(timeComparison?.duration as any),
  })
  const durationLabel = [timeComparison?.duration, durationTypeLabel].join(' ')

  let label: string =
    reportGraph === 'periodComparison'
      ? t((t) => t.analysis.periodComparisonRange, {
          compareStart: formatI18nDate(timeComparison?.compareStart, {
            format: DateTime.DATE_MED_WITH_WEEKDAY,
          }),

          start: startLabel,
          duration: durationLabel,
        })
      : t((t) => t.analysis.beforeAfterRange, {
          compareStart: compareStartLabel,
          duration: durationLabel,
        })

  if (addPrefix) {
    label = [t((t) => t.analysis.change), label].join(' ')
  }

  return label
}

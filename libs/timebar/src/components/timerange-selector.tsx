import type { ChangeEvent, MouseEventHandler, RefObject } from 'react'
import { useLayoutEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import classNames from 'classnames'
import type { DateTimeUnit } from 'luxon'
import { DateTime } from 'luxon'

import type { FourwingsInterval } from '@globalfishingwatch/deck-loaders'
import {
  FOURWINGS_INTERVALS_ORDER,
  getFourwingsInterval,
  LIMITS_BY_INTERVAL,
} from '@globalfishingwatch/deck-loaders'
import { IconButton } from '@globalfishingwatch/ui-components/icon-button'
import { Popover } from '@globalfishingwatch/ui-components/popover'
import { Select } from '@globalfishingwatch/ui-components/select'
import { Tooltip } from '@globalfishingwatch/ui-components/tooltip'

import { FIRST_YEAR_OF_DATA } from '../constants'
import type { TimebarLabels } from '../timebar-labels'
import { DEFAULT_LABELS } from '../timebar-labels'
import { getLastX, isYearInBounds } from '../utils'

import styles from './timerange-selector.module.css'

type TimeRangeSelectorProps = {
  onSubmit: (start: string, end: string) => void
  start: string
  end: string
  absoluteStart: string
  absoluteEnd: string
  latestAvailableDataDate?: string
  onDiscard: MouseEventHandler<HTMLButtonElement> | undefined
  labels?: TimebarLabels['timerange']
  /** Quick-select "last N units" options. Defaults to 30 days / 3 + 6 months / 1 year. */
  lastXOptions?: LastXOption[]
  showDateInputs?: boolean
  /** Anchor used to left-align the portaled panel with the time-range button. */
  anchorRef?: RefObject<HTMLElement | null>
}

/** A "last N units" quick-select option (e.g. last 30 days, last 3 months). */
export type LastXOption = {
  id: string
  label?: string
  num: number
  unit: DateTimeUnit
}

type DateProperty = 'year' | 'month' | 'day'

type DateInputValues = Record<DateProperty, number | undefined>
type DateInputValids = Record<DateProperty, boolean>

type TimerangeLabels = NonNullable<TimebarLabels['timerange']>

type DateInputGroupProps = {
  namePrefix: 'start' | 'end'
  groupLabel?: string
  values: DateInputValues
  date: DateTime
  valid: boolean
  startBeforeEnd: boolean
  disabledFields: Record<FourwingsInterval, boolean>
  yearMin: string | number
  yearMax: string | number
  monthDisabled?: boolean
  autoFocusYear?: boolean
  labels: TimerangeLabels
  onChange: (e: ChangeEvent<HTMLInputElement>, property: DateProperty) => void
  onBlur: (e: ChangeEvent<HTMLInputElement>, property: DateProperty) => void
}

/** A year/month/day number-input trio. Rendered once per side (start, end). */
function DateInputGroup({
  namePrefix,
  groupLabel,
  values,
  date,
  valid,
  startBeforeEnd,
  disabledFields,
  yearMin,
  yearMax,
  monthDisabled = false,
  autoFocusYear = false,
  labels,
  onChange,
  onBlur,
}: DateInputGroupProps) {
  const errorClass = { [styles.error]: !valid || !startBeforeEnd }
  return (
    <div className={styles.dateContainer}>
      <label className={styles.dateLabel}>{groupLabel}</label>
      <div className={styles.selectorsContainer}>
        <div className={classNames(styles.selectorGroup, styles.long)}>
          <label className={styles.selectorLabel}>{labels.year}</label>
          <input
            // eslint-disable-next-line jsx-a11y-x/no-autofocus
            autoFocus={autoFocusYear}
            name={`${namePrefix} year`}
            type="number"
            min={yearMin}
            max={yearMax}
            value={values.year}
            onChange={(e) => onChange(e, 'year')}
            onBlur={(e) => onBlur(e, 'year')}
            step="1"
            className={classNames(styles.input, errorClass)}
          />
        </div>
        <Tooltip content={disabledFields['MONTH'] ? labels.tooLongForMonths : ''}>
          <div className={styles.selectorGroup}>
            <label
              className={classNames(styles.selectorLabel, {
                [styles.faded]: disabledFields['MONTH'],
              })}
            >
              {labels.month}
            </label>
            <input
              name={`${namePrefix} month`}
              type="number"
              min="1"
              max="12"
              value={disabledFields['MONTH'] && values.month ? 1 : values.month}
              onChange={(e) => onChange(e, 'month')}
              onBlur={(e) => onBlur(e, 'month')}
              step="1"
              disabled={disabledFields['MONTH'] || monthDisabled}
              className={classNames(styles.input, errorClass)}
            />
          </div>
        </Tooltip>
        <Tooltip content={disabledFields['DAY'] ? labels.tooLongForDays : ''}>
          <div className={styles.selectorGroup}>
            <label
              className={classNames(styles.selectorLabel, {
                [styles.faded]: disabledFields['DAY'],
              })}
            >
              {labels.day}
            </label>
            <input
              name={`${namePrefix} day`}
              type="number"
              min="1"
              max={date.daysInMonth}
              value={disabledFields['DAY'] && values.day ? 1 : values.day}
              onChange={(e) => onChange(e, 'day')}
              onBlur={(e) => onBlur(e, 'day')}
              step="1"
              disabled={disabledFields['DAY']}
              className={classNames(styles.input, errorClass)}
            />
          </div>
        </Tooltip>
      </div>
    </div>
  )
}

const getDisabledFields = (startDate: DateTime, endDate: DateTime) => {
  const intervalsToCheck: FourwingsInterval[] = ['MONTH', 'DAY']
  return intervalsToCheck.reduce(
    (acc, limit) => {
      const limitConfig = LIMITS_BY_INTERVAL[limit]
      if (limitConfig) {
        const unit = limitConfig.unit === 'year' ? 'years' : limitConfig.unit
        const duration = endDate.diff(startDate, [unit])?.[unit]
        return { ...acc, [limit]: Math.ceil(duration) > limitConfig.value }
      }
      return acc
    },
    {} as Record<FourwingsInterval, boolean>
  )
}

function TimeRangeSelector({
  onSubmit,
  start,
  end,
  absoluteStart,
  absoluteEnd,
  latestAvailableDataDate = '',
  onDiscard,
  labels = DEFAULT_LABELS.timerange,
  lastXOptions: lastXOptionsProp,
  showDateInputs = true,
  anchorRef,
}: TimeRangeSelectorProps) {
  const [panelPosition, setPanelPosition] = useState({ left: 0, bottom: 0 })

  useLayoutEffect(() => {
    const updatePosition = () => {
      const anchor = anchorRef?.current
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      setPanelPosition({
        left: rect.left,
        // Sit just above the time-range button (timebar chrome).
        bottom: window.innerHeight - rect.top,
      })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => window.removeEventListener('resize', updatePosition)
  }, [anchorRef])

  const bounds = useMemo(
    () => ({
      min: DateTime.fromISO(absoluteStart, { zone: 'utc' }).toISO()?.slice(0, 10) || '',
      max: DateTime.fromISO(absoluteEnd, { zone: 'utc' }).toISO()?.slice(0, 10) || '',
    }),
    [absoluteStart, absoluteEnd]
  )

  const lastXOptions = useMemo<LastXOption[]>(
    () =>
      lastXOptionsProp ?? [
        { id: 'lastYear', label: labels.lastYear, num: 1, unit: 'year' },
        { id: 'last6months', label: labels.last6months, num: 6, unit: 'month' },
        { id: 'last3months', label: labels.last3months, num: 3, unit: 'month' },
        { id: 'last30days', label: labels.last30days, num: 30, unit: 'day' },
      ],
    [lastXOptionsProp, labels.last30days, labels.last3months, labels.last6months, labels.lastYear]
  )

  // Initialized once from props (matches the legacy constructor — inputs don't reset on prop change).
  const [startInputValues, setStartInputValues] = useState<DateInputValues>(() => {
    const date = DateTime.fromISO(start, { zone: 'utc' })
    return { year: date.year, month: date.month, day: date.day }
  })
  const [endInputValues, setEndInputValues] = useState<DateInputValues>(() => {
    const date = DateTime.fromISO(end, { zone: 'utc' })
    return { year: date.year, month: date.month, day: date.day }
  })
  const [startInputValids, setStartInputValids] = useState<DateInputValids>(() => ({
    year: isYearInBounds(DateTime.fromISO(start, { zone: 'utc' }).year, {
      absoluteStart,
      absoluteEnd,
    }),
    month: true,
    day: true,
  }))
  const [endInputValids, setEndInputValids] = useState<DateInputValids>(() => ({
    year: isYearInBounds(DateTime.fromISO(end, { zone: 'utc' }).year, {
      absoluteStart,
      absoluteEnd,
    }),
    month: true,
    day: true,
  }))
  const [quickSelectOpen, setQuickSelectOpen] = useState(false)

  const maxLastX = Math.max(...lastXOptions.map((o) => o.num))
  const [lastXNum, setLastXNum] = useState<number | ''>(() => {
    const current = DateTime.fromISO(end, { zone: 'utc' }).diff(
      DateTime.fromISO(start, { zone: 'utc' }),
      lastXOptions[0].unit
    )
    return Math.min(maxLastX, Math.max(1, Math.round(current.as(lastXOptions[0].unit))))
  })
  const lastXNumValid = lastXNum !== '' && lastXNum >= 1 && lastXNum <= maxLastX

  const submit = (start: DateTime, end: DateTime) => {
    const disabledFields = getDisabledFields(start, end)
    const interval = getFourwingsInterval(
      start.toMillis(),
      end.toMillis(),
      FOURWINGS_INTERVALS_ORDER
    )

    // on release, "stick" to day/hour
    const newStart = DateTime.fromObject(
      {
        year: start.year,
        month: disabledFields['MONTH'] ? 1 : start.month,
        day: disabledFields['DAY'] ? 1 : start.day,
        hour: interval === 'HOUR' ? start.hour : 0,
      },
      { zone: 'utc' }
    ).toISO()
    const newEnd = DateTime.fromObject(
      {
        year: end.year,
        month: disabledFields['MONTH'] ? 1 : end.month,
        day: disabledFields['DAY'] ? 1 : end.day,
        hour: interval === 'HOUR' ? end.hour : 0,
      },
      { zone: 'utc' }
    )
      .startOf(interval.toLowerCase() as DateTimeUnit)
      .toISO()

    if (newStart && newEnd) {
      onSubmit(newStart, newEnd)
    }
  }

  const onLastXSelect = (option: LastXOption) => {
    const { start, end } = getLastX(option.num, option.unit, latestAvailableDataDate)
    if (!start || !end) {
      return
    }
    const startDateTime = DateTime.fromISO(start, { zone: 'utc' })
    const endDateTime = DateTime.fromISO(end, { zone: 'utc' })
    const interval = getFourwingsInterval(
      startDateTime.toMillis(),
      endDateTime.toMillis(),
      FOURWINGS_INTERVALS_ORDER
    )
    submit(
      startDateTime.endOf(interval.toLowerCase() as DateTimeUnit).plus({ millisecond: 1 }),
      endDateTime.endOf(interval.toLowerCase() as DateTimeUnit).plus({ millisecond: 1 })
    )
  }

  const onDateChange = (
    e: ChangeEvent<HTMLInputElement>,
    property: DateProperty,
    values: DateInputValues,
    setValues: (next: DateInputValues) => void,
    setValids: (update: (prev: DateInputValids) => DateInputValids) => void
  ) => {
    if (property === 'year' && e.target.value.length > 4) {
      e.target.value = e.target.value.slice(0, 4)
    }
    const eventValue = parseInt(e.target.value)
    const date = DateTime.fromObject(values, { zone: 'utc' })
    const currentMonthDays = eventValue
      ? DateTime.fromObject(
          {
            year: property === 'year' ? eventValue : date.year,
            month: property === 'month' ? eventValue : date.month,
          },
          { zone: 'utc' }
        ).daysInMonth
      : undefined
    const dateHigherThanDaysInMonth = date.day > currentMonthDays!
    const nextValues = {
      ...values,
      day: dateHigherThanDaysInMonth ? currentMonthDays : date.day,
      [property]: eventValue || undefined,
    }
    if (!DateTime.fromObject(nextValues).isValid) {
      return
    }
    setValues(nextValues)
    const valid = e.target.validity.valid
    setValids((prev) => ({ ...prev, [property]: valid }))
  }

  const onDateBlur = (
    e: ChangeEvent<HTMLInputElement>,
    property: DateProperty,
    setValues: (update: (prev: DateInputValues) => DateInputValues) => void,
    setValids: (update: (prev: DateInputValids) => DateInputValids) => void
  ) => {
    if (e.target.value === '') {
      setValues((prev) => ({ ...prev, [property]: undefined }))
      setValids((prev) => ({ ...prev, [property]: true }))
    }
  }

  const onStartChange = (e: ChangeEvent<HTMLInputElement>, property: DateProperty) =>
    onDateChange(e, property, startInputValues, setStartInputValues, setStartInputValids)
  const onEndChange = (e: ChangeEvent<HTMLInputElement>, property: DateProperty) =>
    onDateChange(e, property, endInputValues, setEndInputValues, setEndInputValids)
  const onStartBlur = (e: ChangeEvent<HTMLInputElement>, property: DateProperty) =>
    onDateBlur(e, property, setStartInputValues, setStartInputValids)
  const onEndBlur = (e: ChangeEvent<HTMLInputElement>, property: DateProperty) =>
    onDateBlur(e, property, setEndInputValues, setEndInputValids)

  const startDate = DateTime.fromObject(startInputValues, { zone: 'utc' })
  const startValid =
    Object.values(startInputValids).every((valid) => valid) &&
    Object.values(startInputValues).every((value) => !!value) &&
    startDate.isValid
  const endDate = DateTime.fromObject(endInputValues, { zone: 'utc' })
  const endValid =
    Object.values(endInputValids).every((valid) => valid) &&
    Object.values(endInputValues).every((value) => !!value) &&
    endDate.isValid
  const startBeforeEnd = startValid && endValid ? startDate.toISO()! < endDate.toISO()! : false

  let errorMessage = ''
  if (!startValid || !endValid) {
    errorMessage = `${labels.selectAValidDate}: ${bounds.min ? bounds.min.slice(0, 4) : ''} - ${(bounds.max
      ? parseInt(bounds.max.slice(0, 4)) + 1
      : DateTime.now().year
    ).toString()}`
  } else if (!startBeforeEnd) {
    errorMessage = labels.endBeforeStart || ''
  }

  const disabledFields = getDisabledFields(startDate, endDate)

  const submitLastXNum = () => {
    if (lastXNumValid) {
      onLastXSelect({ ...lastXOptions[0], id: `last${lastXNum}`, num: lastXNum })
    }
  }

  const content = (
    <div className={styles.TimeRangeSelector} style={panelPosition}>
      <button
        type="button"
        data-testid="timerange-veil"
        className={styles.veil}
        aria-label="Close"
        onClick={onDiscard}
      />
      <div className={styles.inner}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!showDateInputs) {
              submitLastXNum()
            } else if (startValid && endValid) {
              submit(startDate, endDate)
            }
          }}
        >
          <h2 className={styles.title}>{labels.title}</h2>
          {showDateInputs && (
            <div className={styles.datesContainer}>
              <DateInputGroup
                namePrefix="start"
                groupLabel={labels.start}
                values={startInputValues}
                date={startDate}
                valid={startValid}
                startBeforeEnd={startBeforeEnd}
                disabledFields={disabledFields}
                yearMin={bounds.min.slice(0, 4)}
                yearMax={bounds.max.slice(0, 4)}
                autoFocusYear
                labels={labels}
                onChange={onStartChange}
                onBlur={onStartBlur}
              />
              <DateInputGroup
                namePrefix="end"
                groupLabel={labels.end}
                values={endInputValues}
                date={endDate}
                valid={endValid}
                startBeforeEnd={startBeforeEnd}
                disabledFields={disabledFields}
                yearMin={FIRST_YEAR_OF_DATA}
                yearMax={(new Date().getUTCFullYear() + 1).toString()}
                monthDisabled={(endInputValues.year ?? 0) > parseInt(bounds.max.slice(0, 4))}
                labels={labels}
                onChange={onEndChange}
                onBlur={onEndBlur}
              />
            </div>
          )}
          {showDateInputs && <span className={styles.errorMessage}>{errorMessage}</span>}
          {!showDateInputs && (
            <div className={styles.lastXNumContainer}>
              <span>{labels.last ?? DEFAULT_LABELS.timerange.last}</span>
              <div className={classNames(styles.lastXNumInput, { [styles.error]: !lastXNumValid })}>
                <input
                  // eslint-disable-next-line jsx-a11y-x/no-autofocus
                  autoFocus
                  name="lastXNum"
                  type="number"
                  min={1}
                  max={maxLastX}
                  step={1}
                  value={lastXNum}
                  onChange={(e) =>
                    setLastXNum(e.target.value === '' ? '' : parseInt(e.target.value))
                  }
                  className={styles.input}
                />
                <Select
                  className={styles.lastXNumSelect}
                  direction="top"
                  align="right"
                  placeholder=""
                  options={lastXOptions.map((o) => ({ id: o.id, label: String(o.num) }))}
                  onSelect={(selected) => {
                    const option = lastXOptions.find((o) => o.id === selected.id)
                    if (option) setLastXNum(option.num)
                  }}
                />
              </div>
              <span>
                {lastXNum === 1
                  ? (labels.hour ?? DEFAULT_LABELS.timerange.hour)
                  : (labels.hours ?? DEFAULT_LABELS.timerange.hours)}
              </span>
            </div>
          )}
          <div className={styles.actions}>
            {!showDateInputs && (
              <Tooltip
                className={styles.panelTooltip}
                content={
                  lastXNumValid
                    ? ''
                    : (labels.invalidLastX ?? DEFAULT_LABELS.timerange.invalidLastX).replace(
                        '{{max}}',
                        String(maxLastX)
                      )
                }
              >
                <span className={styles.lastXNumDone}>
                  <button type="submit" disabled={!lastXNumValid} className={styles.cta}>
                    {labels.done}
                  </button>
                </span>
              </Tooltip>
            )}
            {showDateInputs && (
              <Popover
                open={quickSelectOpen}
                onOpenChange={setQuickSelectOpen}
                placement="top-start"
                showArrow={false}
                className={styles.quickSelectPopover}
                content={
                  <ul className={styles.quickSelectMenu}>
                    {lastXOptions.map((option) => (
                      <li key={option.id}>
                        <button
                          type="button"
                          className={styles.quickSelectOption}
                          onClick={() => {
                            setQuickSelectOpen(false)
                            onLastXSelect(option)
                          }}
                        >
                          {option.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                }
              >
                <span>
                  <Tooltip
                    className={styles.panelTooltip}
                    content={labels.quickSelect ?? DEFAULT_LABELS.timerange.quickSelect}
                  >
                    <span>
                      <IconButton icon="lightning" type="border" />
                    </span>
                  </Tooltip>
                </span>
              </Popover>
            )}
            {showDateInputs && (
              <button
                type="submit"
                disabled={!startValid || !endValid || !startBeforeEnd}
                className={styles.cta}
                onClick={() => {
                  if (startValid && endValid) {
                    submit(startDate, endDate)
                  }
                }}
              >
                {labels.done}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )

  if (typeof document === 'undefined') return content
  return createPortal(content, document.body)
}

export default TimeRangeSelector

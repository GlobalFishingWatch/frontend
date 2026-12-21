import type { CSSProperties, ReactNode } from 'react'
import { Fragment, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Text,
  Tooltip,
  usePlotArea,
  XAxis,
  YAxis,
} from 'recharts'

import { IconButton } from '@globalfishingwatch/ui-components'

import { selectTimeRange } from 'features/_map/workspace/selectors/app.timebar.selectors'
import type { RowModel } from 'features/migramar/migramar.selectors'
import type {
  MigramarDispersionType,
  MigramarIndicator,
  MigramarRow,
  MigramarRowYear,
} from 'features/migramar/migramar.types'
import {
  CATEGORIES,
  getCategory,
  getMigramarModelSummary,
  getMigramarRowValue,
  getMigramarText,
  getYearsFromRow,
  isInverseIndicator,
  OBSERVED_ANALYSIS_ID,
  parseYearCell,
} from 'features/migramar/migramar.utils'

import styles from 'features/_reports/tabs/environment/ReportEnvironment.module.css'

function parseBaselineYears(raw: string): number[] | null {
  const years = raw
    .trim()
    .split('-')
    .map((y) => parseInt(y.trim()))
  if (years.length !== 2) return null
  return years
}

type ChartPoint = {
  year: number
  status: number | null
  category: number | null
  trend: number | null
  gamm: number | null
  dispersion: number | [number, number] | null
  dispersionLow: number | null
  dispersionHigh: number | null
}

function CustomDot(props: any) {
  const { cx, cy, payload } = props
  if (payload.value === null) return null
  return (
    <circle
      cx={cx}
      cy={cy}
      r={5}
      fill={payload.category ? CATEGORIES[payload.category] : 'var(--color-primary-blue)'}
      stroke="var(--color-secondary-blue)"
    />
  )
}

const DISPERSION_CAP_WIDTH = 4
const NOT_APPLICABLE_DISPERSION_ID = 'not_applicable'

const TIME_RANGE_BAR_HEIGHT = 2
const CHART_HEIGHT = 320

// Marks the years of the current time range along the x axis
function TimeRangeBar({
  yearsCount,
  x = 0,
  y = 0,
  width = 0,
  height = 0,
}: { yearsCount: number } & Partial<DOMRect>) {
  const plotArea = usePlotArea()
  if (!plotArea) return null
  // extend to the midpoint with the next year, without leaving the plot
  const halfStep = plotArea.width / Math.max(yearsCount - 1, 1) / 2
  const left = Math.max(x - halfStep, plotArea.x)
  const right = Math.min(x + width + halfStep, plotArea.x + plotArea.width)
  return (
    <rect
      x={left}
      y={y + height}
      width={right - left}
      height={TIME_RANGE_BAR_HEIGHT}
      fill="var(--color-primary-blue)"
    />
  )
}

function DispersionBar({
  x1,
  y1,
  y2,
  className,
}: {
  x1?: number
  y1?: number
  y2?: number
  className?: string
}) {
  if (x1 === undefined || y1 === undefined || y2 === undefined) return <g />
  return (
    <g stroke="rgba(var(--primary-blue-rgb), 0.4)" strokeWidth={1.5} className={className}>
      <line x1={x1} y1={y1} x2={x1} y2={y2} />
      <line x1={x1 - DISPERSION_CAP_WIDTH} y1={y1} x2={x1 + DISPERSION_CAP_WIDTH} y2={y1} />
      <line x1={x1 - DISPERSION_CAP_WIDTH} y1={y2} x2={x1 + DISPERSION_CAP_WIDTH} y2={y2} />
    </g>
  )
}

/** Same look as the observed line and its dots, without a category colour */
function ObservedLineIcon() {
  return (
    <svg width={24} height={10} className={styles.migramarModelIcon} aria-hidden>
      <g stroke="var(--color-secondary-blue)">
        <line x1={0} y1={5} x2={24} y2={5} strokeWidth={1.5} />
        <circle cx={12} cy={5} r={4} fill="var(--color-white)" />
      </g>
    </svg>
  )
}

/** Same look as the line predicted by the model */
function ModelLineIcon() {
  return (
    <svg width={24} height={10} className={styles.migramarModelIcon} aria-hidden>
      <line x1={0} y1={5} x2={24} y2={5} stroke="var(--color-terthiary-blue)" strokeWidth={8} />
      <line
        x1={0}
        y1={5}
        x2={24}
        y2={5}
        stroke="rgba(var(--primary-blue-rgb), 0.3)"
        strokeDasharray="3 3"
      />
    </svg>
  )
}

function CustomTooltip({
  active,
  payload,
  dispersionLabel,
  modelLabel,
}: {
  active?: boolean
  payload?: any[]
  dispersionLabel?: string
  modelLabel?: string
}) {
  const { t } = useTranslation()
  if (!active || !payload?.length) return null
  const { year, status, category, gamm, dispersion } = payload[0].payload as ChartPoint
  if (status === null) return null
  return (
    <div className={styles.migramarTooltip}>
      <label>{year}</label>
      <div className={styles.migramarTooltipRow}>
        <span>
          <label>{t((t) => t.analysis.migramar.avp)}</label>
          {category !== null && (
            <div className={styles.migramarDot} style={{ background: CATEGORIES[category] }} />
          )}{' '}
          {status.toFixed(2)}
        </span>
      </div>
      {dispersion !== null && (
        <Fragment>
          {dispersionLabel && <label>{dispersionLabel}</label>}
          {Array.isArray(dispersion)
            ? `${dispersion[0].toFixed(2)} – ${dispersion[1].toFixed(2)}`
            : dispersion.toFixed(2)}
        </Fragment>
      )}
      {gamm !== null && (
        <Fragment>
          <label>{modelLabel || t((t) => t.analysis.migramar.gamm)}</label>
          {gamm.toFixed(2)}
        </Fragment>
      )}
    </div>
  )
}

function ReportEnvironmentMigramarGraph({
  row,
  indicator,
  dispersionType,
  models,
  model,
  dataSource,
}: {
  models: RowModel[]
  /** data owner line, shown last in the analysis box */
  dataSource?: ReactNode
  /** the row's statistical model, which predicted the model line */
  model?: RowModel
  row: MigramarRow
  indicator?: MigramarIndicator
  dispersionType?: MigramarDispersionType
}) {
  const { t, i18n } = useTranslation()
  // an id missing from the dispersion_types tab still shows, as the raw id
  const dispersionLabel =
    getMigramarText(dispersionType, 'label', i18n.language) || row.dispersion_type?.trim()

  const inverse = isInverseIndicator(indicator)
  const data = useMemo<ChartPoint[]>(() => {
    const initialVal = parseFloat(row.estimated_initial_value) || null
    const finalVal = parseFloat(row.estimated_final_value) || null
    const points = getYearsFromRow(row)
      .map((year) => ({ year, ...parseYearCell(row[String(year) as MigramarRowYear]) }))
      // a year with no indicator value (NA;NA;NA or empty) shows no point; lines join across it
      .filter((cell) => cell.value !== null)
    const firstYear = points[0]?.year
    const lastYear = points.at(-1)?.year

    // not_applicable has no error bar, even if the slot holds a number
    const hasDispersion = row.dispersion_type?.trim() !== NOT_APPLICABLE_DISPERSION_ID

    return points.map(({ year, value: status, model: gamm, dispersion: rawDispersion }) => {
      const dispersion = hasDispersion && status !== null ? rawDispersion : null
      // a range gives the bar ends as written; one number is drawn symmetric, value ± d
      const [dispersionLow, dispersionHigh] = Array.isArray(dispersion)
        ? dispersion
        : dispersion !== null && status !== null
          ? [status - dispersion, status + dispersion]
          : [null, null]
      return {
        year,
        status,
        gamm,
        dispersion,
        dispersionLow,
        dispersionHigh,
        category: status !== null ? getCategory(status, row, inverse) : null,
        trend: year === firstYear ? initialVal : year === lastYear ? finalVal : null,
      }
    })
  }, [row, inverse])

  // The x axis only has the years with data, so the shaded area runs from the first to the last
  // of those inside the baseline range (a baseline year without data is not on the axis)
  const baselineRange = row.baseline_years ? parseBaselineYears(row.baseline_years) : null
  const baselineDataYears = baselineRange
    ? data.map((p) => p.year).filter((y) => y >= baselineRange[0] && y <= baselineRange[1])
    : []
  const baselineYears = baselineDataYears.length
    ? [baselineDataYears[0], baselineDataYears.at(-1)!]
    : null

  const { start, end } = useSelector(selectTimeRange)
  const startYear = new Date(start).getUTCFullYear()
  // end is exclusive: a range ending on Jan 1st does not include that year
  const endYear = new Date(new Date(end).getTime() - 1).getUTCFullYear()
  const isInTimeRange = (year: number) => year >= startYear && year <= endYear
  const timeRangeYears = data.map((p) => p.year).filter(isInTimeRange)

  // a data row can override the indicator's default y-axis title
  const yAxisLabel =
    getMigramarText(row, 'y_axis', i18n.language) ||
    getMigramarText(indicator, 'y_axis', i18n.language)

  const hasCategories = data.some((p) => p.category !== null)
  // the value the area is coloured by in the map
  const mapValue = getMigramarRowValue(row, endYear, inverse)
  const hasModelLine = data.some((p) => p.gamm !== null)
  const modelSummary = getMigramarModelSummary(row)
  const comments = row.description?.trim()
  const modelLabel = getMigramarText(model, 'label', i18n.language) || model?.id
  const summaryItems = modelSummary
    ? [
        { label: t((t) => t.analysis.migramar.pValue), value: modelSummary.pValue },
        {
          label: t((t) => t.analysis.migramar.estimatedInitialValue),
          value: modelSummary.estimatedInitial,
        },
        {
          label: t((t) => t.analysis.migramar.estimatedFinalValue),
          value: modelSummary.estimatedFinal,
        },
        { label: t((t) => t.analysis.migramar.netChange), value: modelSummary.netChange },
      ]
    : []

  const [activeYear, setActiveYear] = useState<number | null>(null)
  // print scales the svg drawn at screen width, the container needs its proportions
  const [chartWidth, setChartWidth] = useState<number>()
  const activePoint = data.find((p) => p.year === activeYear && p.dispersionLow !== null)

  return (
    <>
      <ResponsiveContainer
        width="100%"
        height={CHART_HEIGHT}
        className={styles.migramarChart}
        onResize={setChartWidth}
        style={
          chartWidth
            ? ({ '--migramar-chart-ratio': `${chartWidth} / ${CHART_HEIGHT}` } as CSSProperties)
            : undefined
        }
      >
        <LineChart
          data={data}
          margin={{ top: 12, right: 16, left: yAxisLabel ? -16 : -32, bottom: 0 }}
          onMouseMove={({ activeLabel }) =>
            setActiveYear(activeLabel != null ? Number(activeLabel) : null)
          }
          onMouseLeave={() => setActiveYear(null)}
        >
          <CartesianGrid
            vertical={false}
            stroke="var(--color-terthiary-blue)"
            strokeOpacity={0.3}
          />
          <XAxis
            dataKey="year"
            tick={({ className, ...props }) =>
              isInTimeRange(props.payload.value) ? (
                <Text
                  {...props}
                  className={`${className} custom-tick-fill`}
                  style={{ fill: 'var(--color-primary-blue)' }}
                >
                  {props.payload.value}
                </Text>
              ) : (
                <Text {...props} className={className}>
                  {props.payload.value}
                </Text>
              )
            }
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            tick={{ fontSize: 11 }}
            tickFormatter={(value: number) => String(parseFloat(value.toFixed(2)))}
            tickLine={false}
            axisLine={false}
            // extra room for the rotated title so it never touches long tick values (e.g. 1.105)
            width={yAxisLabel ? 76 : 60}
            domain={['auto', 'auto']}
            label={
              yAxisLabel
                ? ({ viewBox }: { viewBox?: { x: number; y: number; height: number } }) => {
                    if (!viewBox) return null
                    const x = viewBox.x + 20
                    const y = viewBox.y + viewBox.height / 2
                    return (
                      <text
                        x={x}
                        y={y}
                        transform={`rotate(-90, ${x}, ${y})`}
                        textAnchor="middle"
                        dominantBaseline="hanging"
                        className="recharts-cartesian-axis-tick-value"
                        style={{ textTransform: 'none' }}
                      >
                        {yAxisLabel}
                      </text>
                    )
                  }
                : undefined
            }
          />
          <Tooltip
            content={<CustomTooltip dispersionLabel={dispersionLabel} modelLabel={modelLabel} />}
          />
          {(['dispersionLow', 'dispersionHigh'] as const).map((dataKey) => (
            <Line
              key={dataKey}
              dataKey={dataKey}
              stroke="none"
              dot={false}
              activeDot={false}
              tooltipType="none"
              isAnimationActive={false}
            />
          ))}
          {/* every bar at once in print and in the image download, which show .print-only */}
          {data.map(
            (point) =>
              point.dispersionLow !== null &&
              point.dispersionHigh !== null && (
                <ReferenceLine
                  key={point.year}
                  segment={[
                    { x: point.year, y: point.dispersionLow },
                    { x: point.year, y: point.dispersionHigh },
                  ]}
                  ifOverflow="visible"
                  shape={(props: any) => <DispersionBar {...props} className="print-only" />}
                />
              )
          )}
          {activePoint && (
            <ReferenceLine
              segment={[
                { x: activePoint.year, y: activePoint.dispersionLow ?? undefined },
                { x: activePoint.year, y: activePoint.dispersionHigh ?? undefined },
              ]}
              ifOverflow="visible"
              shape={DispersionBar}
            />
          )}
          <Line
            type="linear"
            dataKey="status"
            stroke="var(--color-secondary-blue)"
            strokeWidth={1.5}
            dot={<CustomDot />}
            activeDot={false}
            isAnimationActive={false}
            connectNulls={true}
          />
          {baselineYears && (
            <ReferenceArea
              x1={baselineYears[0]}
              x2={baselineYears[1]}
              ifOverflow="hidden"
              fill="#888888"
              fillOpacity={0.1}
              stroke="none"
            />
          )}
          <Line
            type="monotone"
            dataKey="gamm"
            stroke="rgba(var(--primary-blue-rgb), 0.3)"
            strokeWidth={1}
            strokeDasharray="3 3"
            dot={false}
            activeDot={false}
            isAnimationActive={false}
            connectNulls={true}
          />
          <Line
            type="monotone"
            dataKey="gamm"
            stroke="var(--color-terthiary-blue)"
            strokeWidth={8}
            dot={false}
            activeDot={false}
            isAnimationActive={false}
            connectNulls={true}
          />
          <Line
            type="monotone"
            dataKey="trend"
            stroke="rgba(var(--primary-blue-rgb), 0.3)"
            strokeWidth={1.5}
            strokeDasharray="3 3"
            dot={false}
            activeDot={false}
            isAnimationActive={false}
            connectNulls={true}
          />
          {timeRangeYears.length > 0 && (
            <ReferenceArea
              x1={timeRangeYears[0]}
              x2={timeRangeYears.at(-1)}
              ifOverflow="visible"
              shape={<TimeRangeBar yearsCount={data.length} />}
            />
          )}
        </LineChart>
      </ResponsiveContainer>
      {(baselineYears || hasCategories) && (
        <div className={styles.migramarLegend}>
          {baselineYears && (
            <div className={styles.migramarLegendItem}>
              <span className={styles.migramarBaseline} />
              {t((t) => t.analysis.migramar.baselineYears)}
            </div>
          )}
          {hasCategories &&
            Object.entries(CATEGORIES).map(([cat, color]) => (
              <div key={cat} className={styles.migramarLegendItem}>
                <span className={styles.migramarDot} style={{ background: color }} />
                {t((t) => (t.analysis.migramar as any)[`category_${cat}`])}
              </div>
            ))}
        </div>
      )}
      {mapValue?.category && (
        <p className={cx(styles.migramarLegendNote, 'print-hidden')}>
          {t((t) => t.analysis.migramar.mapColorYear, { year: mapValue.year })}
        </p>
      )}
      {(models.length > 0 || comments || dataSource) && (
        <div className={styles.migramarModels}>
          <label>{t((t) => t.analysis.migramar.analysis)}</label>
          {models.map((model) => {
            const description = getMigramarText(model, 'description', i18n.language)
            return (
              <div key={model.id}>
                <div className={styles.migramarModel}>
                  {model.id === OBSERVED_ANALYSIS_ID ? (
                    <ObservedLineIcon />
                  ) : (
                    hasModelLine && <ModelLineIcon />
                  )}
                  {getMigramarText(model, 'label', i18n.language) || model.id}
                  {description && (
                    <span className={cx(styles.migramarLabelInfo, 'print-hidden')}>
                      <IconButton
                        icon="info"
                        size="tiny"
                        tooltip={description}
                        tooltipPlacement="top"
                      />
                    </span>
                  )}
                </div>
                {/* there are no tooltips in print and screenshots */}
                {description && (
                  <p className={cx(styles.migramarModelDescription, 'print-only')}>{description}</p>
                )}
              </div>
            )
          })}
          {modelSummary && (
            <dl>
              {summaryItems.map(
                ({ label, value }) =>
                  value !== null && (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  )
              )}
            </dl>
          )}
          {comments && (
            <p className={styles.migramarModel}>
              {t((t) => t.analysis.migramar.comments)}: {comments}
            </p>
          )}
          {dataSource && <p className={styles.migramarModel}>{dataSource}</p>}
        </div>
      )}
    </>
  )
}

export default ReportEnvironmentMigramarGraph

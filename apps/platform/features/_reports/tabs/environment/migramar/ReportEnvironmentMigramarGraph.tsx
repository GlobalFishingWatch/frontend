import { Fragment, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { IconButton } from '@globalfishingwatch/ui-components'

import {
  CATEGORIES,
  getCategory,
  getMigramarModelSummary,
  getMigramarText,
  getYearsFromRow,
  isInverseIndicator,
  parseYearCell,
} from 'features/_reports/tabs/environment/migramar/migramar.utils'
import type { MigramarRow, MigramarRowYear } from 'routes/api/migramar/$areaId'
import type { MigramarDispersionType, MigramarIndicator } from 'routes/api/migramar/options'

import styles from '../ReportEnvironment.module.css'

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
  dispersion: number | null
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

function DispersionBar({ x1, y1, y2 }: { x1?: number; y1?: number; y2?: number }) {
  if (x1 === undefined || y1 === undefined || y2 === undefined) return <g />
  return (
    <g stroke="var(--color-secondary-blue)" strokeWidth={1.5}>
      <line x1={x1} y1={y1} x2={x1} y2={y2} />
      <line x1={x1 - DISPERSION_CAP_WIDTH} y1={y1} x2={x1 + DISPERSION_CAP_WIDTH} y2={y1} />
      <line x1={x1 - DISPERSION_CAP_WIDTH} y1={y2} x2={x1 + DISPERSION_CAP_WIDTH} y2={y2} />
    </g>
  )
}

function CustomTooltip({
  active,
  payload,
  dispersionLabel,
}: {
  active?: boolean
  payload?: any[]
  dispersionLabel?: string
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
          {dispersion.toFixed(2)}
        </Fragment>
      )}
      {gamm !== null && (
        <Fragment>
          <label>{t((t) => t.analysis.migramar.gamm)}</label>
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
  modelName,
  modelDescription,
}: {
  modelName?: string
  modelDescription?: string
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
    const initialVal = parseFloat(row.Estimated_initial_value) || null
    const finalVal = parseFloat(row.Estimated_final_value) || null
    const points = getYearsFromRow(row)
      .map((year) => ({ year, ...parseYearCell(row[String(year) as MigramarRowYear]) }))
      // a year with no indicator value (NA;NA;NA or empty) shows no point; lines join across it
      .filter((cell) => cell.value !== null)
    const firstYear = points[0]?.year
    const lastYear = points.at(-1)?.year

    return points.map(({ year, value: status, model: gamm, dispersion }) => ({
      year,
      status,
      gamm,
      dispersion,
      dispersionLow: status !== null && dispersion !== null ? status - dispersion : null,
      dispersionHigh: status !== null && dispersion !== null ? status + dispersion : null,
      category: status !== null ? getCategory(status, row, inverse) : null,
      trend: year === firstYear ? initialVal : year === lastYear ? finalVal : null,
    }))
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

  // a data row can override the indicator's default y-axis title
  const yAxisLabel =
    getMigramarText(row, 'y_axis', i18n.language) ||
    getMigramarText(indicator, 'y_axis', i18n.language)

  const hasCategories = data.some((p) => p.category !== null)
  const modelSummary = getMigramarModelSummary(row)
  const comments = row.Comments?.trim()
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
  const activePoint = data.find((p) => p.year === activeYear && p.dispersionLow !== null)

  return (
    <>
      <ResponsiveContainer width="100%" height={320}>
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
          <XAxis dataKey="year" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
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
          <Tooltip content={<CustomTooltip dispersionLabel={dispersionLabel} />} />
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
      {modelName && (
        <p className={styles.migramarModel}>
          {t((t) => t.analysis.migramar.model)}: {modelName}
          {(modelDescription || modelSummary) && (
            <span className={styles.migramarLabelInfo}>
              <IconButton
                icon="info"
                size="tiny"
                tooltipPlacement="top"
                tooltip={
                  <div className={styles.migramarModelTooltip}>
                    {modelDescription && <p>{modelDescription}</p>}
                    {modelSummary && (
                      <dl>
                        {summaryItems.map(
                          ({ label, value }) =>
                            value !== null && (
                              <Fragment key={label}>
                                <dt>{label}</dt>
                                <dd>{value}</dd>
                              </Fragment>
                            )
                        )}
                      </dl>
                    )}
                  </div>
                }
              />
            </span>
          )}
        </p>
      )}
      {comments && (
        <p className={styles.migramarModel}>
          {t((t) => t.analysis.migramar.comments)}: {comments}
        </p>
      )}
    </>
  )
}

export default ReportEnvironmentMigramarGraph

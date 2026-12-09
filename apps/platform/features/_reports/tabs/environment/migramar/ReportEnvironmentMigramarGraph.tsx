import { Fragment, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import {
  CATEGORIES,
  getCategory,
  getMigramarText,
  getYearsFromRow,
  isInverseIndicator,
} from 'features/_reports/tabs/environment/migramar/migramar.utils'
import type { MigramarRow, MigramarRowYear } from 'routes/api/migramar/$areaId'
import type { MigramarIndicator } from 'routes/api/migramar/options'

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

function CustomTooltip({ active, payload }: { active?: boolean; payload?: any[] }) {
  const { t } = useTranslation()
  if (!active || !payload?.length) return null
  const { year, status, category, gamm } = payload[0].payload as ChartPoint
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
}: {
  row: MigramarRow
  indicator?: MigramarIndicator
}) {
  const { t, i18n } = useTranslation()

  const baselineYears = row.baseline_years ? parseBaselineYears(row.baseline_years) : null

  const inverse = isInverseIndicator(indicator)
  const data = useMemo<ChartPoint[]>(() => {
    const initialVal = parseFloat(row.Estimated_initial_value) || null
    const finalVal = parseFloat(row.Estimated_final_value) || null
    const years = getYearsFromRow(row)
    const yearsWithData = years.filter((y) => {
      const raw = row[String(y) as MigramarRowYear]
      return raw !== undefined && raw.trim() !== ''
    })
    const firstYear = yearsWithData[0]
    const lastYear = yearsWithData[yearsWithData.length - 1]

    return years
      .map((year) => {
        const raw = row[String(year) as MigramarRowYear].trim()
        const parts = raw !== undefined && raw !== '' ? raw.split(';') : []
        // parts[0] is the status (AVP), parts[1] is the GAMM
        const status = parts[0] ? parseFloat(parts[0]) : null
        const gamm = parts[1] ? parseFloat(parts[1]) : null
        const trend = year === firstYear ? initialVal : year === lastYear ? finalVal : null
        return {
          year,
          status,
          gamm,
          category: status !== null ? getCategory(status, row, inverse) : null,
          trend,
        }
      })
      .filter((point) => point.status !== null)
  }, [row, inverse])

  // a data row can override the indicator's default y-axis title
  const yAxisLabel =
    getMigramarText(row, 'y_axis', i18n.language) ||
    getMigramarText(indicator, 'y_axis', i18n.language)

  return (
    <>
      <ResponsiveContainer width="100%" height={320}>
        <LineChart
          data={data}
          margin={{ top: 12, right: 16, left: yAxisLabel ? -16 : -32, bottom: 0 }}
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
          <Tooltip content={<CustomTooltip />} />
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
      {(baselineYears || data.some((p) => p.category !== null)) && (
        <div className={styles.migramarLegend}>
          {baselineYears && (
            <div className={styles.migramarLegendItem}>
              <span className={styles.migramarBaseline} />
              {t((t) => t.analysis.migramar.baselineYears)}
            </div>
          )}
          {data.some((p) => p.category !== null) &&
            Object.entries(CATEGORIES).map(([cat, color]) => (
              <div key={cat} className={styles.migramarLegendItem}>
                <span className={styles.migramarDot} style={{ background: color }} />
                {t((t) => (t.analysis.migramar as any)[`category_${cat}`])}
              </div>
            ))}
        </div>
      )}
    </>
  )
}

export default ReportEnvironmentMigramarGraph

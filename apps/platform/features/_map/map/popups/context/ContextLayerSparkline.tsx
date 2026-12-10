import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'

import type { ContextPickingObject, UserLayerPickingObject } from '@globalfishingwatch/deck-layers'
import { Choice, Spinner } from '@globalfishingwatch/ui-components'

import type { TooltipSparklineOption } from './area-tooltip-timeseries.hooks'
import { useAreaTooltipTimeseries } from './area-tooltip-timeseries.hooks'

import styles from './ContextLayers.module.css'

const SPARKLINE_HEIGHT = 120

const ReportActivityEvolution = lazy(
  () => import('features/_reports/tabs/activity/ReportActivityEvolution')
)

const ContextLayerSparkline = ({
  feature,
  option,
  options,
  canSwitch,
  onSelectCategory,
}: {
  feature: ContextPickingObject | UserLayerPickingObject
  option: TooltipSparklineOption
  options: TooltipSparklineOption[]
  canSwitch: boolean
  onSelectCategory: (id: string) => void
}) => {
  const { t } = useTranslation()
  const { loading, timeseries, start, end } = useAreaTooltipTimeseries(feature, option)

  return (
    <div className={styles.sparklineContainer}>
      {canSwitch ? (
        <Choice
          size="small"
          className={styles.sparklineChoice}
          activeOption={option.id}
          options={options}
          onSelect={({ id }) => onSelectCategory(id)}
        />
      ) : (
        <span className={styles.sparklineLabel}>{option.label}</span>
      )}
      <div className={styles.sparkline} style={{ height: SPARKLINE_HEIGHT }}>
        {loading ? (
          <Spinner size="small" />
        ) : !timeseries?.timeseries?.length ? (
          <span className={styles.sparklineEmpty}>{t((t) => t.analysis.noDataByArea)}</span>
        ) : (
          <Suspense fallback={<Spinner size="small" />}>
            <ReportActivityEvolution
              data={timeseries}
              start={start}
              end={end}
              height="100%"
              hideAxes
            />
          </Suspense>
        )}
      </div>
    </div>
  )
}

export default ContextLayerSparkline

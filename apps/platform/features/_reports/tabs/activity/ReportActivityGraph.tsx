import React, { Fragment, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'

import { selectReportComparisonDataviews } from 'features/_map/dataviews/selectors/dataviews.categories.selectors'
import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'
import {
  useFitAreaInViewport,
  useReportAreaBounds,
} from 'features/_reports/report-area/area-reports.hooks'
import {
  selectReportAreaStatus,
  selectTimeComparisonValues,
} from 'features/_reports/report-area/area-reports.selectors'
import { REPORT_ACTIVITY_GRAPH_DATASET_COMPARISON } from 'features/_reports/reports.config'
import { selectReportActivityGraph } from 'features/_reports/reports.config.selectors'
import type { ReportActivityGraph } from 'features/_reports/reports.types'
import type { ReportGraphProps } from 'features/_reports/reports-timeseries.hooks'
import {
  useReportFeaturesLoading,
  useReportFilteredTimeSeries,
  useReportTimeSeriesErrors,
} from 'features/_reports/reports-timeseries.hooks'
import ReportGraphScreenshot from 'features/_reports/shared/download/ReportGraphScreenshot'
import ReportActivityPlaceholder from 'features/_reports/shared/placeholders/ReportActivityPlaceholder'
import { isTimeComparisonGraph } from 'features/_reports/shared/utils/reports.utils'
import ReportActivityComparisonTotals from 'features/_reports/tabs/activity/ReportActivityComparisonTotals'
import ReportActivityGraphSelector from 'features/_reports/tabs/activity/ReportActivityGraphSelector'
import ReportActivityPeriodComparison from 'features/_reports/tabs/activity/ReportActivityPeriodComparison'
import ReportActivityPeriodComparisonGraph from 'features/_reports/tabs/activity/ReportActivityPeriodComparisonGraph'
import ReportHotspotControls from 'features/_reports/tabs/activity/ReportHotspotControls'
import { FeatureFlag, selectFeatureFlags } from 'features/debug/debug.slice'
import UserGuideLink from 'features/help/UserGuideLink'
import { AsyncReducerStatus } from 'utils/async-slice'

import ReportActivityBeforeAfter from './ReportActivityBeforeAfter'
import ReportActivityBeforeAfterGraph from './ReportActivityBeforeAfterGraph'
import ReportActivityDatasetComparison from './ReportActivityDatasetComparison'
import ReportActivityDatasetComparisonGraph from './ReportActivityDatasetComparisonGraph'
import ReportActivityEvolution from './ReportActivityEvolution'

import styles from './ReportActivity.module.css'

export type ReportActivityProps = {
  data: ReportGraphProps
  start: string
  end: string
}

const SELECTORS_BY_TYPE: Record<ReportActivityGraph, React.FC | null> = {
  evolution: null,
  beforeAfter: ReportActivityBeforeAfter,
  periodComparison: ReportActivityPeriodComparison,
  datasetComparison: ReportActivityDatasetComparison,
}

type SharedGraphType = Exclude<ReportActivityGraph, 'datasetComparison'>
const SHARED_GRAPHS: Record<SharedGraphType, React.FC<ReportActivityProps>> = {
  evolution: ReportActivityEvolution,
  beforeAfter: ReportActivityBeforeAfterGraph,
  periodComparison: ReportActivityPeriodComparisonGraph,
}

export default function ReportActivity() {
  const fitAreaInViewport = useFitAreaInViewport()
  const { loaded, bbox } = useReportAreaBounds()
  const bboxHash = bbox ? bbox.join(',') : ''

  // This ensures that the area is in viewport when then area load finishes
  useEffect(() => {
    if (loaded && bbox?.length) {
      fitAreaInViewport()
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [loaded, bboxHash])

  const { t } = useTranslation()
  const { start, end } = useTimerangeConnect()
  const reportActivityGraph = useSelector(selectReportActivityGraph)
  const comparisonDataviews = useSelector(selectReportComparisonDataviews)
  const timeComparisonValues = useSelector(selectTimeComparisonValues)
  const featureFlags = useSelector(selectFeatureFlags)
  const graphRef = useRef<HTMLDivElement>(null)

  const SelectorsComponent = SELECTORS_BY_TYPE[reportActivityGraph]

  const loading = useReportFeaturesLoading()
  const reportAreaStatus = useSelector(selectReportAreaStatus)
  const layersTimeseriesFiltered = useReportFilteredTimeSeries()
  const layersTimeseriesErrors = useReportTimeSeriesErrors()

  // Simplified loading states
  const hasError = layersTimeseriesErrors?.some((error) => error !== '')
  const hasData = layersTimeseriesFiltered?.length > 0
  const isInitialLoad = loading || !hasData
  const isEmptyData = hasData && layersTimeseriesFiltered.every((data) => !data?.timeseries?.length)
  const showSelectors = !isInitialLoad || isTimeComparisonGraph(reportActivityGraph)
  const isDatasetComparison = reportActivityGraph === REPORT_ACTIVITY_GRAPH_DATASET_COMPARISON

  const GraphElement = useMemo(() => {
    if (isDatasetComparison) {
      return (
        <ReportActivityDatasetComparisonGraph
          start={start}
          end={end}
          data={layersTimeseriesFiltered}
        />
      )
    }

    const Component = SHARED_GRAPHS[reportActivityGraph]
    return Component ? (
      <Component
        start={
          isTimeComparisonGraph(reportActivityGraph) && timeComparisonValues?.start
            ? timeComparisonValues.start
            : start
        }
        end={
          isTimeComparisonGraph(reportActivityGraph) && timeComparisonValues?.end
            ? timeComparisonValues.end
            : end
        }
        data={layersTimeseriesFiltered[0]}
      />
    ) : null
  }, [
    layersTimeseriesFiltered,
    reportActivityGraph,
    start,
    end,
    isDatasetComparison,
    timeComparisonValues?.start,
    timeComparisonValues?.end,
  ])

  return (
    <div className={styles.container}>
      {showSelectors && (
        <div className={styles.titleRow}>
          <label className={styles.blockTitle}>{t((t) => t.common.activity)}</label>
          {!isEmptyData && !hasError && featureFlags[FeatureFlag.HotspotButton] && (
            <ReportHotspotControls />
          )}
          <ReportActivityGraphSelector loading={isInitialLoad} />
          {!isEmptyData && !hasError && (
            <ReportGraphScreenshot
              graphRef={graphRef}
              name={`activity-${reportActivityGraph}`}
              withSummary
              legendDataviews={isDatasetComparison ? comparisonDataviews : undefined}
              disabled={reportAreaStatus !== AsyncReducerStatus.Finished}
            />
          )}
        </div>
      )}
      {/* Dataset Comparison Selectors needs to go above the graph instead of time comparison selectors */}
      {showSelectors && SelectorsComponent && isDatasetComparison && <SelectorsComponent />}
      <div className={styles.graphArea}>
        {reportAreaStatus === AsyncReducerStatus.Error ? (
          <ReportActivityPlaceholder showHeader={false} animate={false}>
            {t((t) => t.errors.areaLoad)}
          </ReportActivityPlaceholder>
        ) : isInitialLoad || reportAreaStatus !== AsyncReducerStatus.Finished ? (
          <ReportActivityPlaceholder showHeader={!showSelectors} loading />
        ) : isEmptyData || hasError ? (
          <ReportActivityPlaceholder showHeader={false} animate={false}>
            {hasError
              ? t((t) => t.errors.layerLoading)
              : isEmptyData && t((t) => t.analysis.noDataByArea)}
          </ReportActivityPlaceholder>
        ) : (
          <div ref={graphRef}>{GraphElement}</div>
        )}
      </div>
      {!isEmptyData && !hasError && isTimeComparisonGraph(reportActivityGraph) && (
        <ReportActivityComparisonTotals
          data={layersTimeseriesFiltered[0]}
          graph={reportActivityGraph as 'beforeAfter' | 'periodComparison'}
          loading={isInitialLoad}
        />
      )}
      {showSelectors && SelectorsComponent && !isDatasetComparison && <SelectorsComponent />}
      {!isInitialLoad && (
        <Fragment>
          <div className={styles.disclaimer}>
            <UserGuideLink slug="analysis-and-dynamic-reports" />
            <p className={styles.disclaimerText}>
              {t((t) => t.analysis.disclaimer)}{' '}
              <a
                href="https://globalfishingwatch.org/faqs/calculating-fishing-effort-estimates-in-dynamic-analysis-reports/"
                target="_blank"
                rel="noopener noreferrer"
              >
                {t((t) => t.common.learnMore)}.
              </a>
            </p>
          </div>
        </Fragment>
      )}
    </div>
  )
}

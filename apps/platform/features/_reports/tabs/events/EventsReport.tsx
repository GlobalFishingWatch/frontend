import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'
import type { GetReportEventParams } from 'queries/map/report-events-stats-api'
import {
  useGetReportEventsStatsQuery,
  useGetReportEventsVesselsQuery,
} from 'queries/map/report-events-stats-api'

import { Button, Icon } from '@globalfishingwatch/ui-components'

import EventsEmptyState from 'assets/images/emptyState-events@2x.png'
import { GLOBAL_REPORT_DAYS_LIMIT } from 'data/map/config'
import { selectVesselsDatasets } from 'features/_map/datasets/datasets.selectors'
import { getDatasetLabel } from 'features/_map/datasets/datasets.utils'
import { selectActiveReportDataviews } from 'features/_map/dataviews/selectors/dataviews.selectors'
import { getDownloadReportSupported } from 'features/_map/download/download.utils'
import { selectReportLoadVessels } from 'features/_map/workspace/selectors/app.selectors'
import { selectTimeRange } from 'features/_map/workspace/selectors/app.timebar.selectors'
import WorkspaceLoginError from 'features/_map/workspace/WorkspaceLoginError'
import { selectIsGlobalReport } from 'features/_reports/report-area/area-reports.selectors'
import { selectActiveReportSubCategories } from 'features/_reports/reports.selectors'
import ReportGraphScreenshot from 'features/_reports/shared/download/ReportGraphScreenshot'
import ReportActivityPlaceholder from 'features/_reports/shared/placeholders/ReportActivityPlaceholder'
import ReportEventsPlaceholder from 'features/_reports/shared/placeholders/ReportEventsPlaceholder'
import ReportVesselsPlaceholder from 'features/_reports/shared/placeholders/ReportVesselsPlaceholder'
import ReportSummary from 'features/_reports/shared/summary/ReportSummary'
import { selectVGRVesselDatasetsWithoutEventsRelated } from 'features/_reports/shared/vessels/report-vessels.selectors'
import ReportVessels from 'features/_reports/shared/vessels/ReportVessels'
import EventReportPorts from 'features/_reports/tabs/events/EventReportPorts'
import { useReportHash } from 'features/_reports/tabs/events/events-report.hooks'
import {
  selectEventsGraphDatasetAreaId,
  selectFetchEventsStatsParams,
  selectFetchEventsVesselsParams,
  selectTotalStatsEvents,
} from 'features/_reports/tabs/events/events-report.selectors'
import EventsReportDownload from 'features/_reports/tabs/events/EventsReportDownload'
import EventsReportGraph from 'features/_reports/tabs/events/EventsReportGraph'
import EventsReportGraphSelector from 'features/_reports/tabs/events/EventsReportGraphSelector'
import EventsReportSubsectionSelector from 'features/_reports/tabs/events/EventsReportSubsectionSelector'
import { selectIsGuestUser } from 'features/_user/selectors/user.selectors'
import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import { useFetchContextDatasetAreas } from 'features/data/areas/areas.hooks'
import { formatI18nDate } from 'features/i18n/i18nDate.utils'
import { useReplaceQueryParams } from 'router/routes.hook'
import { selectIsVesselGroupReportLocation } from 'router/routes.selectors'
import { AsyncReducerStatus } from 'utils/async-slice'

import styles from './EventsReport.module.css'

function EventsReport() {
  const { t } = useTranslation()
  const { replaceQueryParams } = useReplaceQueryParams()
  const activeReportSubCategories = useSelector(selectActiveReportSubCategories)
  const eventsDataviews = useSelector(selectActiveReportDataviews)
  const eventsDataview = eventsDataviews?.[0]
  const { start, end } = useSelector(selectTimeRange)
  const vesselDatasets = useSelector(selectVesselsDatasets)
  const datasetsWithoutRelatedEvents = useSelector(selectVGRVesselDatasetsWithoutEventsRelated)
  const fetchEventsVesselsParams = useSelector(selectFetchEventsVesselsParams)
  const fetchEventsStatsParams = useSelector(selectFetchEventsStatsParams)
  const totalEvents = useSelector(selectTotalStatsEvents)
  const reportLoadVessels = useSelector(selectReportLoadVessels)
  const guestUser = useSelector(selectIsGuestUser)
  const isVesselGroupReportLocation = useSelector(selectIsVesselGroupReportLocation)
  const showSubsectionSelector = activeReportSubCategories && activeReportSubCategories.length > 1
  const isGlobalReport = useSelector(selectIsGlobalReport)
  const timerangeSupported = getDownloadReportSupported(start, end, isGlobalReport)
  const datasetAreasId = useSelector(selectEventsGraphDatasetAreaId)
  const datasetAreas = useFetchContextDatasetAreas(datasetAreasId)
  const { updateReportHash, reportOutdated } = useReportHash()
  const [isIndividualSupported, setIsIndividualSupported] = useState(false)
  const graphRef = useRef<HTMLDivElement>(null)

  const { status: vessselStatus } = useGetReportEventsVesselsQuery(
    fetchEventsVesselsParams as GetReportEventParams,
    {
      skip: !fetchEventsVesselsParams || !timerangeSupported || reportOutdated || guestUser,
    }
  )

  const { error: statsError, status: statsStatus } = useGetReportEventsStatsQuery(
    fetchEventsStatsParams,
    {
      skip: !eventsDataview,
    }
  )

  useEffect(() => {
    if (reportLoadVessels && eventsDataview) {
      updateReportHash()
      replaceQueryParams({ reportLoadVessels: false })
    }
  }, [reportLoadVessels, eventsDataview, updateReportHash])

  const isLoadingStats = statsStatus === 'pending'
  const isLoadingVessels = vessselStatus === 'pending'
  const hasEvents =
    statsStatus === 'fulfilled' ? totalEvents !== undefined && totalEvents > 0 : false
  const showPortsTable = eventsDataview?.datasets?.[0]?.subcategory !== 'port_visit' && hasEvents

  const isLoadingGraph =
    (datasetAreasId && datasetAreas?.status !== AsyncReducerStatus.Finished) || isLoadingStats

  const graph = useMemo(() => {
    if (statsError) {
      return <p className={styles.error}>{(statsError as any).message}</p>
    }
    if (isLoadingGraph) {
      return <ReportActivityPlaceholder showHeader={false} loading />
    }
    if (!hasEvents) {
      return (
        <div className={styles.emptyState}>
          <img className={styles.emptyStateImage} src={EventsEmptyState} alt="" />
          {t((t) => t.vessel.noEventsinTimeRange)}
        </div>
      )
    }
    return <EventsReportGraph onIndividualSupportedChange={setIsIndividualSupported} />
  }, [isLoadingGraph, hasEvents, statsError, t])

  if (!vesselDatasets.length) {
    return (
      <Fragment>
        {showSubsectionSelector && (
          <div className={styles.selector}>
            <EventsReportSubsectionSelector />
          </div>
        )}
        <ReportEventsPlaceholder />
      </Fragment>
    )
  }

  if (datasetsWithoutRelatedEvents.length >= 1) {
    return (
      <div className={styles.disclaimer}>
        <Icon icon="warning" type="warning" />
        {t((t) => t.vesselGroup.disclaimerFeaturesNotAvailable, {
          features: t((t) => t.common.events),

          datasets: Array.from(datasetsWithoutRelatedEvents)
            .map((d) => getDatasetLabel(d))
            .join(', '),
        })}
      </div>
    )
  }

  return (
    <div className={styles.section}>
      {showSubsectionSelector && (
        <div className={styles.selector}>
          <EventsReportSubsectionSelector />
        </div>
      )}
      <Fragment>
        <div className={cx('card', styles.subsection)}>
          <ReportSummary />
        </div>
        <div className={cx('card', styles.subsection)}>
          <div className={styles.container}>
            <div className={styles.headerContainer}>
              <label className={styles.headerContainerLabel}>{t((t) => t.common.events)}</label>
              {hasEvents && (
                <Fragment>
                  <EventsReportGraphSelector
                    disabled={isLoadingVessels || !hasEvents}
                    containerClassName={styles.graphSelector}
                  />
                  {isIndividualSupported && (
                    <EventsReportDownload dataviews={eventsDataviews} start={start} end={end} />
                  )}
                  <ReportGraphScreenshot
                    graphRef={graphRef}
                    name="events"
                    withSummary
                    disabled={isLoadingGraph || isLoadingVessels}
                  />
                </Fragment>
              )}
            </div>
            <div ref={graphRef}>{graph}</div>
          </div>
        </div>
        {hasEvents && (
          <div className={cx('card', styles.subsection)}>
            {guestUser ? (
              <ReportVesselsPlaceholder animate={false}>
                <div className={styles.cover}>
                  <WorkspaceLoginError
                    loginSource="report-private"
                    title={
                      isVesselGroupReportLocation
                        ? t((t) => t.errors.vesselGroupReportLogin)
                        : t((t) => t.errors.reportLogin)
                    }
                  />
                </div>
              </ReportVesselsPlaceholder>
            ) : !timerangeSupported ? (
              <ReportVesselsPlaceholder animate={false}>
                <div className={cx(styles.cover, styles.error)}>
                  <p>
                    {isGlobalReport
                      ? t((t) => t.analysis.timeRangeTooLongGlobal, {
                          days: GLOBAL_REPORT_DAYS_LIMIT,
                        })
                      : t((t) => t.analysis.timeRangeTooLong)}
                  </p>
                </div>
              </ReportVesselsPlaceholder>
            ) : reportOutdated ? (
              <ReportVesselsPlaceholder animate={false}>
                <div className={cx(styles.cover, styles.center, styles.top)}>
                  <p
                    dangerouslySetInnerHTML={{
                      __html: t((t) => t.eventsReport.newTimeRange, {
                        start: formatI18nDate(start),
                        end: formatI18nDate(end),
                      }),
                    }}
                  />
                  <Button
                    testId="see-vessel-table-events-report"
                    onClick={() => {
                      updateReportHash()
                      trackEvent({
                        category: TrackCategory.Analysis,
                        action: 'Click on see vessels button in events activity',
                      })
                    }}
                  >
                    {t((t) => t.analysis.seeVessels)}
                  </Button>
                </div>
              </ReportVesselsPlaceholder>
            ) : (
              <ReportVessels
                color={eventsDataview?.config?.color}
                activityUnit="numEvents"
                title={t((t) => t.common.vessels)}
                loading={isLoadingVessels}
              />
            )}
          </div>
        )}

        {showPortsTable && (
          <div className={cx('card', styles.subsection)}>
            <div className={styles.container}>
              <EventReportPorts />
            </div>
          </div>
        )}
      </Fragment>
    </div>
  )
}

export default EventsReport

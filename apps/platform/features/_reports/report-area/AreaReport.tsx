import { Fragment, useCallback, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { uniq } from 'es-toolkit'

import type { Tab } from '@globalfishingwatch/ui-components'
import { Spinner, Tabs } from '@globalfishingwatch/ui-components'

import { selectReportLayersVisible } from 'features/_map/dataviews/selectors/dataviews.selectors'
import {
  useTimebarEnvironmentConnect,
  useTimebarVisualisationConnect,
} from 'features/_map/timebar/timebar.hooks'
import { selectHasChangedSettingsOnce } from 'features/_map/timebar/timebar.slice'
import ErrorPlaceholder from 'features/_map/workspace/ErrorPlaceholder'
import { selectTimebarSelectedEnvId } from 'features/_map/workspace/selectors/app.timebar.selectors'
import { selectWorkspaceStatus } from 'features/_map/workspace/workspace.selectors'
import { useMigrateWorkspaceToast } from 'features/_map/workspace/workspace-migration.hooks'
import WorkspaceError from 'features/_map/workspace/WorkspaceError'
import { OUT_OF_TIME_REPORT_AREA_ID } from 'features/_reports/report-area/area-reports.config'
import {
  useFetchReportArea,
  useFitAreaInViewport,
} from 'features/_reports/report-area/area-reports.hooks'
import {
  selectReportArea,
  selectReportAreaStatus,
} from 'features/_reports/report-area/area-reports.selectors'
import { getReportCategoryFromDataview } from 'features/_reports/report-area/area-reports.utils'
import { selectIsMigramarReport } from 'features/_reports/reports.current.selectors'
import { selectReportCategory } from 'features/_reports/reports.selectors'
import { ReportCategory } from 'features/_reports/reports.types'
import ReportComputation from 'features/_reports/shared/ReportComputation'
import ReportActivity from 'features/_reports/tabs/activity/ReportActivity'
import { resetReportData } from 'features/_reports/tabs/activity/reports-activity.actions'
import { selectReportVesselsStatus } from 'features/_reports/tabs/activity/reports-activity.slice'
import ReportEnvironment from 'features/_reports/tabs/environment/ReportEnvironment'
import ReportEvents from 'features/_reports/tabs/events/EventsReport'
import ReportOthers from 'features/_reports/tabs/others/ReportOthers'
import { selectWorkspaceVesselGroupsStatus } from 'features/_user/vessel-groups/vessel-groups.slice'
import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import { useAppDispatch } from 'features/app/app.hooks'
import { useReplaceQueryParams } from 'router/routes.hook'
import { TimebarVisualisations } from 'types'
import { AsyncReducerStatus } from 'utils/async-slice'

import styles from 'features/_reports/report-area/AreaReport.module.css'

function ReportTabContent({ category }: { category: ReportCategory }) {
  switch (category) {
    case ReportCategory.Activity:
    case ReportCategory.Detections:
      return <ReportActivity />
    case ReportCategory.Events:
      return <ReportEvents />
    case ReportCategory.Environment:
      return <ReportEnvironment />
    case ReportCategory.Others:
      return <ReportOthers />
    default:
      return null
  }
}

export default function Report() {
  useMigrateWorkspaceToast()
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const { replaceQueryParams } = useReplaceQueryParams()
  const reportCategory = useSelector(selectReportCategory)
  const reportStatus = useSelector(selectReportVesselsStatus)
  const workspaceStatus = useSelector(selectWorkspaceStatus)
  const reportAreaError = useSelector(selectReportAreaStatus) === AsyncReducerStatus.Error
  const { dispatchTimebarVisualisation } = useTimebarVisualisationConnect()
  const { dispatchTimebarSelectedEnvId } = useTimebarEnvironmentConnect()
  const workspaceVesselGroupsStatus = useSelector(selectWorkspaceVesselGroupsStatus)
  const reportArea = useSelector(selectReportArea)
  const reportDataviews = useSelector(selectReportLayersVisible)
  const timebarSelectedEnvId = useSelector(selectTimebarSelectedEnvId)
  const hasChangedSettingsOnce = useSelector(selectHasChangedSettingsOnce)

  const isMigramarReport = useSelector(selectIsMigramarReport)
  const dataviewCategories = useMemo(
    () =>
      uniq([
        ...(reportDataviews?.map((d) => getReportCategoryFromDataview(d)) || []),
        ...(isMigramarReport ? [ReportCategory.Environment] : []),
      ]),
    [reportDataviews, isMigramarReport]
  )

  const filteredCategoryTabs = useMemo(() => {
    const categoryTabs: Tab<ReportCategory>[] = [
      {
        id: ReportCategory.Activity,
        title: t((t) => t.common.activity),
      },
      {
        id: ReportCategory.Detections,
        title: t((t) => t.common.detections),
      },
      {
        id: ReportCategory.Events,
        title: t((t) => t.common.events),
      },
      {
        id: ReportCategory.Environment,
        title: t((t) => t.common.environment),
      },
      {
        id: ReportCategory.Others,
        title: t((t) => t.common.others),
      },
    ]
    return categoryTabs.flatMap((tab) => {
      if (!dataviewCategories.includes(tab.id)) {
        return []
      }
      return {
        ...tab,
        content: <ReportTabContent category={tab.id} />,
        disabled: tab.id !== reportCategory && reportStatus === AsyncReducerStatus.Loading,
      }
    })
  }, [dataviewCategories, reportCategory, reportStatus, t])

  const { status } = useFetchReportArea()
  const fitAreaInViewport = useFitAreaInViewport()

  // This ensures that the area is in viewport when then area load finishes
  useEffect(() => {
    if (status === AsyncReducerStatus.Finished && reportArea?.bounds) {
      fitAreaInViewport()
    }
    // Reacting only to the area status and fitting bounds after load
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [status, reportArea])

  const setTimebarVisualizationByCategory = useCallback(
    (category: ReportCategory) => {
      if (
        category === ReportCategory.Environment &&
        reportDataviews &&
        reportDataviews.length > 0
      ) {
        dispatchTimebarVisualisation(TimebarVisualisations.Environment)
        dispatchTimebarSelectedEnvId(timebarSelectedEnvId || reportDataviews[0]?.id)
      } else if (category === ReportCategory.Activity || category === ReportCategory.Detections) {
        dispatchTimebarVisualisation(
          category === ReportCategory.Detections
            ? TimebarVisualisations.HeatmapDetections
            : TimebarVisualisations.HeatmapActivity
        )
      }
    },
    [
      reportDataviews,
      dispatchTimebarSelectedEnvId,
      dispatchTimebarVisualisation,
      timebarSelectedEnvId,
    ]
  )

  useEffect(() => {
    if (!hasChangedSettingsOnce) setTimebarVisualizationByCategory(reportCategory)
  }, [hasChangedSettingsOnce, reportCategory, setTimebarVisualizationByCategory])

  const handleTabClick = (option: Tab<ReportCategory>) => {
    if (option.id !== reportCategory) {
      dispatch(resetReportData())
      replaceQueryParams({
        reportCategory: option.id,
        reportVesselPage: 0,
      })
      fitAreaInViewport()
      trackEvent({
        category: TrackCategory.Analysis,
        action: `Click on ${option.id} report`,
      })
    }
  }

  if (
    workspaceStatus === AsyncReducerStatus.Error ||
    workspaceVesselGroupsStatus === AsyncReducerStatus.Error
  ) {
    return <WorkspaceError />
  }

  if (reportAreaError) {
    return <ErrorPlaceholder title={t((t) => t.errors.areaLoad)}></ErrorPlaceholder>
  }

  if (workspaceStatus !== AsyncReducerStatus.Finished) {
    return <Spinner />
  }

  if (reportArea?.id === OUT_OF_TIME_REPORT_AREA_ID) {
    return <ErrorPlaceholder title={t((t) => t.errors.areaOutOfTime)}></ErrorPlaceholder>
  }

  if (!reportCategory) {
    return <ErrorPlaceholder title={t((t) => t.analysis.noLayersActive)}></ErrorPlaceholder>
  }

  return (
    <Fragment>
      <ReportComputation category={reportCategory} />
      {filteredCategoryTabs.length > 1 ? (
        <div className="cardContainer">
          <Tabs
            className={styles.tabContainer}
            tabs={filteredCategoryTabs}
            activeTab={reportCategory}
            onTabClick={handleTabClick}
          />
        </div>
      ) : (
        <ReportTabContent category={reportCategory} />
      )}
    </Fragment>
  )
}

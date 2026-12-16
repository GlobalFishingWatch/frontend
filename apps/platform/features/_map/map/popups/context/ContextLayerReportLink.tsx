import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { Link } from '@tanstack/react-router'
import cx from 'classnames'

import type { ContextPickingObject, UserLayerPickingObject } from '@globalfishingwatch/deck-layers'
import { Button, Icon, IconButton } from '@globalfishingwatch/ui-components'
import { DEFAULT_WORKSPACE_CATEGORY, DEFAULT_WORKSPACE_ID } from '@platform/config/map/workspaces'
import { ROUTE_PATHS } from '@platform/config/routes'

import {
  getIsDataviewReportSupported,
  selectReportLayersVisible,
} from 'features/_map/dataviews/selectors/dataviews.selectors'
import { selectSidebarOpen } from 'features/_map/workspace/selectors/app.selectors'
import { selectMigramarLayer, selectWorkspace } from 'features/_map/workspace/workspace.selectors'
import { cleanCurrentWorkspaceReportState } from 'features/_map/workspace/workspace.slice'
import { DEFAULT_POINT_BUFFER_VALUE } from 'features/_reports/report-area/area-reports.config'
import { DEFAULT_BUFFER_OPERATION, DEFAULT_BUFFER_UNIT } from 'features/_reports/reports.config'
import {
  selectReportAreaId,
  selectReportDatasetId,
} from 'features/_reports/reports.current.selectors'
import { ReportCategory } from 'features/_reports/reports.types'
import { resetReportData } from 'features/_reports/tabs/activity/reports-activity.actions'
import { isMigramarDatasetId } from 'features/_reports/tabs/environment/migramar/migramar.utils'
import { useAppDispatch } from 'features/app/app.hooks'
import type { QueryParams } from 'types'

import type { TooltipCategory } from './area-tooltip-timeseries.hooks'
import { getAreaIdFromFeature } from './ContextLayers.hooks'

import styles from '../Popup.module.css'
import layerStyles from './ContextLayers.module.css'

type ContextLayerReportLinkProps = {
  feature: ContextPickingObject | UserLayerPickingObject
  label?: string
  reportCategory?: TooltipCategory
  onClick?: (
    e: React.MouseEvent<Element, MouseEvent>,
    feature: ContextPickingObject | UserLayerPickingObject,
    layerSources: string
  ) => void
}

const ContextLayerReportLink = ({
  feature,
  label,
  reportCategory,
  onClick,
}: ContextLayerReportLinkProps) => {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const reportLayersVisible = useSelector(selectReportLayersVisible)
  const migramarLayer = useSelector(selectMigramarLayer)
  const isMigramarArea = !!migramarLayer && isMigramarDatasetId(feature.datasetId)
  const isDataviewReportAnalysable =
    isMigramarArea || getIsDataviewReportSupported(reportLayersVisible!, feature?.layerId)
  const workspace = useSelector(selectWorkspace)
  const isSidebarOpen = useSelector(selectSidebarOpen)
  const isPointFeature = (feature?.geometry as any)?.type === 'Point'
  const reportAreaDataset = useSelector(selectReportDatasetId)
  const reportAreaId = useSelector(selectReportAreaId)
  const areaId = getAreaIdFromFeature(feature)
  const reportAreaIds = reportAreaId?.split(',') ?? []
  const reportAreaDatasetIds = reportAreaDataset?.split(',') ?? []
  const isSameAreaId = reportAreaIds.includes(areaId?.toString() ?? '')
  const isSameDataset = reportAreaDatasetIds.includes(feature.datasetId)
  const isSameArea = isSameAreaId && isSameDataset
  const addAreaToReport = reportAreaDataset && reportAreaId && !isSameArea
  const removeAreaFromReport =
    reportAreaDataset && reportAreaId && isSameArea && reportAreaIds.length > 1

  if (!isDataviewReportAnalysable && !addAreaToReport && !removeAreaFromReport) {
    return (
      <IconButton
        icon="analysis"
        className="print-hidden"
        disabled={!isDataviewReportAnalysable}
        size="small"
        tooltip={t((t) => t.common.analysisNotAvailable)}
      />
    )
  }

  const onReportClick = (e: React.MouseEvent<Element, MouseEvent>) => {
    const layerSources = (reportLayersVisible ?? [])
      .map((layer) => (layer.datasets ?? []).map((d) => d.name))
      .flat()
      .join(', ')
    dispatch(resetReportData())
    dispatch(cleanCurrentWorkspaceReportState())
    if (onClick) {
      onClick(e, feature, layerSources)
    }
  }

  const reportLinkParams = {
    category: workspace?.category || DEFAULT_WORKSPACE_CATEGORY,
    workspaceId: workspace?.id || DEFAULT_WORKSPACE_ID,
    datasetId: feature.datasetId,
    areaId: String(areaId),
  }

  const reportLinkSearch = {
    bivariateDataviews: null,
    ...(reportCategory && { reportCategory }),
    ...(isMigramarArea && { reportCategory: ReportCategory.Environment }),
    reportBufferUnit: isPointFeature ? DEFAULT_BUFFER_UNIT : undefined,
    reportBufferValue: isPointFeature ? DEFAULT_POINT_BUFFER_VALUE : undefined,
    reportBufferOperation: isPointFeature ? DEFAULT_BUFFER_OPERATION : undefined,
    reportHotspotArea: undefined,
    reportHotspotUnit: undefined,
    ...(!isSidebarOpen && { sidebarOpen: true }),
  }

  const areaIndex = reportAreaIds.indexOf(areaId?.toString() ?? '')
  const addReportLinkParams = {
    ...reportLinkParams,
    datasetId: [reportAreaDataset, (feature as any).datasetId].join(','),
    areaId: [reportAreaId, areaId].join(','),
  }
  const removeReportLinkParams = {
    ...reportLinkParams,
    datasetId: reportAreaDatasetIds.filter((id, index) => index !== areaIndex).join(','),
    areaId: reportAreaIds.filter((id, index) => index !== areaIndex).join(','),
  }

  return (
    <Fragment>
      {!isSameArea && (
        <Link
          className={cx(label ? layerStyles.reportLink : styles.workspaceLink, 'print-hidden')}
          to={ROUTE_PATHS.WORKSPACE_REPORT}
          params={reportLinkParams}
          search={(prev: QueryParams) => ({ ...prev, ...reportLinkSearch })}
          data-testid="open-analysis-link"
          onClick={onReportClick}
        >
          {label ? (
            <Button size="small" className={styles.btnLarge}>
              <Icon icon="analysis" />
              <span className={styles.btnLabel}>{label}</span>
            </Button>
          ) : (
            <IconButton
              icon="analysis"
              tooltip={t((t) => t.common.analysis)}
              testId="open-analysis"
              size="small"
            />
          )}
        </Link>
      )}
      {addAreaToReport && (
        <Link
          className={cx(styles.workspaceLink, 'print-hidden')}
          to={ROUTE_PATHS.WORKSPACE_REPORT}
          params={addReportLinkParams}
          search={(prev: QueryParams) => ({ ...prev, ...reportLinkSearch })}
          onClick={onReportClick}
          data-testid="add-area-to-report-link"
        >
          <IconButton
            icon="add-polygon-to-analysis"
            tooltip={t((t) => t.common.analysisAddArea)}
            testId="add-analysis"
            size="small"
          />
        </Link>
      )}
      {removeAreaFromReport && (
        <Link
          className={cx(styles.workspaceLink, 'print-hidden')}
          to={ROUTE_PATHS.WORKSPACE_REPORT}
          params={removeReportLinkParams}
          search={(prev: QueryParams) => ({ ...prev, ...reportLinkSearch })}
          onClick={onReportClick}
          data-testid="remove-area-from-report-link"
        >
          <IconButton
            icon="remove-polygon-from-analysis"
            tooltip={t((t) => t.common.analysisRemoveArea)}
            testId="remove-analysis"
            size="small"
          />
        </Link>
      )}
    </Fragment>
  )
}

export default ContextLayerReportLink

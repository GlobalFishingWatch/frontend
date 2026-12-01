import { Fragment, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { area } from '@turf/turf'
import cx from 'classnames'

import { DRAW_DATASET_SOURCE } from '@globalfishingwatch/api-types'
import {
  checkDatasetGriddedActivityPermission,
  checkDatasetReportPermission,
} from '@globalfishingwatch/datasets-client'
import type { ChoiceOption, TooltipPlacement } from '@globalfishingwatch/ui-components'
import { Button, Choice, Icon, Tag } from '@globalfishingwatch/ui-components'

import DatasetLabel from 'features/_map/datasets/DatasetLabel'
import { getDatasetsReportNotSupported } from 'features/_map/datasets/datasets.permissions'
import { selectDatasetById } from 'features/_map/datasets/datasets.slice'
import { getActiveDatasetsInDataview } from 'features/_map/datasets/datasets.utils'
import {
  selectActiveHeatmapDowloadDataviewsByTab,
  selectActiveHeatmapVesselDatasets,
} from 'features/_map/dataviews/selectors/dataviews.selectors'
import {
  selectDownloadActivityArea,
  selectIsDownloadActivityAreaLoading,
} from 'features/_map/download/download.selectors'
import type {
  DateRange,
  DownloadActivityParams,
} from 'features/_map/download/downloadActivity.slice'
import {
  resetDownloadActivityStateKeepPolling,
  selectDownloadActivityAreaKey,
  selectIsDownloadActivityConcurrentError,
  selectIsDownloadActivityError,
  selectIsDownloadActivityFinished,
  selectIsDownloadActivityLoading,
  selectIsDownloadActivityTimeoutError,
  startDownloadActivityThunk,
} from 'features/_map/download/downloadActivity.slice'
import DownloadActivityProductsBanner from 'features/_map/download/DownloadActivityProductsBanner'
import { DownloadAreaLabel } from 'features/_map/download/DownloadAreaLabel'
import TimelineDatesRange from 'features/_map/map/controls/TimelineDatesRange'
import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'
import { getSourcesSelectedInDataview } from 'features/_map/workspace/activity/activity.utils'
import { ENTIRE_WORLD_REPORT_AREA_ID } from 'features/_reports/report-area/area-reports.config'
import { selectIsGlobalReport } from 'features/_reports/report-area/area-reports.selectors'
import { selectUserData } from 'features/_user/selectors/user.selectors'
import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import { useAppDispatch } from 'features/app/app.hooks'
import type { AreaKeyId } from 'features/data/areas/areas.slice'
import UserGuideLink from 'features/help/UserGuideLink'
import {
  selectIsAnyReportLocation,
  selectUrlBufferOperationQuery,
  selectUrlBufferUnitQuery,
  selectUrlBufferValueQuery,
} from 'router/routes.selectors'
import { getActivityFilters, getEventLabel } from 'utils/analytics'
import { EMPTY_FIELD_PLACEHOLDER } from 'utils/info'

import {
  getDownloadReportSupported,
  getSupportedGroupByOptions,
  getSupportedTemporalResolutions,
} from './download.utils'
import type { GroupBy, TemporalResolution } from './downloadActivity.config'
import {
  getGriddedGroupOptions,
  GRIDDED_FORMAT_OPTIONS,
  HeatmapDownloadFormat,
  MAX_AREA_FOR_HIGH_SPATIAL_RESOLUTION,
  SPATIAL_RESOLUTION_OPTIONS,
  SpatialResolution,
} from './downloadActivity.config'
import { useActivityDownloadTimeoutRefresh } from './downloadActivity.hooks'
import ActivityDownloadError from './DownloadActivityError'

import styles from './DownloadModal.module.css'

function DownloadActivityGridded({ onDownloadCallback }: { onDownloadCallback?: () => void }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const userData = useSelector(selectUserData)
  const dataviews = useSelector(selectActiveHeatmapDowloadDataviewsByTab)
  const vesselDatasets = useSelector(selectActiveHeatmapVesselDatasets)
  const { start, end, timerange } = useTimerangeConnect()
  const datasetsDownloadNotSupported = getDatasetsReportNotSupported(
    dataviews,
    userData?.permissions || []
  )
  const isDownloadLoading = useSelector(selectIsDownloadActivityLoading)
  const isDownloadError = useSelector(selectIsDownloadActivityError)
  const isDownloadFinished = useSelector(selectIsDownloadActivityFinished)
  const isDownloadAreaLoading = useSelector(selectIsDownloadActivityAreaLoading)
  const isDownloadTimeoutError = useSelector(selectIsDownloadActivityTimeoutError)
  const [format, setFormat] = useState(GRIDDED_FORMAT_OPTIONS[0].id)
  const isDownloadConcurrentError = useSelector(selectIsDownloadActivityConcurrentError)

  const isGlobalReport = useSelector(selectIsGlobalReport)
  const isAnyReportLocation = useSelector(selectIsAnyReportLocation)
  const downloadArea = useSelector(selectDownloadActivityArea)
  const downloadAreaKey = useSelector(selectDownloadActivityAreaKey)
  const downloadAreaDataset = useSelector(selectDatasetById(downloadAreaKey?.datasetId as string))
  const downloadAreaName =
    isAnyReportLocation && isGlobalReport
      ? t((t) => t.analysis.global)
      : downloadAreaDataset?.source === DRAW_DATASET_SOURCE
        ? downloadAreaDataset.name
        : downloadAreaKey?.areaName
  const datasetId = downloadAreaKey?.datasetId as string
  const downloadAreaGeometry = downloadArea?.data?.geometry

  const bufferUnit = useSelector(selectUrlBufferUnitQuery)
  const bufferValue = useSelector(selectUrlBufferValueQuery)
  const bufferOperation = useSelector(selectUrlBufferOperationQuery)

  const areaIsTooBigForHighRes = useMemo(() => {
    return downloadAreaGeometry
      ? area(downloadAreaGeometry) > MAX_AREA_FOR_HIGH_SPATIAL_RESOLUTION
      : false
  }, [downloadAreaGeometry])

  const filteredGroupByOptions: ChoiceOption<GroupBy>[] = useMemo(
    () => getSupportedGroupByOptions(getGriddedGroupOptions(), vesselDatasets, dataviews),
    [vesselDatasets, dataviews]
  )
  const [groupBy, setGroupBy] = useState(filteredGroupByOptions[0].id)

  const filteredSpatialResolutionOptions = SPATIAL_RESOLUTION_OPTIONS.map((option) => {
    if (option.id === SpatialResolution.High && areaIsTooBigForHighRes) {
      return {
        ...option,
        disabled: true,
        tooltip: t((t) => t.download.highResNotAvailable),
        tooltipPlacement: 'top' as TooltipPlacement,
      }
    }
    return option
  })
  const [spatialResolution, setSpatialResolution] = useState(filteredSpatialResolutionOptions[0].id)

  const filteredTemporalResolutionOptions = useMemo(
    () => getSupportedTemporalResolutions(dataviews, { start, end }),
    [dataviews, start, end]
  )
  const [temporalResolution, setTemporalResolution] = useState(
    filteredTemporalResolutionOptions[0].id
  )

  const downloadDataviews = useMemo(
    () =>
      dataviews
        .map((dataview) => {
          const datasets = getActiveDatasetsInDataview(dataview)?.flatMap((d) => d.id || []) || []
          const activityDatasets = datasets.filter((id: string) => {
            return id ? checkDatasetReportPermission(id, userData?.permissions || []) : false
          })
          return {
            filter: dataview.config?.filter || '',
            filters: dataview.config?.filters || {},
            ...(dataview.config?.['vessel-groups']?.length && {
              'vessel-groups': dataview.config?.['vessel-groups'],
            }),
            datasets: activityDatasets,
          }
        })
        .filter((dataview) => dataview.datasets.length > 0),
    [dataviews, userData?.permissions]
  )

  // CSV and JSON without spatial aggregation need gridded-activity on every dataset, see 4wings-tiler
  const formatOptions = useMemo(() => {
    const griddedActivityAllowed = downloadDataviews.every(({ datasets }) =>
      datasets.every((id) => checkDatasetGriddedActivityPermission(id, userData?.permissions || []))
    )
    return griddedActivityAllowed
      ? GRIDDED_FORMAT_OPTIONS
      : GRIDDED_FORMAT_OPTIONS.filter(({ id }) => id === HeatmapDownloadFormat.GeoTIFF)
  }, [downloadDataviews, userData?.permissions])

  const onDownloadClick = async () => {
    onDownloadCallback?.()

    if (format === HeatmapDownloadFormat.GeoTIFF) {
      trackEvent({
        category: TrackCategory.DataDownloads,
        action: `Download GeoTIFF file`,
        label: JSON.stringify({
          regionName: downloadAreaName || EMPTY_FIELD_PLACEHOLDER,
          downloadType: 'gridded activity',
          groupBy,
          temporalResolution,
          spatialResolution,
          sourceNames: dataviews.flatMap((dataview) =>
            getSourcesSelectedInDataview(dataview).map((source) => source.label)
          ),
        }),
      })
    } else if (format === HeatmapDownloadFormat.Csv || format === HeatmapDownloadFormat.Json) {
      trackEvent({
        category: TrackCategory.DataDownloads,
        action: `Download ${format} file`,
        label: JSON.stringify({
          regionName: downloadAreaName || EMPTY_FIELD_PLACEHOLDER,
          downloadType: 'gridded activity',
          spatialResolution,
          groupBy,
          temporalResolution,
          sourceNames: dataviews.flatMap((dataview) =>
            getSourcesSelectedInDataview(dataview).map((source) => source.label)
          ),
        }),
      })
    }

    const downloadParams: DownloadActivityParams = {
      areaId: isGlobalReport ? ENTIRE_WORLD_REPORT_AREA_ID : (downloadAreaKey?.areaId as AreaKeyId),
      datasetId,
      dateRange: timerange as DateRange,
      areaName: downloadAreaName as string,
      dataviews: downloadDataviews,
      format,
      groupBy,
      spatialResolution,
      spatialAggregation: false,
      temporalResolution,
      bufferUnit,
      bufferValue,
      bufferOperation,
    }
    const decision = await dispatch(
      startDownloadActivityThunk(downloadParams, {
        confirmReplace: () => window.confirm(t((t) => t.analysis.confirmReplaceRunningReport)),
      })
    )
    // Kept the running report, or waiting for this same download: nothing new to track
    if (decision !== 'start') return

    trackEvent({
      category: TrackCategory.DataDownloads,
      action: `Activity download`,
      label: getEventLabel([
        downloadParams.areaName,
        ...downloadDataviews
          .map(({ datasets, filters }) => [datasets.join(','), ...getActivityFilters(filters)])
          .flat(),
      ]),
    })
  }
  useActivityDownloadTimeoutRefresh()
  const isDownloadReportSupported = getDownloadReportSupported(start, end)

  return (
    <Fragment>
      <div className={styles.container} data-test="download-activity-gridded">
        <div className={styles.info}>
          <div>
            <label>{t((t) => t.download.area)}</label>
            <DownloadAreaLabel name={downloadAreaName} />
          </div>
          <div>
            <label>{t((t) => t.download.timeRange)}</label>
            <Tag>
              <TimelineDatesRange />
            </Tag>
          </div>
        </div>
        <div>
          <label>{t((t) => t.download.format)}</label>
          <Choice
            options={formatOptions}
            size="small"
            activeOption={format}
            onSelect={(option) => setFormat(option.id as HeatmapDownloadFormat)}
            testId="report-format"
          />
        </div>
        {(format === HeatmapDownloadFormat.Csv || format === HeatmapDownloadFormat.Json) && (
          <Fragment>
            <div>
              <label>{t((t) => t.download.groupActivityBy)}</label>
              <Choice
                options={filteredGroupByOptions}
                size="small"
                testId="group-vessels-by"
                activeOption={groupBy}
                onSelect={(option) => setGroupBy(option.id as GroupBy)}
              />
            </div>
            <div>
              <label>{t((t) => t.download.temporalResolution)}</label>
              <Choice
                options={filteredTemporalResolutionOptions}
                size="small"
                testId="group-time-by"
                activeOption={temporalResolution}
                onSelect={(option) => setTemporalResolution(option.id as TemporalResolution)}
              />
            </div>
          </Fragment>
        )}
        <div>
          <label>{t((t) => t.download.spatialResolution)}</label>
          <Choice
            options={filteredSpatialResolutionOptions}
            size="small"
            testId="group-spatial-by"
            activeOption={spatialResolution}
            onSelect={(option) => setSpatialResolution(option.id as SpatialResolution)}
          />
        </div>
        <UserGuideLink
          slug="downloading-data"
          onClick={() => dispatch(resetDownloadActivityStateKeepPolling())}
        />
        <div className={styles.footer}>
          {!isDownloadReportSupported ? (
            <p className={cx(styles.footerLabel, styles.error)}>
              {t((t) => t.download.timerangeTooLong)}
            </p>
          ) : datasetsDownloadNotSupported.length > 0 ? (
            <p className={styles.footerLabel}>
              {t((t) => t.download.datasetsNotAllowed, {
                defaultValue: "You don't have permissions to download the following datasets:",
              })}{' '}
              {datasetsDownloadNotSupported.map((dataset, index) => (
                <Fragment>
                  <DatasetLabel key={dataset} dataset={{ id: dataset }} />
                  {index < datasetsDownloadNotSupported.length - 1 && ', '}
                </Fragment>
              ))}
            </p>
          ) : (
            isDownloadLoading && (
              <p className={styles.footerLabel}>{t((t) => t.download.canCloseModal)}</p>
            )
          )}
          {isDownloadError && <ActivityDownloadError />}
          <Button
            testId="download-activity-gridded-button"
            onClick={onDownloadClick}
            className={styles.downloadBtn}
            tooltip={
              isDownloadConcurrentError ? t((t) => t.download.errorConcurrentReport) : undefined
            }
            loading={isDownloadAreaLoading || isDownloadLoading || isDownloadTimeoutError}
            disabled={
              !isDownloadReportSupported ||
              isDownloadAreaLoading ||
              isDownloadError ||
              isDownloadConcurrentError
            }
          >
            {isDownloadFinished ? <Icon icon="tick" /> : t((t) => t.download.title)}
          </Button>
        </div>
      </div>
      <DownloadActivityProductsBanner />
    </Fragment>
  )
}

export default DownloadActivityGridded

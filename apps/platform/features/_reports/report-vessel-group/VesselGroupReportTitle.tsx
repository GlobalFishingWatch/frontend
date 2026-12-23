import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { DateTime } from 'luxon'

import { Button, Icon } from '@globalfishingwatch/ui-components'

import { selectVGRFootprintDataview } from 'features/_map/dataviews/selectors/dataviews.categories.selectors'
import VesselGroupFilterTags from 'features/_map/workspace/vessel-groups/VesselGroupFilterTags'
import { selectIsWorkspaceOwnerOrDefault } from 'features/_map/workspace/workspace.selectors'
import { selectUserIsVesselGroupOwner } from 'features/_reports/report-vessel-group/vessel-group-report.selectors'
import { selectReportCategory } from 'features/_reports/reports.selectors'
import { ReportCategory } from 'features/_reports/reports.types'
import VGRTitlePlaceholder from 'features/_reports/shared/placeholders/VGRTitlePlaceholder'
import {
  selectReportVesselGroupFlags,
  selectReportVesselGroupTimeRange,
} from 'features/_reports/shared/vessels/report-vessels.selectors'
import LoginButtonWrapper from 'features/_user/LoginButtonWrapper'
import { getVesselGroupVesselsCount } from 'features/_user/vessel-groups/vessel-groups.utils'
import {
  useMigrateToLatestVesselGroup,
  useVesselGroupDatasetStatus,
} from 'features/_user/vessel-groups/vessel-groups-migration.hooks'
import {
  setVesselGroupEditId,
  setVesselGroupModalVessels,
  setVesselGroupsModalOpen,
} from 'features/_user/vessel-groups/vessel-groups-modal.slice'
import { useAppDispatch } from 'features/app/app.hooks'
// import { getEventLabel } from 'utils/analytics'
// import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import DataTerminology from 'features/cms/data-terminology/DataTerminology'
import { formatI18nDate } from 'features/i18n/i18nDate.utils'
import { formatI18nNumber } from 'features/i18n/i18nNumber.utils'
import { useIsClientHydrated } from 'hooks/ssr.hooks'
import { getCurrentAppUrl } from 'router/routes.utils'
import { AsyncReducerStatus } from 'utils/async-slice'
import { htmlSafeParse } from 'utils/html-parser'

import { selectVGRData, selectVGRDatasets, selectVGRStatus } from './vessel-group-report.slice'

import styles from './VesselGroupReportTitle.module.css'

export default function VesselGroupReportTitle() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const vesselGroup = useSelector(selectVGRData)!
  const reportStatus = useSelector(selectVGRStatus)
  const timeRange = useSelector(selectReportVesselGroupTimeRange)
  const flags = useSelector(selectReportVesselGroupFlags)
  const userIsVesselGroupOwner = useSelector(selectUserIsVesselGroupOwner)
  const { isLoading, migrateToLatestVesselGroup } = useMigrateToLatestVesselGroup()
  const isWorkspaceOwner = useSelector(selectIsWorkspaceOwnerOrDefault)
  const vesselGroupReportDatasets = useSelector(selectVGRDatasets)
  const { hasDeprecatedVesselGroupVessels, hasDeletedDatasets } =
    useVesselGroupDatasetStatus(vesselGroupReportDatasets)
  const showDeprecatedWarning =
    isWorkspaceOwner && (hasDeprecatedVesselGroupVessels || hasDeletedDatasets)
  const loading = reportStatus === AsyncReducerStatus.Loading
  const isClientHydrated = useIsClientHydrated()
  const footprintDataview = useSelector(selectVGRFootprintDataview)
  const reportCategory = useSelector(selectReportCategory)
  // Activity and events show their own dataviews, the filters of the layer don't apply to them
  const showFilterTags =
    footprintDataview &&
    reportCategory !== ReportCategory.Activity &&
    reportCategory !== ReportCategory.Events

  const onEditClick = useCallback(() => {
    if (vesselGroup?.id || !vesselGroup?.vessels?.length) {
      dispatch(setVesselGroupEditId(vesselGroup.id))
      dispatch(setVesselGroupModalVessels(vesselGroup.vessels))
      dispatch(setVesselGroupsModalOpen(true))
    }
  }, [dispatch, vesselGroup])

  // const onPrintClick = () => {
  //   window.print()
  //   trackEvent({
  //     category: TrackCategory.VesselGroupReport,
  //     action: `print_vessel_group_profile`,
  //     label: getEventLabel([
  //       vesselGroup?.name,
  //       vesselGroup?.vessels?.map((v) => v.vesselId).join(','),
  //       timeRange?.start || '',
  //       timeRange?.end || '',
  //     ]),
  //     value: `number of vessels: ${vesselGroup?.vessels?.length}`,
  //   })
  // }

  if (!vesselGroup || !timeRange || loading || !flags) {
    return (
      <div className={styles.container}>
        <VGRTitlePlaceholder />
      </div>
    )
  }

  return (
    <div className={styles.container}>
      <div className={styles.row}>
        <div>
          {vesselGroup.ownerType === 'user' && (
            <label className={styles.userLabel}>{t((t) => t.vesselGroupReport.user)}</label>
          )}
          <h1 className={styles.title} data-test="report-title">
            {vesselGroup.name}
          </h1>
          <h2 className={styles.summary}>
            {htmlSafeParse(
              t((t) => t.vesselGroup.summary, {
                vessels: formatI18nNumber(getVesselGroupVesselsCount(vesselGroup)) as string,
                flags: String(flags?.size ?? 0),

                start: formatI18nDate(timeRange.start, {
                  format: DateTime.DATE_MED,
                }),

                end: formatI18nDate(timeRange.end, {
                  format: DateTime.DATE_MED,
                }),
              })
            )}
            <DataTerminology terminologyKey="vessels" />
          </h2>
          {showFilterTags && <VesselGroupFilterTags dataview={footprintDataview} />}
        </div>
        <a className={styles.reportLink} href={isClientHydrated ? getCurrentAppUrl() : undefined}>
          {t((t) => t.vesselGroupReport.linkToReport)}
        </a>
        <div className={styles.actions}>
          {showDeprecatedWarning && (
            <Button
              type="border-secondary"
              size="medium"
              tooltip={
                hasDeletedDatasets
                  ? t((t) => t.workspace.deletedVesselGroupLayer)
                  : t((t) => t.vesselGroup.clickToUpdateLong)
              }
              loading={isLoading}
              disabled={isLoading}
              icon={<Icon icon="update-required" />}
              onClick={() => {
                migrateToLatestVesselGroup(vesselGroup)
              }}
              className={styles.warningButton}
            >
              {t((t) => t.vesselGroup.updateRequired)}
            </Button>
          )}
          <LoginButtonWrapper tooltip="" loginSource="vessel-group-report">
            <Button
              type="border-secondary"
              size="medium"
              className={styles.actionButton}
              onClick={onEditClick}
              disabled={loading}
              tooltip={t((t) => t.vesselGroup.edit)}
            >
              {userIsVesselGroupOwner ? (
                <p>{t((t) => t.common.edit)}</p>
              ) : (
                <p>{t((t) => t.common.save)}</p>
              )}
              <Icon icon="edit" type="default" />
            </Button>
          </LoginButtonWrapper>
          {/* <Button
            type="border-secondary"
            size="small"
            className={styles.actionButton}
            onClick={onPrintClick}
            disabled={loading}
          >
            <p>{t((t) => t.analysis.print)}</p>
            <Icon icon="print" type="default" />
          </Button> */}
        </div>
      </div>
    </div>
  )
}

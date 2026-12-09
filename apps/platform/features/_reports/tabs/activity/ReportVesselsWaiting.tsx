import { useTranslation } from 'react-i18next'

import { Button } from '@globalfishingwatch/ui-components'

import { ReportSlowLoading } from 'features/_reports/shared/placeholders/ReportSlowLoading'
import ReportVesselsPlaceholder from 'features/_reports/shared/placeholders/ReportVesselsPlaceholder'
import { REPORT_CANCEL_ENABLED } from 'features/_reports/shared/running-report'

import reportStyles from 'features/_reports/report-area/AreaReport.module.css'

type ReportVesselsWaitingProps = {
  /** Another report holds the per-user lock, not this one */
  isOtherReport?: boolean
  otherReportWorkspaceUrl?: string
  /** When the user started this report, so the tips carry on */
  startedAt?: number | null
  onCancel: () => void
}

/** The report is being calculated on the server; the thunk polls the last-report slot for it */
function ReportVesselsWaiting({
  isOtherReport = false,
  otherReportWorkspaceUrl,
  startedAt,
  onCancel,
}: ReportVesselsWaitingProps) {
  const { t } = useTranslation()
  const message = isOtherReport
    ? t((t) => t.analysis.reportOtherStillRunning)
    : t((t) => t.analysis.reportStillRunning)

  return (
    <ReportVesselsPlaceholder className="print-hidden">
      <div data-testid="report-vessels-waiting">
        <ReportSlowLoading startedAt={startedAt} message={message}>
          {isOtherReport && otherReportWorkspaceUrl && (
            <a className={reportStyles.link} href={otherReportWorkspaceUrl}>
              {t((t) => t.analysis.errorConcurrentReportLink)}
            </a>
          )}
          {/* Cancels whichever report holds the lock: only offered for this one */}
          {!isOtherReport && (
            <Button
              testId="report-vessels-cancel"
              type="secondary"
              size="small"
              disabled={!REPORT_CANCEL_ENABLED}
              onClick={onCancel}
            >
              {t((t) => t.analysis.reportCancel)}
            </Button>
          )}
        </ReportSlowLoading>
      </div>
    </ReportVesselsPlaceholder>
  )
}

export default ReportVesselsWaiting

import { Trans } from 'react-i18next'

import { ReportSlowLoading } from 'features/_reports/shared/placeholders/ReportSlowLoading'

import styles from './ReportVesselsWaiting.module.css'

type ReportVesselsWaitingProps = {
  /** Another report holds the per-user lock, not this one */
  isOtherReport?: boolean
  otherReportWorkspaceUrl?: string
  /** Cancels our own report */
  onCancel: () => void
  /** Cancels the other report holding the lock, so ours starts right away */
  onCancelOther: () => void
}

function ReportVesselsWaiting({
  isOtherReport = false,
  otherReportWorkspaceUrl,
  onCancel,
  onCancelOther,
}: ReportVesselsWaitingProps) {
  const cancelButton = (onClick: () => void, testId: string) => (
    <button type="button" className={styles.inlineLink} data-testid={testId} onClick={onClick} />
  )

  const cancelOther = cancelButton(onCancelOther, 'report-vessels-cancel-other')
  const message = isOtherReport ? (
    // Started where this browser kept no record (a download, another browser or device): no link
    <Trans
      i18nKey={
        otherReportWorkspaceUrl
          ? (t) => t.analysis.reportOtherStillRunning
          : (t) => t.analysis.reportOtherStillRunningNoLink
      }
      components={{
        ...(otherReportWorkspaceUrl && {
          // eslint-disable-next-line jsx-a11y-x/anchor-has-content
          see: <a className={styles.inlineLink} href={otherReportWorkspaceUrl} />,
        }),
        cancel: cancelOther,
      }}
    />
  ) : (
    <Trans
      i18nKey={(t) => t.analysis.reportStillRunning}
      components={{ cancel: cancelButton(onCancel, 'report-vessels-cancel') }}
    />
  )

  return <ReportSlowLoading message={<span data-testid="report-vessels-waiting">{message}</span>} />
}

export default ReportVesselsWaiting

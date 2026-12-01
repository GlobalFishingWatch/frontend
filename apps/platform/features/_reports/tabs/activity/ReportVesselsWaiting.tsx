import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@globalfishingwatch/ui-components'

import { ReportSlowLoading } from 'features/_reports/shared/placeholders/ReportSlowLoading'
import ReportVesselsPlaceholder from 'features/_reports/shared/placeholders/ReportVesselsPlaceholder'

import styles from './ReportVesselsWaiting.module.css'
import reportStyles from 'features/_reports/report-area/AreaReport.module.css'

type ReportVesselsWaitingProps = {
  /**
   * - `waiting`: a retry is scheduled in `delayMs`
   * - `checking`: a retry request is in flight
   * - `exhausted`: no more automatic retries, only manual ones
   */
  state: 'waiting' | 'checking' | 'exhausted'
  /** Another report holds the per-user lock, not this one */
  isOtherReport?: boolean
  otherReportWorkspaceUrl?: string
  delayMs?: number
  /** When the user started this report, so the tips carry on across attempts */
  startedAt?: number | null
  onRetry: () => void
}

function useCountdown(delayMs: number, onDone: () => void, enabled: boolean) {
  const [secondsLeft, setSecondsLeft] = useState(Math.ceil(delayMs / 1000))
  const onDoneRef = useRef(onDone)
  useEffect(() => {
    onDoneRef.current = onDone
  })
  useEffect(() => {
    if (!enabled) return
    const start = Date.now()
    const tick = setInterval(() => {
      setSecondsLeft(Math.max(0, Math.ceil((delayMs - (Date.now() - start)) / 1000)))
    }, 1000)
    const done = setTimeout(() => onDoneRef.current(), delayMs)
    return () => {
      clearInterval(tick)
      clearTimeout(done)
    }
  }, [delayMs, enabled])
  return secondsLeft
}

/**
 * The vessels report could not start because a report is still being calculated for this user.
 * Render it with `key={attempt}`: every failed attempt remounts it with a fresh timer.
 */
function ReportVesselsWaiting({
  state,
  isOtherReport = false,
  otherReportWorkspaceUrl,
  delayMs = 0,
  startedAt,
  onRetry,
}: ReportVesselsWaitingProps) {
  const { t } = useTranslation()
  const seconds = useCountdown(delayMs, onRetry, state === 'waiting')

  const message =
    state === 'checking'
      ? t((t) => t.analysis.reportChecking)
      : state === 'exhausted'
        ? t((t) => t.analysis.reportTakingTooLong)
        : isOtherReport
          ? t((t) => t.analysis.reportOtherStillRunning, { seconds })
          : t((t) => t.analysis.reportStillRunning, { seconds })

  return (
    <ReportVesselsPlaceholder animate={state === 'checking'} className="print-hidden">
      {/* Same overlay as a slow load: the countdown replaces its progress bar, the tips continue */}
      <div data-testid="report-vessels-waiting">
        <ReportSlowLoading startedAt={startedAt} message={message}>
          {isOtherReport && otherReportWorkspaceUrl && (
            <a className={reportStyles.link} href={otherReportWorkspaceUrl}>
              {t((t) => t.analysis.errorConcurrentReportLink)}
            </a>
          )}
          {state !== 'checking' && (
            <div className={styles.actions}>
              <Button testId="report-vessels-retry" type="secondary" onClick={onRetry}>
                {state === 'exhausted'
                  ? t((t) => t.analysis.reportTryAgain)
                  : t((t) => t.analysis.reportTryNow)}
              </Button>
            </div>
          )}
        </ReportSlowLoading>
      </div>
    </ReportVesselsPlaceholder>
  )
}

export default ReportVesselsWaiting

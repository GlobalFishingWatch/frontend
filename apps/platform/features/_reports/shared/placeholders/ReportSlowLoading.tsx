import { Children, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'

import { FeatureFlag, selectFeatureFlags } from 'features/debug/debug.slice'

import styles from './placeholders.module.css'

const SLOW_REPORT_DELAY_MS = 4500
const PROGRESS_STEP_PERCENT = 5
const PROGRESS_INTERVAL_MS = 1000
const PROGRESS_MAX_PERCENT = 95
const FACT_ROTATION_MS = 6000

type ReportSlowLoadingProps = {
  startedAt?: number | null
  message?: string
  children?: React.ReactNode
}

export function ReportSlowLoading({ startedAt, message, children }: ReportSlowLoadingProps) {
  const { t } = useTranslation()
  const [mountedAt] = useState(() => Date.now())
  const [now, setNow] = useState(mountedAt)
  const start = startedAt ?? mountedAt

  const showTips = useSelector(selectFeatureFlags)[FeatureFlag.SlowReportTips]

  // TODO:CONTENT placeholder copy — needs comms/product sign-off
  const facts = useMemo(
    () => [
      t((t) => t.analysis.slowReportTips.positionsMode),
      t((t) => t.analysis.slowReportTips.uploadRaster),
      t((t) => t.analysis.slowReportTips.drawArea),
      t((t) => t.analysis.slowReportTips.bufferArea),
      t((t) => t.analysis.slowReportTips.vesselGroups),
      t((t) => t.analysis.slowReportTips.printReport),
      t((t) => t.analysis.slowReportTips.rangeFilter),
      t((t) => t.analysis.slowReportTips.otherReports),
    ],
    [t]
  )

  // One clock drives the delay, the progress and the tip rotation, all derived from `start`
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), PROGRESS_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [])

  const elapsed = now - start
  // The waiting UI (`message`) always shows; the generic slow-report overlay is still behind the
  // SlowReportTips flag until its copy is signed off
  const isSlow = message !== undefined || (showTips && elapsed >= SLOW_REPORT_DELAY_MS)
  if (!isSlow) {
    return null
  }

  const slowSeconds = Math.floor((elapsed - SLOW_REPORT_DELAY_MS) / PROGRESS_INTERVAL_MS)
  const progress = Math.min(Math.max(slowSeconds, 0) * PROGRESS_STEP_PERCENT, PROGRESS_MAX_PERCENT)
  // Seeded by the start time, so the tip sequence continues across remounts of the same report
  const factIndex =
    (Math.floor(start / 1000) + Math.floor(Math.max(elapsed, 0) / FACT_ROTATION_MS)) % facts.length
  const slowMessage = t((t) => t.analysis.slowReportMessage)

  return (
    <div className={styles.slowLoading}>
      <p className={styles.slowLoadingMessage} aria-live="polite">
        {message ?? slowMessage}
      </p>
      {message === undefined && (
        <div
          className={styles.progressTrack}
          role="progressbar"
          aria-label={slowMessage}
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className={styles.progressBar} style={{ width: `${progress}%` }} />
        </div>
      )}
      {Children.toArray(children).length > 0 && (
        <div className={styles.slowLoadingActions}>{children}</div>
      )}
      {showTips && (
        <p className={styles.slowLoadingFact} aria-live="polite">
          {t((t) => t.common.didYouKnow)} {facts[factIndex]}
        </p>
      )}
    </div>
  )
}

import type { ResponseError } from '@globalfishingwatch/api-client'
import { getIsRateLimitExceeded, getIsTimeoutError } from '@globalfishingwatch/api-client'

/**
 * Time between checks of `/4wings/last-report` while waiting for a report that is still running.
 * The list's last value repeats. A check is a Redis read, so it is cheap to poll.
 */
export const REPORT_VESSELS_RETRY_DELAYS_MS = [10_000, 15_000, 30_000]
/**
 * How long to keep waiting automatically. The tiler has no cap of its own; ClickHouse
 * `max_execution_time` and the Cloud Run request timeout both stop a report at 900 s. Past this
 * the user gets "taking longer than expected" with Try again, instead of a wait with no visible end.
 */
export const REPORT_VESSELS_MAX_WAIT_MS = 16 * 60_000

export function getReportVesselsRetryDelay(attempt: number) {
  const index = Math.min(Math.max(attempt - 1, 0), REPORT_VESSELS_RETRY_DELAYS_MS.length - 1)
  return REPORT_VESSELS_RETRY_DELAYS_MS[index]
}

/** Whether `attempt` failed checks already add up to the maximum wait */
export function getAreReportVesselsRetriesExhausted(attempt: number) {
  let waited = 0
  for (let i = 1; i <= attempt; i++) {
    waited += getReportVesselsRetryDelay(i)
  }
  return waited > REPORT_VESSELS_MAX_WAIT_MS
}

/**
 * Set by the vessels report when the report it waited for was replaced by a newer one from the same
 * user. TODO: also map the tiler's own answer for a replaced report here, once the backend team
 * defines it (contract item 1 in the reports plan, 2026-12-01).
 */
export const REPORT_REPLACED_ERROR_CODE = 'report-replaced'

type ReportVesselsError = Partial<ResponseError> & {
  code?: string
  metadata?: { currentReportUrl?: string } | null
}

export function getIsReportReplacedError(error?: ReportVesselsError | null) {
  return error?.code === REPORT_REPLACED_ERROR_CODE
}

/**
 * A 429 means "a report is already running for this user" only when the tiler says which report.
 * The tiler always sends `messages[0].metadata.currentReportUrl` with its 429. The gateway's own
 * 429s on this route (`Blocked user`, the anonymous per-IP `Too many requests`) carry no metadata,
 * and waiting them out would never succeed. Once the tiler replaces running reports, it stops
 * answering 429 for this; until then it is the way a second report learns it has to wait.
 */
export function getIsConcurrentReportError(error?: ReportVesselsError | null) {
  return Boolean(error && getIsRateLimitExceeded(error) && error.metadata?.currentReportUrl)
}

/**
 * Errors worth waiting out: a report is still being calculated. After a timeout (e.g. Cloudflare's
 * 524) the tiler keeps going with the request's context detached, so the result arrives later.
 */
export function getIsRetryableReportVesselsError(error?: ReportVesselsError | null) {
  return Boolean(error && (getIsConcurrentReportError(error) || getIsTimeoutError(error)))
}

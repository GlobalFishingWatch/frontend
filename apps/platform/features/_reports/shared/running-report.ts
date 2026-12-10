import { isEqual } from 'es-toolkit'
import { parse } from 'qs'

import type { ParsedAPIError } from '@globalfishingwatch/api-client'
import { getIsRateLimitExceeded, GFWAPI } from '@globalfishingwatch/api-client'

/**
 * Aborts `/4wings/report` just before Cloudflare answers 524 (100 s)
 */
export const REPORT_REQUEST_TIMEOUT_MS = 90_000
/** A slot check is a Redis read: cheap to poll */
export const REPORT_POLL_INTERVAL_MS = 10_000
/** The tiler stops a report at 900 s (ClickHouse `max_execution_time`, Cloud Run timeout) */
export const REPORT_MAX_WAIT_MS = 16 * 60_000
export const REPORT_TOOK_TOO_LONG_CODE = 'report-took-too-long'

export const REPORT_CANCELLED_CODE = 'report-cancelled'

export type ReportError = Partial<ParsedAPIError> & {
  code?: string
  metadata?: { currentReportUrl?: string } | null
}

/**
 * Same report: every query param equal, in any order. Accepts a bare query, a
 * `/v3/4wings/report?…` path (the tiler's RequestURI) or a full URL.
 */
export function getIsSameReportQuery(a?: string | null, b?: string | null) {
  if (!a || !b) {
    return false
  }
  const toParams = (url: string) => {
    const queryStart = url.indexOf('?')
    return parse(queryStart === -1 ? url : url.slice(queryStart + 1))
  }
  return isEqual(toParams(a), toParams(b))
}

/**
 * The tiler's 429 "a report is already running for this user" always says which report. The
 * gateway's own 429s (`Blocked user`, anonymous per-IP limit) carry no metadata and never clear.
 */
export function getIsConcurrentReportError(error?: ReportError | null) {
  return Boolean(error && getIsRateLimitExceeded(error) && error.metadata?.currentReportUrl)
}

export function getIsReportCancelledError(error?: ReportError | null) {
  return error?.code === REPORT_CANCELLED_CODE
}

export function getIsReportTookTooLongError(error?: ReportError | null) {
  return error?.code === REPORT_TOOK_TOO_LONG_CODE
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      return reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(resolve, ms)
    // The signal lives as long as one report: a listener per sleep is fine
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true }
    )
  })
}

/** `json` (default) for the vessels report, `blob` for downloads (zip, or a JSON file saved as is) */
export type ReportResponseType = 'json' | 'blob'
type ReportAnswer<T> = { result: T } | { waitFor: string }

/**
 * Sends the report. Resolves its result, or the query of the report the user has running (ours
 * after our timeout, or the one holding the per-user lock after a 429), to wait for in the slot.
 */
async function sendReport<T>(
  query: string,
  responseType: ReportResponseType,
  signal: AbortSignal
): Promise<ReportAnswer<T>> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REPORT_REQUEST_TIMEOUT_MS)
  try {
    const result = await GFWAPI.fetch<T>(`/4wings/report?${query}`, {
      responseType,
      signal: controller.signal,
    })
    return { result }
  } catch (error: any) {
    if (timedOut) {
      return { waitFor: query }
    }
    if (getIsConcurrentReportError(error)) {
      return { waitFor: error.metadata.currentReportUrl }
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

/**
 * Polls `/4wings/last-report`, the user's single result slot, shared by every report of the user
 * (vessels reports and downloads, any tab or device). Resolves our finished report, or `null` when
 * ours is not there and nothing is running, so it has to be sent (again).
 */
async function waitForOwnReport<T>(
  query: string,
  responseType: ReportResponseType,
  deadline: number,
  signal: AbortSignal
): Promise<{ result: T } | null> {
  while (Date.now() < deadline) {
    await sleep(REPORT_POLL_INTERVAL_MS, signal)
    let response: Response
    try {
      response = await GFWAPI.fetch<Response>('/4wings/last-report', {
        responseType: 'default',
        signal,
      })
    } catch (error: any) {
      if (signal.aborted) throw error
      // 404: nothing stored. Anything else (network, 5xx) says nothing about the report: try again
      if (error?.status === 404) return null
      continue
    }
    const isOwn = getIsSameReportQuery(response.headers.get('x-last-report-uri'), query)
    if (!response.headers.get('content-type')?.includes('application/json')) {
      // A finished download (zip)
      return isOwn ? { result: (await response.blob()) as T } : null
    }
    // Cloned: a JSON download is saved from the untouched body
    const body = await response.clone().json()
    // A body with a `status` key is never a result
    if (body?.status === 'running') continue // ours or another: the lock is held, a send gets 429
    if (!isOwn) return null
    if (typeof body?.status === 'number') {
      // Ours failed: running it again would most likely fail the same way
      throw {
        status: body.status,
        message: String(body.message?.message ?? body.message?.detail ?? 'Report failed'),
      } satisfies ReportError
    }
    if (body && 'status' in body) return null // `"500"`: the worker's heartbeat went stale
    return { result: responseType === 'json' ? body : ((await response.blob()) as T) }
  }
  throw {
    status: 504,
    code: REPORT_TOOK_TOO_LONG_CODE,
    message: 'Report took too long',
  } satisfies ReportError
}

/**
 * Requests `/4wings/report` until it finishes. The tiler runs one report per user and answers
 * any other with a 429, so when ours times out or another holds the lock, it waits in the slot
 * instead of sending again: re-sending after ours finished would start it over (up to 15 min).
 * Aborting `signal` stops only this client; the server report keeps running.
 */
export async function runReport<T>(
  query: string,
  {
    responseType = 'json',
    signal,
    onWaiting,
  }: {
    responseType?: ReportResponseType
    signal: AbortSignal
    onWaiting?: (runningQuery: string) => void
  }
): Promise<T> {
  const deadline = Date.now() + REPORT_MAX_WAIT_MS
  while (true) {
    const sent = await sendReport<T>(query, responseType, signal)
    if ('result' in sent) {
      return sent.result
    }
    onWaiting?.(sent.waitFor)
    const own = await waitForOwnReport<T>(query, responseType, deadline, signal)
    if (own) {
      return own.result
    }
  }
}

/**
 * Stops the user's running report on the server, which also frees the per-user lock. Aborting the
 * request alone stops nothing there. Callers abort their own polling first: the emptied slot
 * answers 404, which a poll would read as "nothing running" and send the report again.
 */
export async function cancelRunningReport() {
  try {
    // 204: cancelled. The slot is emptied and the cancelled request answers 409. A report reading
    // BigQuery cannot be stopped: it is only marked and keeps the lock until it ends.
    await GFWAPI.fetch<Response>('/4wings/last-report', {
      method: 'DELETE',
      responseType: 'default',
    })
  } catch (error: any) {
    // 404: no report in progress, nothing left to cancel
    if (error?.status !== 404) throw error
  }
}

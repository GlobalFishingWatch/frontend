import { isEqual } from 'es-toolkit'
import { parse } from 'qs'

import { GFWAPI } from '@globalfishingwatch/api-client'
import type { ReportVesselsByDataset } from '@globalfishingwatch/api-types'

import type { WorkspaceEnv } from 'data/workspace-env'
import { WORKSPACE_ENV } from 'data/workspace-env'

/**
 * Environments whose tiler cancels a user's running report when the same user starts another
 * ("newest report wins", agreed with the backend team on 2026-12-01). Add an environment only once
 * that tiler change is deployed there: before it, the tiler answers a second report with a 429 and
 * the warning below would promise a cancel that does not happen.
 */
// Exported so tests can enable the behaviour for one test; app code edits it only here
export const REPORT_REPLACES_RUNNING_ENVS: WorkspaceEnv[] = []

export const getDoesNewReportReplaceRunning = () =>
  REPORT_REPLACES_RUNNING_ENVS.includes(WORKSPACE_ENV)

/**
 * Same report: every query param equal, in any order. Accepts a bare query, a
 * `/v3/4wings/report?…` path (the tiler's RequestURI) or a full URL.
 */
export function getIsSameReportQuery(a?: string | null, b?: string | null) {
  if (!a || !b) return false
  const toParams = (url: string) => {
    const queryStart = url.indexOf('?')
    return parse(queryStart === -1 ? url : url.slice(queryStart + 1))
  }
  return isEqual(toParams(a), toParams(b))
}

export type LastReportState =
  /** The report in the slot is still running */
  | { kind: 'running'; uri: string | null }
  /** A finished JSON report */
  | { kind: 'result'; uri: string | null; entries: ReportVesselsByDataset[] }
  /** The report finished with an error */
  | { kind: 'failed'; uri: string | null; status: number; message: string }
  /** Nothing usable: empty slot, a download (zip), or a worker that stopped sending heartbeats */
  | { kind: 'none' }

/**
 * Reads the body `/4wings/last-report` answers with HTTP 200. A body with a `status` key is never
 * a result: `"running"`, a number for a report that failed, or the string `"500"` for a worker
 * whose heartbeat went stale (12 s).
 */
export function parseLastReportBody(body: any, uri: string | null): LastReportState {
  if (!body || typeof body !== 'object') return { kind: 'none' }
  if ('status' in body) {
    if (body.status === 'running') return { kind: 'running', uri }
    if (typeof body.status === 'number') {
      const message = body.message?.message ?? body.message?.detail ?? 'Report failed'
      return { kind: 'failed', uri, status: body.status, message: String(message) }
    }
    return { kind: 'none' }
  }
  if (Array.isArray(body.entries)) return { kind: 'result', uri, entries: body.entries }
  return { kind: 'none' }
}

/**
 * The user's report slot. It is shared by every report the user starts (vessels reports and
 * activity downloads, in any tab, device or API token), so callers must check `uri` is theirs.
 * Any failure, 404 included, reads as an empty slot.
 */
export async function fetchLastReport(): Promise<LastReportState> {
  let response: Response
  try {
    response = await GFWAPI.fetch<Response>('/4wings/last-report', { responseType: 'default' })
  } catch {
    return { kind: 'none' }
  }
  if (!response.headers.get('content-type')?.includes('application/json')) {
    return { kind: 'none' }
  }
  const uri = response.headers.get('x-last-report-uri')
  return parseLastReportBody(await response.json(), uri)
}

// The query of the report this tab has in flight, vessels report or download (they share the
// server slot). Read before the slot, so this tab's own checks never depend on how fast the slot
// updates after a new report starts. Module-level: only the browser starts reports.
let tabRunningReportQuery: string | null = null

export function setTabRunningReport(query: string) {
  tabRunningReportQuery = query
}

/** Clears only if `query` is still this tab's latest report: a newer one may have replaced it */
export function clearTabRunningReport(query: string) {
  if (tabRunningReportQuery === query) {
    tabRunningReportQuery = null
  }
}

/**
 * - `start`: send the report
 * - `wait`: the same report is already running; wait for its result instead of re-sending it,
 *   which would cancel it and start it over
 * - `skip`: the user chose to keep the running report
 */
export type StartReportDecision = 'start' | 'wait' | 'skip'

/**
 * Run before starting any `/4wings/report`. Starting a report cancels the user's running one, so
 * the user confirms (`confirmReplace`, a `window.confirm` with translated text) unless the running
 * report is the same query.
 */
export async function checkBeforeStartingReport(
  query: string,
  confirmReplace: () => boolean
): Promise<StartReportDecision> {
  const runningQuery = tabRunningReportQuery ?? (await getRunningReportQueryFromSlot())
  if (!runningQuery) return 'start'
  if (getIsSameReportQuery(runningQuery, query)) return 'wait'
  // Before the tiler replaces reports, starting another one gets a 429 and waits: no cancel to warn about
  if (!getDoesNewReportReplaceRunning()) return 'start'
  return confirmReplace() ? 'start' : 'skip'
}

async function getRunningReportQueryFromSlot() {
  const lastReport = await fetchLastReport()
  // A running report without its uri is still somebody's report: compare against an empty query
  return lastReport.kind === 'running' ? (lastReport.uri ?? '?') : null
}

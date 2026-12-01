import { afterEach, describe, expect, it, vi } from 'vitest'

import { GFWAPI } from '@globalfishingwatch/api-client'

import { WORKSPACE_ENV } from 'data/workspace-env'
import {
  getIsSameReportQuery,
  parseLastReportBody,
  REPORT_REPLACES_RUNNING_ENVS,
} from 'features/_reports/shared/running-report'
import type { FetchReportVesselsThunkParams } from 'features/_reports/tabs/activity/reports-activity.slice'
import {
  getReportQuery,
  requestReportVesselsThunk,
} from 'features/_reports/tabs/activity/reports-activity.slice'
import type { AppDispatch } from 'store'
import { makeStore } from 'store'
import { AsyncReducerStatus } from 'utils/async-slice'

import {
  getAreReportVesselsRetriesExhausted,
  getIsConcurrentReportError,
  getIsReportReplacedError,
} from './report-vessels-request'

const params = {
  region: { id: '8466', dataset: 'public-eez-areas' },
  datasets: ['public-global-fishing-effort:v3.0'],
  includes: [],
  filters: ["flag in ('ESP')"],
  vesselGroups: [],
  dateRange: { start: '2024-01-01T00:00:00.000Z', end: '2024-02-01T00:00:00.000Z' },
  areaId: '8466',
} as unknown as FetchReportVesselsThunkParams
const query = getReportQuery(params)
const tilerUri = `/v3/4wings/report?${query}`

const jsonResponse = (body: unknown, uri: string | null = tilerUri) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      ...(uri && { 'x-last-report-uri': uri }),
    },
  })

describe('report query matching', () => {
  it('matches the tiler RequestURI against the bare query, whatever the param order', () => {
    const reordered = query.split('&').reverse().join('&')
    expect(getIsSameReportQuery(tilerUri, reordered)).toBe(true)
  })

  it('tells reports apart by any param, not only area and dates', () => {
    const otherFilter = getReportQuery({ ...params, filters: ["flag in ('FRA')"] })
    expect(getIsSameReportQuery(tilerUri, otherFilter)).toBe(false)
  })
})

describe('concurrent report detection', () => {
  it('only treats a 429 as concurrent when the tiler names the running report', () => {
    expect(
      getIsConcurrentReportError({ status: 429, metadata: { currentReportUrl: tilerUri } })
    ).toBe(true)
    expect(getIsConcurrentReportError({ status: 429, message: 'Blocked user' })).toBe(false)
  })
})

describe('last-report body', () => {
  it('reads each state the tiler answers with HTTP 200', () => {
    expect(parseLastReportBody({ status: 'running', uri: tilerUri }, tilerUri).kind).toBe('running')
    expect(parseLastReportBody({ entries: [], total: 0 }, tilerUri).kind).toBe('result')
    expect(
      parseLastReportBody({ status: 422, message: { message: 'Geometry too large' } }, tilerUri)
    ).toMatchObject({ kind: 'failed', status: 422, message: 'Geometry too large' })
    // A stale heartbeat reports the status as a string: the worker died, nothing to use
    expect(parseLastReportBody({ status: '500', message: {} }, tilerUri).kind).toBe('none')
  })
})

describe('retry budget', () => {
  it('stops waiting after the tiler maximum runtime, not before', () => {
    // 10 + 15 + 30 × 31 = 955 s < 960 s
    expect(getAreReportVesselsRetriesExhausted(33)).toBe(false)
    expect(getAreReportVesselsRetriesExhausted(34)).toBe(true)
  })
})

describe('resuming a report from the last-report slot', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    REPORT_REPLACES_RUNNING_ENVS.length = 0
  })

  const run = async (lastReport: Response, reportResponse?: unknown) => {
    const store = makeStore()
    const fetch = vi.spyOn(GFWAPI, 'fetch').mockImplementation(async (url: string) => {
      if (url === '/4wings/last-report') return lastReport.clone()
      return reportResponse
    })
    ;(store.dispatch as AppDispatch)(requestReportVesselsThunk(params, { isRetry: true }))
    await vi.waitFor(() =>
      expect(store.getState().report?.status).not.toBe(AsyncReducerStatus.Loading)
    )
    const reportCalls = fetch.mock.calls.filter(([url]) => url.startsWith('/4wings/report?'))
    return { report: store.getState().report!, reportCalls }
  }

  it('uses our finished result instead of starting the report again', async () => {
    const entries = [{ 'public-global-fishing-effort:v3.0': [] }]
    const { report, reportCalls } = await run(jsonResponse({ entries, total: 1 }))
    expect(report.status).toBe(AsyncReducerStatus.Finished)
    expect(report.data).toEqual(entries)
    expect(reportCalls).toHaveLength(0)
  })

  it('keeps waiting while a report is running, without a request that would get a 429', async () => {
    const { report, reportCalls } = await run(jsonResponse({ status: 'running' }))
    expect(report.status).toBe(AsyncReducerStatus.Error)
    expect(report.retryAttempt).toBe(1)
    expect(reportCalls).toHaveLength(0)
  })

  it('asks for the report when the slot holds somebody else’s finished report', async () => {
    const otherUri = `/v3/4wings/report?${getReportQuery({ ...params, filters: [] })}`
    const { report, reportCalls } = await run(jsonResponse({ entries: [], total: 0 }, otherUri), {
      entries: [],
    })
    expect(reportCalls).toHaveLength(1)
    expect(report.status).toBe(AsyncReducerStatus.Finished)
  })

  it('reports ours as replaced when a newer report runs, once the tiler replaces reports', async () => {
    REPORT_REPLACES_RUNNING_ENVS.push(WORKSPACE_ENV)
    const otherUri = `/v3/4wings/report?${getReportQuery({ ...params, filters: [] })}`
    const { report, reportCalls } = await run(jsonResponse({ status: 'running' }, otherUri))
    expect(getIsReportReplacedError(report.error)).toBe(true)
    expect(report.retryAttempt).toBe(0)
    expect(reportCalls).toHaveLength(0)
  })

  it('keeps waiting on another running report while the tiler still locks', async () => {
    const otherUri = `/v3/4wings/report?${getReportQuery({ ...params, filters: [] })}`
    const { report } = await run(jsonResponse({ status: 'running' }, otherUri))
    expect(getIsConcurrentReportError(report.error)).toBe(true)
    expect(report.retryAttempt).toBe(1)
  })

  it('shows our report’s failure instead of running it again', async () => {
    const { report, reportCalls } = await run(
      jsonResponse({ status: 422, message: { message: 'Geometry too large' } })
    )
    expect(reportCalls).toHaveLength(0)
    expect(report.status).toBe(AsyncReducerStatus.Error)
    expect(report.retryAttempt).toBe(0)
  })
})

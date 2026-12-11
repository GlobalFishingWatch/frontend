import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GFWAPI } from '@globalfishingwatch/api-client'

// Imported before the slices on purpose (and kept first by the import sort): `utils/dates` and
// `data/map/config` import each other, and the config calls `getUTCDateTime` while loading. Reaching
// `utils/dates` first throws "Cannot access 'getUTCDateTime' before initialization". The app always
// loads the config first; this pre-existing cycle only bites a test that imports a slice first.
import { DEFAULT_TIME_RANGE } from 'data/map/config'
import type { DownloadActivityParams } from 'features/_map/download/downloadActivity.slice'
import {
  cancelDownloadActivityThunk,
  downloadActivityThunk,
  getDownloadActivityQuery,
} from 'features/_map/download/downloadActivity.slice'
import type { FetchReportVesselsThunkParams } from 'features/_reports/tabs/activity/reports-activity.slice'
import {
  fetchReportVesselsThunk,
  getReportQuery,
} from 'features/_reports/tabs/activity/reports-activity.slice'
import type { AppDispatch } from 'store'
import { makeStore } from 'store'
import { AsyncReducerStatus } from 'utils/async-slice'

import {
  cancelRunningReport,
  getIsConcurrentReportError,
  getIsReportCancelledError,
  getIsSameReportQuery,
  REPORT_CANCELLED_CODE,
  REPORT_ORIGIN_HEADER,
  REPORT_POLL_INTERVAL_MS,
  REPORT_REQUEST_TIMEOUT_MS,
  runReport,
} from './running-report'

const saveAs = vi.hoisted(() => vi.fn())
vi.mock('file-saver', () => ({ saveAs }))

const params = {
  region: { id: '8466', dataset: 'public-eez-areas' },
  datasets: ['public-global-fishing-effort:v3.0'],
  includes: [],
  filters: [],
  vesselGroups: [],
  dateRange: DEFAULT_TIME_RANGE,
  areaId: '8466',
} as unknown as FetchReportVesselsThunkParams
const query = getReportQuery(params)
const otherQuery = getReportQuery({ ...params, filters: ["flag in ('ESP')"] })

const entries = [{ 'public-global-fishing-effort:v3.0': [] }]
const otherOrigin = 'http://localhost:3003/platform/map/fishing-activity/default-public/report/x'
const concurrentError = (running: string) => ({
  status: 429,
  message: 'Too many requests',
  metadata: {
    currentReportUrl: `/v3/4wings/report?${running}`,
    currentReportOrigin: otherOrigin,
  },
})
/**
 * A `/4wings/last-report` answer. Not a real Response: reading a real body takes event-loop tasks
 * that fake timers do not run, so a poll scheduled after the read would start late. These reads
 * are plain promises, so the fake clock alone drives the polling.
 */
const slotAnswer = (content: string, headers: Record<string, string>) =>
  ({
    headers: new Headers(headers),
    clone() {
      return this
    },
    json: async () => JSON.parse(content),
    blob: async () => content,
  }) as unknown as Response
const slot = (body: unknown, uri: string) =>
  slotAnswer(JSON.stringify(body), {
    'content-type': 'application/json',
    'x-last-report-uri': `/v3/4wings/report?${uri}`,
  })

type Answer = unknown | { throws: unknown } | 'hang'
/**
 * Answers `/4wings/report` and `/4wings/last-report` in order from the given lists (the last answer
 * repeats). `'hang'` never answers until the request is aborted, like a report past Cloudflare's 100 s.
 */
function stubApi({
  report,
  lastReport = [],
  cancel = [new Response(null, { status: 204 })],
}: {
  report: Answer[]
  lastReport?: Answer[]
  cancel?: Answer[]
}) {
  const calls = { report: 0, lastReport: 0, cancel: 0 }
  const answer = (list: Answer[], index: number, signal?: AbortSignal | null) => {
    const value = list[Math.min(index, list.length - 1)]
    if (value === 'hang') {
      return new Promise((_, reject) =>
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      )
    }
    if (value && typeof value === 'object' && 'throws' in value) return Promise.reject(value.throws)
    return Promise.resolve(value)
  }
  const fetch = vi.spyOn(GFWAPI, 'fetch').mockImplementation(async (url: string, options = {}) => {
    if (url === '/4wings/last-report' && options.method === 'DELETE') {
      return answer(cancel, calls.cancel++)
    }
    if (url === '/4wings/last-report') return answer(lastReport, calls.lastReport++, options.signal)
    if (url.startsWith('/4wings/report?')) return answer(report, calls.report++, options.signal)
    throw new Error(`Unexpected request ${url}`)
  })
  return { fetch, calls }
}

// Reading a Response body takes a real event-loop task, which fake timers do not advance: step
// the clock and let real tasks run between steps, or a poll scheduled after a body read never fires
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  saveAs.mockReset()
})

describe('report query matching', () => {
  it('matches the same params in any order, with or without the tiler path', () => {
    const [first, ...rest] = query.split('&')
    expect(getIsSameReportQuery(`/v3/4wings/report?${[...rest, first].join('&')}`, query)).toBe(
      true
    )
    expect(getIsSameReportQuery(otherQuery, query)).toBe(false)
    expect(getIsSameReportQuery(null, query)).toBe(false)
  })

  it('reads a 429 as "already running" only when the tiler says which report', () => {
    expect(getIsConcurrentReportError(concurrentError(query))).toBe(true)
    // The gateway's own 429s (blocked token, anonymous rate limit) never clear by waiting
    expect(getIsConcurrentReportError({ status: 429, message: 'Blocked user' })).toBe(false)
  })
})

describe('running a report', () => {
  const run = (onWaiting = vi.fn()) => {
    const controller = new AbortController()
    const result = runReport(query, { signal: controller.signal, onWaiting })
    // Assertions on rejections are attached later: keep the runtime from reporting them unhandled
    result.catch(() => {})
    return { result, controller, onWaiting }
  }

  it('returns the file when the report answers in time', async () => {
    const { calls, fetch } = stubApi({ report: [{ entries }] })
    const { result, onWaiting } = run()
    expect(await result).toEqual({ entries })
    // The tiler stores the page with the lock, so a blocked report elsewhere can link here
    expect(fetch.mock.calls[0][1]?.headers).toHaveProperty(REPORT_ORIGIN_HEADER)
    expect(calls.lastReport).toBe(0)
    expect(onWaiting).not.toHaveBeenCalled()
  })

  it('after our own timeout, picks the result from the slot without sending it again', async () => {
    const { calls } = stubApi({
      report: ['hang'],
      lastReport: [slot({ status: 'running' }, query), slot({ entries }, query)],
    })
    const { result, onWaiting } = run()
    await advance(REPORT_REQUEST_TIMEOUT_MS + 2 * REPORT_POLL_INTERVAL_MS)
    expect(await result).toEqual({ entries })
    expect(onWaiting).toHaveBeenCalledWith({ query })
    expect(calls.report).toBe(1)
  })

  it('waits on a 429 for another report, then sends ours once it finished', async () => {
    const { calls } = stubApi({
      report: [{ throws: concurrentError(otherQuery) }, { entries }],
      lastReport: [slot({ status: 'running' }, otherQuery), slot({ entries: [] }, otherQuery)],
    })
    const { result, onWaiting } = run()
    await advance(2 * REPORT_POLL_INTERVAL_MS)
    expect(await result).toEqual({ entries })
    expect(onWaiting).toHaveBeenCalledWith({
      query: `/v3/4wings/report?${otherQuery}`,
      origin: otherOrigin,
    })
    expect(calls.report).toBe(2)
  })

  it('sends ours on the next check after the user cancels the other report', async () => {
    const { calls } = stubApi({
      report: [{ throws: concurrentError(otherQuery) }, { entries }],
      // The other report runs until the DELETE empties the slot
      lastReport: [slot({ status: 'running' }, otherQuery), { throws: { status: 404 } }],
    })
    const { result } = run()
    await advance(REPORT_POLL_INTERVAL_MS)
    expect(calls.report).toBe(1)
    // What `cancelOtherReport` does: the DELETE only, our polling is kept
    await cancelRunningReport()
    expect(calls.cancel).toBe(1)
    await advance(REPORT_POLL_INTERVAL_MS)
    expect(await result).toEqual({ entries })
    expect(calls.report).toBe(2)
  })

  it('keeps polling through a slot read that fails', async () => {
    stubApi({
      report: [{ throws: concurrentError(query) }],
      lastReport: [{ throws: { status: 502 } }, slot({ entries }, query)],
    })
    const { result } = run()
    await advance(2 * REPORT_POLL_INTERVAL_MS)
    expect(await result).toEqual({ entries })
  })

  it('fails with our report’s error instead of running it again', async () => {
    const { calls } = stubApi({
      report: [{ throws: concurrentError(query) }],
      lastReport: [slot({ status: 422, message: { message: 'Geometry too large' } }, query)],
    })
    const { result } = run()
    await advance(REPORT_POLL_INTERVAL_MS)
    await expect(result).rejects.toMatchObject({ status: 422, message: 'Geometry too large' })
    expect(calls.report).toBe(1)
  })

  it('keeps waiting while the slot says running, with no deadline', async () => {
    const { calls } = stubApi({
      report: [{ throws: concurrentError(query) }, { entries }],
      // 30 min of "running", then the slot is empty
      lastReport: [
        ...Array(180).fill(slot({ status: 'running' }, query)),
        { throws: { status: 404 } },
      ],
    })
    const { result } = run()
    await advance(180 * REPORT_POLL_INTERVAL_MS)
    expect(calls.report).toBe(1)
    await advance(REPORT_POLL_INTERVAL_MS)
    expect(await result).toEqual({ entries })
    expect(calls.report).toBe(2)
  })

  it('sends ours again when its heartbeat went stale', async () => {
    const { calls } = stubApi({
      report: [{ throws: concurrentError(query) }, { entries }],
      lastReport: [slot({ status: '500' }, query)],
    })
    const { result } = run()
    await advance(REPORT_POLL_INTERVAL_MS)
    expect(await result).toEqual({ entries })
    expect(calls.report).toBe(2)
  })

  it('never returns another report’s result, and sends ours instead', async () => {
    const { calls } = stubApi({
      report: [{ throws: concurrentError(otherQuery) }, { entries }],
      lastReport: [slot({ entries: ['other'] }, otherQuery)],
    })
    const { result } = run()
    await advance(REPORT_POLL_INTERVAL_MS)
    expect(await result).toEqual({ entries })
    expect(calls.report).toBe(2)
  })

  it('returns a JSON download as the untouched body, not parsed', async () => {
    const content = JSON.stringify({ entries })
    stubApi({
      report: [{ throws: concurrentError(query) }],
      lastReport: [
        slotAnswer(content, {
          'content-type': 'application/json',
          'x-last-report-uri': `/v3/4wings/report?${query}`,
        }),
      ],
    })
    const result = runReport(query, { responseType: 'blob', signal: new AbortController().signal })
    await advance(REPORT_POLL_INTERVAL_MS)
    // The stub's blob() answers the raw text
    expect(await result).toBe(content)
  })

  it('fails at once on a gateway 429, which names no report', async () => {
    const { calls } = stubApi({
      report: [{ throws: { status: 429, message: 'Blocked user' } }],
    })
    const { result } = run()
    await expect(result).rejects.toMatchObject({ status: 429, message: 'Blocked user' })
    expect(calls.lastReport).toBe(0)
  })

  it('stops polling when aborted', async () => {
    const { calls } = stubApi({
      report: [{ throws: concurrentError(query) }],
      lastReport: [slot({ status: 'running' }, query)],
    })
    const { result, controller } = run()
    await advance(REPORT_POLL_INTERVAL_MS)
    controller.abort()
    await expect(result).rejects.toThrow('Aborted')
    await advance(5 * REPORT_POLL_INTERVAL_MS)
    expect(calls.lastReport).toBe(1)
  })
})

describe('vessels report', () => {
  it('shows what it waits for, then the result', async () => {
    stubApi({
      report: [{ throws: concurrentError(query) }],
      lastReport: [slot({ entries }, query)],
    })
    const store = makeStore()
    const request = (store.dispatch as AppDispatch)(fetchReportVesselsThunk(params))
    await advance(0)
    expect(store.getState().report?.waitingFor).toBe(`/v3/4wings/report?${query}`)
    // From the tiler's 429: the page where the running report was started
    expect(store.getState().report?.waitingForOrigin).toBe(otherOrigin)
    await advance(REPORT_POLL_INTERVAL_MS)
    await request
    const report = store.getState().report!
    expect(report.status).toBe(AsyncReducerStatus.Finished)
    expect(report.data).toEqual(entries)
    expect(report.waitingFor).toBeNull()
    expect(report.waitingForOrigin).toBeNull()
  })

  it('goes back to Idle when the view aborts the request', async () => {
    stubApi({ report: ['hang'] })
    const store = makeStore()
    const request = (store.dispatch as AppDispatch)(fetchReportVesselsThunk(params))
    request.abort()
    await request
    expect(store.getState().report?.status).toBe(AsyncReducerStatus.Idle)
  })

  it('shows as cancelled when the user cancels it', async () => {
    stubApi({ report: ['hang'] })
    const store = makeStore()
    const request = (store.dispatch as AppDispatch)(fetchReportVesselsThunk(params))
    request.abort(REPORT_CANCELLED_CODE)
    await request
    const report = store.getState().report!
    expect(report.status).toBe(AsyncReducerStatus.Error)
    expect(getIsReportCancelledError(report.error)).toBe(true)
  })
})

describe('activity download', () => {
  const downloadParams = {
    dateRange: DEFAULT_TIME_RANGE,
    areaId: '8466',
    datasetId: 'public-eez-areas',
    dataviews: [{ datasets: ['public-global-fishing-effort:v3.0'] }],
    areaName: 'Spain',
    format: 'csv',
  } as unknown as DownloadActivityParams

  it('saves the file after waiting for it in the slot', async () => {
    stubApi({
      report: ['hang'],
      lastReport: [
        slotAnswer('zip', {
          'content-type': 'application/zip',
          'x-last-report-uri': `/v3/4wings/report?${getDownloadActivityQuery(downloadParams)}`,
        }),
      ],
    })
    const store = makeStore()
    const request = (store.dispatch as AppDispatch)(downloadActivityThunk(downloadParams))
    await advance(REPORT_REQUEST_TIMEOUT_MS)
    expect(store.getState().downloadActivity.hadTimeoutError).toBe(true)
    await advance(REPORT_POLL_INTERVAL_MS)
    await request
    expect(saveAs).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/^Spain - .+\.zip$/)
    )
    expect(store.getState().downloadActivity.status).toBe(AsyncReducerStatus.Finished)
  })

  const cancelWhileWaiting = async (cancel?: Answer[]) => {
    const api = stubApi({ report: ['hang'], lastReport: [{ throws: { status: 502 } }], cancel })
    const store = makeStore()
    const request = (store.dispatch as AppDispatch)(downloadActivityThunk(downloadParams))
    await advance(REPORT_REQUEST_TIMEOUT_MS + REPORT_POLL_INTERVAL_MS)
    const lastReportReads = api.calls.lastReport
    await (store.dispatch as AppDispatch)(cancelDownloadActivityThunk())
    await request
    await advance(5 * REPORT_POLL_INTERVAL_MS)
    return { ...api, store, lastReportReads }
  }

  it('stops polling, cancels on the server and sends nothing more', async () => {
    const { calls, store, lastReportReads } = await cancelWhileWaiting()
    const { status, hadTimeoutError } = store.getState().downloadActivity
    expect(calls.cancel).toBe(1)
    expect(status).toBe(AsyncReducerStatus.Aborted)
    expect(hadTimeoutError).toBe(false)
    // The emptied slot answers 404: a poll after the cancel would send the download again
    expect(calls.lastReport).toBe(lastReportReads)
    expect(calls.report).toBe(1)
    expect(saveAs).not.toHaveBeenCalled()
  })

  it('treats "no report in progress" (404) as already cancelled', async () => {
    const { calls, store } = await cancelWhileWaiting([{ throws: { status: 404 } }])
    expect(calls.cancel).toBe(1)
    expect(store.getState().downloadActivity.status).toBe(AsyncReducerStatus.Aborted)
  })
})

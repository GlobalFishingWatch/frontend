import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GFWAPI } from '@globalfishingwatch/api-client'

// Imported before the slices on purpose (and kept first by the import sort): `utils/dates` and
// `data/map/config` import each other, and the config calls `getUTCDateTime` while loading. Reaching
// `utils/dates` first throws "Cannot access 'getUTCDateTime' before initialization". The app always
// loads the config first; this pre-existing cycle only bites a test that imports a slice first.
import { DEFAULT_TIME_RANGE } from 'data/map/config'
import { WORKSPACE_ENV } from 'data/workspace-env'
import type { DownloadActivityParams } from 'features/_map/download/downloadActivity.slice'
import {
  getDownloadActivityQuery,
  startDownloadActivityThunk,
} from 'features/_map/download/downloadActivity.slice'
import type { FetchReportVesselsThunkParams } from 'features/_reports/tabs/activity/reports-activity.slice'
import {
  getReportQuery,
  requestReportVesselsThunk,
} from 'features/_reports/tabs/activity/reports-activity.slice'
import type { AppDispatch } from 'store'
import { makeStore } from 'store'
import { AsyncReducerStatus } from 'utils/async-slice'

import {
  checkBeforeStartingReport,
  clearTabRunningReport,
  REPORT_REPLACES_RUNNING_ENVS,
  setTabRunningReport,
} from './running-report'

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
const otherAreaQuery = getReportQuery({
  ...params,
  areaId: '5690',
  region: { id: '5690', dataset: 'public-eez-areas' },
})

const slotResponse = (body: unknown, uri: string) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'x-last-report-uri': `/v3/4wings/report?${uri}`,
    },
  })

/** Answers `/4wings/last-report` with `slot` (undefined = 404) and records report requests */
function stubApi(slot?: Response) {
  return vi.spyOn(GFWAPI, 'fetch').mockImplementation(async (url: string) => {
    if (url === '/4wings/last-report') {
      // A body can be read once: every read gets its own copy
      if (slot) return slot.clone()
      throw { status: 404, message: 'Not Found' }
    }
    return { entries: [] }
  })
}

const reportRequests = (fetch: ReturnType<typeof stubApi>) =>
  fetch.mock.calls.filter(([url]) => url.startsWith('/4wings/report?'))

beforeEach(() => {
  REPORT_REPLACES_RUNNING_ENVS.push(WORKSPACE_ENV)
})

afterEach(() => {
  vi.restoreAllMocks()
  REPORT_REPLACES_RUNNING_ENVS.length = 0
  clearTabRunningReport(query)
  clearTabRunningReport(otherAreaQuery)
})

describe('checking for a running report before starting one', () => {
  it('starts when nothing is running, without asking', async () => {
    stubApi()
    const confirm = vi.fn(() => true)
    expect(await checkBeforeStartingReport(query, confirm)).toBe('start')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('waits for the same report instead of starting it over', async () => {
    stubApi(slotResponse({ status: 'running' }, query))
    const confirm = vi.fn(() => true)
    expect(await checkBeforeStartingReport(query, confirm)).toBe('wait')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('asks before replacing another running report, and respects the answer', async () => {
    stubApi(slotResponse({ status: 'running' }, otherAreaQuery))
    expect(await checkBeforeStartingReport(query, () => true)).toBe('start')
    expect(await checkBeforeStartingReport(query, () => false)).toBe('skip')
  })

  it('asks when this tab’s previous area is still running, without reading the slot', async () => {
    const fetch = stubApi()
    setTabRunningReport(otherAreaQuery)
    const confirm = vi.fn(() => false)
    expect(await checkBeforeStartingReport(query, confirm)).toBe('skip')
    expect(confirm).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not warn before the tiler replaces reports, since nothing would be cancelled', async () => {
    REPORT_REPLACES_RUNNING_ENVS.length = 0
    stubApi(slotResponse({ status: 'running' }, otherAreaQuery))
    const confirm = vi.fn(() => true)
    expect(await checkBeforeStartingReport(query, confirm)).toBe('start')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('starts when a finished or failed report is in the slot', async () => {
    stubApi(slotResponse({ entries: [], total: 0 }, otherAreaQuery))
    expect(await checkBeforeStartingReport(query, () => false)).toBe('start')
  })
})

describe('starting a vessels report', () => {
  const start = async (slot: Response | undefined, confirm: () => boolean) => {
    const store = makeStore()
    const fetch = stubApi(slot)
    await (store.dispatch as AppDispatch)(
      requestReportVesselsThunk(params, { confirmReplace: confirm })
    )
    return { fetch, report: store.getState().report }
  }

  it('sends nothing when the user keeps the running report', async () => {
    const { fetch, report } = await start(
      slotResponse({ status: 'running' }, otherAreaQuery),
      () => false
    )
    expect(reportRequests(fetch)).toHaveLength(0)
    expect(report?.status ?? AsyncReducerStatus.Idle).toBe(AsyncReducerStatus.Idle)
  })

  it('never re-sends a report that is still running: Try again only waits', async () => {
    const { fetch, report } = await start(slotResponse({ status: 'running' }, query), () => true)
    expect(reportRequests(fetch)).toHaveLength(0)
    expect(report?.retryAttempt).toBe(1)
  })
})

describe('starting an activity download', () => {
  const downloadParams = {
    dateRange: DEFAULT_TIME_RANGE,
    areaId: '8466',
    datasetId: 'public-eez-areas',
    dataviews: [{ datasets: ['public-global-fishing-effort:v3.0'] }],
    areaName: 'Spain',
    format: 'csv',
  } as unknown as DownloadActivityParams

  it('asks before a download replaces a running vessels report', async () => {
    const store = makeStore()
    const fetch = stubApi(slotResponse({ status: 'running' }, query))
    const confirm = vi.fn(() => false)
    const decision = await (store.dispatch as AppDispatch)(
      startDownloadActivityThunk(downloadParams, { confirmReplace: confirm })
    )
    expect(decision).toBe('skip')
    expect(confirm).toHaveBeenCalledOnce()
    expect(reportRequests(fetch)).toHaveLength(0)
  })

  it('polls the slot for the same download instead of starting it over', async () => {
    const store = makeStore()
    stubApi(slotResponse({ status: 'running' }, getDownloadActivityQuery(downloadParams)))
    const decision = await (store.dispatch as AppDispatch)(
      startDownloadActivityThunk(downloadParams, { confirmReplace: () => true })
    )
    expect(decision).toBe('wait')
    expect(store.getState().downloadActivity.status).toBe(AsyncReducerStatus.Loading)
    expect(store.getState().downloadActivity.hadTimeoutError).toBe(true)
  })
})

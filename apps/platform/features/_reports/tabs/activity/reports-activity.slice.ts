import type { PayloadAction, WithSlice } from '@reduxjs/toolkit'
import { createAsyncThunk, createSlice, isAnyOf } from '@reduxjs/toolkit'
import { uniq } from 'es-toolkit'
import { stringify } from 'qs'

import { GFWAPI } from '@globalfishingwatch/api-client'
import type { APIPagination, ReportVesselsByDataset } from '@globalfishingwatch/api-types'

import {
  GroupBy,
  HeatmapDownloadFormat,
  SpatialResolution,
  TemporalResolution,
} from 'features/_map/download/downloadActivity.config'
import type { DateRange } from 'features/_map/download/downloadActivity.slice'
import { ENTIRE_WORLD_REPORT_AREA_ID } from 'features/_reports/report-area/area-reports.config'
import {
  checkBeforeStartingReport,
  clearTabRunningReport,
  fetchLastReport,
  getDoesNewReportReplaceRunning,
  getIsSameReportQuery,
  setTabRunningReport,
} from 'features/_reports/shared/running-report'
import { workspaceTabClicked } from 'features/nav/nav.actions'
import { rootReducer } from 'reducers'
import type { AppThunk } from 'store'
import type { BufferOperation, BufferUnit } from 'types'
import type { AsyncError } from 'utils/async-slice'
import { AsyncReducerStatus } from 'utils/async-slice'
import { getUTCDateTime } from 'utils/dates'

import {
  getIsRetryableReportVesselsError,
  REPORT_REPLACED_ERROR_CODE,
} from './report-vessels-request'
import { resetReportData } from './reports-activity.actions'
import type { ReportTimeComparisonValues } from './reports-activity.types'

type PreviewBuffer = {
  value: number | null
  unit: BufferUnit | null
  operation: BufferOperation | null
}

const previewBufferInitialState: PreviewBuffer = {
  value: null,
  unit: null,
  operation: null,
}

type ReportStateError = AsyncError<{ currentReportUrl: string }>
interface ReportState {
  status: AsyncReducerStatus
  error: ReportStateError | null
  data: ReportVesselsByDataset[] | null
  isPinningVessels: boolean
  reportRequestHash: string
  previewBuffer: PreviewBuffer
  currentRequestId: string | null
  retryAttempt: number
  startedAt: number | null
}

export type ReportSliceState = { report: ReportState }

const initialState: ReportState = {
  status: AsyncReducerStatus.Idle,
  error: null,
  data: null,
  isPinningVessels: false,
  reportRequestHash: '',
  previewBuffer: { ...previewBufferInitialState },
  currentRequestId: null,
  retryAttempt: 0,
  startedAt: null,
}
type ReportRegion = {
  dataset: string
  id: string | number
}

export type FetchReportVesselsThunkParams = {
  region: ReportRegion
  datasets: string[]
  includes: string[]
  filters: string[]
  vesselGroups: string[]
  dateRange: DateRange
  temporalResolution?: TemporalResolution
  groupBy?: GroupBy
  spatialResolution?: SpatialResolution
  format?: HeatmapDownloadFormat.Csv | HeatmapDownloadFormat.Json
  spatialAggregation?: boolean
  reportBufferUnit?: BufferUnit
  reportBufferValue?: number
  reportBufferOperation?: BufferOperation
  timeComparison?: ReportTimeComparisonValues
  areaId?: string
  resumeFromLastReport?: boolean
}

const REPORT_FIELDS_TO_INCLUDE = [
  'imo',
  'callsign',
  'mmsi',
  'dataset',
  'flag',
  'geartype',
  'hours',
  'shipName',
  'vesselId',
  'vesselType',
]

export const getReportQuery = (params: FetchReportVesselsThunkParams) => {
  const {
    region,
    datasets,
    filters,
    includes = [],
    vesselGroups,
    dateRange,
    temporalResolution = TemporalResolution.Full,
    groupBy = GroupBy.Vessel,
    spatialResolution = SpatialResolution.Low,
    spatialAggregation = true,
    format = HeatmapDownloadFormat.Json,
    reportBufferUnit,
    reportBufferValue,
    reportBufferOperation,
  } = params
  const hasBufferParams = reportBufferUnit && reportBufferValue && reportBufferOperation
  const query = stringify(
    {
      datasets,
      filters,
      'vessel-groups': vesselGroups,
      'temporal-resolution': temporalResolution,
      'date-range': [
        getUTCDateTime(dateRange?.start)?.toString(),
        getUTCDateTime(dateRange?.end)?.toString(),
      ].join(','),
      'group-by': groupBy,
      includes: uniq([...includes, ...REPORT_FIELDS_TO_INCLUDE]).join(','),
      'spatial-resolution': spatialResolution,
      'spatial-aggregation': spatialAggregation,
      format: format,
      ...(region.id === ENTIRE_WORLD_REPORT_AREA_ID
        ? { 'region-world': true }
        : {
            'region-id': region.id,
            'region-dataset': region.dataset,
          }),
      ...(hasBufferParams && {
        'buffer-unit': reportBufferUnit.toUpperCase(),
        'buffer-value': reportBufferValue,
        'buffer-operation': reportBufferOperation.toUpperCase(),
      }),
    },
    { arrayFormat: 'indices' }
  )
  return query
}

export const fetchReportVesselsThunk = createAsyncThunk(
  'report/vessels',
  async (params: FetchReportVesselsThunkParams, { rejectWithValue }) => {
    try {
      const query = getReportQuery(params)
      if (params.resumeFromLastReport) {
        const lastReport = await fetchLastReport()
        // The slot is per user and shared with downloads and other tabs: only our query counts
        const isOwnReport =
          lastReport.kind !== 'none' && getIsSameReportQuery(lastReport.uri, query)
        if (lastReport.kind === 'running') {
          if (!isOwnReport && getDoesNewReportReplaceRunning()) {
            // Newest report wins: another report started after ours, so ours was cancelled
            return rejectWithValue({
              status: 409,
              code: REPORT_REPLACED_ERROR_CODE,
              message: 'Replaced by a newer report',
            })
          }
          // Ours, or another report holding the lock: keep waiting without re-sending, which
          // would start ours over or only get a 429
          return rejectWithValue({
            status: 429,
            message: 'A report is still running',
            metadata: { currentReportUrl: lastReport.uri ?? query },
          })
        }
        if (lastReport.kind === 'result' && isOwnReport) {
          return lastReport.entries
        }
        if (lastReport.kind === 'failed' && isOwnReport) {
          // Running it again would most likely fail the same way, after up to 15 minutes
          return rejectWithValue({ status: lastReport.status, message: lastReport.message })
        }
      }
      const vessels = await GFWAPI.fetch<APIPagination<ReportVesselsByDataset>>(
        `/4wings/report?${query}`
      )
      // There used to be a sort by the total value of the vessels, that we didn't remember why
      // but it broke the color by layer, original code at commit: 855ecee178
      return vessels.entries
    } catch (e) {
      console.warn(e)
      return rejectWithValue(e)
    }
  },
  {
    condition: (params: FetchReportVesselsThunkParams, { getState }) => {
      const { status } = (getState() as ReportSliceState).report
      if (status === AsyncReducerStatus.Loading) {
        return false
      }
      return true
    },
  }
)

export function getReportRequestHash({
  datasets,
  filters,
  dateRange,
  areaId,
  reportBufferUnit,
  reportBufferValue,
  reportBufferOperation,
}: Pick<
  FetchReportVesselsThunkParams,
  | 'datasets'
  | 'filters'
  | 'dateRange'
  | 'areaId'
  | 'reportBufferUnit'
  | 'reportBufferValue'
  | 'reportBufferOperation'
>) {
  const datasetsHash = datasets.join(',')
  // buffer changes the area, so data fetched with another buffer is outdated too
  const bufferHash = [reportBufferUnit, reportBufferValue, reportBufferOperation].join(',')
  return [datasetsHash, ...filters, dateRange.start, dateRange.end, areaId || '', bufferHash].join(
    '-'
  )
}

const reportSlice = createSlice({
  name: 'report',
  initialState,
  reducers: {
    setReportRequestHash: (state, action: PayloadAction<string>) => {
      state.reportRequestHash = action.payload
    },
    setPreviewBuffer: (state, action: PayloadAction<PreviewBuffer>) => {
      state.previewBuffer = action.payload
    },
    setPinningVessels: (state, action: PayloadAction<boolean>) => {
      state.isPinningVessels = action.payload
    },
    /** The user started a new report, so a previous wait no longer counts towards the retry limit */
    reportVesselsRetriesReset: (state) => {
      state.retryAttempt = 0
    },
    reportVesselsStarted: (state, action: PayloadAction<number>) => {
      state.startedAt = action.payload
    },
  },
  extraReducers: (builder) => {
    builder.addCase(fetchReportVesselsThunk.pending, (state, action) => {
      state.status = AsyncReducerStatus.Loading
      state.error = null
      state.currentRequestId = action.meta.requestId
    })
    builder.addCase(fetchReportVesselsThunk.fulfilled, (state, action) => {
      if (action.meta.requestId !== state.currentRequestId) return
      state.status = AsyncReducerStatus.Finished
      state.data = action.payload
      state.reportRequestHash = getReportRequestHash(action.meta.arg)
      state.currentRequestId = null
      state.retryAttempt = 0
      state.startedAt = null
    })
    builder.addCase(fetchReportVesselsThunk.rejected, (state, action) => {
      // A request the user reset or replaced: a reset already cleared the id
      if (action.meta.requestId !== state.currentRequestId) return
      state.currentRequestId = null
      const error = action.payload as ReportStateError
      state.status = AsyncReducerStatus.Error
      state.error = error
      const isRetryable = getIsRetryableReportVesselsError(error)
      state.retryAttempt = isRetryable ? state.retryAttempt + 1 : 0
      if (!isRetryable) {
        state.startedAt = null
      }
    })
    builder.addMatcher(isAnyOf(workspaceTabClicked, resetReportData), (state) => {
      state.status = AsyncReducerStatus.Idle
      state.data = null
      state.error = null
      state.reportRequestHash = ''
      state.previewBuffer = { ...previewBufferInitialState }
      state.currentRequestId = null
      state.retryAttempt = 0
      state.startedAt = null
    })
  },
})

export const {
  setReportRequestHash,
  setPreviewBuffer,
  setPinningVessels,
  reportVesselsRetriesReset,
  reportVesselsStarted,
} = reportSlice.actions

type RequestReportVesselsOptions = {
  /** An automatic check of a wait in progress: keeps counting attempts and skips the warning */
  isRetry?: boolean
  /** Asks the user before a new report cancels their running one (a translated `window.confirm`) */
  confirmReplace?: () => boolean
}

/**
 * Starts a vessels report, unless the user keeps the report already running for them, or that
 * running report is this same one: then it waits for its result instead of starting it over.
 */
export const requestReportVesselsThunk =
  (
    params: FetchReportVesselsThunkParams,
    { isRetry = false, confirmReplace = () => true }: RequestReportVesselsOptions = {}
  ): AppThunk<Promise<void>> =>
  async (dispatch) => {
    const query = getReportQuery(params)
    if (isRetry) {
      await dispatch(fetchReportVesselsThunk({ ...params, resumeFromLastReport: true }))
      return
    }
    const decision = await checkBeforeStartingReport(query, confirmReplace)
    if (decision === 'skip') return
    dispatch(reportVesselsRetriesReset())
    dispatch(reportVesselsStarted(Date.now()))
    if (decision === 'wait') {
      await dispatch(fetchReportVesselsThunk({ ...params, resumeFromLastReport: true }))
      return
    }
    setTabRunningReport(query)
    await dispatch(fetchReportVesselsThunk(params))
    clearTabRunningReport(query)
  }

const injectedReportSlice = rootReducer.inject(reportSlice)

declare module 'reducers' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  export interface LazyLoadedSlices extends WithSlice<typeof reportSlice> {}
}

export const selectReportVesselsStatus = injectedReportSlice.selector(
  (state) => state.report.status
)
export const selectReportVesselsError = injectedReportSlice.selector((state) => state.report.error)
export const selectReportVesselsData = injectedReportSlice.selector((state) => state.report.data)

export const selectReportPreviewBuffer = injectedReportSlice.selector(
  (state) => state.report.previewBuffer
)
export const selectReportIsPinningVessels = injectedReportSlice.selector(
  (state) => state.report.isPinningVessels
)
export const selectReportRequestHash = injectedReportSlice.selector(
  (state) => state.report.reportRequestHash
)
export const selectReportVesselsRetryAttempt = injectedReportSlice.selector(
  (state) => state.report.retryAttempt
)
export const selectReportVesselsStartedAt = injectedReportSlice.selector(
  (state) => state.report.startedAt
)

export default reportSlice.reducer

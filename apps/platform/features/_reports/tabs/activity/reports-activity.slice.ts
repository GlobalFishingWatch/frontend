/* eslint-disable @typescript-eslint/no-use-before-define -- RTK thunks/slice circular module init */
import type { PayloadAction, WithSlice } from '@reduxjs/toolkit'
import { createAsyncThunk, createSlice, isAnyOf } from '@reduxjs/toolkit'
import { uniq } from 'es-toolkit'
import { stringify } from 'qs'

import type { APIPagination, ReportVesselsByDataset } from '@globalfishingwatch/api-types'

import {
  GroupBy,
  HeatmapDownloadFormat,
  SpatialResolution,
  TemporalResolution,
} from 'features/_map/download/downloadActivity.config'
import type { DateRange } from 'features/_map/download/downloadActivity.slice'
import { ENTIRE_WORLD_REPORT_AREA_ID } from 'features/_reports/report-area/area-reports.config'
import type { RunningReport } from 'features/_reports/shared/running-report'
import { REPORT_CANCELLED_CODE, runReport } from 'features/_reports/shared/running-report'
import { workspaceTabClicked } from 'features/nav/nav.actions'
import { rootReducer } from 'reducers'
import type { BufferOperation, BufferUnit } from 'types'
import type { AsyncError } from 'utils/async-slice'
import { AsyncReducerStatus } from 'utils/async-slice'
import { getUTCDateTime } from 'utils/dates'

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
  startedAt: number | null
  /** Query of the report the request waits for in the last-report slot (ours, or the one locking) */
  waitingFor: string | null
  /** Page where the report holding the lock was started (from the tiler's 429), to link to it */
  waitingForOrigin: string | null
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
  startedAt: null,
  waitingFor: null,
  waitingForOrigin: null,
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

export const fetchReportVesselsThunk = createAsyncThunk<
  ReportVesselsByDataset[],
  FetchReportVesselsThunkParams,
  { pendingMeta: { startedAt: number } }
>(
  'report/vessels',
  async (params, { dispatch, signal, rejectWithValue }) => {
    try {
      const { entries } = await runReport<APIPagination<ReportVesselsByDataset>>(
        getReportQuery(params),
        {
          signal,
          onWaiting: (running) => dispatch(reportVesselsWaiting(running)),
        }
      )
      // There used to be a sort by the total value of the vessels, that we didn't remember why
      // but it broke the color by layer, original code at commit: 855ecee178
      return entries
    } catch (e) {
      console.warn(e)
      return rejectWithValue(e)
    }
  },
  { getPendingMeta: () => ({ startedAt: Date.now() }) }
)

export function getReportRequestHash({
  datasets,
  filters,
  vesselGroups = [],
  dateRange,
  areaId,
  reportBufferUnit,
  reportBufferValue,
  reportBufferOperation,
}: Pick<
  FetchReportVesselsThunkParams,
  | 'datasets'
  | 'filters'
  | 'vesselGroups'
  | 'dateRange'
  | 'areaId'
  | 'reportBufferUnit'
  | 'reportBufferValue'
  | 'reportBufferOperation'
>) {
  const datasetsHash = datasets.join(',')
  // buffer changes the area, so data fetched with another buffer is outdated too
  const bufferHash = [reportBufferUnit, reportBufferValue, reportBufferOperation].join(',')
  return [
    datasetsHash,
    ...filters,
    vesselGroups.join(','),
    dateRange.start,
    dateRange.end,
    areaId || '',
    bufferHash,
  ].join('-')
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
    reportVesselsWaiting: (state, action: PayloadAction<RunningReport>) => {
      state.waitingFor = action.payload.query
      state.waitingForOrigin = action.payload.origin ?? null
    },
  },
  extraReducers: (builder) => {
    builder.addCase(fetchReportVesselsThunk.pending, (state, action) => {
      state.status = AsyncReducerStatus.Loading
      state.error = null
      state.currentRequestId = action.meta.requestId
      state.startedAt = action.meta.startedAt
      state.waitingFor = null
      state.waitingForOrigin = null
    })
    builder.addCase(fetchReportVesselsThunk.fulfilled, (state, action) => {
      if (action.meta.requestId !== state.currentRequestId) return
      state.status = AsyncReducerStatus.Finished
      state.data = action.payload
      state.reportRequestHash = getReportRequestHash(action.meta.arg)
      state.currentRequestId = null
      state.startedAt = null
      state.waitingFor = null
      state.waitingForOrigin = null
    })
    builder.addCase(fetchReportVesselsThunk.rejected, (state, action) => {
      // A request replaced by a newer one (aborted), or one a reset already cleared
      if (action.meta.requestId !== state.currentRequestId) return
      const isCancelled = action.meta.aborted && action.error.message === REPORT_CANCELLED_CODE
      if (isCancelled) {
        // The user cancelled it: shown as cancelled, with a way to run it again
        state.status = AsyncReducerStatus.Error
        state.error = {
          status: 499,
          code: REPORT_CANCELLED_CODE,
          message: 'Cancelled',
        } as ReportStateError
      } else if (action.meta.aborted) {
        // Aborted with nothing replacing it (the report view unmounted): fetch again on return
        state.status = AsyncReducerStatus.Idle
        state.error = null
      } else {
        state.status = AsyncReducerStatus.Error
        state.error = action.payload as ReportStateError
      }
      state.currentRequestId = null
      state.startedAt = null
      state.waitingFor = null
      state.waitingForOrigin = null
    })
    builder.addMatcher(isAnyOf(workspaceTabClicked, resetReportData), (state) => {
      state.status = AsyncReducerStatus.Idle
      state.data = null
      state.error = null
      state.reportRequestHash = ''
      state.previewBuffer = { ...previewBufferInitialState }
      state.currentRequestId = null
      state.startedAt = null
      state.waitingFor = null
      state.waitingForOrigin = null
    })
  },
})

export const { setReportRequestHash, setPreviewBuffer, setPinningVessels, reportVesselsWaiting } =
  reportSlice.actions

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
export const selectReportVesselsWaitingFor = injectedReportSlice.selector(
  (state) => state.report.waitingFor
)
export const selectReportVesselsWaitingForOrigin = injectedReportSlice.selector(
  (state) => state.report.waitingForOrigin
)
export const selectReportVesselsStartedAt = injectedReportSlice.selector(
  (state) => state.report.startedAt
)

export default reportSlice.reducer

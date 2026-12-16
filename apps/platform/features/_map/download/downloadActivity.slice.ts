/* eslint-disable @typescript-eslint/no-use-before-define -- RTK thunks/slice circular module init */
import type { PayloadAction } from '@reduxjs/toolkit'
import { createAsyncThunk, createSelector, createSlice } from '@reduxjs/toolkit'
import { stringify } from 'qs'

import { getIsConcurrentReportError, getIsTimeoutError } from '@globalfishingwatch/api-client'
import type { Dataview } from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'

import { ENTIRE_WORLD_REPORT_AREA_ID } from 'features/_reports/report-area/area-reports.config'
import type { ReportError } from 'features/_reports/shared/running-report'
import {
  cancelRunningReport,
  REPORT_CANCELLED_CODE,
  runReport,
} from 'features/_reports/shared/running-report'
import type { AreaKeyId, AreaKeys } from 'features/data/areas/areas.slice'
import type { RootState } from 'reducers'
import type { AppThunk } from 'store'
import type { BufferOperation, BufferUnit } from 'types'
import type { AsyncError } from 'utils/async-slice'
import { AsyncReducerStatus } from 'utils/async-slice'
import { getUTCDateTime } from 'utils/dates'

import type { GroupBy, SpatialResolution, TemporalResolution } from './downloadActivity.config'
import { HeatmapDownloadFormat, HeatmapDownloadTab } from './downloadActivity.config'

export type DateRange = {
  start: string
  end: string
}

interface DownloadActivityState {
  areaKey: AreaKeys | undefined
  areaDataview: Dataview | UrlDataviewInstance | undefined
  error: AsyncError | undefined
  status: AsyncReducerStatus
  /** The download is being calculated on the server and is polled for: the dialog can close */
  hadTimeoutError: boolean
  activeTabId: HeatmapDownloadTab
}

const initialState: DownloadActivityState = {
  areaKey: undefined,
  areaDataview: undefined,
  error: undefined,
  status: AsyncReducerStatus.Idle,
  hadTimeoutError: false,
  activeTabId: HeatmapDownloadTab.ByVessel,
}

export type DownloadActivityParams = {
  dateRange: DateRange
  areaId: AreaKeyId
  datasetId: string
  dataviews: {
    datasets: string[]
    'vessel-groups'?: string[]
    filter?: string
  }[]
  areaName: string
  format: HeatmapDownloadFormat
  bufferUnit?: BufferUnit
  bufferValue?: number
  bufferOperation?: BufferOperation
  spatialAggregation?: boolean
  spatialResolution?: SpatialResolution
  temporalResolution?: TemporalResolution
  groupBy?: GroupBy
}

function getDownloadActivityQueryParams({
  areaId,
  datasetId,
  spatialAggregation,
  dateRange,
  dataviews,
  format,
  spatialResolution,
  temporalResolution,
  groupBy,
  bufferUnit,
  bufferValue,
  bufferOperation,
}: DownloadActivityParams) {
  const fromDate = getUTCDateTime(dateRange.start)
  const toDate = getUTCDateTime(dateRange.end)
  return {
    format,
    datasets: dataviews.map(({ datasets }) => datasets.join(',')),
    filters: dataviews.map(({ filter }) => filter),
    'vessel-groups': dataviews.map((dv) => dv['vessel-groups']),
    'date-range': [fromDate, toDate].join(','),
    'spatial-aggregation': spatialAggregation,
    'spatial-resolution': spatialResolution,
    'temporal-resolution': temporalResolution,
    ...(areaId === ENTIRE_WORLD_REPORT_AREA_ID
      ? { 'region-world': true }
      : {
          'region-id': areaId,
          'region-dataset': datasetId,
        }),
    'group-by': groupBy,
    ...(bufferUnit &&
      bufferValue &&
      bufferOperation && {
        'buffer-unit': bufferUnit.toUpperCase(),
        'buffer-value': bufferValue,
        'buffer-operation': bufferOperation.toUpperCase(),
      }),
  }
}

/** The `/4wings/report` query of a download, also what the running-report check compares */
export function getDownloadActivityQuery(params: DownloadActivityParams) {
  return stringify(getDownloadActivityQueryParams(params), { arrayFormat: 'indices' })
}

function getDownloadFileName(params: DownloadActivityParams) {
  const dateRange = getDownloadActivityQueryParams(params)['date-range']
  const extension = params.format === HeatmapDownloadFormat.Json ? 'json' : 'zip'
  return `${params.areaName} - ${dateRange}.${extension}`
}

// Stops the download in flight on cancel. One at a time: the thunk's `condition` allows no second
let downloadController: AbortController | null = null

export const downloadActivityThunk = createAsyncThunk<
  void,
  DownloadActivityParams,
  {
    rejectValue: AsyncError
  }
>(
  'downloadActivity/create',
  async (params: DownloadActivityParams, { dispatch, signal, rejectWithValue }) => {
    const controller = new AbortController()
    signal.addEventListener('abort', () => controller.abort(), { once: true })
    downloadController = controller
    try {
      // Keeps running after the dialog closes: the thunk is not tied to any component
      const blob = await runReport<Blob>(getDownloadActivityQuery(params), {
        responseType: 'blob',
        signal: controller.signal,
        onWaiting: () => dispatch(downloadActivityWaiting()),
      })
      const { saveAs } = await import('file-saver')
      saveAs(blob, getDownloadFileName(params))
    } catch (e) {
      if (controller.signal.aborted) {
        return rejectWithValue({
          status: 499,
          code: REPORT_CANCELLED_CODE,
          message: 'Cancelled',
        } as AsyncError)
      }
      console.warn(e)
      return rejectWithValue(e as ReportError as AsyncError)
    } finally {
      if (downloadController === controller) downloadController = null
    }
  },
  {
    condition: (_, { getState }) => {
      const { downloadActivity } = getState() as RootState
      return downloadActivity?.status !== AsyncReducerStatus.Loading
    },
  }
)

/** Stops our polling, then the download on the server */
export const cancelDownloadActivityThunk = (): AppThunk<Promise<void>> => async () => {
  downloadController?.abort()
  try {
    await cancelRunningReport()
  } catch (e) {
    console.warn('Cancelling the download on the server failed', e)
  }
}

const downloadActivitySlice = createSlice({
  name: 'downloadActivity',
  initialState,
  reducers: {
    setDownloadActiveTab: (state, action: PayloadAction<HeatmapDownloadTab>) => {
      state.activeTabId = action.payload
    },
    setDownloadActivityAreaKey: (state, action: PayloadAction<AreaKeys>) => {
      state.areaKey = action.payload
      // Closing the modal resets the status, but a download resolving afterwards (the request is
      // not aborted) sets it again, so the modal would reopen showing the previous download as
      // finished. Loading is kept: it means a report is still being polled in the background.
      if (state.status !== AsyncReducerStatus.Loading) {
        state.status = AsyncReducerStatus.Idle
        state.error = undefined
      }
    },
    resetDownloadActivityState: (state) => {
      state.areaKey = undefined
      state.status = AsyncReducerStatus.Idle
      state.error = undefined
      state.hadTimeoutError = false
    },
    downloadActivityWaiting: (state) => {
      state.hadTimeoutError = true
    },
    resetDownloadActivityStateKeepPolling: (state) => {
      state.areaKey = undefined
      state.status = AsyncReducerStatus.Idle
      state.error = undefined
    },
  },
  extraReducers: (builder) => {
    builder.addCase(downloadActivityThunk.pending, (state) => {
      state.status = AsyncReducerStatus.Loading
      state.error = undefined
    })
    builder.addCase(downloadActivityThunk.fulfilled, (state) => {
      state.status = AsyncReducerStatus.Finished
      state.hadTimeoutError = false
    })
    builder.addCase(downloadActivityThunk.rejected, (state, action) => {
      state.hadTimeoutError = false
      if (
        action.error.message === 'Aborted' ||
        (action.payload as ReportError | undefined)?.code === REPORT_CANCELLED_CODE
      ) {
        state.status = AsyncReducerStatus.Aborted
      } else {
        state.status = AsyncReducerStatus.Error
        state.error = action.payload
      }
    })
  },
})

export const {
  setDownloadActiveTab,
  setDownloadActivityAreaKey,
  resetDownloadActivityState,
  resetDownloadActivityStateKeepPolling,
  downloadActivityWaiting,
} = downloadActivitySlice.actions

const selectDownloadActivityStatus = (state: RootState) => state.downloadActivity.status
export const selectDownloadActivityError = (state: RootState) => state.downloadActivity.error
export const selectHadDownloadActivityTimeoutError = (state: RootState) =>
  state.downloadActivity.hadTimeoutError
export const selectDownloadActivityErrorMsg = (state: RootState) =>
  state.downloadActivity.error?.message
export const selectDownloadActivityAreaKey = (state: RootState) => state.downloadActivity.areaKey
export const selectDownloadActiveTabId = (state: RootState) => state.downloadActivity.activeTabId

export const selectIsDownloadActivityLoading = createSelector(
  [selectDownloadActivityStatus],
  (status) => status === AsyncReducerStatus.Loading
)

export const selectIsDownloadActivityError = createSelector(
  [selectDownloadActivityStatus],
  (status) => status === AsyncReducerStatus.Error
)

export const selectIsDownloadActivityFinished = createSelector(
  [selectDownloadActivityStatus],
  (status) => status === AsyncReducerStatus.Finished
)

export const selectIsDownloadAreaTooBig = createSelector(
  [selectDownloadActivityError],
  (downloadError) => downloadError?.message === 'Geometry too large'
)

export const selectIsDownloadActivityTimeoutError = createSelector(
  [selectDownloadActivityError],
  (downloadError) => getIsTimeoutError(downloadError)
)

export const selectIsDownloadActivityConcurrentError = createSelector(
  [selectDownloadActivityError],
  // Only the tiler's 429 naming the running report: the gateway's 429s are not "concurrent"
  (downloadError) => getIsConcurrentReportError(downloadError)
)

export default downloadActivitySlice.reducer

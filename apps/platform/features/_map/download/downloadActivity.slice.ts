/* eslint-disable @typescript-eslint/no-use-before-define -- RTK thunks/slice circular module init */
import type { PayloadAction } from '@reduxjs/toolkit'
import { createAsyncThunk, createSelector, createSlice } from '@reduxjs/toolkit'
import { stringify } from 'qs'

import {
  getIsRateLimitExceeded,
  getIsTimeoutError,
  GFWAPI,
  parseAPIError,
} from '@globalfishingwatch/api-client'
import type { Dataview, DownloadActivity } from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'

import { ENTIRE_WORLD_REPORT_AREA_ID } from 'features/_reports/report-area/area-reports.config'
import type { StartReportDecision } from 'features/_reports/shared/running-report'
import {
  checkBeforeStartingReport,
  clearTabRunningReport,
  setTabRunningReport,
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
  hadTimeoutError: boolean
  fileName: string
  activeTabId: HeatmapDownloadTab
}

const initialState: DownloadActivityState = {
  areaKey: undefined,
  areaDataview: undefined,
  error: undefined,
  status: AsyncReducerStatus.Idle,
  hadTimeoutError: false,
  fileName: '',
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

export const downloadActivityLastReportThunk = createAsyncThunk(
  'downloadActivity/last-report',
  async (_, { getState, rejectWithValue }) => {
    const fileName = (getState() as RootState)?.downloadActivity?.fileName || 'activity-download'
    try {
      const response = await GFWAPI.fetch<Response>(`/4wings/last-report`, {
        responseType: 'default',
      })

      if (response.ok) {
        const contentType = response.headers.get('content-type')
        if (contentType?.includes('application/json')) {
          const data = (await response.json()) as { status: string }
          return data.status
        } else {
          const data = await response.blob()
          const { saveAs } = await import('file-saver')
          saveAs(data as any, fileName)
          return 'finished'
        }
      }
    } catch (error: any) {
      return rejectWithValue(parseAPIError(error))
    }
  },
  {
    condition: (_, { getState }) => {
      const { downloadActivity } = getState() as RootState
      return downloadActivity?.hadTimeoutError
    },
  }
)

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

export const downloadActivityThunk = createAsyncThunk<
  DownloadActivity,
  DownloadActivityParams,
  {
    rejectValue: AsyncError
  }
>(
  'downloadActivity/create',
  async (params: DownloadActivityParams, { dispatch, rejectWithValue }) => {
    const query = getDownloadActivityQuery(params)
    try {
      const { areaName, format } = params
      const downloadActivityParams = getDownloadActivityQueryParams(params)
      const fileName = `${areaName} - ${downloadActivityParams['date-range']}.${
        format === HeatmapDownloadFormat.Json ? 'json' : 'zip'
      }`
      dispatch(setFileName(fileName))
      const downloadUrl = `/4wings/report?${query}`

      setTabRunningReport(query)
      const createdDownload: any = await GFWAPI.fetch<DownloadActivity>(downloadUrl, {
        responseType: 'blob',
      }).then(async (blob) => {
        const { saveAs } = await import('file-saver')
        saveAs(blob as any, fileName)
      })

      return createdDownload
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue(parseAPIError(e))
    } finally {
      clearTabRunningReport(query)
    }
  },
  {
    condition: (_, { getState }) => {
      const { downloadActivity } = getState() as RootState
      return downloadActivity?.status !== AsyncReducerStatus.Loading
    },
  }
)

/**
 * Starts a download, unless the user keeps the report already running for them, or that running
 * report is this same download: then it polls the user's last report instead of starting it over.
 * `confirmReplace` asks before a new report cancels the running one (a translated `window.confirm`).
 */
export const startDownloadActivityThunk =
  (
    params: DownloadActivityParams,
    { confirmReplace }: { confirmReplace: () => boolean }
  ): AppThunk<Promise<StartReportDecision>> =>
  async (dispatch) => {
    const decision = await checkBeforeStartingReport(
      getDownloadActivityQuery(params),
      confirmReplace
    )
    if (decision === 'wait') {
      dispatch(downloadActivityWaitingForRunning())
    } else if (decision === 'start') {
      await dispatch(downloadActivityThunk(params))
    }
    return decision
  }

const downloadActivitySlice = createSlice({
  name: 'downloadActivity',
  initialState,
  reducers: {
    setFileName: (state, action: PayloadAction<string>) => {
      state.fileName = action.payload
    },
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
      state.fileName = ''
      state.hadTimeoutError = false
    },
    /**
     * The same download is already running (another tab, or a reload): poll the user's last report
     * instead of sending it again, which would cancel it and start it over
     */
    downloadActivityWaitingForRunning: (state) => {
      state.status = AsyncReducerStatus.Loading
      state.error = undefined
      state.hadTimeoutError = true
    },
    resetDownloadActivityStateKeepPolling: (state) => {
      state.areaKey = undefined
      state.status = AsyncReducerStatus.Idle
      state.error = undefined
    },
  },
  extraReducers: (builder) => {
    builder.addCase(downloadActivityLastReportThunk.pending, (state) => {
      state.status = AsyncReducerStatus.Loading
      state.error = undefined
    })
    builder.addCase(downloadActivityLastReportThunk.fulfilled, (state, action) => {
      if (action.payload === 'finished') {
        state.status = AsyncReducerStatus.Finished
        state.hadTimeoutError = false
        state.fileName = ''
      }
    })
    builder.addCase(downloadActivityLastReportThunk.rejected, (state) => {
      state.status = AsyncReducerStatus.Finished
      state.hadTimeoutError = false
    })
    builder.addCase(downloadActivityThunk.pending, (state) => {
      state.status = AsyncReducerStatus.Loading
      state.error = undefined
    })
    builder.addCase(downloadActivityThunk.fulfilled, (state) => {
      state.status = AsyncReducerStatus.Finished
      state.hadTimeoutError = false
    })
    builder.addCase(downloadActivityThunk.rejected, (state, action) => {
      if (action.error.message === 'Aborted') {
        state.status = AsyncReducerStatus.Aborted
      } else {
        state.status = AsyncReducerStatus.Error
        if (action.payload?.message) {
          const isTimeoutError =
            getIsTimeoutError(action.payload) || getIsRateLimitExceeded(action.payload)
          if (isTimeoutError) {
            state.hadTimeoutError = true
          }
          state.error = action.payload
        }
      }
    })
  },
})

export const {
  setFileName,
  setDownloadActiveTab,
  setDownloadActivityAreaKey,
  resetDownloadActivityState,
  resetDownloadActivityStateKeepPolling,
  downloadActivityWaitingForRunning,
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
  (downloadError) => getIsRateLimitExceeded(downloadError)
)

export default downloadActivitySlice.reducer

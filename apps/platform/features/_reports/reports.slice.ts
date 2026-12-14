import { createAsyncThunk, createSelector } from '@reduxjs/toolkit'
import { memoize } from 'es-toolkit'
import { stringify } from 'qs'

import {
  GFWAPI,
  parseAPIError,
  parseAPIErrorMessage,
  parseAPIErrorStatus,
} from '@globalfishingwatch/api-client'
import type { APIPagination, Report } from '@globalfishingwatch/api-types'

import { DEFAULT_PAGINATION_PARAMS } from 'data/map/config'
import { logoutUserThunk } from 'features/_user/user.slice'
import type { AsyncError, AsyncReducer } from 'utils/async-slice'
import { asyncInitialState, AsyncReducerStatus, createAsyncSlice } from 'utils/async-slice'

const fetchReportByIdThunk = createAsyncThunk(
  'reports/fetchById',
  async (id: number, { rejectWithValue }) => {
    try {
      const report = await GFWAPI.fetch<Report>(`/reports/${id}`)
      return report
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue({
        status: parseAPIErrorStatus(e),
        message: `${id} - ${parseAPIErrorMessage(e)}`,
      })
    }
  }
)

export const fetchReportsThunk = createAsyncThunk(
  'reports/fetch',
  async (ids: string[], { signal, rejectWithValue }) => {
    try {
      const reportsParams = {
        ...(ids?.length ? { ids } : { 'logged-user': true }),
        ...DEFAULT_PAGINATION_PARAMS,
      }
      const reportsResponse = await GFWAPI.fetch<APIPagination<Report>>(
        `/reports?${stringify(reportsParams, { arrayFormat: 'comma' })}`,
        { signal }
      )
      return reportsResponse?.entries
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue(parseAPIError(e))
    }
  },
  {
    condition: (ids, { getState }) => {
      if (ids?.length) {
        return true
      }
      const status = (getState() as ReportsSliceState).reports.status
      return status !== AsyncReducerStatus.Loading
    },
  }
)

// TODO:CVP2 add support for ports and vessel-groups reports including some kind of reportType
export const createReportThunk = createAsyncThunk<
  Report,
  Partial<Report>,
  {
    rejectValue: AsyncError
  }
>('report/create', async (report, { rejectWithValue }) => {
  try {
    const createdReport = await GFWAPI.fetch<Report>(`/reports`, {
      method: 'POST',
      body: report as any,
    })

    return createdReport
  } catch (e: any) {
    console.warn(e)
    return rejectWithValue(parseAPIError(e))
  }
})

export const updateReportThunk = createAsyncThunk<
  Report,
  Partial<Report>,
  {
    rejectValue: AsyncError
  }
>(
  'reports/update',
  async (partialReport, { rejectWithValue }) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id, ownerId, ownerType, createdAt, ...rest } = partialReport
    try {
      const report = await GFWAPI.fetch<Report>(`/reports/${partialReport.id}`, {
        method: 'PATCH',
        body: rest as any,
      })
      return report
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue(parseAPIError(e))
    }
  },
  {
    condition: (partialReport) => {
      if (!partialReport || !partialReport.id) {
        console.warn('To update the dataset you need the id')
        return false
      }
    },
  }
)

export const deleteReportThunk = createAsyncThunk<
  { id: Report['id'] },
  { id: Report['id'] },
  {
    rejectValue: AsyncError
  }
>(
  'reports/delete',
  async (report, { rejectWithValue }) => {
    try {
      await GFWAPI.fetch<Report>(`/reports/${report?.id}`, {
        method: 'DELETE',
      })
      return report
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue(parseAPIError(e))
    }
  },
  {
    condition: (reportId) => {
      if (!reportId) {
        console.warn('To remove a report you need the id')
        return false
      }
    },
  }
)

type ReportState = AsyncReducer<Report>
type ReportsSliceState = { reports: ReportState }

const initialState: ReportState = asyncInitialState as ReportState

const { slice: reportsSlice, entityAdapter } = createAsyncSlice<ReportState, Report>({
  name: 'reports',
  initialState,
  thunks: {
    fetchThunk: fetchReportsThunk,
    fetchByIdThunk: fetchReportByIdThunk,
    createThunk: createReportThunk,
    updateThunk: updateReportThunk,
    deleteThunk: deleteReportThunk,
  },
  reducers: {},
  extraReducers: (builder) => {
    // "My reports" is user-scoped (`fetchReportsThunk`'s `logged-user` fetch); clear it on logout
    // so the next session doesn't see the previous user's reports before refetching.
    builder.addCase(logoutUserThunk.fulfilled, () => ({ ...initialState }))
  },
})

export const { selectAll, selectById, selectIds } = entityAdapter.getSelectors(
  (state: ReportsSliceState) => state.reports
)

export function selectAllReports(state: ReportsSliceState) {
  return selectAll(state)
}

export const selectReportById = memoize((id: number | string) =>
  createSelector([(state: ReportsSliceState) => state], (state) => selectById(state, id as any))
)

export const selectReportsStatus = (state: ReportsSliceState) => state.reports.status
export const selectReportsStatusId = (state: ReportsSliceState) => state.reports.statusId

export default reportsSlice.reducer

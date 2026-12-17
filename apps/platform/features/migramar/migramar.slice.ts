import type { WithSlice } from '@reduxjs/toolkit'
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'

import { PATH_BASENAME } from 'data/map/config'
import { rootReducer, type RootState } from 'reducers'
import { AsyncReducerStatus } from 'utils/async-slice'

import type { MigramarApiResponse, MigramarData } from './migramar.types'

interface MigramarState {
  status: AsyncReducerStatus
  data: MigramarData | null
}

const initialState: MigramarState = { status: AsyncReducerStatus.Idle, data: null }

/** The whole spreadsheet, fetched once per page: a failed request is not retried */
export const fetchMigramarDataThunk = createAsyncThunk(
  'migramar/fetch',
  async (_, { rejectWithValue }) => {
    const response = await fetch(`${PATH_BASENAME}/api/migramar`)
    const data: MigramarApiResponse = await response.json()
    if (!response.ok || 'success' in data) {
      return rejectWithValue('success' in data ? data.message : response.statusText)
    }
    return data
  },
  {
    // lazy slice: its state is missing until this module is first imported
    condition: (_, { getState }) =>
      ((getState() as RootState).migramar?.status ?? AsyncReducerStatus.Idle) ===
      AsyncReducerStatus.Idle,
  }
)

const migramarSlice = createSlice({
  name: 'migramar',
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder.addCase(fetchMigramarDataThunk.pending, (state) => {
      state.status = AsyncReducerStatus.Loading
    })
    builder.addCase(fetchMigramarDataThunk.fulfilled, (state, action) => {
      state.status = AsyncReducerStatus.Finished
      state.data = action.payload
    })
    builder.addCase(fetchMigramarDataThunk.rejected, (state) => {
      state.status = AsyncReducerStatus.Error
    })
  },
})

/** Lazily registered: only the map, its popups and the area report read Migramar data */
const injectedMigramarSlice = rootReducer.inject(migramarSlice)

declare module 'reducers' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  export interface LazyLoadedSlices extends WithSlice<typeof migramarSlice> {}
}

export const selectMigramarStatus = injectedMigramarSlice.selector((state) => state.migramar.status)
export const selectMigramarData = injectedMigramarSlice.selector((state) => state.migramar.data)

export default migramarSlice.reducer

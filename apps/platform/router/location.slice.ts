import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

import type { RoutePathValues } from '@platform/config/routes'

import type { QueryParams } from 'types'

import type { ROUTE_TYPES } from './routes'
import { MAP } from './routes'
import type { LinkToPayload } from './routes.types'

export type LocationPayload = LinkToPayload & Record<string, string | undefined>

/**
 * Redux location state that bridges legacy and TanStack Router formats.
 *
 * Fields:
 * LEGACY, for backward compatibility with selectors
 * - type: ROUTE_TYPES constant
 * - payload: Route params
 * - query: Search params
 * - pathname: Current pathname
 * NEW, to simplify Navigation history
 * - to: TanStack Router path pattern
 */
export interface LocationState {
  type: ROUTE_TYPES
  payload: LocationPayload
  query: QueryParams
  pathname: string
  to?: RoutePathValues
  prev?: {
    type: ROUTE_TYPES
    payload: LocationPayload
    query: QueryParams
    pathname: string
    to?: RoutePathValues
  }
  /** Dates in the link the app was opened with. In-app navigation keeps them */
  openedTimeRange?: Pick<QueryParams, 'start' | 'end'>
}

export const locationInitialState: LocationState = {
  type: MAP,
  payload: {},
  query: {} as QueryParams,
  pathname: '/',
}

const locationSlice = createSlice({
  name: 'location',
  initialState: locationInitialState,
  reducers: {
    setLocation: (state, action: PayloadAction<LocationState>) => {
      return { openedTimeRange: state.openedTimeRange, ...action.payload }
    },
  },
})

export const { setLocation } = locationSlice.actions
export default locationSlice.reducer

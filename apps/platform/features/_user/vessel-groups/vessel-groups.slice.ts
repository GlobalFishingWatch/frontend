/* eslint-disable @typescript-eslint/no-use-before-define -- RTK thunks/slice circular module init */
import type { PayloadAction } from '@reduxjs/toolkit'
import { createAsyncThunk, createSelector } from '@reduxjs/toolkit'
import { memoize, uniq, uniqBy } from 'es-toolkit'
import { stringify } from 'qs'

import type { FetchOptions, ParsedAPIError } from '@globalfishingwatch/api-client'
import { GFWAPI, parseAPIError } from '@globalfishingwatch/api-client'
import type { APIPagination, VesselGroup, VesselGroupUpsert } from '@globalfishingwatch/api-types'

import { DEFAULT_PAGINATION_PARAMS } from 'data/map/config'
import { getDatasetByIdsThunk } from 'features/_map/datasets/datasets.slice'
import { selectUserData } from 'features/_user/selectors/user.selectors'
import { logoutUserThunk } from 'features/_user/user.slice'
import type { RootState } from 'store'
import type { AsyncError, AsyncReducer } from 'utils/async-slice'
import { asyncInitialState, AsyncReducerStatus, createAsyncSlice } from 'utils/async-slice'

import { prepareVesselGroupVesselsUpdate } from './vessel-groups.utils'

export type IdField =
  | 'vesselId'
  | 'mmsi'
  | 'imo'
  | 'ssvid'
  | 'callsign'
  | 'shipname'
  | 'externalId'
  | 'fishingLicenseCode'
  | 'vesselRegistrationCode'

interface VesselGroupsState extends AsyncReducer<VesselGroup> {
  workspace: {
    status: AsyncReducerStatus
    error: ParsedAPIError | null
  }
}

const initialState: VesselGroupsState = {
  ...asyncInitialState,
  workspace: {
    status: AsyncReducerStatus.Idle,
    error: null,
  },
}
type VesselGroupSliceState = { vesselGroups: VesselGroupsState }

export const fetchWorkspaceVesselGroupsThunk = createAsyncThunk(
  'workspace-vessel-groups/fetch',
  async (ids: string[] = [], { signal, dispatch, rejectWithValue, getState }) => {
    const vesselGroupsLoaded = (selectAllVesselGroups(getState() as RootState) || [])?.map(
      (vg) => vg.id
    )
    const vesselGroupsNotLoaded = Array.from(
      new Set(ids.filter((id) => !vesselGroupsLoaded.includes(id)))
    )
    if (!vesselGroupsNotLoaded.length) {
      return []
    }
    try {
      const vesselGroupsParams = {
        ids: vesselGroupsNotLoaded,
        cache: false,
        exclude: ['vessels'],
        ...DEFAULT_PAGINATION_PARAMS,
      }
      const vesselGroups = await GFWAPI.fetch<APIPagination<VesselGroup>>(
        `/vessel-groups?${stringify(vesselGroupsParams, { arrayFormat: 'indices' })}`,
        { signal, cache: 'reload' }
      )
      const vesselGroupVesselDatasets = uniq(
        (vesselGroups.entries || []).flatMap((vG) => vG.vesselsSummary?.datasets || [])
      )
      if (vesselGroupVesselDatasets.length) {
        await dispatch(getDatasetByIdsThunk({ ids: vesselGroupVesselDatasets }))
      }
      return vesselGroups.entries as VesselGroup[]
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue(parseAPIError(e))
    }
  },
  {
    condition: (_, { getState }) => {
      const workspaceVesselGroupsStatus = (getState() as VesselGroupSliceState).vesselGroups.status
      // Fetched already in progress, don't need to re-fetch
      return workspaceVesselGroupsStatus !== AsyncReducerStatus.Loading
    },
  }
)

export const fetchVesselGroupsThunk = createAsyncThunk<
  VesselGroup[],
  { ids: string[] } | undefined
>(
  'vessel-groups/fetch',
  async ({ ids = [] } = {} as { ids: string[] }, { dispatch, rejectWithValue }) => {
    try {
      const vesselGroupsParams = {
        ...DEFAULT_PAGINATION_PARAMS,
        cache: false,
        exclude: ['vessels'],
        ...(ids?.length ? { ids } : { 'logged-user': true }),
      }
      const url = `/vessel-groups?${stringify(vesselGroupsParams)}`
      const vesselGroups = await GFWAPI.fetch<APIPagination<VesselGroup>>(url, { cache: 'reload' })
      const vesselGroupVesselDatasets = uniq(
        (vesselGroups.entries || []).flatMap((vG) => vG.vesselsSummary?.datasets || [])
      )
      await dispatch(getDatasetByIdsThunk({ ids: vesselGroupVesselDatasets }))
      return vesselGroups.entries
    } catch (e: any) {
      return rejectWithValue(parseAPIError(e))
    }
  },
  {
    condition: (_, { getState }) => {
      const vesselGroupsStatus = (getState() as any).vesselGroups.status
      // Fetched already in progress, don't need to re-fetch
      return vesselGroupsStatus !== AsyncReducerStatus.Loading
    },
  }
)

export const fetchVesselGroupByIdThunk = createAsyncThunk(
  'vessel-groups/fetchById',
  async (vesselGroupId: string, { rejectWithValue }) => {
    try {
      if (vesselGroupId) {
        const vesselGroup = await GFWAPI.fetch<VesselGroup>(`/vessel-groups/${vesselGroupId}`)
        return vesselGroup
      }
    } catch (e: any) {
      return rejectWithValue(parseAPIError(e))
    }
  }
)

export type UpdateVesselGroupThunkParams = VesselGroupUpsert & {
  id: string
  override?: boolean
}
export const updateVesselGroupThunk = createAsyncThunk(
  'vessel-groups/update',
  async (vesselGroupUpsert: UpdateVesselGroupThunkParams, { rejectWithValue }) => {
    try {
      const { id, ...rest } = vesselGroupUpsert
      const vesselGroup: VesselGroupUpsert = {
        ...rest,
        vessels: prepareVesselGroupVesselsUpdate(rest.vessels || []),
      }
      const vesselGroupUpdated = await GFWAPI.fetch<VesselGroup>(`/vessel-groups/${id}`, {
        method: 'PATCH',
        body: vesselGroup,
      } as FetchOptions<any>)
      return vesselGroupUpdated
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue(parseAPIError(e))
    }
  }
)

export const updateVesselGroupVesselsThunk = createAsyncThunk(
  'vessel-groups/update-vessels',
  async (
    { id, name, vessels = [], override = false }: UpdateVesselGroupThunkParams,
    { getState, dispatch, rejectWithValue }
  ) => {
    try {
      let vesselGroup = selectVesselGroupById(id)(getState() as any)
      if (!override && !vesselGroup?.vessels) {
        const action = await dispatch(fetchVesselGroupByIdThunk(id))
        if (fetchVesselGroupByIdThunk.fulfilled.match(action) && action.payload) {
          vesselGroup = action.payload
        } else {
          return rejectWithValue(parseAPIError(action.payload as any))
        }
      }
      if (vesselGroup) {
        const action = await dispatch(
          updateVesselGroupThunk({
            id: vesselGroup.id,
            name: name || vesselGroup.name,
            vessels: override
              ? vessels
              : uniqBy([...(vesselGroup.vessels || []), ...vessels], (v) => v.vesselId),
          })
        )
        if (updateVesselGroupThunk.fulfilled.match(action)) {
          return action
        } else {
          return rejectWithValue(action.payload)
        }
      }
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue(parseAPIError(e))
    }
  }
)

export const createVesselGroupThunk = createAsyncThunk(
  'vessel-groups/create',
  async (vesselGroupCreate: VesselGroupUpsert, { rejectWithValue, dispatch }) => {
    try {
      const vesselGroupUpsert: VesselGroupUpsert = {
        ...vesselGroupCreate,
        vessels: prepareVesselGroupVesselsUpdate(vesselGroupCreate.vessels || []),
      }
      const saveVesselGroup: any = async (vesselGroup: VesselGroupUpsert, retrySufix = '') => {
        let vesselGroupUpdated: VesselGroup
        try {
          const name = retrySufix
            ? vesselGroupUpsert.name + `_${retrySufix}`
            : vesselGroupUpsert.name
          vesselGroupUpdated = await GFWAPI.fetch<VesselGroup>('/vessel-groups', {
            method: 'POST',
            body: { ...vesselGroup, name },
          } as FetchOptions<any>)
          if (retrySufix) {
            const dispatchedAction = await dispatch(
              updateVesselGroupVesselsThunk({
                id: vesselGroupUpdated.id,
                name: vesselGroupUpsert.name,
              })
            )
            if (updateVesselGroupVesselsThunk.fulfilled.match(dispatchedAction)) {
              vesselGroupUpdated = dispatchedAction.payload?.payload as VesselGroup
            }
          }
        } catch (e: any) {
          // Means we already have a vessel group with this name
          if (e.status === 422 && e.message.includes('Id') && e.message.includes('duplicated')) {
            return await saveVesselGroup(vesselGroup, Date.now())
          }
          console.warn('Error creating vessel group', e)
          throw e
        }
        return vesselGroupUpdated
      }
      return await saveVesselGroup(vesselGroupUpsert)
    } catch (e: any) {
      return rejectWithValue(parseAPIError(e))
    }
  }
)

export const deleteVesselGroupThunk = createAsyncThunk<
  VesselGroup,
  string,
  {
    rejectValue: AsyncError
  }
>('vessel-groups/delete', async (id: any, { rejectWithValue }) => {
  try {
    const vesselGroup = await GFWAPI.fetch<VesselGroup>(`/vessel-groups/${id}`, {
      method: 'DELETE',
    })
    return { ...vesselGroup, id }
  } catch (e: any) {
    console.warn(e)
    return rejectWithValue(parseAPIError(e))
  }
})

export const { slice: vesselGroupsSlice, entityAdapter } = createAsyncSlice<
  VesselGroupsState,
  VesselGroup
>({
  name: 'vesselGroups',
  initialState,
  reducers: {
    resetVesselGroup: () => {
      return { ...initialState }
    },
    resetVesselGroupStatus: (state) => {
      state.status = AsyncReducerStatus.Idle
    },
  },
  extraReducers(builder) {
    builder.addCase(logoutUserThunk.fulfilled, () => ({ ...initialState }))
    builder.addCase(fetchWorkspaceVesselGroupsThunk.pending, (state) => {
      state.workspace.status = AsyncReducerStatus.Loading
    })
    builder.addCase(
      fetchWorkspaceVesselGroupsThunk.fulfilled,
      (state, action: PayloadAction<VesselGroup[]>) => {
        state.workspace.status = AsyncReducerStatus.Finished
        entityAdapter.addMany(state, action.payload)
      }
    )
    builder.addCase(fetchWorkspaceVesselGroupsThunk.rejected, (state, action) => {
      if (action.error.message === 'Aborted') {
        state.workspace.status = AsyncReducerStatus.Idle
      } else {
        state.workspace.status = AsyncReducerStatus.Error
        state.workspace.error = action.payload as ParsedAPIError
      }
    })
  },
  thunks: {
    fetchThunk: fetchVesselGroupsThunk,
    fetchByIdThunk: fetchVesselGroupByIdThunk,
    updateThunk: updateVesselGroupThunk,
    createThunk: createVesselGroupThunk,
    deleteThunk: deleteVesselGroupThunk,
  },
})

export const { resetVesselGroupStatus } = vesselGroupsSlice.actions

export const { selectAll: selectAllVesselGroups, selectById } =
  entityAdapter.getSelectors<VesselGroupSliceState>((state) => state.vesselGroups)

// Kept here, not in vessel-groups.selectors, which pulls the map dataview selectors into /user.
export const selectUserVesselGroups = createSelector(
  [selectAllVesselGroups, selectUserData],
  (vesselGroups, userData) => vesselGroups?.filter((d) => d.ownerId === userData?.id)
)

export const selectVesselGroupById = memoize((id: string) =>
  createSelector([(state: VesselGroupSliceState) => state], (state) => selectById(state, id))
)

export const selectVesselGroupsStatus = (state: VesselGroupSliceState) => state.vesselGroups.status
export const selectVesselGroupsError = (state: VesselGroupSliceState) => state.vesselGroups.error
export const selectWorkspaceVesselGroupsStatus = (state: VesselGroupSliceState) =>
  state.vesselGroups.workspace.status

export const selectWorkspaceVesselGroupsError = (state: VesselGroupSliceState) =>
  state.vesselGroups.workspace.error
export const selectVesselGroupsStatusId = (state: VesselGroupSliceState) =>
  state.vesselGroups.statusId

export default vesselGroupsSlice.reducer

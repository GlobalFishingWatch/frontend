/* eslint-disable @typescript-eslint/no-use-before-define -- RTK thunks/slice circular module init */
import { createAsyncThunk, createSelector } from '@reduxjs/toolkit'
import { kebabCase, memoize } from 'es-toolkit'
import { stringify } from 'qs'

import {
  GFWAPI,
  parseAPIError,
  parseAPIErrorMessage,
  parseAPIErrorStatus,
} from '@globalfishingwatch/api-client'
import type { APIPagination, Workspace } from '@globalfishingwatch/api-types'
import { WORKSPACE_PUBLIC_ACCESS } from '@globalfishingwatch/api-types'
import type { WorkspaceCategory } from '@platform/config/map/workspaces'
import { DEFAULT_WORKSPACE_ID } from '@platform/config/map/workspaces'

import { APP_NAME, DEFAULT_PAGINATION_PARAMS } from 'data/map/config'
import type { UpdateWorkspaceThunkRejectError } from 'features/_map/workspace/workspace.slice'
import { getDefaultWorkspace } from 'features/_map/workspace/workspace.slice'
import { parseUpsertWorkspace } from 'features/_map/workspace/workspace.utils'
import { logoutUserThunk } from 'features/_user/user.slice'
import type { WorkspaceState } from 'types'
import type { AsyncError, AsyncReducer } from 'utils/async-slice'
import { asyncInitialState, AsyncReducerStatus, createAsyncSlice } from 'utils/async-slice'

export type AppWorkspace = Workspace<WorkspaceState, WorkspaceCategory>

type FetchWorkspacesThunkParams = {
  app?: string
  ids?: string[]
  userId?: number
}
export const fetchWorkspacesThunk = createAsyncThunk<
  Workspace[],
  FetchWorkspacesThunkParams,
  {
    rejectValue: AsyncError
  }
>(
  'workspaces/fetch',
  async ({ app = APP_NAME, ids, userId } = {}, { getState, rejectWithValue }) => {
    const state = getState() as any
    const defaultWorkspaceLoaded = selectWorkspaceById(DEFAULT_WORKSPACE_ID)(state) !== undefined
    const workspacesParams = {
      app,
      ids,
      ...(!ids?.length && { 'logged-user-or-gfw': true }),
      ...DEFAULT_PAGINATION_PARAMS,
    }
    try {
      const workspaces = await GFWAPI.fetch<APIPagination<AppWorkspace>>(
        `/workspaces?${stringify(workspacesParams, { arrayFormat: 'comma' })}`
      )

      if (ids?.includes(DEFAULT_WORKSPACE_ID) && !defaultWorkspaceLoaded) {
        const defaultWorkspace = await getDefaultWorkspace()
        return [...workspaces.entries, defaultWorkspace]
      }
      return workspaces.entries
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue({
        status: parseAPIErrorStatus(e),
        message: `${ids || userId} - ${parseAPIErrorMessage(e)}`,
      })
    }
  },
  {
    condition: ({ ids } = {}, { getState }) => {
      if (ids?.length) {
        return true
      }
      const status = (getState() as WorkspaceSliceState).workspaces.status
      return status !== AsyncReducerStatus.Loading
    },
  }
)

const fetchDefaultWorkspaceThunk = createAsyncThunk<Workspace>(
  'workspaces/fetchDefault',
  async () => {
    const defaultWorkspace = await getDefaultWorkspace()
    return defaultWorkspace
  }
)

export const createWorkspaceThunk = createAsyncThunk<
  Workspace,
  Partial<Workspace>,
  {
    rejectValue: AsyncError
  }
>('workspaces/create', async (workspace, { rejectWithValue }) => {
  const id = kebabCase(workspace.name!)
  if (!id) {
    return rejectWithValue({
      status: 400,
      message: 'Workspace name is required',
    })
  }
  const parsedWorkspace = {
    ...workspace,
    id: workspace.viewAccess === WORKSPACE_PUBLIC_ACCESS ? `${id}-public` : id,
  }
  try {
    const newWorkspace = await GFWAPI.fetch<Workspace>(`/workspaces`, {
      method: 'POST',
      body: parsedWorkspace as any,
    })
    return newWorkspace
  } catch (e: any) {
    return rejectWithValue(parseAPIError(e))
  }
})

export type UpdateWorkspaceThunkParams = Partial<AppWorkspace> & {
  id: string
  editPassword?: string
  newPassword?: string
}
export const updateWorkspaceThunk = createAsyncThunk<
  AppWorkspace,
  UpdateWorkspaceThunkParams,
  {
    rejectValue: UpdateWorkspaceThunkRejectError
  }
>(
  'workspaces/update',
  async (workspace, { rejectWithValue }) => {
    try {
      const { id, editPassword, newPassword, ...rest } = workspace
      const password = newPassword || editPassword || 'default'
      const updatedWorkspace = await GFWAPI.fetch<AppWorkspace>(`/workspaces/${id}`, {
        method: 'PATCH',
        body: { ...parseUpsertWorkspace(rest), password },
        ...(password && {
          headers: {
            'x-workspace-password': password,
          },
        }),
      })
      return updatedWorkspace
    } catch (e: any) {
      const error = parseAPIError(e)
      return rejectWithValue({ ...error, isWorkspaceWrongPassword: error.status === 401 })
    }
  },
  {
    condition: (partialWorkspace) => {
      if (!partialWorkspace || !partialWorkspace.id) {
        console.warn('To update the workspace you need the id')
        return false
      }
    },
  }
)

export const deleteWorkspaceThunk = createAsyncThunk<
  Workspace,
  string,
  {
    rejectValue: AsyncError
  }
>('workspaces/delete', async (id: string, { rejectWithValue }) => {
  try {
    const workspace = await GFWAPI.fetch<Workspace>(`/workspaces/${id}`, {
      method: 'DELETE',
    })
    return { ...workspace, id }
  } catch (e: any) {
    return rejectWithValue(parseAPIError(e))
  }
})

type WorkspaceSliceState = { workspaces: AsyncReducer<AppWorkspace> }

const { slice: workspacesSlice, entityAdapter } = createAsyncSlice<
  AsyncReducer<AppWorkspace>,
  AppWorkspace
>({
  name: 'workspaces',
  initialState: asyncInitialState,
  thunks: {
    fetchThunk: fetchWorkspacesThunk,
    fetchByIdThunk: fetchDefaultWorkspaceThunk,
    createThunk: createWorkspaceThunk,
    updateThunk: updateWorkspaceThunk,
    deleteThunk: deleteWorkspaceThunk,
  },
  extraReducers: (builder) => {
    builder.addCase(logoutUserThunk.fulfilled, () => ({ ...asyncInitialState }))
  },
})

export const { selectAll, selectById } = entityAdapter.getSelectors<WorkspaceSliceState>(
  (state) => state.workspaces
)

export function selectWorkspaces(state: WorkspaceSliceState) {
  return selectAll(state)
}
export const selectWorkspaceListStatus = (state: WorkspaceSliceState) => state.workspaces.status
export const selectWorkspaceListStatusId = (state: WorkspaceSliceState) => state.workspaces.statusId

const selectWorkspaceById = memoize((id: string) =>
  createSelector([(state: WorkspaceSliceState) => state], (state) => selectById(state, id))
)

export default workspacesSlice.reducer

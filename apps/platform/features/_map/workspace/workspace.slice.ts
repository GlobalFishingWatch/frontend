import type { PayloadAction } from '@reduxjs/toolkit'
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { uniq } from 'es-toolkit'
import { castDraft } from 'immer'

import type { FetchOptions } from '@globalfishingwatch/api-client'
import { GFWAPI, parseAPIError } from '@globalfishingwatch/api-client'
import type {
  Dataset,
  Dataview,
  DataviewInstance,
  UserPermission,
  Workspace,
  WorkspaceEditAccessType,
  WorkspaceUpsert,
  WorkspaceViewAccessType,
} from '@globalfishingwatch/api-types'
import {
  DatasetCategory,
  DatasetTypes,
  DataviewCategory,
  EndpointId,
} from '@globalfishingwatch/api-types'
import { checkDatasetReadPermission } from '@globalfishingwatch/datasets-client'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { parseLegacyDataviewInstanceConfig } from '@globalfishingwatch/dataviews-client'
import {
  getDataviewSlugForPipeVersion,
  TEMPLATE_VESSEL_GAPS_DATAVIEW_SLUG,
} from '@platform/config/map/dataviews'
import {
  DEFAULT_WORKSPACE_ID,
  GAPS_EVENTS_WORKSPACE_ID,
  getWorkspacePipeVersion,
} from '@platform/config/map/workspaces'

import type { VALID_PASSWORD } from 'data/map/config'
import { DEFAULT_TIME_RANGE, WORKSPACE_HISTORY_NAVIGATION } from 'data/map/config'
import {
  DEFAULT_DATAVIEW_SLUGS,
  ONLY_GFW_STAFF_DATAVIEW_SLUGS,
  VESSEL_TEMPLATE_DATAVIEW_SLUGS,
  VMS_VESSEL_DATAVIEW_SLUGS,
} from 'data/map/dataviews'
import { MARINE_MANAGER_WORKSPACES } from 'data/map/highlighted-workspaces/marine-manager'
import type { LibraryLayerConfig } from 'data/map/layer-library/layers.types'
import { getWorkspaceEnv } from 'data/workspace-env'
import { fetchDatasetsByIdsThunk } from 'features/_map/datasets/datasets.slice'
import {
  getDatasetsInDataviews,
  getLatestEndDateFromDatasets,
  getVesselGroupsInDataviews,
  isUserDatasetId,
} from 'features/_map/datasets/datasets.utils'
import { fetchDataviewsByIdsThunk } from 'features/_map/dataviews/dataviews.slice'
import type { AppWorkspace } from 'features/_map/workspaces-list/workspaces-list.slice'
import { fetchReportsThunk } from 'features/_reports/reports.slice'
import {
  selectPrivateSearchDatasetIds,
  selectPrivateUserGroupsWithDatasetPermission,
} from 'features/_user/selectors/user.groups.selectors'
import {
  selectIsGFWUser,
  selectIsGuestUser,
  selectUserData,
} from 'features/_user/selectors/user.selectors'
import { logoutUserThunk } from 'features/_user/user.slice'
import { fetchVesselGroupsThunk } from 'features/_user/vessel-groups/vessel-groups.slice'
import { isMigramarDatasetId } from 'features/migramar/migramar.utils'
import { REPORT, ROUTES_WITH_DEFAULT_WORKSPACE } from 'router/routes'
import {
  selectLocationType,
  selectReportId,
  selectUrlDataviewInstances,
} from 'router/routes.selectors'
import type { LinkTo } from 'router/routes.types'
import type { AppDispatch } from 'store'
import type { AnyWorkspaceState, WorkspaceState } from 'types'
import type { AsyncError } from 'utils/async-slice'
import { AsyncReducerStatus } from 'utils/async-slice'
import { getUTCDateTime } from 'utils/dates'
import { getIsBrowser } from 'utils/dom'

import {
  getReportWorkspaceFetchNeeded,
  selectCurrentWorkspaceId,
  selectDaysFromLatest,
  selectWorkspace,
  selectWorkspaceRefreshStatus,
  selectWorkspaceReportId,
  selectWorkspaceStatus,
} from './workspace.selectors'
import { cleanReportQuery, getIsPrivateWorkspace, parseUpsertWorkspace } from './workspace.utils'

/**
 * History navigation entry stored in TanStack Router format.
 * No conversion needed when navigating back - use directly with Link or useRouter().navigate().
 */
export type LastWorkspaceVisited = LinkTo & {
  pathname?: string
}

const MAX_HISTORY_NAVIGATION = 20

export function getPersistedHistoryNavigation(): LastWorkspaceVisited[] {
  if (getIsBrowser()) {
    try {
      const stored = sessionStorage.getItem(WORKSPACE_HISTORY_NAVIGATION)
      return stored ? (JSON.parse(stored) as LastWorkspaceVisited[]) : []
    } catch {
      return []
    }
  }
  return []
}

function persistHistoryNavigation(historyNavigation: LastWorkspaceVisited[]) {
  if (getIsBrowser()) {
    try {
      sessionStorage.setItem(WORKSPACE_HISTORY_NAVIGATION, JSON.stringify(historyNavigation))
    } catch {
      // ignore
    }
  }
  return
}

interface WorkspaceSliceState {
  status: AsyncReducerStatus
  refreshStatus: AsyncReducerStatus
  suggestSave: boolean
  // used to identify when someone saves its own version of the workspace
  customStatus: AsyncReducerStatus
  error: AsyncError
  data: Workspace<AnyWorkspaceState> | null
  reportId: string | null
  password: string | typeof VALID_PASSWORD
  historyNavigation: LastWorkspaceVisited[]
  serverRendered: boolean
}

const initialState: WorkspaceSliceState = {
  status: AsyncReducerStatus.Idle,
  refreshStatus: AsyncReducerStatus.Idle,
  suggestSave: false,
  customStatus: AsyncReducerStatus.Idle,
  error: {} as AsyncError,
  data: null,
  reportId: null,
  password: '',
  historyNavigation: [],
  serverRendered: false,
}

type RejectedActionPayload = {
  workspace: Workspace<WorkspaceState>
  error: AsyncError
}

export type WorkspaceDataviewIdsParams = {
  workspaceId?: string
  workspaceDataviewInstances?: DataviewInstance[]
  urlDataviewInstances?: UrlDataviewInstance[]
  libraryLayers: LibraryLayerConfig[]
  gfwUser?: boolean
  userPermissions: UserPermission[]
  privateUserGroupsWithDatasetPermission: string[]
}

/**
 * Every dataview a workspace needs. Shared by fetchWorkspaceThunk and the server preload of the
 * default workspace, so the preloaded set is exactly what the client would request for a guest.
 */
export function getWorkspaceDataviewIds({
  workspaceId,
  workspaceDataviewInstances = [],
  urlDataviewInstances = [],
  libraryLayers,
  gfwUser,
  userPermissions,
  privateUserGroupsWithDatasetPermission,
}: WorkspaceDataviewIdsParams): string[] {
  const dataviewIds = [
    ...DEFAULT_DATAVIEW_SLUGS,
    ...workspaceDataviewInstances.map(({ dataviewId }) => dataviewId as string),
    ...urlDataviewInstances.flatMap(({ dataviewId }) => (dataviewId as string) || []),
  ].filter(Boolean)

  // TODO: remove this once the gaps dataset is ready to production and public
  if (workspaceId === GAPS_EVENTS_WORKSPACE_ID) {
    dataviewIds.push(TEMPLATE_VESSEL_GAPS_DATAVIEW_SLUG)
  }
  if (gfwUser && ONLY_GFW_STAFF_DATAVIEW_SLUGS.length) {
    // Inject dataviews for gfw staff only
    dataviewIds.push(...ONLY_GFW_STAFF_DATAVIEW_SLUGS)
  }
  dataviewIds.push(
    ...libraryLayers.flatMap(({ dataviewId, datasetPermission }) =>
      datasetPermission && checkDatasetReadPermission(datasetPermission, userPermissions)
        ? (dataviewId as string)
        : []
    )
  )
  const workspacePipeVersion = getWorkspacePipeVersion(workspaceId)
  if (workspacePipeVersion) {
    // Vessel templates matching the workspace pipe, see selectVesselTemplateDataviews
    dataviewIds.push(
      ...VESSEL_TEMPLATE_DATAVIEW_SLUGS.map((slug) =>
        getDataviewSlugForPipeVersion(slug, workspacePipeVersion)
      )
    )
  }
  const vmsDataviewSlugs = privateUserGroupsWithDatasetPermission
    .flatMap(
      (group) => VMS_VESSEL_DATAVIEW_SLUGS[group as keyof typeof VMS_VESSEL_DATAVIEW_SLUGS] || []
    )
    .map((slug) => getDataviewSlugForPipeVersion(slug, workspacePipeVersion))
  dataviewIds.push(...vmsDataviewSlugs)

  return uniq(dataviewIds)
}

/** User datasets end with a 13-digit timestamp; they are never cached by the API */
const DEFAULT_WORKSPACES_GLOB = '../../../data/map/default-workspaces'

const workspaceModules = import.meta.glob<{ default: AppWorkspace }>(
  '../../../data/map/default-workspaces/workspace.*.ts'
)

if (!Object.keys(workspaceModules).length) {
  throw new Error(
    `No default workspaces matched "${DEFAULT_WORKSPACES_GLOB}/workspace.*.ts". ` +
      `The glob is relative to workspace.slice.ts — update it if either path moved.`
  )
}

export const getDefaultWorkspace = async (): Promise<AppWorkspace> => {
  const workspaceEnv = getWorkspaceEnv()
  const loader =
    workspaceModules[`${DEFAULT_WORKSPACES_GLOB}/workspace.${workspaceEnv}.ts`] ??
    workspaceModules[`${DEFAULT_WORKSPACES_GLOB}/workspace.production.ts`]
  if (!loader) {
    throw new Error(
      `No default workspace for env "${workspaceEnv}" and no production fallback. ` +
        `Available: ${Object.keys(workspaceModules).join(', ')}`
    )
  }
  const mod = await loader()
  return mod.default
}

const fetchWorkspaceByIdSafe = async (workspaceId: string, signal?: AbortSignal) => {
  try {
    return await GFWAPI.fetch<Workspace<WorkspaceState>>(`/workspaces/${workspaceId}`, { signal })
  } catch (e: any) {
    if (!signal?.aborted) {
      console.warn(`Workspace "${workspaceId}" not available, using the report snapshot instead`, e)
    }
    return null
  }
}

export type FetchWorkspacesThunkParams = {
  workspaceId: string
  password?: string
  reportId?: string
  isRefresh?: boolean
  isServerRendered?: boolean
}

export const fetchWorkspaceThunk = createAsyncThunk(
  'workspace/fetch',
  async (
    {
      workspaceId,
      password,
      reportId: reportIdParam,
      isRefresh = false,
      isServerRendered = false,
    }: FetchWorkspacesThunkParams,
    { signal, dispatch, getState, rejectWithValue }: any
  ) => {
    const state = getState() as any
    const locationType = selectLocationType(state)
    const urlDataviewInstances = selectUrlDataviewInstances(state)
    const guestUser = selectIsGuestUser(state)
    const gfwUser = selectIsGFWUser(state)
    const userPermissions = selectUserData(state)?.permissions || []
    const currentWorkspace = selectWorkspace(state)
    const privateUserGroupsWithDatasetPermission =
      selectPrivateUserGroupsWithDatasetPermission(state)
    const privateSearchDatasetIds = selectPrivateSearchDatasetIds(state)
    const reportId = reportIdParam || selectReportId(state)
    let workspaceReportId: string | null | undefined = null
    let dataviewInstancesToUpsert: UrlDataviewInstance[] | undefined

    try {
      let workspace: Workspace<any> | null = isRefresh || isServerRendered ? currentWorkspace : null
      if (!workspace) {
        if (locationType === REPORT) {
          const action = dispatch(fetchReportsThunk([reportId as string]))
          const resolvedAction = await action
          if (fetchReportsThunk.fulfilled.match(resolvedAction)) {
            const report = resolvedAction.payload?.[0]
            workspace = report?.workspace as Workspace
            workspaceReportId = report?.id ?? reportId
            if (!report) {
              return rejectWithValue({
                error: { status: 404, message: 'Report not found' },
              })
            }
            if (!workspace) {
              return rejectWithValue({
                error: { status: 404, message: 'Report workspace not found' },
              })
            }
            const isCuratedReport = MARINE_MANAGER_WORKSPACES.some(({ reports }) =>
              reports?.some(({ id }) => id === workspaceReportId)
            )
            if (isCuratedReport) {
              const liveWorkspace = await fetchWorkspaceByIdSafe(
                workspaceReportId as string,
                signal
              )
              if (liveWorkspace) {
                const {
                  viewAccess: _viewAccess,
                  editAccess: _editAccess,
                  ...liveWorkspaceLayers
                } = liveWorkspace
                workspace = {
                  ...liveWorkspaceLayers,
                  startAt: workspace.startAt,
                  endAt: workspace.endAt,
                  state: workspace.state,
                } as Workspace<any>
              }
            }
            if (getIsPrivateWorkspace(workspace) && guestUser) {
              return rejectWithValue({ error: { status: 401, message: 'Private workspace' } })
            }
          } else {
            if (resolvedAction.payload?.status === 401) {
              return rejectWithValue({ error: { status: 401, message: 'Private report' } })
            }
            return rejectWithValue({
              error: resolvedAction.payload || { status: 500, message: 'Error fetching report' },
            })
          }
        } else if (workspaceId && workspaceId !== DEFAULT_WORKSPACE_ID) {
          workspace = await GFWAPI.fetch<Workspace<WorkspaceState>>(`/workspaces/${workspaceId}`, {
            signal,
            ...(password && {
              headers: {
                'x-workspace-password': password,
              },
            }),
          })
        }
        if (
          (!workspace && ROUTES_WITH_DEFAULT_WORKSPACE.includes(locationType)) ||
          workspaceId === DEFAULT_WORKSPACE_ID
        ) {
          workspace = await getDefaultWorkspace()
          if (getIsPrivateWorkspace(workspace) && guestUser) {
            return rejectWithValue({ error: { status: 401, message: 'Private workspace' } })
          }
        }

        if (workspace) {
          workspace = {
            ...workspace,
            dataviewInstances: (workspace?.dataviewInstances || []).map(
              (dv) => parseLegacyDataviewInstanceConfig(dv) as DataviewInstance
            ),
          }
        }
      }

      // Loaded here rather than statically: the layer library reaches deck-layers, and this slice is in
      // the reducer map, so a static import lands it in every page's entry chunk.
      const { LIBRARY_LAYERS } = await import('data/map/layer-library')

      const uniqDataviewIds = getWorkspaceDataviewIds({
        workspaceId,
        workspaceDataviewInstances: workspace?.dataviewInstances,
        urlDataviewInstances,
        libraryLayers: LIBRARY_LAYERS,
        gfwUser,
        userPermissions,
        privateUserGroupsWithDatasetPermission,
      })

      let dataviews: Dataview[] = []
      if (uniqDataviewIds?.length) {
        const fetchDataviewsAction: any = dispatch(fetchDataviewsByIdsThunk(uniqDataviewIds))
        signal.addEventListener('abort', fetchDataviewsAction.abort)
        const { payload } = await fetchDataviewsAction
        if (payload?.length) {
          dataviews = payload
        }
      }

      // Awaited *before* the aborted check below so that check is still followed by synchronous work.
      const { getVesselDataviewInstanceDatasetConfig } =
        await import('features/_map/dataviews/dataviews.utils')

      let datasets: Dataset[] = []
      if (!signal.aborted) {
        const dataviewInstances: UrlDataviewInstance[] = [
          ...(workspace?.dataviewInstances || []),
          ...(urlDataviewInstances || []),
          // Load dataviews from layer library
          ...LIBRARY_LAYERS,
        ]
        const datasetsIds = getDatasetsInDataviews(dataviews, dataviewInstances, guestUser)
        const vesselGroupsIds = getVesselGroupsInDataviews(
          [...dataviews, ...dataviewInstances],
          guestUser
        )

        if (vesselGroupsIds?.length) {
          dispatch(fetchVesselGroupsThunk({ ids: vesselGroupsIds }))
        }

        if (datasetsIds.some(isMigramarDatasetId)) {
          // dynamic: importing the slice injects it, and only Migramar workspaces need it
          const { fetchMigramarDataThunk } = await import('features/migramar/migramar.slice')
          dispatch(fetchMigramarDataThunk())
        }

        const workspaceDatasetIds = datasetsIds.filter((id) => !isUserDatasetId(id))

        const fetchDatasetsAction: any = dispatch(
          fetchDatasetsByIdsThunk({
            ids: workspaceDatasetIds,
            includeRelated: false,
            useApiCache: true,
          })
        )
        // Don't abort datasets as they are needed in the search
        // signal.addEventListener('abort', fetchDatasetsAction.abort)
        const { error, payload } = await fetchDatasetsAction

        if (error) {
          console.warn(error)
          return rejectWithValue({ workspace, error: payload })
        } else {
          datasets = payload as Dataset[]
        }

        const relatedIds = datasets.flatMap(
          (dataset) => dataset.relatedDatasets?.flatMap(({ id }) => id || []) || []
        )

        // we dont wait here for the related loads
        dispatch(
          fetchDatasetsByIdsThunk({ ids: relatedIds, includeRelated: true, useApiCache: true })
        )
          .unwrap()
          .then(() => {
            dispatch(fetchVesselGroupsThunk())
          })

        // we don't wait for user datasets either but needs to be requested without cache
        const userDatasetsIds = datasetsIds.filter(isUserDatasetId)
        dispatch(fetchDatasetsByIdsThunk({ ids: userDatasetsIds }))

        if (privateSearchDatasetIds.length) {
          try {
            dispatch(fetchDatasetsByIdsThunk({ ids: privateSearchDatasetIds }))
          } catch (e) {
            console.warn('Error fetching private datasets for search within user permissions', e)
          }
        }

        // Try to add track for for VMS vessels in case it is logged using the full- datasets
        const vesselDataviewsWithoutTrack = dataviewInstances.filter((dataviewInstance) => {
          const dataview = dataviews.find(({ slug }) => dataviewInstance.dataviewId === slug)
          const isVesselDataview = dataview?.category === DataviewCategory.Vessels
          const hasTrackDatasetConfig = dataviewInstance.datasetsConfig?.some(
            (datasetConfig) => datasetConfig.endpoint === EndpointId.Tracks
          )
          return isVesselDataview && !hasTrackDatasetConfig
        })
        const vesselDataviewsWithTrack = vesselDataviewsWithoutTrack.flatMap((dataviewInstance) => {
          const infoDatasetConfig = dataviewInstance?.datasetsConfig?.find(
            (dsc) => dsc.endpoint === EndpointId.Vessel
          )
          const infoDataset = datasets.find((d) => d.id === infoDatasetConfig?.datasetId) as Dataset
          const trackDatasetId = infoDataset?.relatedDatasets?.find(
            (rld) => rld.type === DatasetTypes.Tracks
          )?.id
          if (trackDatasetId) {
            const vesselId = infoDatasetConfig?.params.find((p) => p.id === 'vesselId')
              ?.value as string
            const trackDatasetConfig = getVesselDataviewInstanceDatasetConfig(vesselId, {
              track: trackDatasetId,
            })
            return {
              id: dataviewInstance.id,
              datasetsConfig: [...(dataviewInstance.datasetsConfig || []), ...trackDatasetConfig],
            } as UrlDataviewInstance
          }
          return []
        })
        // Compute the dataviewInstances with the track config to be upserted by the caller
        if (vesselDataviewsWithTrack?.length) {
          // workspace.hook reaches map-viewport.hooks (@deck.gl/core) and timebar.hooks
          // (@globalfishingwatch/timebar); keep both out of the reducer map's static graph.
          const { mergeDataviewIntancesToUpsert } =
            await import('features/_map/workspace/workspace.hook')
          dataviewInstancesToUpsert = mergeDataviewIntancesToUpsert(
            vesselDataviewsWithTrack,
            urlDataviewInstances
          )
        }
      }

      const daysFromLatest =
        selectDaysFromLatest(state) || workspace?.state?.daysFromLatest || undefined
      const latestDatasetEndDate = getLatestEndDateFromDatasets(datasets, DatasetCategory.Activity)
      const endAt =
        daysFromLatest !== undefined
          ? getUTCDateTime(latestDatasetEndDate)
          : getUTCDateTime(workspace?.endAt || DEFAULT_TIME_RANGE.end)
      const startAt =
        daysFromLatest !== undefined
          ? endAt.minus({ days: daysFromLatest })
          : getUTCDateTime(workspace?.startAt || DEFAULT_TIME_RANGE.start)
      const migratedWorkspace = {
        ...workspace,
        dataviewInstances: workspace?.dataviewInstances?.map(parseLegacyDataviewInstanceConfig),
      }

      return {
        ...migratedWorkspace,
        startAt: startAt.toISO(),
        endAt: endAt.toISO(),
        workspaceReportId,
        dataviewInstancesToUpsert,
      }
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue({ error: parseAPIError(e) })
    }
  },
  {
    condition: ({ workspaceId, reportId, isRefresh, isServerRendered }, { getState }) => {
      const rootState = getState() as any
      if (isServerRendered) {
        return rootState.workspace?.serverRendered === true
      }
      const workspaceRefreshStatus = selectWorkspaceRefreshStatus(rootState)
      if (isRefresh) {
        return workspaceRefreshStatus !== AsyncReducerStatus.Loading
      }
      const workspaceStatus = selectWorkspaceStatus(rootState)
      if (reportId) {
        const currentReportId = selectWorkspaceReportId(rootState)
        return getReportWorkspaceFetchNeeded(currentReportId, reportId, workspaceStatus)
      }
      if (!workspaceId || workspaceId === DEFAULT_WORKSPACE_ID) {
        const currentWorkspaceId = selectCurrentWorkspaceId(rootState)
        // When another workspace fails to load, the data is still the default one
        return (
          DEFAULT_WORKSPACE_ID !== currentWorkspaceId ||
          workspaceStatus === AsyncReducerStatus.Error
        )
      }

      const isLoading = workspaceStatus === AsyncReducerStatus.Loading
      return !isLoading
    },
  }
)

type SaveWorkspaceThunkProperties = {
  name: string
  description?: string
  password?: string
  createAsPublic: boolean
  daysFromLatest?: number
  viewAccess: WorkspaceViewAccessType
  editAccess: WorkspaceEditAccessType
}

export const saveWorkspaceThunk = createAsyncThunk(
  'workspace/saveCurrent',
  async ({
    properties,
    workspace,
  }: {
    properties: SaveWorkspaceThunkProperties
    workspace: AppWorkspace
  }) => {
    const workspaceUpsert = parseUpsertWorkspace(workspace)
    const {
      name: defaultName,
      description = '',
      daysFromLatest,
      createAsPublic,
      viewAccess,
      editAccess,
      password,
    } = properties

    const saveWorkspace = async (tries = 0): Promise<Workspace<WorkspaceState>> => {
      if (tries >= 4) {
        // Reject instead of resolving undefined, which callers read as a created workspace
        throw new Error('Workspace name already in use')
      }
      try {
        const name = tries > 0 ? defaultName + `_${tries}` : defaultName
        return await GFWAPI.fetch<Workspace<WorkspaceState>>(`/workspaces`, {
          method: 'POST',
          body: {
            ...workspaceUpsert,
            name,
            description,
            viewAccess,
            editAccess,
            password,
            public: createAsPublic,
            state: {
              ...workspaceUpsert.state,
              daysFromLatest,
            },
          },
        } as FetchOptions<WorkspaceUpsert<WorkspaceState>>)
      } catch (e: any) {
        // Means we already have a workspace with this name
        if (e.status === 422 && e.message.includes('duplicated')) {
          return await saveWorkspace(tries + 1)
        }
        console.warn('Error creating workspace', e)
        throw e
      }
    }

    const workspaceUpdated = await saveWorkspace()
    return workspaceUpdated
  }
)

export type UpdateWorkspaceThunkRejectError = AsyncError & {
  isWorkspaceWrongPassword: boolean
}

export type UpdateCurrentWorkspaceThunkParams = Omit<AppWorkspace, 'editAccess'> & {
  editPassword?: string
  newPassword?: string
  editAccess?: WorkspaceEditAccessType | undefined
}

export const updateCurrentWorkspaceThunk = createAsyncThunk<
  AppWorkspace,
  UpdateCurrentWorkspaceThunkParams,
  {
    dispatch: AppDispatch
    rejectValue: UpdateWorkspaceThunkRejectError
  }
>('workspace/updatedCurrent', async (workspaceWithPassword, { rejectWithValue }) => {
  try {
    const { editPassword, newPassword, ...workspace } = workspaceWithPassword
    const password = newPassword || editPassword || 'default'
    const body = {
      ...parseUpsertWorkspace(workspace),
      ...(newPassword && { password: newPassword }),
    }
    const workspaceUpdated = await GFWAPI.fetch<AppWorkspace>(`/workspaces/${workspace.id}`, {
      method: 'PATCH',
      body,
      ...(password && {
        headers: {
          'x-workspace-password': password,
        },
      }),
    } as FetchOptions<WorkspaceUpsert<WorkspaceState>>)
    if (!workspaceUpdated) {
      return rejectWithValue({
        status: 500,
        message: 'Workspace update failed',
        isWorkspaceWrongPassword: false,
      })
    }
    return workspaceUpdated
  } catch (e: any) {
    const error = parseAPIError(e)
    return rejectWithValue({ ...error, isWorkspaceWrongPassword: error.status === 401 })
  }
})

const workspaceSlice = createSlice({
  name: 'workspace',
  initialState,
  reducers: {
    setWorkspace: (state, action: PayloadAction<Workspace<AnyWorkspaceState>>) => {
      if (action.payload && Object.keys(action.payload).length) {
        state.data = castDraft(action.payload)
      }
    },
    setWorkspaceProperty: (
      state,
      action: PayloadAction<{ key: keyof Workspace<WorkspaceState, string>; value: string }>
    ) => {
      const { key, value } = action.payload
      if (state.data && state.data[key]) {
        ;(state.data as any)[key] = value
      }
    },
    setWorkspacePassword: (state, action: PayloadAction<string>) => {
      state.password = action.payload
    },
    setWorkspaceSuggestSave: (state, action: PayloadAction<boolean>) => {
      state.suggestSave = action.payload
    },
    resetWorkspaceSlice: (state) => {
      state.status = initialState.status
      state.customStatus = initialState.customStatus
      state.password = initialState.password
      state.data = castDraft(initialState.data)
      state.error = initialState.error
    },
    cleanCurrentWorkspaceReportState: (state) => {
      if (state.data?.state) {
        state.data.state = castDraft(cleanReportQuery(state.data.state))
      }
    },
    cleanCurrentWorkspaceStateBufferParams: (state) => {
      if (state.data?.state) {
        state.data.state.reportBufferUnit = undefined
        state.data.state.reportBufferValue = undefined
        state.data.state.reportBufferOperation = undefined
      }
    },
    setWorkspaceHistoryNavigation: (state, action: PayloadAction<LastWorkspaceVisited[]>) => {
      const next = action.payload
      const historyNavigation =
        next.length > MAX_HISTORY_NAVIGATION ? next.slice(-MAX_HISTORY_NAVIGATION) : next
      state.historyNavigation = castDraft(historyNavigation)
      persistHistoryNavigation(historyNavigation)
    },
    resetWorkspaceHistoryNavigation: (state) => {
      state.historyNavigation = castDraft([])
      persistHistoryNavigation([])
    },
    hydrateWorkspaceHistoryNavigation: (state, action: PayloadAction<LastWorkspaceVisited[]>) => {
      state.historyNavigation = action.payload
    },
    setServerRenderedWorkspace: (state, action: PayloadAction<AppWorkspace>) => {
      state.status = AsyncReducerStatus.Finished
      state.serverRendered = true
      state.data = castDraft({
        ...action.payload,
        dataviewInstances: (action.payload.dataviewInstances || []).map(
          (dv) => parseLegacyDataviewInstanceConfig(dv) as DataviewInstance
        ),
      })
    },
  },
  extraReducers: (builder) => {
    // Logout cleanup. Lives here rather than as actions dispatched from user.slice's logout thunk so
    // that user.slice (eagerly registered) does not import this slice, which drags deck.gl and the
    // timebar into every page's entry chunk.
    // Guarded by apps/platform/scripts/load-boundaries.
    // The logout thunk also used to dispatch a staff-only-dataview filter, but it ran after the
    // workspace data was already cleared, so it was a no-op. Clearing is the whole behaviour.
    builder.addCase(logoutUserThunk.fulfilled, (state) => {
      state.data = null
    })
    builder.addCase(fetchWorkspaceThunk.pending, (state, action) => {
      const { isRefresh, isServerRendered } = action.meta.arg
      state.status = isRefresh || isServerRendered ? state.status : AsyncReducerStatus.Loading
      state.refreshStatus = isRefresh ? AsyncReducerStatus.Loading : state.refreshStatus
      state.error = initialState.error
    })
    builder.addCase(fetchWorkspaceThunk.fulfilled, (state, action) => {
      const { isRefresh } = action.meta.arg
      state.status = AsyncReducerStatus.Finished
      state.refreshStatus = isRefresh ? AsyncReducerStatus.Finished : state.refreshStatus
      state.serverRendered = false
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { workspaceReportId, dataviewInstancesToUpsert, ...data } = action.payload
      if (data) {
        state.data = data
      }
      state.reportId = workspaceReportId
    })
    builder.addCase(fetchWorkspaceThunk.rejected, (state, action) => {
      const { isRefresh } = action.meta.arg
      state.serverRendered = false
      if (action.payload) {
        const { workspace, error } = action.payload as RejectedActionPayload
        state.status = AsyncReducerStatus.Error
        state.refreshStatus = isRefresh ? AsyncReducerStatus.Error : state.refreshStatus
        if (workspace) {
          state.data = castDraft(workspace)
        }
        if (error) {
          state.error = error
        }
      } else {
        const cancelledStatus = state.data ? AsyncReducerStatus.Finished : AsyncReducerStatus.Idle
        state.status = cancelledStatus
        state.refreshStatus = isRefresh ? cancelledStatus : state.refreshStatus
      }
    })
    builder.addCase(saveWorkspaceThunk.pending, (state) => {
      state.customStatus = AsyncReducerStatus.Loading
    })
    builder.addCase(saveWorkspaceThunk.fulfilled, (state, action) => {
      state.customStatus = AsyncReducerStatus.Finished
      if (action.payload) {
        state.data = castDraft(action.payload)
      }
    })
    builder.addCase(saveWorkspaceThunk.rejected, (state) => {
      state.customStatus = AsyncReducerStatus.Error
    })
    builder.addCase(updateCurrentWorkspaceThunk.pending, (state) => {
      state.customStatus = AsyncReducerStatus.Loading
    })
    builder.addCase(updateCurrentWorkspaceThunk.fulfilled, (state, action) => {
      state.customStatus = AsyncReducerStatus.Finished
      if (action.payload) {
        state.data = castDraft(action.payload)
      }
    })
    builder.addCase(updateCurrentWorkspaceThunk.rejected, (state) => {
      state.customStatus = AsyncReducerStatus.Error
    })
  },
})

export const {
  setWorkspace,
  setWorkspaceProperty,
  setWorkspacePassword,
  setWorkspaceSuggestSave,
  resetWorkspaceSlice,
  cleanCurrentWorkspaceReportState,
  cleanCurrentWorkspaceStateBufferParams,
  setWorkspaceHistoryNavigation,
  resetWorkspaceHistoryNavigation,
  hydrateWorkspaceHistoryNavigation,
  setServerRenderedWorkspace,
} = workspaceSlice.actions

export default workspaceSlice.reducer

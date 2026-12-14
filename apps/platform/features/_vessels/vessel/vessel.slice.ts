import type { PayloadAction } from '@reduxjs/toolkit'
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { castDraft } from 'immer'

import type { ParsedAPIError } from '@globalfishingwatch/api-client'
import { GFWAPI, parseAPIError } from '@globalfishingwatch/api-client'
import type {
  ApiEvent,
  Dataset,
  EventType,
  GearType,
  IdentityVessel,
  RegistryExtraFields,
  Resource,
  SelfReportedInfo,
  VesselCombinedSourcesInfo,
  VesselIdentitySourceEnum,
  VesselRegistryInfo,
  VesselType,
} from '@globalfishingwatch/api-types'
import { DatasetTypes, ResourceStatus } from '@globalfishingwatch/api-types'
import {
  getRelatedDatasetByType,
  getRelatedDatasetsByType,
  resolveEndpoint,
} from '@globalfishingwatch/datasets-client'
import { CACHE_FALSE_PARAM, setResource } from '@globalfishingwatch/dataviews-client'

import { PROFILE_DATAVIEW_SLUGS } from 'data/map/dataviews'
import {
  fetchDatasetByIdThunk,
  fetchDatasetsByIdsThunk,
  selectDatasetById,
} from 'features/_map/datasets/datasets.slice'
import type { VesselInstanceDatasets } from 'features/_map/datasets/datasets.utils'
import { fetchDataviewsByIdsThunk } from 'features/_map/dataviews/dataviews.slice'
import { selectVesselTemplateDataviews } from 'features/_map/dataviews/selectors/dataviews.static.selectors'
import { selectIsGuestUser } from 'features/_user/selectors/user.selectors'
import { logoutUserThunk } from 'features/_user/user.slice'
import { getVesselIdentities, getVesselProperty } from 'features/_vessels/vessel/vessel.utils'
import { selectResources } from 'features/data/resources/resources.slice'
import { workspaceTabClicked } from 'features/nav/nav.actions'
import type { RootState } from 'reducers'
import { AsyncReducerStatus } from 'utils/async-slice'

export type VesselDataIdentity = (SelfReportedInfo | VesselRegistryInfo) & {
  identitySource: VesselIdentitySourceEnum
  combinedSourcesInfo?: VesselCombinedSourcesInfo
  positionsCounter?: number
  dataset?: string
  geartypes?: GearType[]
  shiptypes?: VesselType[]
  registrySource?: string
  hasComplianceInfo?: boolean
  extraFields?: RegistryExtraFields[]
}
// Merges and plain all the identities of a vessel
export type IdentityVesselData = {
  id: string
  identities: VesselDataIdentity[]
  dataset: Dataset
  datasetId: string
} & VesselInstanceDatasets &
  Pick<
    IdentityVessel,
    | 'registryOwners'
    | 'registryPublicAuthorizations'
    | 'matchCriteria'
    | 'combinedSourcesInfo'
    | 'operator'
    | 'recordId'
  >

type VesselInfoEntry = {
  status: AsyncReducerStatus
  refreshStatus: AsyncReducerStatus
  info: IdentityVesselData | null
  events: ApiEvent[] | null
  error: ParsedAPIError | null
}

type VesselInfoState = Record<string, VesselInfoEntry>

type VesselState = {
  fitBoundsOnLoad: boolean
  printMode: boolean
  data: VesselInfoState
  eventId: string | null
  eventType: EventType | null
  voyage: number | null
}

const initialState: VesselState = {
  fitBoundsOnLoad: true,
  printMode: false,
  data: {},
  eventId: null,
  eventType: null,
  voyage: null,
}

type VesselSliceState = { vessel: VesselState }

type FetchVesselThunkParams = {
  vesselId: string
  datasetId: string
  includeRelatedIdentities?: boolean
  isRefresh?: boolean
}
export const fetchVesselInfoThunk = createAsyncThunk(
  'vessel/fetchInfo',
  async (
    {
      vesselId,
      datasetId,
      includeRelatedIdentities,
    }: FetchVesselThunkParams = {} as FetchVesselThunkParams,
    { dispatch, rejectWithValue, getState }
  ) => {
    try {
      const { getVesselDataviewInstance, getVesselInfoDataviewInstanceDatasetConfig } =
        await import('features/_map/dataviews/dataviews.utils')
      const state = getState() as any
      const guestUser = selectIsGuestUser(state)
      const resources = selectResources(state)
      const vesselTemplateDataviews = selectVesselTemplateDataviews(state)
      let dataset = selectDatasetById(datasetId)(state)
      if (!dataset) {
        const action = await dispatch(fetchDatasetByIdThunk({ id: datasetId }))
        if (!fetchDatasetByIdThunk.fulfilled.match(action)) {
          return rejectWithValue(action.payload)
        }
        dataset = action.payload as Dataset
      }

      // Datasets and dataview needed to mock follow the structure of the map and resolve the generators
      dispatch(fetchDataviewsByIdsThunk(PROFILE_DATAVIEW_SLUGS))
      const trackDatasetId = getRelatedDatasetByType(dataset, DatasetTypes.Tracks)?.id || ''
      const eventsDatasetsId =
        getRelatedDatasetsByType(dataset, DatasetTypes.Events)?.map((d) => d.id) || []
      // When coming from workspace url datasets are already loaded so no need to fetch again
      const datasetsToFetch = [trackDatasetId, ...eventsDatasetsId].flatMap((id) => {
        return selectDatasetById(id)(state) ? [] : [id]
      })
      // Awaited before returning: in SSR the store is dehydrated once this thunk resolves, so a
      // fire-and-forget fetch ships without the track dataset and the client never requests it
      const datasetsPromise = dispatch(fetchDatasetsByIdsThunk({ ids: datasetsToFetch }))

      const datasetConfig = getVesselInfoDataviewInstanceDatasetConfig(
        vesselId,
        {
          info: dataset.id,
        },
        includeRelatedIdentities
      )
      if (guestUser) {
        // This changes the order of the query params to avoid the cache
        datasetConfig.query?.push(CACHE_FALSE_PARAM)
      }
      const url = resolveEndpoint(dataset, datasetConfig)

      if (!url) {
        return rejectWithValue({ message: 'Error resolving endpoint' })
      }

      const vessel = resources[url]?.data
        ? (resources[url].data as IdentityVessel)
        : await GFWAPI.fetch<IdentityVessel>(url, {
            cache: 'reload',
          })

      const dataviewId = getVesselDataviewInstance({
        vessel: { id: vesselId },
        datasets: {},
        dataviewTemplates: vesselTemplateDataviews,
      })?.id
      if (!dataviewId) {
        return rejectWithValue({ message: 'Error getting dataview id' })
      }
      const resource: Resource = {
        url: resolveEndpoint(dataset, datasetConfig) as string,
        dataset: dataset,
        datasetConfig,
        dataviewId,
        data: vessel,
        status: ResourceStatus.Finished,
      }
      dispatch(setResource(resource))

      const identities = getVesselIdentities(vessel)
      await datasetsPromise
      return {
        id: getVesselProperty(vessel, 'id'),
        dataset: dataset,
        datasetId: dataset?.id,
        combinedSourcesInfo: vessel?.combinedSourcesInfo,
        registryOwners: vessel?.registryOwners,
        registryPublicAuthorizations: vessel?.registryPublicAuthorizations,
        info: datasetId,
        track: trackDatasetId,
        events: eventsDatasetsId,
        identities,
      } as IdentityVesselData
    } catch (e: any) {
      console.warn(e)
      return rejectWithValue(parseAPIError(e))
    }
  },
  {
    condition: (params, { getState }) => {
      const { vessel } = getState() as VesselSliceState
      const entry = vessel.data?.[params?.vesselId as string]
      if (params?.isRefresh) {
        return entry?.refreshStatus !== AsyncReducerStatus.Loading
      }
      return entry?.status !== AsyncReducerStatus.Loading
    },
  }
)

const vesselSlice = createSlice({
  name: 'vessel',
  initialState,
  reducers: {
    setVesselFitBoundsOnLoad: (state, action: PayloadAction<boolean>) => {
      state.fitBoundsOnLoad = action.payload
    },
    setVesselEventId: (state, action: PayloadAction<string | null>) => {
      state.eventId = action.payload
    },
    setVesselVoyage: (state, action: PayloadAction<number | null>) => {
      state.voyage = action.payload
    },
    setVesselEventType: (state, action: PayloadAction<EventType | null>) => {
      state.eventType = action.payload
    },
    setVesselEvents: (state, action: PayloadAction<{ vesselId: string; events: ApiEvent[] }>) => {
      const { vesselId, events } = action.payload || {}
      if (!state.data[vesselId]) {
        state.data[vesselId] = castDraft({
          status: AsyncReducerStatus.Idle,
          refreshStatus: AsyncReducerStatus.Idle,
          info: null,
          error: null,
          events: [],
        })
      }
      state.data[vesselId].events = events
    },
    setVesselPrintMode: (state, action: PayloadAction<boolean>) => {
      state.printMode = action.payload
    },
    resetVesselState: (state) => {
      return { ...initialState, data: state.data }
    },
    resetVesselData: (state) => {
      state.data = {}
    },
  },
  extraReducers: (builder) => {
    // Nav inversion: MainNav dispatches one leaf action instead of importing this slice.
    builder.addCase(workspaceTabClicked, (state) => {
      state.eventId = null
    })
    builder.addCase(logoutUserThunk.fulfilled, (state) => {
      state.data = {}
    })
    builder.addCase(fetchVesselInfoThunk.pending, (state, action) => {
      const vesselId = action.meta?.arg?.vesselId as string
      const isRefresh = action.meta?.arg?.isRefresh
      if (isRefresh) {
        if (!state.data[vesselId]) {
          state.data[vesselId] = castDraft({
            status: AsyncReducerStatus.Idle,
            refreshStatus: AsyncReducerStatus.Idle,
            info: null,
            error: null,
            events: [],
          })
        }
        state.data[vesselId].refreshStatus = AsyncReducerStatus.Loading
      } else {
        state.data[vesselId] = {
          status: AsyncReducerStatus.Loading,
          refreshStatus: AsyncReducerStatus.Idle,
          info: null,
          error: null,
          events: state.data?.[vesselId]?.events || [],
        }
      }
    })
    builder.addCase(fetchVesselInfoThunk.fulfilled, (state, action) => {
      const vesselId = action.meta?.arg?.vesselId as string
      const isRefresh = action.meta?.arg?.isRefresh
      state.data[vesselId].status = AsyncReducerStatus.Finished
      state.data[vesselId].refreshStatus = isRefresh
        ? AsyncReducerStatus.Finished
        : AsyncReducerStatus.Idle
      state.data[vesselId].info = castDraft({
        ...action.payload,
        id: vesselId,
      })
    })
    builder.addCase(fetchVesselInfoThunk.rejected, (state, action) => {
      const vesselId = action.meta?.arg?.vesselId as string
      const isRefresh = action.meta?.arg?.isRefresh
      if (state.data[vesselId]) {
        if (isRefresh) {
          state.data[vesselId].refreshStatus =
            action.error.message === 'Aborted' ? AsyncReducerStatus.Idle : AsyncReducerStatus.Error
        } else {
          if (action.error.message === 'Aborted') {
            state.data[vesselId].status = AsyncReducerStatus.Idle
          } else {
            state.data[vesselId].status = AsyncReducerStatus.Error
            state.data[vesselId].error = action.payload as ParsedAPIError
          }
        }
      }
    })
  },
})

export const {
  resetVesselData,
  resetVesselState,
  setVesselEventId,
  setVesselEvents,
  setVesselEventType,
  setVesselFitBoundsOnLoad,
  setVesselPrintMode,
  setVesselVoyage,
} = vesselSlice.actions

export const selectVesselSlice = (state: RootState) => state.vessel
export const selectVesselEventId = (state: RootState) => state.vessel.eventId
export const selectVesselEventType = (state: RootState) => state.vessel.eventType
export const selectVesselVoyage = (state: RootState) => state.vessel.voyage

export default vesselSlice.reducer

import { defaultState } from 'test/utils/store'
import { describe, expect, it } from 'vitest'

import type { Dataset } from '@globalfishingwatch/api-types'
import { DataviewCategory } from '@globalfishingwatch/api-types'

import { selectVGRDataviewInstancesInjected } from 'features/_map/dataviews/selectors/dataviews.injected.selectors'
import { VESSEL_GROUP_REPORT } from 'router/routes'
import { makeStore } from 'store'

import {
  getVesselGroupActivityFilters,
  VESSEL_GROUP_FISHING_ACTIVITY_ID,
  VESSEL_GROUP_PRESENCE_ACTIVITY_ID,
} from './vessel-group-report.dataviews'

const GROUP_ID = 'group-1-public'
const IDENTITY_DATASET = 'public-global-vessel-identity:v5.0'
const LAYER = {
  id: 'vessel-group-123',
  category: DataviewCategory.VesselGroups,
  dataviewId: 'presence-activity-v-5',
  config: {
    filters: { 'vessel-groups': [GROUP_ID], flag: ['ESP'], speed_range: ['<2'] },
    filterOperators: { flag: 'exclude' },
  },
}

const getActivityConfig = (id: string, dataviewInstances: any[]) => {
  const store = makeStore({
    ...defaultState,
    vesselGroupReport: {
      status: 'finished',
      vesselGroup: {
        id: GROUP_ID,
        vessels: [{ vesselId: 'vessel-1', dataset: IDENTITY_DATASET }],
        vesselsSummary: { datasets: [IDENTITY_DATASET] },
      },
    },
    location: {
      ...defaultState.location,
      type: VESSEL_GROUP_REPORT,
      payload: { vesselGroupId: GROUP_ID },
      query: { ...defaultState.location.query, reportCategory: 'activity', dataviewInstances },
    },
  } as unknown as typeof defaultState)
  return selectVGRDataviewInstancesInjected(store.getState())?.find((d) => d.id === id)?.config
}

describe('activity filters of the vessel group report', () => {
  it('presence starts with the filters of the layer', () => {
    const config = getActivityConfig(VESSEL_GROUP_PRESENCE_ACTIVITY_ID, [LAYER])
    expect(config?.filters).toEqual(LAYER.config.filters)
    expect(config?.filterOperators).toEqual({ flag: 'exclude' })
  })

  it('fishing only takes the filters it supports', () => {
    const config = getActivityConfig(VESSEL_GROUP_FISHING_ACTIVITY_ID, [LAYER])
    expect(config?.filters).toEqual({ 'vessel-groups': [GROUP_ID], flag: ['ESP'] })
  })

  it('keeps the changes made within the report', () => {
    const filters = { 'vessel-groups': [GROUP_ID], flag: ['ESP'], speed_range: '' }
    const override = { id: VESSEL_GROUP_PRESENCE_ACTIVITY_ID, config: { filters } }
    const presence = getActivityConfig(VESSEL_GROUP_PRESENCE_ACTIVITY_ID, [override, LAYER])
    expect(presence?.filters).toEqual(filters)
    // The override is not the vessel group layer, the fishing filters still come from the layer
    const fishingOverride = {
      id: VESSEL_GROUP_PRESENCE_ACTIVITY_ID,
      config: { filters: { 'vessel-groups': [GROUP_ID] } },
    }
    const fishing = getActivityConfig(VESSEL_GROUP_FISHING_ACTIVITY_ID, [fishingOverride, LAYER])
    expect(fishing?.filters?.flag).toEqual(['ESP'])
  })

  it('needs the filter in every dataset', () => {
    const getDataset = (id: string, filters: string[]) =>
      ({
        id,
        filters: { fourwings: filters.map((id) => ({ id, enabled: true })) },
      }) as unknown as Dataset
    const datasets = [getDataset('ais', ['flag', 'geartype']), getDataset('vms', ['flag'])]
    const config = { filters: { flag: ['ESP'], geartype: ['trawlers'] } }
    expect(getVesselGroupActivityFilters(config, ['ais', 'vms'], datasets).filters).toEqual({
      flag: ['ESP'],
    })
    expect(getVesselGroupActivityFilters(config, ['unknown'], datasets).filters).toEqual({})
  })
})

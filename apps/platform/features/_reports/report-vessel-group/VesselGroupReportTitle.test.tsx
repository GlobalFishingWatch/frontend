import { renderComponent } from 'test/componentTestUtils'
import { defaultState } from 'test/utils/store'
import { describe, expect, it } from 'vitest'

import { DataviewCategory } from '@globalfishingwatch/api-types'

import { ReportCategory } from 'features/_reports/reports.types'
import { VESSEL_GROUP_REPORT } from 'router/routes'
import { makeStore } from 'store'
import { AsyncReducerStatus } from 'utils/async-slice'

import VesselGroupReportTitle from './VesselGroupReportTitle'

const GROUP_ID = 'group-1-public'
const VESSEL = {
  vesselId: 'vessel-1',
  dataset: 'public-global-vessel-identity:v5.0',
  identity: {
    dataset: 'public-global-vessel-identity:v5.0',
    selfReportedInfo: [
      {
        id: 'vessel-1',
        flag: 'ESP',
        transmissionDateFrom: '2020-01-01T00:00:00Z',
        transmissionDateTo: '2024-01-01T00:00:00Z',
      },
    ],
    registryInfo: [],
  },
}

const renderTitle = async (reportCategory: ReportCategory) => {
  const group = { id: GROUP_ID, name: 'My group', ownerType: 'user', vessels: [VESSEL] }
  const store = makeStore({
    ...defaultState,
    vesselGroupReport: { status: AsyncReducerStatus.Finished, vesselGroup: group, error: null },
    location: {
      ...defaultState.location,
      type: VESSEL_GROUP_REPORT,
      payload: { vesselGroupId: GROUP_ID },
      query: {
        ...defaultState.location.query,
        reportCategory,
        dataviewInstances: [
          {
            id: 'vessel-group-123',
            category: DataviewCategory.VesselGroups,
            dataviewId: 'presence-activity-v-5',
            config: {
              visible: true,
              datasets: ['public-global-presence:v5.0'],
              filters: { 'vessel-groups': [GROUP_ID], speed_range: ['<2'] },
            },
          },
        ],
      },
    },
  } as unknown as typeof defaultState)
  const screen = await renderComponent(<VesselGroupReportTitle />, { store })
  await expect.element(screen.getByText('My group')).toBeInTheDocument()
  return screen
}

describe('vessel group report title', () => {
  it('shows the filters of the layer', async () => {
    const screen = await renderTitle(ReportCategory.VesselGroup)
    await expect.element(screen.getByText('<2')).toBeInTheDocument()
  })

  it('hides them in the sections that do not use the layer', async () => {
    const screen = await renderTitle(ReportCategory.Activity)
    expect(screen.getByText('<2').elements()).toHaveLength(0)
  })
})

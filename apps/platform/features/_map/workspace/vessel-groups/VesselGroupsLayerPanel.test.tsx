import { renderComponent } from 'test/componentTestUtils'
import { defaultState } from 'test/utils/store'
import { describe, expect, it } from 'vitest'

import { DataviewCategory } from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'

import { getFiltersInDataview } from 'features/_map/dataviews/dataviews.filters'
import { selectAllDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import { SCROLL_CONTAINER_DOM_ID } from 'features/_map/sidebar/sidebar.utils'
import { VESSEL_GROUP_REPORT } from 'router/routes'
import { makeStore } from 'store'

import LayerFilters from '../shared/LayerFilters'

import VesselGroupLayerPanel from './VesselGroupsLayerPanel'

const GROUP_ID = 'group-1-public'
const LAYER_ID = 'vessel-group-123'
const LAYER = {
  id: LAYER_ID,
  category: DataviewCategory.VesselGroups,
  dataviewId: 'presence-activity-v-5',
  config: {
    visible: true,
    datasets: ['public-global-presence:v5.0'],
    filters: { 'vessel-groups': [GROUP_ID], flag: ['ESP'] },
    filterOperators: { flag: 'exclude' },
  },
}

const getStore = (location = {}, layer: any = LAYER) =>
  makeStore({
    ...defaultState,
    vesselGroups: {
      ...defaultState.vesselGroups,
      ids: [GROUP_ID],
      entities: { [GROUP_ID]: { id: GROUP_ID, name: 'My group', vessels: [] } },
    },
    location: {
      ...defaultState.location,
      ...location,
      query: { ...defaultState.location.query, dataviewInstances: [layer] },
    },
  } as unknown as typeof defaultState)

const getLayer = (store: ReturnType<typeof makeStore>, id = LAYER_ID) =>
  selectAllDataviewInstancesResolved(store.getState())!.find(
    (d) => d.id === id
  ) as UrlDataviewInstance

// The filters popup is positioned inside the sidebar scroll container
const renderPanel = (store: ReturnType<typeof makeStore>) =>
  renderComponent(
    <div id={SCROLL_CONTAINER_DOM_ID}>
      <VesselGroupLayerPanel dataview={getLayer(store)} />
    </div>,
    { store }
  )

describe('vessel group layer filters', () => {
  it('offers the presence filters except the vessel group itself', () => {
    const ids = getFiltersInDataview(getLayer(getStore())).filtersAllowed.map(({ id }) => id)
    expect(ids).toContain('flag')
    expect(ids).toContain('vessel_type')
    expect(ids).not.toContain('vessel-groups')
  })

  it('keeps the vessel group when a filter is removed', async () => {
    const store = getStore()
    const screen = await renderPanel(store)
    const tag = screen.getByText('Spain')
    await expect.element(tag).toBeInTheDocument()
    // Only visible on hover
    screen
      .getByLabelText('Remove Spain')
      .element()
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))

    await expect
      .poll(
        () => (screen.router.state.location.search as any).dataviewInstances?.[0]?.config.filters
      )
      .toEqual({ 'vessel-groups': [GROUP_ID], flag: '' })
  })

  it('opens and closes the filters', async () => {
    const store = getStore()
    const screen = await renderPanel(store)
    screen
      .getByTestId(`vessel-group-layer-panel-btn-filter-${LAYER_ID}`)
      .element()
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const confirmButton = screen.getByTestId('confirm-filters-button')
    await expect.element(confirmButton).toBeVisible()
    await confirmButton.click()
    await expect.element(confirmButton).not.toBeInTheDocument()
  })

  it('hides the histogram and the filters that depend on the sources', async () => {
    // Loaded on demand, without waiting for it the histogram would never be there
    await import('features/_map/workspace/environmental/HistogramRangeFilter')
    const store = getStore()
    const dataview = getLayer(store)
    expect(getFiltersInDataview(dataview).filtersDisabled.length).toBeGreaterThan(0)
    const screen = await renderComponent(<LayerFilters dataview={dataview} />, { store })
    await expect.element(screen.getByTestId('confirm-filters-button')).toBeVisible()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(screen.getByTestId('histogram-range-filter-placeholder').query()).toBeNull()
    expect(screen.getByText(/depending on the sources selected/).query()).toBeNull()
  })

  it('applies to the map and to the vessel group report', () => {
    const report = { type: VESSEL_GROUP_REPORT, payload: { vesselGroupId: GROUP_ID } }
    ;[getStore(), getStore(report)].forEach((store) => {
      const { config } = getLayer(store)
      expect(config!['vessel-groups']).toBe(GROUP_ID)
      expect(config!.filter).toContain('ESP')
    })
  })
})

import { renderComponent } from 'test/componentTestUtils'
import { get, json, mockApi } from 'test/utils/network/mock-network'
import { defaultState } from 'test/utils/store'
import { beforeEach, describe, expect, it } from 'vitest'

import { EventTypes } from '@globalfishingwatch/api-types'

import { selectVesselEventId, selectVesselEventType } from 'features/_vessels/vessel/vessel.slice'
import { makeStore } from 'store'
import type { VisibleEvents } from 'types'

import VesselGroupReportInsightVesselEvents from './VGRInsightVesselEvents'

const FISHING_EVENT = {
  id: 'event-1.1',
  type: EventTypes.Fishing,
  start: '2024-01-01T00:00:00.000Z',
  end: '2024-01-01T05:00:00.000Z',
  position: { lat: 0, lon: 0 },
  regions: { rfmo: [] },
  vessel: { id: 'vessel-1' },
}

const renderEvents = async (visibleEvents: VisibleEvents, vesselDatasetId?: string) => {
  const store = makeStore({
    ...defaultState,
    location: {
      ...defaultState.location,
      query: { ...defaultState.location.query, visibleEvents },
    },
  } as typeof defaultState)
  const screen = await renderComponent(
    <VesselGroupReportInsightVesselEvents
      ids={[FISHING_EVENT.id]}
      vesselId="vessel-1"
      datasetId="public-global-fishing-events:v4.0"
      vesselDatasetId={vesselDatasetId}
      start="2024-01-01"
      end="2024-02-01"
    />,
    { store }
  )
  await expect
    .element(screen.getByRole('listitem').or(screen.getByRole('button')).first())
    .toBeInTheDocument()
  return { store, links: screen.container.querySelectorAll('a') }
}

const getSearch = (link: HTMLAnchorElement) => decodeURIComponent(link.getAttribute('href') || '')

describe('vessel group insight events', () => {
  beforeEach(() => {
    mockApi.use(
      get('/v3/datasets/:id/context-layers', json([])),
      get('/v3/events', json({ entries: [FISHING_EVENT], limit: 1, total: 1 }))
    )
  })

  it('links to the profile and selects the event', async () => {
    const { store, links } = await renderEvents('all', 'public-global-vessel-identity:v5.0')
    expect(links).toHaveLength(1)
    expect(getSearch(links[0])).toContain('/vessel/vessel-1?')

    links[0].click()
    await expect.poll(() => selectVesselEventId(store.getState())).toBe('event-1')
    expect(selectVesselEventType(store.getState())).toBe(EventTypes.Fishing)
  })

  it('makes the event type visible when the workspace hides it', async () => {
    const { links } = await renderEvents([EventTypes.Port], 'public-global-vessel-identity:v5.0')
    expect(getSearch(links[0])).toContain('visibleEvents=["port_visit","fishing"]')
  })

  it('has no link without a vessel dataset', async () => {
    const { links } = await renderEvents('all')
    expect(links).toHaveLength(0)
  })
})

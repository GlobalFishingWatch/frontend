import { startTransition } from 'react'
import { renderComponent } from 'test/componentTestUtils'
import { get, json, mockApi } from 'test/utils/network/mock-network'
import { defaultState } from 'test/utils/store'
import { beforeEach, describe, expect, it } from 'vitest'

import type { ApiEvent } from '@globalfishingwatch/api-types'
import { EventTypes } from '@globalfishingwatch/api-types'

import { SCROLL_CONTAINER_DOM_ID } from 'features/_map/sidebar/sidebar.utils'
import ActivityByVoyage from 'features/_vessels/vessel/activity/activity-by-voyage/ActivityByVoyage'
import { useEventActivityToggle } from 'features/_vessels/vessel/activity/event/event-activity.hooks'
import {
  ACTIVITY_CONTAINER_ID,
  useVesselProfileScrollToEvent,
} from 'features/_vessels/vessel/activity/event/event-scroll.hooks'
import type { ActivityEvent } from 'features/_vessels/vessel/activity/vessels-activity.selectors'
import { setVesselEvents } from 'features/_vessels/vessel/vessel.slice'
import { makeStore } from 'store'

const VESSEL_ID = 'vessel-1'
const DAY = 24 * 60 * 60 * 1000
const FIRST_DAY = Date.UTC(2024, 0, 1)
// A port visit every 20 days, the rest are encounters
const EVENTS = Array.from({ length: 80 }, (_, i) => {
  const isPort = i % 20 === 0
  return {
    id: `event-${i}.1`,
    type: isPort ? EventTypes.Port : EventTypes.Encounter,
    start: FIRST_DAY + i * DAY,
    end: FIRST_DAY + i * DAY + DAY / 2,
    position: { lat: 0, lon: 0 },
    regions: { rfmo: [] },
    vessel: { id: VESSEL_ID },
    ...(isPort
      ? { port_visit: { intermediateAnchorage: { id: 'port', name: 'port', flag: 'ESP' } } }
      : { encounter: { vessel: { id: 'other', name: 'other', flag: 'ESP' } } }),
  }
}) as unknown as ApiEvent[]

// Same calls as handleVesselEventInteraction in map-interactions.hooks
const MapEvent = ({ id }: { id: string }) => {
  const setEventGroup = useEventActivityToggle()[1]
  const scrollToEvent = useVesselProfileScrollToEvent()
  return (
    <button
      data-testid={id}
      onClick={() => {
        const eventType = setEventGroup({ id, type: EventTypes.Encounter } as ActivityEvent)
        startTransition(() => scrollToEvent({ eventId: id, eventType }))
      }}
    >
      {id}
    </button>
  )
}

const renderVoyages = async (eventId: string) => {
  const store = makeStore({
    ...defaultState,
    location: {
      ...defaultState.location,
      payload: { ...defaultState.location.payload, vesselId: VESSEL_ID },
      query: {
        ...defaultState.location.query,
        start: '2024-01-01T00:00:00.000Z',
        end: '2024-12-31T00:00:00.000Z',
        visibleEvents: 'all',
        vesselActivityMode: 'voyage',
      },
    },
  } as typeof defaultState)
  store.dispatch(setVesselEvents({ vesselId: VESSEL_ID, events: EVENTS }))
  return renderComponent(
    <div>
      <MapEvent id={eventId} />
      <div id={SCROLL_CONTAINER_DOM_ID} style={{ height: 500, overflow: 'auto' }}>
        <div style={{ height: 700 }}>profile header</div>
        <div id={ACTIVITY_CONTAINER_ID}>
          <ActivityByVoyage />
        </div>
      </div>
    </div>,
    { store }
  )
}

const getScrollTop = () => document.getElementById(SCROLL_CONTAINER_DOM_ID)!.scrollTop

describe('click on an event of the map with the activity grouped by voyages', () => {
  beforeEach(() => {
    mockApi.use(get('/v3/datasets/:id/context-layers', json([])))
  })

  // Voyages are numbered from the newest one, which has the events after the last port visit
  it.each([
    ['of the vessel', 'event-50.1'],
    ['of the other vessel of the encounter', 'event-50.2'],
  ])('opens the voyage and scrolls to an event %s', async (_, id) => {
    const { store, getByTestId } = await renderVoyages(id)
    await getByTestId(id).click()
    await expect.poll(() => store.getState().vessel.voyage).toBe(2)
    // The top of the activity is at 700
    await expect.poll(getScrollTop, { timeout: 5000 }).toBeGreaterThan(1200)
  })
})

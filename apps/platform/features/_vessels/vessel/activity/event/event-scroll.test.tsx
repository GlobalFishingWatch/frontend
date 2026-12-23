import { renderComponent } from 'test/componentTestUtils'
import { get, json, mockApi } from 'test/utils/network/mock-network'
import { defaultState } from 'test/utils/store'
import { beforeEach, describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'

import type { ApiEvent } from '@globalfishingwatch/api-types'
import { EventTypes } from '@globalfishingwatch/api-types'

import { SCROLL_CONTAINER_DOM_ID } from 'features/_map/sidebar/sidebar.utils'
import {
  selectHighlightedEvents,
  setHighlightedEvents,
  setSelectedHighlightedEvent,
} from 'features/_map/timebar/timebar.slice'
import ActivityByType from 'features/_vessels/vessel/activity/activity-by-type/ActivityByType'
import ActivityByVoyage from 'features/_vessels/vessel/activity/activity-by-voyage/ActivityByVoyage'
import { useResetHighlightedEventsOnUnmount } from 'features/_vessels/vessel/activity/event/event-scroll.hooks'
import {
  setVesselEventId,
  setVesselEvents,
  setVesselEventType,
} from 'features/_vessels/vessel/vessel.slice'
import type { VesselProfileActivityMode } from 'features/_vessels/vessel/vessel.types'
import { makeStore } from 'store'

const VESSEL_ID = 'vessel-1'
const DAY = 24 * 60 * 60 * 1000
const FIRST_DAY = Date.UTC(2024, 0, 1)
// The profile lists the newest event first, so event-10 is the 30th row
const EVENTS = Array.from({ length: 40 }, (_, i) => ({
  id: `event-${i}.1`,
  type: EventTypes.Loitering,
  start: FIRST_DAY + i * DAY,
  end: FIRST_DAY + i * DAY + DAY / 2,
  position: { lat: 0, lon: 0 },
  regions: { rfmo: [] },
  vessel: { id: VESSEL_ID },
})) as unknown as ApiEvent[]

const renderActivity = async (vesselActivityMode: VesselProfileActivityMode) => {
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
        vesselActivityMode,
      },
    },
  } as typeof defaultState)
  store.dispatch(setVesselEvents({ vesselId: VESSEL_ID, events: EVENTS }))
  await renderComponent(
    <div id={SCROLL_CONTAINER_DOM_ID} style={{ height: 500, overflow: 'auto' }}>
      {vesselActivityMode === 'voyage' ? <ActivityByVoyage /> : <ActivityByType />}
    </div>,
    { store }
  )
  return store
}

const getScrollTop = () => document.getElementById(SCROLL_CONTAINER_DOM_ID)?.scrollTop
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Following a vessel link only sets the event id and type in the store, so the tests dispatch them.
// Each one reproduces a case where the profile did not scroll to the event, except the last one
describe('scroll to the event of a vessel link', () => {
  beforeEach(() => {
    // Region names of the event descriptions
    mockApi.use(get('/v3/datasets/:id/context-layers', json([])))
  })

  it('scrolls when the event arrives after its list is already open', async () => {
    const store = await renderActivity('type')
    store.dispatch(setVesselEventType(EventTypes.Loitering))
    await wait(300)
    expect(getScrollTop()).toBe(0)

    store.dispatch(setVesselEventId('event-10'))
    await expect.poll(getScrollTop, { timeout: 5000 }).toBeGreaterThan(2000)
  })

  it('keeps the event while its list is not ready', async () => {
    const store = await renderActivity('type')
    store.dispatch(setVesselEventId('event-10'))
    await wait(1500)
    store.dispatch(setVesselEventType(EventTypes.Loitering))
    await expect.poll(getScrollTop, { timeout: 5000 }).toBeGreaterThan(2000)
  })

  it('opens the voyage of the event', async () => {
    const store = await renderActivity('voyage')
    store.dispatch(setVesselEventId('event-10'))
    await expect.poll(getScrollTop, { timeout: 5000 }).toBeGreaterThan(2000)
  })

  it('does not reopen a voyage that the user collapses', async () => {
    const store = await renderActivity('voyage')
    store.dispatch(setVesselEventId('event-10'))
    await expect.poll(() => store.getState().vessel.voyage, { timeout: 5000 }).toBe(1)
    await expect.poll(getScrollTop, { timeout: 5000 }).toBeGreaterThan(2000)
    document.getElementById(SCROLL_CONTAINER_DOM_ID)!.scrollTop = 0
    await wait(100)
    await page.getByText(/^40 /).first().click()
    await wait(1500)
    expect(store.getState().vessel.voyage).toBeNull()
  })
})

const ProfileWithReset = () => {
  useResetHighlightedEventsOnUnmount()
  return null
}

describe('close the vessel profile', () => {
  it('clears the selected and hovered events', async () => {
    const store = makeStore(defaultState)
    const { unmount } = await renderComponent(<ProfileWithReset />, { store })
    store.dispatch(setSelectedHighlightedEvent('event-1'))
    store.dispatch(setHighlightedEvents(['event-2']))
    expect(selectHighlightedEvents(store.getState())).toEqual(['event-1', 'event-2'])

    await unmount()
    expect(selectHighlightedEvents(store.getState())).toEqual([])
  })
})

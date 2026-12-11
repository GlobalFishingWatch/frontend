import { createStore as createJotaiStore } from 'jotai'
import { render } from 'test/appTestUtils'
import { GABU_REEFER_VIEWER_COORDS, openMapPopupAt, waitForVesselTrackReady } from 'test/utils/map'
import { navigateToVesselSearch } from 'test/utils/navigation/navigateToVesselSearch'
import { defaultState } from 'test/utils/store'
import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'

import { ROUTE_PATHS } from '@platform/config/routes'

import { makeStore } from 'store'

describe('Vessel search', async () => {
  it('can search for a vessel and see it on the map', async () => {
    const store = makeStore(defaultState)
    const jotaiStore = createJotaiStore()

    // Vessel tracks are only drawn for logged-in users (vesselTracksAndEventsAllowed: !guestUser)
    const { getByTestId, router } = await render({
      store,
      jotaiStore,
      authenticated: true,
    })
    await router.navigate(navigateToVesselSearch())

    await userEvent.type(getByTestId('search-vessels-basic-input'), 'Gabu Reefer')
    await userEvent.click(getByTestId('link-vessel-profile'))

    await waitForVesselTrackReady(jotaiStore)
    await openMapPopupAt({
      jotaiStore,
      router,
      longitude: GABU_REEFER_VIEWER_COORDS[0],
      latitude: GABU_REEFER_VIEWER_COORDS[1],
    })

    await expect
      .element(getByTestId('map-popup-wrapper').getByText('Gabu Reefer').first())
      .toBeVisible()
  }, 60000)

  it('preserves vessel search value when navigating away and back', async () => {
    const store = makeStore(defaultState)

    const { getByTestId, router } = await render({
      store,
    })
    await router.navigate(navigateToVesselSearch())
    await userEvent.type(getByTestId('search-vessels-basic-input'), 'Gabu Reefer')
    await expect
      .poll(() => store.getState().location.query.query, { timeout: 5000 })
      .toBe('Gabu Reefer')
    await router.navigate({
      to: ROUTE_PATHS.WORKSPACE,
      params: {
        category: 'fishing-activity',
        workspaceId: 'default-public',
      },
      search: store.getState().location.query,
    })
    await router.navigate(navigateToVesselSearch({ query: 'Gabu Reefer' }))

    await expect
      .poll(() => (getByTestId('search-vessels-basic-input').element() as HTMLInputElement).value, {
        timeout: 10000,
      })
      .toBe('Gabu Reefer')
  })

  it('can select a vessel already pinned in the workspace', async () => {
    const store = makeStore(defaultState)

    const { getByTestId, router } = await render({
      store,
      authenticated: true,
    })
    await router.navigate(navigateToVesselSearch())
    await userEvent.type(getByTestId('search-vessels-basic-input'), 'Gabu Reefer')
    await userEvent.click(getByTestId('search-vessels-option-selection-0'))
    await userEvent.click(getByTestId('search-vessels-add-vessel'))

    await expect
      .poll(() => store.getState().location.query.dataviewInstances?.length ?? 0)
      .toBeGreaterThan(0)
    const { dataviewInstances } = store.getState().location.query

    await router.navigate(navigateToVesselSearch({ dataviewInstances }))
    await userEvent.type(getByTestId('search-vessels-basic-input'), 'Gabu Reefer')
    await userEvent.click(getByTestId('search-vessels-option-selection-0'))

    // Selected so it can be added to a vessel group, but not added to the map twice
    await expect.poll(() => store.getState().search.selectedVessels.length).toBe(1)
    await userEvent.click(getByTestId('search-vessels-add-vessel'))
    await expect.poll(() => router.state.location.pathname).not.toContain('vessel-search')
    expect(store.getState().location.query.dataviewInstances).toHaveLength(
      dataviewInstances!.length
    )
  }, 60000)

  it('reacts to clearing the search input', async () => {
    const store = makeStore(defaultState)

    const { getByTestId, router } = await render({
      store,
    })
    await router.navigate(navigateToVesselSearch())
    const searchVesselInput = getByTestId('search-vessels-basic-input')
    await userEvent.type(searchVesselInput, 'Gabu Reefer')

    await expect.element(getByTestId('link-vessel-profile')).toBeVisible()

    await userEvent.clear(searchVesselInput)

    await expect.element(getByTestId('link-vessel-profile')).not.toBeInTheDocument()
  })
})

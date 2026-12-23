import { render } from 'test/appTestUtils'
import { navigateToWorkspace01 } from 'test/utils/navigation/navigateToWorkspace01'
import { get, mockApi, status } from 'test/utils/network/mock-network'
import { defaultState } from 'test/utils/store'
import { describe, expect, it } from 'vitest'

import { selectTimeRange } from 'features/_map/workspace/selectors/app.timebar.selectors'
import { makeStore } from 'store'
import type { QueryParams } from 'types'

const TIME_RANGE_FIX = 'url-time-range-fix'

const makeStoreWithQuery = (query: QueryParams) =>
  makeStore({
    ...defaultState,
    location: {
      ...defaultState.location,
      query: { ...defaultState.location.query, ...query },
    },
  } as typeof defaultState)

describe('Workspace links with problems', () => {
  it('blocks until the user fixes dates in the wrong order', async () => {
    const store = makeStoreWithQuery({
      start: '2025-07-01T00:00:00.000Z',
      end: '2025-01-01T00:00:00.000Z',
    })
    const { getByTestId, getByText, getByRole, router } = await render({ store })
    const fix = getByTestId(TIME_RANGE_FIX)

    await expect.element(getByText('Jul 1, 2025 - Jan 1, 2025')).toBeVisible()
    await expect.element(getByText(/: Jan 1, 2025 - Jul 1, 2025/)).toBeVisible()
    await expect.element(getByTestId('activity-add-layer-button')).not.toBeInTheDocument()
    await expect.element(getByTestId('timebar-wrapper')).not.toBeInTheDocument()
    expect(document.querySelector('#map')).toBeNull()

    await getByRole('button', { name: /linkTimeRangeFix|Adjust dates/ }).click()
    await expect.element(getByTestId('activity-add-layer-button')).toBeVisible()
    await expect.element(fix).not.toBeInTheDocument()
    await expect.element(getByTestId('timebar-wrapper')).toBeVisible()
    await expect.poll(() => document.querySelector('#map')).not.toBeNull()
    const fixed = { start: '2025-01-01T00:00:00.000Z', end: '2025-07-01T00:00:00.000Z' }
    expect(router.state.location.search).toMatchObject(fixed)
    // The range the reports read
    expect(selectTimeRange(store.getState())).toEqual(fixed)
  })

  it('offers the workspace dates when the ones in the link are not valid', async () => {
    const store = makeStoreWithQuery({ start: 'foo', end: '2025-01-01T00:00:00.000Z' })
    const { getByTestId, getByRole } = await render({ store })

    await expect.element(getByTestId(TIME_RANGE_FIX)).toBeVisible()
    await getByRole('button', { name: /linkTimeRangeFix|Adjust dates/ }).click()
    await expect.element(getByTestId('activity-add-layer-button')).toBeVisible()
  })

  it('does not block dates that only need aligning', async () => {
    const store = makeStoreWithQuery({
      start: '2025-01-15T00:00:00.000Z',
      end: '2025-07-15T00:00:00.000Z',
    })
    const { getByTestId } = await render({ store })

    await expect.element(getByTestId('activity-add-layer-button')).toBeVisible()
    await expect.element(getByTestId(TIME_RANGE_FIX)).not.toBeInTheDocument()
  })

  it('lets the user ignore broken annotations and rulers', async () => {
    const store = makeStoreWithQuery({ linkErrors: ['rulers', 'annotations'] })
    const { getByTestId, getByRole, router } = await render({ store })
    const error = getByTestId('link-error')

    await expect.element(error).toBeVisible()
    await expect.element(getByTestId('activity-add-layer-button')).not.toBeInTheDocument()
    expect(document.querySelector('#map')).toBeNull()

    await getByRole('button', { name: /linkErrorIgnore|Ignore/ }).click()
    await expect.element(getByTestId('activity-add-layer-button')).toBeVisible()
    await expect.element(error).not.toBeInTheDocument()
    await expect.poll(() => document.querySelector('#map')).not.toBeNull()
    expect(router.state.location.search).not.toHaveProperty('linkErrors')
  })

  it('only offers the default workspace when the layers are broken', async () => {
    const store = makeStoreWithQuery({ linkErrors: ['layers', 'rulers'] })
    const { getByTestId, getByRole } = await render({ store })

    await expect.element(getByTestId('link-error')).toBeVisible()
    await expect
      .element(getByRole('link', { name: 'Load default workspace' }))
      .toHaveAttribute('href', '/platform/map')
    await expect
      .element(getByRole('button', { name: /linkErrorIgnore|Ignore/ }))
      .not.toBeInTheDocument()
  })

  it('offers the default workspace when the workspace fails to load', async () => {
    mockApi.use(get('/v3/workspaces/workspace_01-user', status(500, { message: 'Server error' })))
    const store = makeStore(defaultState)
    const { getByText, router } = await render({ store })
    await router.navigate(navigateToWorkspace01())

    await expect.element(getByText(/There was an error loading the workspace/)).toBeVisible()
    await getByText('Load default workspace').click()
    await expect
      .element(getByText(/There was an error loading the workspace/))
      .not.toBeInTheDocument()
    await expect.element(getByText('Load default workspace')).not.toBeInTheDocument()
  })
})

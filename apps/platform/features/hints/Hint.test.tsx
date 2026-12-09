import { renderComponent } from 'test/componentTestUtils'
import { describe, expect, it } from 'vitest'

import { setModalOpen } from 'features/modals/modals.slice'
import { makeStore } from 'store'

import Hint from './Hint'

const hintImage = () => document.querySelector('img[src*="fishingEffortHeatmap"]')

describe('Hint', () => {
  it('should wait for the welcome modal to close before opening a default-opened hint', async () => {
    const store = makeStore()
    store.dispatch(setModalOpen({ id: 'onboarding', open: true }))

    const { getByTestId } = await renderComponent(<Hint id="fishingEffortHeatmap" />, { store })

    await expect.element(getByTestId('hint-button-fishingEffortHeatmap')).toBeInTheDocument()
    expect(hintImage()).toBeNull()

    store.dispatch(setModalOpen({ id: 'onboarding', open: false }))
    await expect.poll(hintImage).not.toBeNull()
  })
})

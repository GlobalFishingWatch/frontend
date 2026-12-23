import { renderComponent } from 'test/componentTestUtils'
import { defaultState } from 'test/utils/store'
import { describe, expect, it } from 'vitest'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { TEMPLATE_VESSEL_DATAVIEW_SLUG } from '@platform/config/map/dataviews'

import { makeStore } from 'store'

import VesselLink from './VesselLink'

const INFO_DATASET = 'public-global-vessel-identity:v5.0'
const TRACK: UrlDataviewInstance = {
  id: 'vessel-aaaa',
  dataviewId: TEMPLATE_VESSEL_DATAVIEW_SLUG,
  config: { info: INFO_DATASET, relatedVesselIds: ['bbbb'], visible: false },
}
// Popups send the template to add the track of the vessel
const POPUP_PROPS = { dataviewTemplateId: 'vessel-track-only-v-5' }

const renderLink = async (
  vesselId: string,
  props: Partial<React.ComponentProps<typeof VesselLink>> = {}
) => {
  const store = makeStore({
    ...defaultState,
    location: {
      ...defaultState.location,
      query: { ...defaultState.location.query, dataviewInstances: [TRACK] },
    },
  } as typeof defaultState)
  const { getByTestId } = await renderComponent(
    <VesselLink vesselId={vesselId} datasetId={INFO_DATASET} testId="link" {...props}>
      vessel
    </VesselLink>,
    { store }
  )
  const link = getByTestId('link')
  await expect.element(link).toBeVisible()
  return decodeURIComponent(link.element().getAttribute('href') || '')
}

describe('VesselLink', () => {
  it('reuses the track on the map that has the vessel as a related identity', async () => {
    const href = await renderLink('bbbb', POPUP_PROPS)
    expect(href).toContain('/vessel/bbbb?')
    expect(href).toContain('vessel-aaaa')
    expect(href).not.toContain('vessel-bbbb')
  })

  it('adds its own track when related identities are excluded', async () => {
    const query = { includeRelatedIdentities: false } as any
    expect(await renderLink('bbbb', { ...POPUP_PROPS, query })).toContain('vessel-bbbb')
  })

  it('adds the track of a vessel that is not on the map', async () => {
    expect(await renderLink('cccc', POPUP_PROPS)).toContain('vessel-cccc')
  })
})

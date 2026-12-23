import { renderComponent } from 'test/componentTestUtils'
import { defaultState } from 'test/utils/store'
import { describe, expect, it } from 'vitest'

import { EventTypes } from '@globalfishingwatch/api-types'
import type { VesselEventPickingObject } from '@globalfishingwatch/deck-layers'

import { makeStore } from 'store'

import VesselEventsTooltipSection from './VesselEventsTooltipSection'

const getEvent = (type: EventTypes, portId = 'esp-vigo', vesselId = 'vessel-1') =>
  ({
    id: 'event-1.1',
    kind: 'vessel-event',
    layerId: 'vessel-1',
    vesselId,
    title: 'vessel',
    color: '#ffffff',
    type,
    start: Date.UTC(2024, 0, 1),
    end: Date.UTC(2024, 0, 2),
    port_visit: { intermediateAnchorage: { id: portId, name: 'VIGO', flag: 'ESP' } },
  }) as unknown as VesselEventPickingObject

const renderPortLinks = async (type: EventTypes, state: Partial<typeof defaultState> = {}) => {
  const { container } = await renderComponent(
    <VesselEventsTooltipSection features={[getEvent(type)]} showFeaturesDetails />,
    { store: makeStore({ ...defaultState, ...state } as typeof defaultState) }
  )
  await expect.poll(() => container.querySelector('p')).toBeTruthy()
  return {
    links: container.querySelectorAll<HTMLAnchorElement>('a[href*="esp-vigo"]'),
    buttons: container.querySelectorAll('button'),
  }
}

describe('port report link of a vessel event tooltip', () => {
  it('links a port visit to its port report', async () => {
    const { links } = await renderPortLinks(EventTypes.Port)
    expect(links).toHaveLength(1)
    expect(decodeURIComponent(links[0].href)).toContain('portsReportName=VIGO')
  })

  it('shares one link between the visits to the same port', async () => {
    const features = [
      getEvent(EventTypes.Port),
      getEvent(EventTypes.Port, 'esp-marin'),
      getEvent(EventTypes.Port),
      getEvent(EventTypes.Port, 'esp-vigo', 'vessel-2'),
    ]
    const { container } = await renderComponent(
      <VesselEventsTooltipSection features={features} showFeaturesDetails />,
      { store: makeStore(defaultState) }
    )
    await expect.poll(() => container.querySelectorAll('p').length).toBe(4)
    expect(container.querySelectorAll('a[href*="/esp-vigo"]')).toHaveLength(1)
    expect(container.querySelectorAll('a[href*="/esp-marin"]')).toHaveLength(1)
  })

  it('is not in other events', async () => {
    const { links } = await renderPortLinks(EventTypes.Fishing)
    expect(links).toHaveLength(0)
  })

  it('leaves no dead button without a workspace', async () => {
    const { links, buttons } = await renderPortLinks(EventTypes.Port, {
      workspace: { ...defaultState.workspace, data: null },
    } as unknown as Partial<typeof defaultState>)
    expect(links).toHaveLength(0)
    expect(buttons).toHaveLength(0)
  })
})

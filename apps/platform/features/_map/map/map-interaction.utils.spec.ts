import { describe, expect, it } from 'vitest'

import type { SliceInteractionEvent } from './map.slice'
import { getEventAnchoredToIcon } from './map-interaction.utils'

const CLICK = { longitude: 10.4, latitude: 20.4 }
const getEvent = (features: unknown[]) => ({ ...CLICK, features }) as SliceInteractionEvent

describe('getEventAnchoredToIcon', () => {
  it('uses the position of a vessel event', () => {
    const event = getEvent([{ kind: 'vessel-event', id: '1', coordinates: [10, 20] }])
    expect(getEventAnchoredToIcon(event)).toEqual({ ...event, longitude: 10, latitude: 20 })
  })

  it('uses the position of an event of a cluster layer', () => {
    const event = getEvent([
      { kind: 'context', id: 'eez' },
      { kind: 'fourwings-cluster', id: '1', geometry: { type: 'Point', coordinates: [11, 21] } },
    ])
    expect(getEventAnchoredToIcon(event)).toEqual({ ...event, longitude: 11, latitude: 21 })
  })

  it('keeps the clicked position without icons', () => {
    const event = getEvent([{ kind: 'fourwings-cell', id: '1' }])
    expect(getEventAnchoredToIcon(event)).toBe(event)
  })
})

import { renderComponent } from 'test/componentTestUtils'
import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'

import { EventTypes } from '@globalfishingwatch/api-types'

import type { VesselEvent } from 'features/_vessels/vessel/vessel.types'
import { makeStore } from 'store'

import Event from './Event'

const EVENT = {
  id: 'event-1',
  type: EventTypes.Loitering,
  start: Date.UTC(2015, 11, 20, 5, 38),
  end: Date.UTC(2015, 11, 26, 16),
  position: { lat: 0, lon: 0 },
  regions: { rfmo: [] },
} as unknown as VesselEvent

// The date wraps at a different width depending on the font, so several widths are checked
const WIDTHS = Array.from({ length: 30 }, (_, i) => 300 + i * 10)

describe('Event', () => {
  it('does not change its height when hovered', async () => {
    await renderComponent(
      <ul>
        {WIDTHS.map((width) => (
          <div key={width} style={{ width }}>
            <Event event={EVENT} testId={`event-${width}`} onMapClick={() => {}} />
          </div>
        ))}
      </ul>,
      { store: makeStore() }
    )
    for (const width of WIDTHS) {
      const row = document.querySelector<HTMLElement>(`[data-test="event-${width}"]`)!
      const height = row.getBoundingClientRect().height
      await userEvent.hover(row)
      expect(getComputedStyle(row.querySelector('button')!).visibility).toBe('visible')
      expect(row.getBoundingClientRect().height, `width ${width}`).toBe(height)
    }
  })
})

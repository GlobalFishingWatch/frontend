import { describe, expect, it } from 'vitest'

import { parseEventsFilters } from './report-events-stats-api'

describe('parseEventsFilters vessel types', () => {
  it('sends the gaps vessel_type filter uppercased, with its operator', () => {
    expect(
      parseEventsFilters({ vessel_type: ['passenger', 'cargo'] }, { vessel_type: 'exclude' })
    ).toEqual({ 'vessel-types': ['PASSENGER', 'CARGO'], 'vessel-types-operator': 'EXCLUDE' })
  })

  it('keeps the type filter of port visits and loitering', () => {
    expect(parseEventsFilters({ type: ['FISHING'] })).toEqual({ 'vessel-types': ['FISHING'] })
  })

  it('sends nothing for an empty filter', () => {
    expect(parseEventsFilters({ vessel_type: '' })).toEqual({})
  })
})

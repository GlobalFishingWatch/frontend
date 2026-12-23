import { describe, expect, it } from 'vitest'

import {
  alignTimeRange,
  getUrlTimeRangeAdjustment,
  getUrlTimeRangeFix,
  parseUrlTimeRange,
} from './timerange-url.utils'

const range = (start: string, end: string) => ({
  start: `${start}T00:00:00.000Z`,
  end: `${end}T00:00:00.000Z`,
})
const AVAILABLE = { start: '2012-01-01T00:00:00.000Z', end: '2026-12-31T23:59:59.999Z' }

describe('parseUrlTimeRange', () => {
  it('reads plain and double-encoded dates', () => {
    const expected = range('2024-01-15', '2024-07-15')
    expect(parseUrlTimeRange('2024-01-15', '2024-07-15')).toEqual(expected)
    expect(
      parseUrlTimeRange(encodeURIComponent(expected.start), encodeURIComponent(expected.end))
    ).toEqual(expected)
  })

  it.each([
    ['foo', '2024-01-01'],
    ['2024-01-01', '%'],
    ['2024-13-01', '2024-01-01'],
    ['2024-01-01', undefined],
  ])('returns null for %s - %s', (start, end) => {
    expect(parseUrlTimeRange(start, end)).toBeNull()
  })
})

describe('alignTimeRange', () => {
  it('aligns a 6 months range to whole months', () => {
    expect(alignTimeRange(range('2024-01-15', '2024-07-15'))).toEqual(
      range('2024-01-01', '2024-07-01')
    )
  })

  it('keeps a range that is already aligned', () => {
    expect(alignTimeRange(range('2024-01-10', '2024-02-10'))).toEqual(
      range('2024-01-10', '2024-02-10')
    )
  })

  it('swaps reversed dates before aligning', () => {
    expect(alignTimeRange(range('2024-07-15', '2024-01-15'))).toEqual(
      range('2024-01-01', '2024-07-01')
    )
  })
})

describe('getUrlTimeRangeFix', () => {
  const FALLBACK = range('2025-01-01', '2025-04-01')
  const getFix = (dates: { start?: string; end?: string }, available = AVAILABLE) =>
    getUrlTimeRangeFix({ ...dates, available, fallback: FALLBACK })

  it.each([
    ['reversed', range('2024-07-01', '2024-01-01'), range('2024-01-01', '2024-07-01')],
    ['partly out', range('1990-01-01', '2060-01-01'), range('2012-01-01', '2027-01-01')],
    ['fully out', range('1990-01-01', '1991-01-01'), FALLBACK],
    ['unreadable', { start: 'foo', end: '2024-01-01' }, FALLBACK],
  ])('fixes %s dates once', (_, dates, expected) => {
    expect(getFix(dates)).toEqual(expected)
    expect(getFix(expected)).toBeNull()
  })

  it.each([
    ['no dates', {}],
    ['aligned dates', range('2024-01-01', '2024-07-01')],
    ['months from the middle of one', range('2025-01-15', '2025-07-15')],
    ['years from the middle of one', range('2020-03-10', '2024-08-20')],
    ['dates up to the end of the data', range('2026-01-01', '2027-01-01')],
  ])('accepts %s', (_, dates) => {
    expect(getFix(dates)).toBeNull()
  })

  it('does not ask again when the data starts in the middle of a year', () => {
    const available = { ...AVAILABLE, start: '2010-05-10T00:00:00.000Z' }
    const fix = getFix(range('1990-01-01', '2025-01-01'), available)
    expect(fix).toEqual(range('2010-01-01', '2025-01-01'))
    expect(getFix(fix!, available)).toBeNull()
  })
})

describe('getUrlTimeRangeAdjustment', () => {
  it.each([
    ['MONTH', ['2026-06-23', '2026-12-23'], ['2026-07-01', '2027-01-01']],
    ['YEAR', ['2020-03-10', '2024-08-20'], ['2020-01-01', '2025-01-01']],
  ])('explains ranges aligned to a full %s', (interval, requested, adjusted) => {
    const [start, end] = requested
    expect(getUrlTimeRangeAdjustment(start, end)).toEqual({
      interval,
      requested: range(start, end),
      adjusted: range(adjusted[0], adjusted[1]),
    })
  })

  it.each([
    ['short enough for days', '2025-09-23', '2025-12-23'],
    ['already in full months', '2025-01-01', '2025-07-01'],
    ['ending in the last millisecond of a month', '2025-01-01', '2025-06-30T23:59:59.999Z'],
    ['reversed', '2025-07-15', '2025-01-15'],
    ['unreadable', 'foo', '2025-01-15'],
  ])('ignores ranges %s', (_, start, end) => {
    expect(getUrlTimeRangeAdjustment(start, end)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'

import { getFourwingsCellTotals } from '@globalfishingwatch/deck-loaders'

import {
  COLOR_RAMP_BIVARIATE_NUM_STEPS,
  COLOR_RAMP_DEFAULT_NUM_STEPS,
} from '#config/colorRamps.config'

import { FourwingsComparisonMode } from './fourwings-heatmap.types'
import {
  getBivariateColorDomain,
  getColorDomainChange,
  getTimeCompareColorDomain,
} from './fourwings-heatmap.utils'

const feature = (values: number[][]) =>
  ({
    properties: { ...getFourwingsCellTotals(values), startOffsets: values.map(() => 0) },
  }) as any

const isAscending = (steps: number[]) => steps.every((v, i) => i === 0 || v >= steps[i - 1])

describe('getBivariateColorDomain', () => {
  it('builds one ascending ramp per sublayer axis', () => {
    const features = Array.from({ length: 20 }, (_, i) => feature([[i + 1], [(i + 1) * 10]]))
    const domain = getBivariateColorDomain({ features, startFrame: 0, endFrame: 1 })
    expect(domain).toHaveLength(2)
    domain.forEach((axis) => {
      expect(axis).toHaveLength(COLOR_RAMP_BIVARIATE_NUM_STEPS)
      expect(isAscending(axis)).toBe(true)
    })
    expect(domain[1][domain[1].length - 1]).toBeGreaterThan(domain[0][domain[0].length - 1])
  })

  it('leaves an axis without values empty', () => {
    const features = Array.from({ length: 5 }, (_, i) => feature([[i + 1], []]))
    const [first, second] = getBivariateColorDomain({ features, startFrame: 0, endFrame: 1 })
    expect(first.length).toBeGreaterThan(0)
    expect(second).toEqual([])
  })
})

describe('getTimeCompareColorDomain', () => {
  it('builds a diverging ramp with 0 in the middle', () => {
    const features = [
      ...Array.from({ length: 10 }, (_, i) => feature([[i + 10], [1]])),
      ...Array.from({ length: 10 }, (_, i) => feature([[1], [i + 10]])),
    ]
    const domain = getTimeCompareColorDomain({ features })!
    expect(domain).toHaveLength(COLOR_RAMP_DEFAULT_NUM_STEPS)
    expect(domain[COLOR_RAMP_DEFAULT_NUM_STEPS / 2 - 1]).toBe(0)
    expect(domain[0]).toBeLessThan(0)
    expect(domain[domain.length - 1]).toBeGreaterThan(0)
  })

  it('is undefined when every difference has the same sign', () => {
    const features = Array.from({ length: 5 }, (_, i) => feature([[1], [i + 10]]))
    expect(getTimeCompareColorDomain({ features })).toBeUndefined()
  })
})

describe('getColorDomainChange', () => {
  const { Compare, Bivariate, TimeCompare } = FourwingsComparisonMode

  it('is Infinity without an old domain', () => {
    expect(getColorDomainChange({ oldDomain: [], newDomain: [1], comparisonMode: Compare })).toBe(
      Infinity
    )
  })

  it('averages the percentage each step moved', () => {
    expect(
      getColorDomainChange({ oldDomain: [10, 100], newDomain: [15, 100], comparisonMode: Compare })
    ).toBe(25)
  })

  it('averages over both bivariate axes, skipping steps the new domain lacks', () => {
    expect(
      getColorDomainChange({
        oldDomain: [
          [10, 100],
          [10, 100],
        ],
        newDomain: [[20, 100], [20]],
        comparisonMode: Bivariate,
      })
    ).toBe(100)
  })

  it('is Infinity in time compare mode, so the new domain always wins', () => {
    expect(
      getColorDomainChange({
        oldDomain: [-1, 0, 1],
        newDomain: [-1, 0, 1],
        comparisonMode: TimeCompare,
      })
    ).toBe(Infinity)
  })
})

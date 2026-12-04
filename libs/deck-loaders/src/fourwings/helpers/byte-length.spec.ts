import { describe, expect, it } from 'vitest'

import type { FourwingsFeature } from '../lib/types'

import {
  assignFourwingsFeaturesByteLength,
  estimateFourwingsFeaturesByteLength,
} from './byte-length'
import { getFourwingsCellTotals } from './running-totals'

const createFeature = (overrides: Partial<FourwingsFeature['properties']> = {}): FourwingsFeature =>
  ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [0, 0] },
    properties: {
      ...getFourwingsCellTotals([[1, 2]]),
      tileStartFrame: 0,
      ...overrides,
    },
    // Only the properties these helpers read are set.
  }) as unknown as FourwingsFeature

describe('fourwings byte length', () => {
  it('estimates heatmap feature byte length from the typed arrays', () => {
    const features = [createFeature(getFourwingsCellTotals([[1, 2, 3]]))]

    // Float32 values + Float64 sums (n + 1) + Uint32 counts (n + 1)
    expect(estimateFourwingsFeaturesByteLength(features)).toBe(250 + 3 * 4 + 4 * 8 + 4 * 4)
  })

  it('counts the avg non-zero counts when present', () => {
    const features = [
      createFeature(getFourwingsCellTotals([[1, 2, 3]], { withNonZeroCounts: true })),
    ]

    expect(estimateFourwingsFeaturesByteLength(features)).toBe(250 + 3 * 4 + 4 * 8 + 4 * 4 + 4 * 4)
  })

  it('includes vector velocities and directions in the estimate', () => {
    const features = [
      createFeature({
        values: [],
        sums: [],
        counts: [],
        velocities: [1, 2],
        directions: [3],
      }),
    ]

    expect(estimateFourwingsFeaturesByteLength(features)).toBe(250 + 2 * 8 + 1 * 8)
  })

  it('assigns byteLength on the features array', () => {
    const features = [createFeature()]

    assignFourwingsFeaturesByteLength(features)

    expect((features as FourwingsFeature[] & { byteLength: number }).byteLength).toBe(
      estimateFourwingsFeaturesByteLength(features)
    )
  })
})

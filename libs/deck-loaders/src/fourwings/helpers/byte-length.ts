import type { FourwingsFeature } from '../lib/types'

// Rough per-feature heap cost outside the values arrays: feature and
// properties objects, coordinates array and fixed scalar props
const FEATURE_BYTES_OVERHEAD = 250
// velocities and directions are plain number arrays
const BYTES_PER_VALUE = 8

const typedArraysByteLength = (arrays?: ArrayBufferView[]) => {
  let bytes = 0
  for (const array of arrays || []) {
    if (array) bytes += array.byteLength
  }
  return bytes
}

export function estimateFourwingsFeaturesByteLength(features: FourwingsFeature[]) {
  let bytes = 0
  for (const feature of features) {
    const { values, sums, counts, nonZeroCounts } = feature.properties
    bytes +=
      FEATURE_BYTES_OVERHEAD +
      typedArraysByteLength(values) +
      typedArraysByteLength(sums) +
      typedArraysByteLength(counts) +
      typedArraysByteLength(nonZeroCounts)
    if (feature.properties.velocities) {
      bytes += feature.properties.velocities.length * BYTES_PER_VALUE
    }
    if (feature.properties.directions) {
      bytes += feature.properties.directions.length * BYTES_PER_VALUE
    }
  }
  return bytes
}

export function assignFourwingsFeaturesByteLength(features: FourwingsFeature[]) {
  // deck.gl Tileset2D reads content.byteLength for maxCacheByteSize cache
  // accounting. Plain assignment keeps the property enumerable so it survives
  // the structured clone back from the loader worker
  ;(features as FourwingsFeature[] & { byteLength: number }).byteLength =
    estimateFourwingsFeaturesByteLength(features)
  return features
}

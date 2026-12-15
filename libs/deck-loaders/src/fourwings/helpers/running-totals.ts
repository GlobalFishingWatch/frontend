import type { FourwingsCellTotals } from '../lib/types'

type TypedArray = Float32Array | Float64Array | Uint32Array
type TypedArrayConstructor<T extends TypedArray> = new (length: number) => T

const ARENA_FIRST_CHUNK = 1024
const ARENA_MAX_CHUNK = 1 << 20

/**
 * Hands out views into a few shared buffers instead of one buffer per cell, so the worker
 * transfers a handful of ArrayBuffers rather than cloning or transferring thousands.
 * A view that does not fit in what is left of the current chunk starts a new chunk, and that rest
 * stays unused, so each abandoned tail is shorter than the view that did not fit. Each new chunk
 * doubles the previous chunk size up to ARENA_MAX_CHUNK, or matches the view when the view is
 * larger. The newest chunk can still be mostly empty: its unused tail is not bounded by the data
 * already handed out (views of 1, 1024 and 1025 entries leave 3071 entries unused after 2050).
 */
export function createTypedArrayArena<T extends TypedArray>(Type: TypedArrayConstructor<T>) {
  // the first chunk is allocated on first use, so an arena that hands out nothing costs nothing
  let chunkSize = ARENA_FIRST_CHUNK / 2
  let buffer = new Type(0)
  let offset = 0
  return (length: number): T => {
    if (offset + length > buffer.length) {
      chunkSize = Math.min(chunkSize * 2, ARENA_MAX_CHUNK)
      buffer = new Type(Math.max(chunkSize, length))
      offset = 0
    }
    const view = buffer.subarray(offset, offset + length) as T
    offset += length
    return view
  }
}

/**
 * Running totals of one sublayer's dense values (`NaN` = no data), each `values.length + 1` long,
 * so any frame window `[from, to)` costs two reads: `sums[to] - sums[from]`.
 * `counts` keeps "no data" apart from a measured 0; `nonZeroCounts` is the avg denominator.
 * The output arrays must be zero-filled, which fresh typed arrays are.
 */
export function fillFourwingsRunningTotals(
  values: Float32Array,
  sums: Float64Array,
  counts: Uint32Array,
  nonZeroCounts?: Uint32Array
) {
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    const hasData = !Number.isNaN(value)
    sums[i + 1] = sums[i] + (hasData ? value : 0)
    counts[i + 1] = counts[i] + (hasData ? 1 : 0)
    if (nonZeroCounts) {
      nonZeroCounts[i + 1] = nonZeroCounts[i] + (hasData && value !== 0 ? 1 : 0)
    }
  }
}

/**
 * Builds a cell's dense values and running totals from plain arrays, where `undefined` or `null`
 * means no data. For tests and for data that never went through the parser.
 */
export function getFourwingsCellTotals(
  sublayersValues: ((number | undefined | null)[] | undefined)[],
  { withNonZeroCounts = false } = {}
): FourwingsCellTotals {
  const totals: FourwingsCellTotals = {
    values: new Array(sublayersValues.length),
    sums: new Array(sublayersValues.length),
    counts: new Array(sublayersValues.length),
    ...(withNonZeroCounts && { nonZeroCounts: new Array(sublayersValues.length) }),
  }
  sublayersValues.forEach((sublayerValues, s) => {
    if (!sublayerValues) return
    const values = Float32Array.from(sublayerValues, (v) =>
      v === undefined || v === null ? NaN : v
    )
    totals.values[s] = values
    totals.sums[s] = new Float64Array(values.length + 1)
    totals.counts[s] = new Uint32Array(values.length + 1)
    if (totals.nonZeroCounts) totals.nonZeroCounts[s] = new Uint32Array(values.length + 1)
    fillFourwingsRunningTotals(values, totals.sums[s], totals.counts[s], totals.nonZeroCounts?.[s])
  })
  return totals
}

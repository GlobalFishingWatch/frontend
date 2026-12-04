/**
 * The heatmap's state machine: when the color domain is replaced and when the tiles cache
 * moves on. Each case drives the public entry points (`updateColorDomain`, `updateState`,
 * `_onViewportLoad`) with `_calculateColorDomain` stubbed, so the domain math lives elsewhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeLayer as makeTestLayer, setProps } from '#test-utils/layers'

import { FourwingsComparisonMode } from './fourwings-heatmap.types'
import { FourwingsHeatmapTileLayer } from './FourwingsHeatmapTileLayer'

const startTime = Date.UTC(2023, 1, 1)
const endTime = Date.UTC(2023, 4, 1)
const earlierStart = Date.UTC(2022, 0, 1)
const earlierEnd = Date.UTC(2022, 3, 1)
const baseProps = {
  id: 'heatmap-state-test',
  startTime,
  endTime,
  sublayers: [
    { id: 'ais', visible: true, datasets: ['ds-a'], colorRamp: 'teal' },
    { id: 'vms', visible: true, datasets: ['ds-b'], colorRamp: 'magenta' },
  ],
} as any

function makeLayer(props: Record<string, unknown> = {}, zoom = 3) {
  return makeTestLayer(
    FourwingsHeatmapTileLayer,
    { ...baseProps, ...props },
    { viewport: { zoom } }
  )
}

function runUpdateColorDomain(layer: any, domain: object) {
  layer._calculateColorDomain = () => domain
  layer.updateColorDomain()
  layer.updateColorDomain.flush()
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('FourwingsHeatmapTileLayer.updateColorDomain', () => {
  it('takes the first domain and marks the viewport loaded', () => {
    const layer = makeLayer()
    layer.setState({ rampDirty: true })
    runUpdateColorDomain(layer, { domain: [1, 10, 100] })
    expect(layer.state).toMatchObject({
      colorDomain: [1, 10, 100],
      rampDirty: false,
      viewportLoaded: true,
    })
    expect(layer.state.scales).toHaveLength(2)
  })

  it('keeps the domain when it moves less than the change threshold', () => {
    const layer = makeLayer()
    const colorDomain = [10, 100, 1000]
    layer.setState({ colorDomain, rampDirty: true })
    runUpdateColorDomain(layer, { domain: [11, 110, 1100] })
    expect(layer.state.colorDomain).toBe(colorDomain)
    expect(layer.state).toMatchObject({ rampDirty: false, viewportLoaded: true })
  })

  it('replaces the domain below the change threshold with skipColorDomainSampling', () => {
    const layer = makeLayer({ skipColorDomainSampling: true })
    layer.setState({ colorDomain: [10, 100, 1000] })
    runUpdateColorDomain(layer, { domain: [11, 110, 1100] })
    expect(layer.state.colorDomain).toEqual([11, 110, 1100])
  })

  it('replaces the domain when it moves past the change threshold', () => {
    const layer = makeLayer()
    layer.setState({ colorDomain: [10, 100, 1000] })
    runUpdateColorDomain(layer, { domain: [100, 1000, 10000] })
    expect(layer.state.colorDomain).toEqual([100, 1000, 10000])
  })

  it('compares each bivariate axis on its own', () => {
    const layer = makeLayer({ comparisonMode: FourwingsComparisonMode.Bivariate })
    const colorDomain = [
      [10, 100],
      [10, 100],
    ]
    layer.setState({ colorDomain })
    runUpdateColorDomain(layer, {
      domain: [
        [11, 110],
        [11, 110],
      ],
    })
    expect(layer.state.colorDomain).toBe(colorDomain)

    runUpdateColorDomain(layer, {
      domain: [
        [100, 1000],
        [100, 1000],
      ],
    })
    expect(layer.state.colorDomain).toEqual([
      [100, 1000],
      [100, 1000],
    ])
  })

  it('always replaces the domain in time compare mode', () => {
    const layer = makeLayer({
      comparisonMode: FourwingsComparisonMode.TimeCompare,
      compareStart: Date.UTC(2022, 1, 1),
      compareEnd: Date.UTC(2022, 4, 1),
    })
    layer.setState({ colorDomain: [-10, 0, 10] })
    runUpdateColorDomain(layer, { domain: [-11, 0, 11] })
    expect(layer.state.colorDomain).toEqual([-11, 0, 11])
  })

  it('keeps the domain but takes new fits and extents', () => {
    const layer = makeLayer()
    const colorDomain = [10, 100, 1000]
    layer.setState({ colorDomain, viewportLoaded: true })
    const fits = [{ domain: [1, 2, 3] }, undefined]
    const extents = [[0, 5], undefined]
    runUpdateColorDomain(layer, { domain: colorDomain, fits, extents })
    expect(layer.state.colorDomain).toBe(colorDomain)
    expect(layer.state.colorDomainFits).toBe(fits)
    expect(layer.state.colorDomainExtents).toBe(extents)
  })

  it('_onViewportLoad recalculates the domain and forwards the tiles', () => {
    const onViewportLoad = vi.fn()
    const layer = makeLayer({ onViewportLoad })
    layer._calculateColorDomain = () => ({ domain: [1, 2, 3] })
    layer._onViewportLoad(['tile'])
    layer.updateColorDomain.flush()
    expect(onViewportLoad).toHaveBeenCalledWith(['tile'])
    expect(layer.state.colorDomain).toEqual([1, 2, 3])
  })
})

describe('FourwingsHeatmapTileLayer.updateState', () => {
  it('moves the tiles cache to a new zoom right away', () => {
    const layer = makeLayer()
    const { tilesCache } = layer.state
    layer.context.viewport.zoom = 5
    layer.updateState({ props: layer.props, oldProps: layer.props })
    expect(layer.state.tilesCache).not.toBe(tilesCache)
    expect(layer.state.tilesCache.zoom).toBe(5)
  })

  it('keeps the tiles cache while the time range stays inside it', () => {
    const layer = makeLayer()
    const { tilesCache } = layer.state
    const update = setProps(layer, {
      startTime: Date.UTC(2023, 1, 10),
      endTime: Date.UTC(2023, 3, 20),
    })
    layer.updateState(update)
    expect(layer.state.tilesCache).toBe(tilesCache)
    expect(layer.state.tilesCacheUpdateTimeout).toBeNull()
  })

  it('debounces a time range that leaves the cache into one update', () => {
    vi.useFakeTimers()
    const layer = makeLayer({ debounceTime: 100 })
    const { tilesCache } = layer.state
    // same length as the initial range, so the interval stays and only the range moves
    layer.updateState(setProps(layer, { startTime: earlierStart, endTime: earlierEnd }))
    layer.updateState(
      setProps(layer, { startTime: Date.UTC(2021, 11, 1), endTime: Date.UTC(2022, 2, 1) })
    )
    expect(layer.state.tilesCache).toBe(tilesCache)
    vi.advanceTimersByTime(100)
    expect(layer.state.tilesCache.interval).toBe(tilesCache.interval)
    expect(layer.state.tilesCache.start).toBeLessThanOrEqual(Date.UTC(2021, 11, 1))
    expect(layer.state.tilesCacheUpdateTimeout).toBeNull()
  })

  it('cancels a pending cache update when the layer is finalized', () => {
    vi.useFakeTimers()
    const layer = makeLayer({ debounceTime: 100 })
    layer.updateState(setProps(layer, { startTime: earlierStart, endTime: earlierEnd }))
    expect(layer.state.tilesCacheUpdateTimeout).not.toBeNull()
    layer._clearPendingTilesCacheUpdate()
    expect(layer.state.tilesCacheUpdateTimeout).toBeNull()
  })

  it('rebuilds the scales without recalculating the domain when a color ramp changes', () => {
    const layer = makeLayer()
    const colorDomain = [1, 10, 100]
    layer.setState({ colorDomain })
    const calculate = vi.fn(() => ({ domain: [5, 50, 500] }))
    layer._calculateColorDomain = calculate
    const update = setProps(layer, {
      sublayers: baseProps.sublayers.map((s: object, i: number) =>
        i === 0 ? { ...s, colorRamp: 'lilac' } : s
      ),
    })
    const { scales } = layer.state
    layer.updateState(update)
    expect(calculate).not.toHaveBeenCalled()
    expect(layer.state.colorDomain).toBe(colorDomain)
    expect(layer.state.scales).not.toBe(scales)
  })

  it('recalculates the domain when the comparison mode changes', () => {
    const layer = makeLayer()
    layer._calculateColorDomain = () => ({
      domain: [
        [1, 2],
        [1, 2],
      ],
    })
    layer.updateState(setProps(layer, { comparisonMode: FourwingsComparisonMode.Bivariate }))
    expect(layer.state.colorDomain).toEqual([
      [1, 2],
      [1, 2],
    ])
  })
})

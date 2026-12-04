import { describe, expect, it } from 'vitest'

import { getColorScaleHash, getLegendColorScale } from './timebar.utils'

// value domain and rgba colors as published by a layer legend
const DOMAIN = [0, 10, 20]
const COLORS = ['rgba(0, 0, 255, 1)', 'rgba(255, 255, 255, 1)', 'rgba(255, 0, 0, 1)']

describe('getLegendColorScale', () => {
  it('interpolates between the legend stops', () => {
    const scale = getLegendColorScale(DOMAIN, COLORS)!
    expect(scale(0)).toEqual([0, 0, 255, 255])
    expect(scale(10)).toEqual([255, 255, 255, 255])
    // half way between the first two stops, not snapped to either
    expect(scale(5)).toEqual([128, 128, 255, 255])
  })

  it('clamps outside the domain', () => {
    const scale = getLegendColorScale(DOMAIN, COLORS)!
    expect(scale(-100)).toEqual([0, 0, 255, 255])
    expect(scale(100)).toEqual([255, 0, 0, 255])
  })

  it('returns undefined when domain and colors do not match', () => {
    expect(getLegendColorScale(DOMAIN, COLORS.slice(1))).toBeUndefined()
    expect(getLegendColorScale([], [])).toBeUndefined()
  })
})

describe('getColorScaleHash', () => {
  const scale = {
    colorDomain: [1, 5, 10],
    colorRange: [[{ r: 0, g: 0, b: 255, a: 1 }]],
    colorDomainFits: [{ domain: [1, 10], extent: [0, 12] }],
    colorDomainExtents: [[0, 12]],
  }
  const sublayers = [{ id: 'ais', colorRamp: 'bathymetry' }]
  // a fresh object per call, like the new layer instance the composer creates every timebar frame
  const layer = (overrides: Record<string, unknown> = {}, layerSublayers = sublayers) =>
    ({
      props: { sublayers: layerSublayers.map((s) => ({ ...s })) },
      getColorScale: () => structuredClone({ ...scale, ...overrides }),
    }) as any

  it('is the same for a new instance with the same colour scale', () => {
    expect(getColorScaleHash(layer())).toBe(getColorScaleHash(layer()))
    expect(getColorScaleHash(undefined)).toBe(getColorScaleHash(undefined))
  })

  it.each([
    ['domain', { colorDomain: [1, 5, 20] }],
    ['ranges', { colorRange: [[{ r: 255, g: 0, b: 0, a: 1 }]] }],
    // the heatmap rebuilds its scales when only the fits change, keeping the domain
    ['fits', { colorDomainFits: [{ domain: [2, 10], extent: [0, 12] }] }],
    ['extents', { colorDomainExtents: [[0, 30]] }],
  ])('changes with the %s', (_, overrides) => {
    expect(getColorScaleHash(layer(overrides))).not.toBe(getColorScaleHash(layer()))
  })

  it('changes with the sublayer count and ramp, which decide whether the scale is used', () => {
    const base = getColorScaleHash(layer())
    expect(getColorScaleHash(layer({}, [...sublayers, { id: 'vms', colorRamp: 'red' }]))).not.toBe(
      base
    )
    expect(getColorScaleHash(layer({}, [{ id: 'ais', colorRamp: 'teal' }]))).not.toBe(base)
  })

  it('changes when the layer appears or loses its scale', () => {
    const base = getColorScaleHash(layer())
    expect(getColorScaleHash(undefined)).not.toBe(base)
    const unloaded = { props: { sublayers }, getColorScale: () => undefined } as any
    expect(getColorScaleHash(unloaded)).not.toBe(base)
  })
})

import { testLayer } from '@deck.gl/test-utils/vitest'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { FourwingsFootprintTileLayer } from './footprint/FourwingsFootprintTileLayer'
import { FourwingsHeatmapStaticLayer } from './heatmap/FourwingsHeatmapStaticLayer'
import { FourwingsHeatmapTileLayer } from './heatmap/FourwingsHeatmapTileLayer'
import { FourwingsPositionsTileLayer } from './positions/FourwingsPositionsTileLayer'
import {
  FOOTPRINT_HIGH_RES_ID,
  FOOTPRINT_ID,
  HEATMAP_HIGH_RES_ID,
  POSITIONS_ID,
} from './fourwings.config'
import type { FourwingsLayerProps } from './FourwingsLayer'
import { FourwingsLayer } from './FourwingsLayer'

const baseProps = {
  id: 'fourwings-test',
  startTime: Date.UTC(2023, 0, 1),
  endTime: Date.UTC(2023, 5, 1),
  category: 'activity',
  sublayers: [
    {
      id: 'ais',
      visible: true,
      datasets: ['public-global-fishing-effort'],
      colorRamp: 'teal',
    },
  ],
} as any

beforeAll(() => {
  // keep tile sublayers offline: these tests only assert orchestration
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(new ArrayBuffer(0), { status: 200 }))
  )
})

// Renders without the deck lifecycle (no device needed): class selection in
// renderLayers only depends on props/state, and building a sublayer instance
// does not allocate GPU resources
const renderSubLayer = (props: Partial<FourwingsLayerProps>) => {
  const layer = new FourwingsLayer({ ...baseProps, ...props })
  layer.state = { highlightedFeatures: [] }
  return layer.renderLayers()
}

describe('FourwingsLayer', () => {
  it('selects the sublayer class matching each visualization mode', () => {
    expect(renderSubLayer({})).toBeInstanceOf(FourwingsHeatmapTileLayer)
    expect(renderSubLayer({ visualizationMode: HEATMAP_HIGH_RES_ID })).toBeInstanceOf(
      FourwingsHeatmapTileLayer
    )
    expect(renderSubLayer({ static: true })).toBeInstanceOf(FourwingsHeatmapStaticLayer)
    expect(renderSubLayer({ visualizationMode: POSITIONS_ID })).toBeInstanceOf(
      FourwingsPositionsTileLayer
    )
    expect(renderSubLayer({ visualizationMode: FOOTPRINT_ID })).toBeInstanceOf(
      FourwingsFootprintTileLayer
    )
    expect(renderSubLayer({ visualizationMode: FOOTPRINT_HIGH_RES_ID })).toBeInstanceOf(
      FourwingsFootprintTileLayer
    )
  })

  // Full deck lifecycle (initialize/update/finalize on a NullDevice). Positions
  // mode is excluded: its IconLayer loads a png atlas and allocates textures,
  // which the null device can't finalize
  it('runs the heatmap lifecycle and exposes mode getters', () => {
    testLayer({
      Layer: FourwingsLayer,
      onError: (error) => {
        throw error
      },
      testCases: [
        {
          title: 'default heatmap mode',
          props: baseProps,
          onAfterUpdate: ({ subLayer, layer }) => {
            expect(subLayer).toBeInstanceOf(FourwingsHeatmapTileLayer)
            // an undefined mode renders a heatmap, so it has the heatmap's chunk and interval
            expect(layer.getChunk()?.interval).toBeDefined()
            expect(layer.getInterval()).toBeDefined()
            expect(layer.getMode()).toBe('heatmap')
            // the legends read getVisualizationMode, the reports read getMode
            expect(layer.getVisualizationMode()).toBe('heatmap')
            expect(layer.getResolution()).toBe('default')
          },
        },
        {
          title: 'high res heatmap mode',
          updateProps: { visualizationMode: HEATMAP_HIGH_RES_ID },
          onAfterUpdate: ({ subLayer, layer }) => {
            expect(subLayer).toBeInstanceOf(FourwingsHeatmapTileLayer)
            expect(layer.getInterval()).toBeDefined()
            expect(layer.getResolution()).toBe('high')
            expect(layer.getZoomOffset()).toBe(1)
          },
        },
      ],
    })
  })

  it('runs the static heatmap lifecycle', () => {
    testLayer({
      Layer: FourwingsLayer,
      onError: (error) => {
        throw error
      },
      testCases: [
        {
          title: 'static heatmap',
          props: { ...baseProps, static: true },
          onAfterUpdate: ({ subLayer, layer }) => {
            expect(subLayer).toBeInstanceOf(FourwingsHeatmapStaticLayer)
            const fourwingsLayer = layer
            // the static heatmap has no time chunks, and offers no positions
            expect(fourwingsLayer.getChunk()).toBeUndefined()
            expect(fourwingsLayer.getInterval()).toBeUndefined()
            expect(fourwingsLayer.getIsPositionsAvailable()).toBe(false)
            expect(fourwingsLayer.getViewportPositions()).toEqual([])
          },
        },
      ],
    })
  })

  // The platform keeps closures over an older instance (the timebar colour scale,
  // getColorScaleHash) and relies on them reaching the current sublayers
  it('lets a replaced instance reach the current sublayers', () => {
    let firstInstance: FourwingsLayer | undefined
    testLayer({
      Layer: FourwingsLayer,
      onError: (error) => {
        throw error
      },
      testCases: [
        {
          title: 'first instance',
          props: baseProps,
          onAfterUpdate: ({ layer }) => {
            firstInstance = layer
          },
        },
        {
          title: 'new instance, as on every timebar frame',
          updateProps: { endTime: Date.UTC(2023, 6, 1) },
          onAfterUpdate: ({ layer }) => {
            expect(layer).not.toBe(firstInstance)
            expect(firstInstance!.getLayer()).toBe(layer.getLayer())
            expect(firstInstance!.getLayer().props.endTime).toBe(Date.UTC(2023, 6, 1))
          },
        },
      ],
    })
  })

  it('exposes highlighted features and time range from state', () => {
    const stateFeature = { id: 'highlighted' } as any
    testLayer({
      Layer: FourwingsLayer,
      onError: (error) => {
        throw error
      },
      testCases: [
        {
          title: 'highlight state',
          props: baseProps,
          onAfterUpdate: ({ layer }) => {
            const fourwingsLayer = layer
            expect(fourwingsLayer._getHighlightedFeatures()).toEqual([])
            fourwingsLayer.setHighlightedFeatures([stateFeature])
            expect(fourwingsLayer._getHighlightedFeatures()).toEqual([stateFeature])
            fourwingsLayer.setHighlightedTime({ start: 1, end: 2 })
            expect(fourwingsLayer._getHighlightTimes()).toEqual({
              highlightStartTime: 1,
              highlightEndTime: 2,
            })
          },
        },
      ],
    })
  })
})

import { describe, expect, it } from 'vitest'

import { EventTypes } from '@globalfishingwatch/api-types'

import { makeLayer, setProps } from '#test-utils/layers'
import { mergeBboxes } from '#utils/bounds'

import { getTrackBbox } from './vessel.track.utils'
import { VesselEventsLayer } from './VesselEventsLayer'
import { VesselLayer } from './VesselLayer'
import { VesselTrackLayer } from './VesselTrackLayer'
import { getGraphStepUniforms } from './VesselTrackPathLayer'

/** Binary track: one path per entry of `paths`, each point `[lon, lat, timestamp, speed?]` */
function trackData(paths: number[][][]) {
  const points = paths.flat()
  const startIndices: number[] = []
  paths.reduce((index, path) => {
    startIndices.push(index)
    return index + path.length
  }, 0)
  return {
    length: paths.length,
    startIndices,
    timestampBase: 0,
    attributes: {
      getPath: { value: new Float64Array(points.flatMap(([lon, lat]) => [lon, lat])), size: 2 },
      getTimestamp: { value: new Float64Array(points.map((p) => p[2])), size: 1 },
      getSpeed: { value: new Float32Array(points.map((p) => p[3] ?? 0)), size: 1 },
    },
  } as any
}

function makeTrackLayer(data: any, patch: Record<string, unknown> = {}) {
  const layer = makeLayer(VesselTrackLayer, {
    id: 'track',
    data,
    startTime: 0,
    endTime: 1000,
    ...patch,
  } as any)
  return layer
}

describe('VesselTrackLayer positions', () => {
  const data = trackData([
    [
      [0, 0, 10],
      [1, 1, 20],
      [2, 2, 30],
    ],
  ])

  it('clears the positions when the time range leaves no points', () => {
    const layer = makeTrackLayer(data)
    expect(layer._getPoints().positions.length).toBeGreaterThan(0)

    setProps(layer, { startTime: 5000, endTime: 6000 })

    expect(layer._getPoints().points).toEqual([])
    expect(layer._getPoints().positions).toEqual([])
  })

  it('builds no points while only the track line is drawn', () => {
    const layer = makeTrackLayer(data, { visualizationMode: 'track' })
    layer.renderLayers()
    setProps(layer, { startTime: 5, endTime: 25 })
    layer.renderLayers()
    expect(layer.state.pointsCache).toBeUndefined()
  })

  it('reuses the points until the time range changes', () => {
    const layer = makeTrackLayer(data, { visualizationMode: 'positions' })
    const first = layer._getPoints()
    expect(layer._getPoints()).toBe(first)
    setProps(layer, { startTime: 5 })
    expect(layer._getPoints()).not.toBe(first)
  })
})

describe('VesselTrackLayer hover', () => {
  const hover = (layer: VesselTrackLayer, coordinate: number[]) =>
    layer.getPickingInfo({ info: { coordinate, object: undefined } as any }).object

  it('never takes the course from the next path', () => {
    // The first path ends heading east; the next one starts due north of its last point.
    const layer = makeTrackLayer(
      trackData([
        [
          [0, 0, 10],
          [1, 0, 20],
        ],
        [
          [1, 5, 30],
          [2, 5, 40],
        ],
      ])
    )
    expect(hover(layer, [1, 0])?.course).toBe(0)
  })

  it('shows the speed of the hovered point', () => {
    const layer = makeTrackLayer(
      trackData([
        [
          [0, 0, 10, 4],
          [1, 1, 20, 7],
          [2, 2, 30, 9],
        ],
      ])
    )
    expect(hover(layer, [1, 1])?.speed).toBeCloseTo(7)
  })
})

describe('VesselEventsLayer triggers', () => {
  const render = (patch: Record<string, unknown>) => {
    const layer = makeLayer(VesselEventsLayer, {
      id: 'events',
      data: [],
      type: EventTypes.Fishing,
      singleTrack: false,
      startTime: 0,
      endTime: 1000,
      highlightEventIds: ['a'],
      color: [255, 0, 0, 255],
      ...patch,
    } as any)
    return (layer.renderLayers() as any[])[0].props.updateTriggers
  }

  it('recolors fishing events when singleTrack changes', () => {
    expect(render({ singleTrack: false }).getFillColor).not.toEqual(
      render({ singleTrack: true }).getFillColor
    )
  })

  it('keeps the triggers when the highlight is a new array with the same ids', () => {
    const triggers = render({ highlightEventIds: ['a', 'b'] })
    const next = render({ highlightEventIds: ['a', 'b'] })
    // deck compares trigger arrays element by element, by reference
    triggers.getRadius.forEach((value: unknown, index: number) => {
      expect(next.getRadius[index]).toBe(value)
    })
  })
})

describe('VesselLayer sublayers', () => {
  it('never counts an events layer as a track because of its id', () => {
    const layer = makeLayer(VesselLayer, { id: 'vessel-track-1' } as any)
    const events = makeLayer(VesselEventsLayer, { id: 'vessel-track-1-events-fishing' } as any)
    layer.getSubLayers = () => [events]
    expect(layer.getTrackLayers()).toEqual([])
    expect(layer.getEventLayers()).toEqual([events])
  })
})

describe('getTrackBbox', () => {
  it('only fits the points in range, even when paths are not in time order', () => {
    const data = trackData([
      [
        [50, 50, 500],
        [51, 51, 600],
      ],
      [
        [10, 10, 100],
        [11, 11, 200],
      ],
    ])
    expect(getTrackBbox(data, { startTime: 100, endTime: 200 })).toEqual([10, 10, 11, 11])
  })

  it('crosses the antimeridian the short way', () => {
    const data = trackData([
      [
        [179, 0, 100],
        [-179, 1, 200],
      ],
    ])
    expect(getTrackBbox(data, { startTime: 0, endTime: 1000 })).toEqual([179, 0, 181, 1])
  })

  it('is null without points in range', () => {
    const data = trackData([[[0, 0, 100]]])
    expect(getTrackBbox(data, { startTime: 500, endTime: 600 })).toBeNull()
  })
})

describe('mergeBboxes', () => {
  it('joins bboxes on both sides of the antimeridian the short way', () => {
    expect(
      mergeBboxes([
        [170, 0, 179, 1],
        [-179, 0, -170, 1],
      ])
    ).toEqual([170, 0, 190, 1])
  })
})

describe('getGraphStepUniforms', () => {
  it('builds a value and a color per step, none without an extent', () => {
    const uniforms = getGraphStepUniforms([0, 10], 'speed')
    expect(uniforms.value0).toBe(0)
    expect(uniforms.color0).toHaveLength(4)
    expect(getGraphStepUniforms(undefined, 'speed')).toEqual({})
  })
})

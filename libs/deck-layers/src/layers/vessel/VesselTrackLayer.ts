import type { Layer, LayerProps, LayersList, PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { around } from 'geokdbush'
import KDBush from 'kdbush'

import { DataviewType, type TrackPoint, type TrackSegment } from '@globalfishingwatch/api-types'
import type { VesselTrackData } from '@globalfishingwatch/deck-loaders'

import { TRACK_VISIBLE_WIDTH } from '#config/layers.config'

import { getPointsWithCourse, getPositions } from './vessel.track.utils'
import type {
  VesselDataType,
  VesselTrackPickingObject,
  VesselTrackProperties,
  VesselTrackVisualizationMode,
} from './vessel.types'
import { getSegmentsFromData, type GetSegmentsFromDataParams } from './vessel.utils'
import type { VesselTrackPositionFeature } from './VesselPositionLayer'
import { VesselTrackPositionLayer } from './VesselPositionLayer'
import type { _VesselTrackPathLayerProps } from './VesselTrackPathLayer'
import { getTrackShaderLayoutKey, VesselTrackPathLayer } from './VesselTrackPathLayer'

export type VesselTrackLayerProps = Omit<_VesselTrackPathLayerProps, 'hoveredTime'> &
  LayerProps & {
    visualizationMode?: VesselTrackVisualizationMode
    hoveredTime?: number
  }

type TrackPointsCache = {
  data: VesselTrackLayerProps['data']
  startTime: number
  endTime: number
  gapSegmentThreshold?: number
  points: TrackPoint[]
  pointIndex: KDBush
  positions: VesselTrackPositionFeature[]
}

export class VesselTrackLayer extends CompositeLayer<VesselTrackLayerProps> {
  static layerName = 'VesselTrackLayer'
  declare state: { pointsCache?: TrackPointsCache }

  getPickingInfo = (params: { info: PickingInfo<VesselTrackPickingObject> }) => {
    const { info } = params
    const object = {
      ...(info.object || ({} as VesselTrackProperties)),
      subcategory: DataviewType.Track,
    }
    const { points, pointIndex } = info.coordinate
      ? this._getPoints()
      : { points: [], pointIndex: undefined }
    if (points.length && pointIndex && info.coordinate) {
      let closestPoint: TrackPoint | undefined
      if (info.sourceLayer instanceof VesselTrackPositionLayer) {
        const index = (info.object?.properties as { pointIndex?: number })?.pointIndex
        closestPoint = index !== undefined ? points[index] : undefined
        object.interactionType = 'point'
      } else {
        const nearestIds = around(pointIndex, info.coordinate[0], info.coordinate[1], 1)
        closestPoint = points[nearestIds[0]]
      }
      if (closestPoint) {
        // _getPoints already computed the course within each segment, so it never bridges a
        // gap or another track.
        object.timestamp = closestPoint.timestamp || undefined
        object.course = closestPoint.course ?? undefined
        object.speed = closestPoint.speed ?? undefined
        object.depth = closestPoint.elevation ?? undefined
      }
    }
    return { ...info, object }
  }

  _getPoints(): TrackPointsCache {
    const { data, startTime, endTime, gapSegmentThreshold } = this.props
    const cache = this.state.pointsCache
    if (
      cache &&
      cache.data === data &&
      cache.startTime === startTime &&
      cache.endTime === endTime &&
      cache.gapSegmentThreshold === gapSegmentThreshold
    ) {
      return cache
    }
    const points = getPointsWithCourse(
      this.getSegments({
        includeMiddlePoints: true,
        includeCoordinates: true,
        startTime,
        endTime,
        gapSegmentThreshold,
      }) || []
    )
    const pointIndex = new KDBush(points.length)
    points.forEach(({ longitude, latitude }) => {
      pointIndex.add(longitude!, latitude!)
    })
    pointIndex.finish()
    this.state.pointsCache = {
      data,
      startTime,
      endTime,
      gapSegmentThreshold,
      points,
      pointIndex,
      positions: getPositions(points, { startTime, endTime }),
    }
    return this.state.pointsCache
  }

  renderLayers(): Layer<VesselTrackData> | LayersList {
    const { id, data, visualizationMode = 'track', ...props } = this.props

    const trackLayers = [
      new VesselTrackPathLayer<VesselTrackData, { type: VesselDataType }>({
        ...props,
        id: `${id}-${getTrackShaderLayoutKey(props)}-track`,
        data: data as VesselTrackData,
        getWidth: TRACK_VISIBLE_WIDTH,
        pickable: visualizationMode !== 'positions' && visualizationMode !== 'points',
        hoveredTime: props.hoveredTime,
      }),
    ] as LayersList

    const positions =
      visualizationMode === 'positions' || visualizationMode === 'points'
        ? this._getPoints().positions
        : []
    if (positions.length) {
      trackLayers.push(
        new VesselTrackPositionLayer({
          ...props,
          pickable: true,
          id: `${id}-positions`,
          data: positions,
          iconBorder: false,
          positionMode: visualizationMode === 'points' ? 'point' : 'icon',
          showLabel: !!props.highlightStartTime,
        })
      )
    }

    return trackLayers
  }

  getData() {
    return this.props.data as VesselTrackData
  }

  getSegments(params = {} as GetSegmentsFromDataParams) {
    return getSegmentsFromData(this.getData(), {
      gapSegmentThreshold: this.props.gapSegmentThreshold,
      ...params,
    })
  }

  getGraphExtent(graph: 'speed' | 'elevation') {
    const trackLayer = this.getSubLayers()?.[0] as VesselTrackPathLayer<
      TrackSegment[],
      { type: VesselDataType }
    >
    return trackLayer?.getGraphExtent(graph)
  }

  getBbox(params: { startDate?: number | string; endDate?: number | string }) {
    const trackLayer = this.getSubLayers()?.[0] as VesselTrackPathLayer<
      TrackSegment[],
      { type: VesselDataType }
    >
    return trackLayer?.getBbox(params)
  }
}

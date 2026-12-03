import type { Layer, LayerProps, LayersList, PickingInfo, UpdateParameters } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { rhumbBearing } from '@turf/turf'
import type { Position } from 'geojson'
import { around } from 'geokdbush'
import KDBush from 'kdbush'

import { DataviewType, type TrackPoint, type TrackSegment } from '@globalfishingwatch/api-types'
import type { VesselTrackData } from '@globalfishingwatch/deck-loaders'

import { TRACK_VISIBLE_WIDTH } from '#config/layers.config'

import { getPositions } from './vessel.track.utils'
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

export class VesselTrackLayer extends CompositeLayer<VesselTrackLayerProps> {
  static layerName = 'VesselTrackLayer'
  state: {
    points: TrackPoint[]
    pointIndex: KDBush
    positions: VesselTrackPositionFeature[]
  } = {
    points: [],
    pointIndex: new KDBush(0),
    positions: [],
  }

  getPickingInfo = (params: { info: PickingInfo<VesselTrackPickingObject> }) => {
    const { info } = params
    const object = {
      ...(info.object || ({} as VesselTrackProperties)),
      subcategory: DataviewType.Track,
    }
    if (this.state.points?.length && info.coordinate) {
      let closestPoint: TrackPoint | undefined
      if (info.sourceLayer instanceof VesselTrackPositionLayer) {
        const pointIndex = (info.object?.properties as { pointIndex?: number })?.pointIndex
        closestPoint = pointIndex !== undefined ? this.state.points[pointIndex] : undefined
        object.interactionType = 'point'
      } else {
        const nearestIds = around(this.state.pointIndex, info.coordinate[0], info.coordinate[1], 1)
        closestPoint = this.state.points[nearestIds[0]]
      }
      if (closestPoint) {
        // updateState already computed the course within each segment, so it never bridges a
        // gap or another track.
        object.timestamp = closestPoint.timestamp || undefined
        object.course = closestPoint.course ?? undefined
        object.speed = closestPoint.speed ?? undefined
        object.depth = closestPoint.elevation ?? undefined
      }
    }
    return { ...info, object }
  }

  updateState = ({ changeFlags, oldProps }: UpdateParameters<Layer<VesselTrackLayerProps>>) => {
    if (
      changeFlags.dataChanged ||
      oldProps.startTime !== this.props.startTime ||
      oldProps.endTime !== this.props.endTime
    ) {
      const segments = this.getSegments({
        includeMiddlePoints: true,
        includeCoordinates: true,
        startTime: this.props.startTime,
        endTime: this.props.endTime,
        gapSegmentThreshold: this.props.gapSegmentThreshold,
      })
      // getSegments already splits the track at gaps, so compute the course per segment:
      // it resets at every gap boundary and never bridges a hidden gap.
      const pointsWithCourse = (segments || []).flatMap((segment) => {
        if (!segment.length) return []
        return segment.flatMap((point, index) => {
          if (index < segment.length - 1) {
            const nextPoint = segment[index + 1]
            if (nextPoint.latitude === point.latitude && nextPoint.longitude === point.longitude) {
              return []
            }
            if (point.longitude && point.latitude && nextPoint?.longitude && nextPoint?.latitude) {
              try {
                const course = rhumbBearing(
                  [point.longitude, point.latitude] as Position,
                  [nextPoint.longitude, nextPoint.latitude] as Position
                )
                return { ...point, course }
              } catch {
                return []
              }
            }
            return []
          }
          return { ...point, course: 0 }
        })
      })
      // Always replace the state, so an empty range clears the previous positions.
      const pointIndex = new KDBush(pointsWithCourse.length)
      pointsWithCourse.forEach(({ longitude, latitude }) => {
        pointIndex.add(longitude!, latitude!)
      })
      pointIndex.finish()
      this.setState({
        points: pointsWithCourse,
        pointIndex,
        positions: getPositions(pointsWithCourse, {
          startTime: this.props.startTime,
          endTime: this.props.endTime,
        }),
      })
    }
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

    if (
      (visualizationMode === 'positions' || visualizationMode === 'points') &&
      this.state.points?.length
    ) {
      trackLayers.push(
        new VesselTrackPositionLayer({
          ...props,
          pickable: true,
          id: `${id}-positions`,
          data: this.state.positions,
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

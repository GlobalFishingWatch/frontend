import type { Layer, LayerProps, PickingInfo, UpdateParameters } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { bbox, featureCollection, point, rhumbBearing } from '@turf/turf'
import { uniq } from 'es-toolkit'
import type { Position } from 'geojson'
import { extent } from 'simple-statistics'

import type { ThinningLevels } from '@globalfishingwatch/api-client'
import { getIsRateLimitExceeded, THINNING_LEVELS } from '@globalfishingwatch/api-client'
import type { EventTypes } from '@globalfishingwatch/api-types'
import { DataviewCategory, DataviewType } from '@globalfishingwatch/api-types'
import { type Bbox, getUTCDateTime } from '@globalfishingwatch/data-transforms'
import { getVesselIdFromInstanceId } from '@globalfishingwatch/dataviews-client'
import {
  getVesselGraphExtentClamped,
  toAbsoluteTimestamp,
  toRelativeTimestamp,
  VESSEL_TRACKS_LOADER_ID,
  VesselEventsLoader,
  VesselTrackLoader,
} from '@globalfishingwatch/deck-loaders'

import { LayerGroup } from '#config/sort.config'
import { fetchWithGFWAPI } from '#layers/_shared/api'
import type { DeckLayerPickingObject, DeckLayerProps } from '#types'
import { getLayerGroupOffset } from '#utils'
import { deckToHexColor } from '#utils/colors'

import {
  EVENT_LAYER_TYPE,
  TRACK_DEFAULT_THINNING,
  TRACK_DEFAULT_THINNING_CONFIG,
  TRACK_LAYER_TYPE,
} from './vessel.config'
import type {
  _VesselLayerProps,
  VesselDeckLayersEvent,
  VesselEventPickingInfo,
  VesselEventPickingObject,
  VesselEventProperties,
  VesselPositionProperties,
  VesselTrackPickingInfo,
  VesselTrackPickingObject,
  VesselTrackProperties,
} from './vessel.types'
import type { GetSegmentsFromDataParams } from './vessel.utils'
import { getEvents, getVesselResourceChunks } from './vessel.utils'
import type { _VesselEventsLayerProps } from './VesselEventsLayer'
import { VesselEventsLayer } from './VesselEventsLayer'
import type { VesselTrackPositionFeature } from './VesselPositionLayer'
import { VesselTrackPositionLayer } from './VesselPositionLayer'
import type { VesselTrackLayerProps } from './VesselTrackLayer'
import { VesselTrackLayer } from './VesselTrackLayer'

export type VesselEventsLayerProps = Omit<_VesselEventsLayerProps, 'type'> & {
  events: VesselDeckLayersEvent[]
}

export type VesselLayerProps = DeckLayerProps<
  Omit<VesselTrackLayerProps, 'highlightStartTime' | 'highlightEndTime' | 'highlightEventIds'> &
    Omit<VesselEventsLayerProps, 'highlightStartTime' | 'highlightEndTime' | 'highlightEventIds'> &
    _VesselLayerProps
>

type VesselLayerState = {
  errors: {
    [key in EventTypes | 'track']?: string
  }
  // Bumped per sublayer type by reloadErroredSublayers, part of the chunk ids so deck refetches them
  reloads?: {
    [key in EventTypes | 'track']?: number
  }
  highlightedFeatures: DeckLayerPickingObject[]
  highlightStartTime?: number
  highlightEndTime?: number
  highlightEventIds?: string[]
}
/**
 * Each bbox is shifted by ±360 when that keeps the union narrower,
 * so tracks crossing the antimeridian don't span the whole world.
 */
export function mergeBboxes(bboxes: Bbox[]): Bbox {
  return bboxes.reduce((merged, current) => {
    const [west, south, east, north] = current
    const candidates: Bbox[] = [
      current,
      [west + 360, south, east + 360, north],
      [west - 360, south, east - 360, north],
    ]
    const best = candidates.reduce((a, b) =>
      Math.max(merged[2], b[2]) - Math.min(merged[0], b[0]) <
      Math.max(merged[2], a[2]) - Math.min(merged[0], a[0])
        ? b
        : a
    )
    return [
      Math.min(merged[0], best[0]),
      Math.min(merged[1], best[1]),
      Math.max(merged[2], best[2]),
      Math.max(merged[3], best[3]),
    ] as Bbox
  })
}

let warnLogged = false
export class VesselLayer extends CompositeLayer<VesselLayerProps & LayerProps> {
  static layerName = 'VesselLayer'
  declare state: VesselLayerState
  _lastTrackThinningLevel?: ThinningLevels

  initializeState() {
    super.initializeState(this.context)
    this.state = {
      errors: {},
      highlightedFeatures: [],
    }
  }

  get isLoaded(): boolean {
    return this.getAllSublayersLoaded()
  }

  get cacheHash(): string {
    const { id, color, gapSegmentThreshold } = this.props
    const filters = this.getFilters()
    return `${id}-${color.join('')}-${Object.values(filters).filter(Boolean).join('-')}-${gapSegmentThreshold}-${this.getVesselLayersRateLimited()}`
  }

  getPickingInfo = ({
    info,
  }: {
    info: PickingInfo<VesselEventProperties | VesselTrackProperties | VesselPositionProperties>
  }): VesselEventPickingInfo | VesselTrackPickingInfo => {
    const vesselId = getVesselIdFromInstanceId(this.props.id)

    const baseObject = {
      ...(info.object || ({} as VesselTrackProperties | VesselEventProperties)),
      layerId: this.root.id,
      title: this.props.name,
      vesselId,
      id: vesselId,
      color: deckToHexColor(this.props.color),
      category: DataviewCategory.Vessels,
    }

    if (
      info.sourceLayer instanceof VesselTrackLayer ||
      info.sourceLayer instanceof VesselTrackPositionLayer
    ) {
      const { timestamp, speed, depth, course } =
        (info.sourceLayer instanceof VesselTrackLayer
          ? (info.object as VesselTrackProperties)
          : (info.object as VesselPositionProperties | undefined)?.properties) ?? {}
      const interactionType =
        (info.object as VesselPositionProperties)?.interactionType !== undefined
          ? (info.object as VesselTrackProperties)?.interactionType
          : info.sourceLayer instanceof VesselTrackPositionLayer
            ? 'point'
            : 'segment'
      return {
        ...info,
        object: {
          ...baseObject,
          kind: 'vessel-track',
          subcategory: DataviewType.Track,
          timestamp,
          speed,
          depth,
          course,
          interactionType,
        } as VesselTrackPickingObject,
      }
    }

    const object = {
      ...baseObject,
      kind: 'vessel-event',
      id: (info.object as VesselEventProperties)?.id,
      subcategory: DataviewType.VesselEvents,
    } as VesselEventPickingObject
    if (!info.object) {
      info.object = {} as VesselEventPickingObject
    }
    // info.object.getDetail = async () => {
    //   return GFWAPI.fetch(`/events/${info.object?.properties.id}`)
    // }
    return { ...info, object }
  }

  onSublayerError = (type: EventTypes | 'track', error: any) => {
    console.warn(error)
    this.setState({
      errors: { ...this.state.errors, [type]: error },
    })
    return true
  }

  shouldUpdateState({ changeFlags }: UpdateParameters<Layer<VesselLayerProps & LayerProps>>) {
    if (changeFlags.propsOrDataChanged) {
      return true
    }
    if (changeFlags.viewportChanged) {
      const viewport = this.internalState?.viewport ?? this.context.viewport
      if (!viewport) {
        return false
      }
      return (
        this._getTrackThinningLevel(viewport.zoom, this.props.trackThinningZoomConfig) !==
        this._lastTrackThinningLevel
      )
    }
    return false
  }

  _getTrackThinningLevel(
    zoom: number,
    trackThinningZoomConfig: VesselTrackLayerProps['trackThinningZoomConfig'] = TRACK_DEFAULT_THINNING_CONFIG
  ): ThinningLevels {
    return (
      Object.entries(trackThinningZoomConfig)
        .sort(([zoomLevelA], [zoomLevelB]) => parseInt(zoomLevelA) - parseInt(zoomLevelB))
        .findLast(([zoomLevel]) => zoom >= parseInt(zoomLevel))?.[1] || TRACK_DEFAULT_THINNING
    )
  }

  _getTracksUrl({
    start,
    end,
    trackUrl,
    zoom,
    trackThinningZoomConfig = TRACK_DEFAULT_THINNING_CONFIG,
  }: {
    start: string
    end: string
    trackUrl: string
    zoom: number
    trackThinningZoomConfig?: VesselTrackLayerProps['trackThinningZoomConfig']
  }) {
    const trackUrlObject = new URL(trackUrl)
    trackUrlObject.searchParams.append('start-date', start)
    trackUrlObject.searchParams.append('end-date', end)
    const thinningLevel = this._getTrackThinningLevel(zoom, trackThinningZoomConfig)

    Object.entries(THINNING_LEVELS[thinningLevel]).forEach(([key, value]) => {
      trackUrlObject.searchParams.set(key, value?.toString())
    })
    const format = trackUrlObject.searchParams.get('format') || 'DECKGL'
    if (format !== 'DECKGL' && !warnLogged) {
      console.warn(`only DECKGL format is supported, the current format (${format}) was replaced`)
      warnLogged = true
    }
    trackUrlObject.searchParams.set('format', 'DECKGL')
    return trackUrlObject.toString()
  }

  _getVesselChunks = () => {
    const { startTime, endTime, strictTimeRange, bufferedStartTime, bufferedEndTime } = this.props
    if (!startTime || !endTime) {
      return []
    }
    const loadStart = bufferedStartTime ?? startTime
    const loadEnd = bufferedEndTime ?? endTime

    const chunks = strictTimeRange
      ? [{ start: getUTCDateTime(loadStart).toISO()!, end: getUTCDateTime(loadEnd).toISO()! }]
      : getVesselResourceChunks(loadStart, loadEnd)
    return chunks
  }

  setHighlightedTime({ start, end }: { start?: number; end?: number }) {
    if (!this.state) {
      return
    }
    this.setState({
      highlightStartTime: start,
      highlightEndTime: end,
    })
  }

  setHighlightEventIds(highlightEventIds: string[]) {
    if (!this.state) {
      return
    }
    this.setState({ highlightEventIds })
  }

  _getVesselTrackLayers() {
    const {
      trackUrl,
      visible,
      startTime,
      endTime,
      color,
      highlightEventStartTime,
      highlightEventEndTime,
      minSpeedFilter,
      maxSpeedFilter,
      trackThinningZoomConfig,
      minElevationFilter,
      maxElevationFilter,
      trackGraphExtent,
      colorBy,
      trackVisualizationMode,
      gapSegmentThreshold,
    } = this.props
    const { highlightStartTime, highlightEndTime } = this.state || {}
    const hoveredFeature = this.state.highlightedFeatures.find(
      (f): f is VesselTrackPickingObject =>
        (f as VesselTrackPickingObject).subcategory === DataviewType.Track
    )

    // No trackUrl is a valid state, e.g. guest users can't load vessel tracks
    if (!trackUrl || !visible) {
      return []
    }
    const { zoom } = this.context.viewport
    this._lastTrackThinningLevel = this._getTrackThinningLevel(zoom, trackThinningZoomConfig)
    const chunks = this._getVesselChunks()
    return chunks.flatMap(({ start, end }) => {
      if (!start || !end) {
        return []
      }
      // Only the on/off state is part of the identity: the gap value is applied at render time
      // (shader uniform + segment helper), so changing it must not trigger a reparse/reload.
      const computeGaps = Boolean(gapSegmentThreshold)
      const chunkId = `${TRACK_LAYER_TYPE}-${start}-${end}-${computeGaps ? 'gaps' : ''}${this._getReloadSuffix('track')}`
      return new VesselTrackLayer(
        this.getSubLayerProps({
          id: chunkId,
          visible,
          data: this._getTracksUrl({
            start,
            end,
            trackUrl,
            zoom,
            trackThinningZoomConfig,
          }),
          fetch: fetchWithGFWAPI,
          loadOptions: {
            worker: false,
            [VESSEL_TRACKS_LOADER_ID]: {
              computeGaps,
            },
          },
          gapSegmentThreshold,
          visualizationMode: trackVisualizationMode,
          trackGraphExtent,
          type: TRACK_LAYER_TYPE,
          loaders: [VesselTrackLoader],
          _pathType: 'open',
          widthUnits: 'pixels',
          widthScale: 1,
          // No wrapLongitude: with _pathType deck skips path normalization, so it would be a
          // no-op. The API DECKGL format already splits paths at the antimeridian.
          jointRounded: true,
          capRounded: true,
          getColor: color,
          colorBy,
          startTime,
          endTime,
          highlightStartTime,
          highlightEndTime,
          highlightEventStartTime,
          highlightEventEndTime,
          minSpeedFilter,
          maxSpeedFilter,
          minElevationFilter,
          maxElevationFilter,
          hoveredTime: hoveredFeature?.timestamp,
          getPolygonOffset: (params: any) => getLayerGroupOffset(LayerGroup.Track, params),
          onError: (e: any) => this.onSublayerError('track', e),
        })
      )
    })
  }

  _getVesselEventLayers(): VesselEventsLayer[] {
    const { visible, visibleEvents, events } = this.props
    const { highlightEventIds } = this.state || {}
    const hoveredEventIds = this.state.highlightedFeatures.map((f) => f.id).filter(Boolean)
    const mergedHighlightEventIds = uniq([...(highlightEventIds || []), ...hoveredEventIds])
    if (!visible) {
      return []
    }

    const chunks = this._getVesselChunks()
    const rateLimited = this.getVesselLayersRateLimited()
    // return one layer with all events if we are consuming the data object from app resources
    return events?.flatMap(({ url, type, datasetId }) => {
      if (!visibleEvents?.includes(type)) {
        return []
      }
      return chunks.flatMap(({ start, end }) => {
        const chunkId = `${this.props.id}-${EVENT_LAYER_TYPE}-${type}-${datasetId}-${start}-${end}${this._getReloadSuffix(type)}`
        const eventUrl = new URL(url)
        eventUrl.searchParams.append('start-date', start as string)
        eventUrl.searchParams.append('end-date', end as string)

        return new VesselEventsLayer({
          ...this.props,
          id: chunkId,
          data: eventUrl.toString(),
          fetch: fetchWithGFWAPI,
          type,
          visible: !rateLimited,
          highlightEventIds: mergedHighlightEventIds,
          loaders: [VesselEventsLoader],
          onError: (e: any) => this.onSublayerError(type, e),
        })
      })
    })
  }

  setHighlightedFeatures(highlightedFeatures: DeckLayerPickingObject[]) {
    if (!this.state) {
      return
    }
    this.setState({ highlightedFeatures })
  }

  /** Last point of the track, course inferred from the point before it */
  _getLastPositionFeature(): VesselTrackPositionFeature | undefined {
    const { startTime, endTime } = this.props
    const trackData = this.getVesselTrackData()
    for (let i = trackData.length - 1; i >= 0; i--) {
      const chunk = trackData[i]
      const timestamps = chunk?.attributes?.getTimestamp?.value
      if (!timestamps?.length) {
        continue
      }
      const relativeEnd = toRelativeTimestamp(endTime, chunk.timestampBase ?? 0)
      let index = timestamps.length - 1
      while (index >= 0 && timestamps[index] > relativeEnd) {
        index--
      }
      if (index < 0) {
        continue
      }
      if (toAbsoluteTimestamp(timestamps[index], chunk.timestampBase ?? 0) < startTime) {
        return undefined
      }
      const coordIndex = index * 2
      const path = chunk.attributes.getPath.value
      const coords = [path[coordIndex], path[coordIndex + 1]]
      const prevCoords = index > 0 ? [path[coordIndex - 2], path[coordIndex - 1]] : undefined
      return point(coords, {
        layerId: this.root.id,
        // ponytail: no course attribute in the track data, bearing from the previous point is enough
        course: prevCoords ? rhumbBearing(prevCoords, coords) : 0,
        timestamp: toAbsoluteTimestamp(timestamps[index], chunk.timestampBase ?? 0),
        speed: chunk.attributes.getSpeed.value[index],
        depth: chunk.attributes.getElevation.value[index],
      })
    }
    return undefined
  }

  _getVesselPositionLayer() {
    const { visible, color, name, showVesselIcon, showLastPositionIcon } = this.props
    const { highlightStartTime, highlightEndTime } = this.state || {}
    const trackData = this.getVesselTrackData()

    if (!visible || !showVesselIcon || !trackData?.length) {
      return []
    }

    const hoveredFeature = this.state.highlightedFeatures.find(
      (f): f is VesselTrackPickingObject =>
        (f as VesselTrackPickingObject).subcategory === DataviewType.Track
    )

    if (hoveredFeature?.interactionType === 'point') {
      return [
        new VesselTrackPositionLayer(
          this.getSubLayerProps({
            visible,
            pickable: true,
            data: [hoveredFeature],
            getColor: color,
            name,
            iconSize: 18,
            iconBorder: true,
            useCollisionFilter: false,
            showLabel: true,
          })
        ),
      ]
    }

    const start = highlightStartTime || hoveredFeature?.timestamp
    const end = highlightEndTime || hoveredFeature?.timestamp
    let data: VesselTrackPositionFeature[] = []

    if (start && end) {
      const highlightCenter = end - (end - start) / 2
      let timestampIndex = -1
      // getTimestamp values are relative to each chunk's own timestampBase
      const chunkIndex = trackData.findIndex((chunk) => {
        const chunkBase = chunk.timestampBase ?? 0
        const relativeHighlightCenter = toRelativeTimestamp(highlightCenter, chunkBase)
        if (
          chunk.attributes &&
          chunk.attributes.getTimestamp.value[0] < relativeHighlightCenter &&
          chunk.attributes.getTimestamp.value[chunk.attributes.getTimestamp.value.length - 1] >
            relativeHighlightCenter
        ) {
          timestampIndex = chunk.attributes.getTimestamp.value.findIndex((t, i) => {
            return (
              !chunk.startIndices.includes(i) &&
              t >= relativeHighlightCenter &&
              chunk.attributes.getTimestamp.value[i - 1] < relativeHighlightCenter
            )
          })
          return true
        } else {
          return false
        }
      })

      if (chunkIndex !== -1 && timestampIndex !== -1) {
        const coordIndex = timestampIndex * 2
        const pointCoords = [
          trackData[chunkIndex].attributes.getPath.value[coordIndex],
          trackData[chunkIndex].attributes.getPath.value[coordIndex + 1],
        ]
        const nextPointCoords = [
          trackData[chunkIndex].attributes.getPath.value[coordIndex + 2],
          trackData[chunkIndex].attributes.getPath.value[coordIndex + 3],
        ]
        const pointBearing = rhumbBearing(pointCoords, nextPointCoords)
        const centerPoint = point(pointCoords, {
          layerId: this.root.id,
          course: pointBearing,
          timestamp: toAbsoluteTimestamp(
            trackData[chunkIndex].attributes.getTimestamp.value[timestampIndex],
            trackData[chunkIndex].timestampBase ?? 0
          ),
          speed: trackData[chunkIndex].attributes.getSpeed.value[timestampIndex],
          depth: trackData[chunkIndex].attributes.getElevation.value[timestampIndex],
        })
        if (centerPoint) {
          data = [centerPoint]
        }
      }
    }

    if (!data.length && showLastPositionIcon) {
      const lastPosition = this._getLastPositionFeature()
      if (lastPosition) {
        data = [lastPosition]
      }
    }

    return [
      new VesselTrackPositionLayer(
        this.getSubLayerProps({
          visible,
          pickable: true,
          data,
          getColor: color,
          name,
          showLabel: true,
        })
      ),
    ]
  }

  renderLayers() {
    const { startTime, endTime } = this.props
    if (!startTime || !endTime) {
      return []
    }
    return [
      ...this._getVesselTrackLayers(),
      ...this._getVesselEventLayers(),
      ...this._getVesselPositionLayer(),
    ]
  }

  getTrackLayers() {
    return this.getSubLayers().filter((l) => l.id.includes(TRACK_LAYER_TYPE)) as VesselTrackLayer[]
  }

  getEventLayers() {
    return this.getSubLayers().filter((l) => l.id.includes(EVENT_LAYER_TYPE)) as VesselEventsLayer[]
  }

  getVesselName() {
    return this.props.name
  }

  getColor() {
    return deckToHexColor(this.props.color)
  }

  getFilters() {
    const { minSpeedFilter, maxSpeedFilter, minElevationFilter, maxElevationFilter } = this.props
    return {
      minSpeedFilter,
      maxSpeedFilter,
      minElevationFilter,
      maxElevationFilter,
    }
  }

  getVesselsData() {
    return this.getSubLayers().map((l) => l.props.data)
  }

  getVesselEventsData(types?: EventTypes[]) {
    // Same as the map: no events while any of the vessel requests is rate limited
    if (this.getVesselLayersRateLimited()) {
      return []
    }
    return getEvents(this.getEventLayers(), {
      types,
      startTime: this.props.startTime,
      endTime: this.props.endTime,
    })
  }

  getVesselTrackData() {
    return this.getTrackLayers()?.flatMap((l) => l.getData())
  }

  getVesselTrackSegments(params = {} as GetSegmentsFromDataParams) {
    return this.getTrackLayers()?.flatMap((l) => l.getSegments(params))
  }

  getVesselTrackGraphExtent(graph: 'speed' | 'elevation') {
    const extents = this.getTrackLayers()?.flatMap((l) => {
      return l.getGraphExtent(graph)
    })
    if (!extents?.length) return []
    return getVesselGraphExtentClamped(extent(extents), graph)
  }

  getVesselTrackBounds(params = {} as { startDate?: number | string; endDate?: number | string }) {
    const trackLayerBboxes = this.getTrackLayers()
      .map((l) => l.getBbox(params))
      .filter(Boolean)
    if (!trackLayerBboxes.length) return null
    if (trackLayerBboxes.length === 1) return trackLayerBboxes[0]

    return mergeBboxes(trackLayerBboxes as Bbox[])
  }

  getVesselEventsBounds() {
    const { startTime, endTime } = this.props
    const events = this.getVesselEventsData()
    const filteredEvents = events
      .filter(
        (event) =>
          (!endTime || (event.start as number) < endTime) &&
          (!startTime || (event.end as number) > startTime)
      )
      .map((e) => point(e.coordinates as Position))
    return (filteredEvents ? bbox(featureCollection([...filteredEvents])) : []) as Bbox
  }

  getVesselEventsLayersLoaded() {
    const eventLayers = this.getEventLayers()
    if (!eventLayers.length) return true
    return eventLayers.every((l) => {
      return l.isLoaded || this.getVesselLayersError(l.props.type)
    })
  }

  getVesselTracksLayersLoaded() {
    if (this.getTrackLayers().length === 0) {
      return true
    }
    return (
      (this.getTrackLayers().length > 0 && this.getTrackLayers().every((l) => l.isLoaded)) ||
      this.getVesselLayersError('track')
    )
  }

  getVesselLayersError(type: `${EventTypes}` | 'track' | 'events') {
    if (!this.state) {
      return false
    }
    if (type === 'events') {
      return Object.entries(this.state.errors).some(([key, value]) => key !== 'track' && value)
    }
    return this.state.errors?.[type] !== undefined
  }

  getVesselLayersRateLimited(): boolean {
    return Object.values(this.state?.errors ?? {}).some((value) => {
      const error = value as unknown as { status?: number; cause?: { status?: number } } | undefined
      return getIsRateLimitExceeded({ status: error?.status ?? error?.cause?.status })
    })
  }

  reloadErroredSublayers() {
    const { errors, reloads = {} } = this.state
    const erroredTypes = Object.keys(errors) as (EventTypes | 'track')[]
    if (erroredTypes.length) {
      this.setState({
        errors: {},
        reloads: {
          ...reloads,
          ...Object.fromEntries(erroredTypes.map((type) => [type, (reloads[type] ?? 0) + 1])),
        },
      })
    }
  }

  private _getReloadSuffix(type: EventTypes | 'track') {
    const reload = this.state?.reloads?.[type]
    return reload ? `-reload-${reload}` : ''
  }

  getAllSublayersLoaded() {
    return this.getVesselEventsLayersLoaded() && this.getVesselTracksLayersLoaded()
  }
}

import { useEffect, useMemo, useState } from 'react'
import { useSelector } from 'react-redux'
import { atom, useAtom, useAtomValue } from 'jotai'

import type { TrackSegment } from '@globalfishingwatch/api-types'
import { DatasetTypes, ResourceStatus } from '@globalfishingwatch/api-types'
import type { DatasetEventSource } from '@globalfishingwatch/datasets-client'
import { getDatasetSource } from '@globalfishingwatch/datasets-client'
import type { DeckLayerAtom } from '@globalfishingwatch/deck-layer-composer'
import { useGetDeckLayers } from '@globalfishingwatch/deck-layer-composer'
import type { UserTracksLayer, VesselLayer } from '@globalfishingwatch/deck-layers'
import type {
  HighlighterCallbackFnArgs,
  TimebarChartChunk,
  TimebarChartData,
  TimebarChartItem,
  TrackChunkProps,
  TrackEventChunkProps,
} from '@globalfishingwatch/timebar'

import {
  selectTimebarTrackDataviews,
  selectTimebarVesselsDataviews,
  selectTrackDataviews,
} from 'features/_map/dataviews/selectors/dataviews.instances.selectors'
import { useTimebarVisualisationConnect } from 'features/_map/timebar/timebar.hooks'
import { selectTimebarGraph } from 'features/_map/workspace/selectors/app.timebar.selectors'
import { selectWorkspaceVisibleEventsArray } from 'features/_map/workspace/workspace.selectors'
import { selectDebugOptions } from 'features/debug/debug.slice'
import { t } from 'features/i18n/i18n'
import { TimebarGraphs, TimebarVisualisations } from 'types'
import { getEventDescription } from 'utils/events'

const isVesselLayerInstance = (instance: VesselLayer | UserTracksLayer): instance is VesselLayer =>
  'getVesselTrackSegments' in instance

// useGetDeckLayers matches by id only and its generic is an unchecked cast, so a layer with a
// matching id that is not a track layer would crash on getColor()/getSegments() (FRONTEND-YN)
const useTrackLayersOnly = <L extends VesselLayer | UserTracksLayer>(layers: DeckLayerAtom<L>[]) =>
  useMemo(
    () =>
      layers.filter(
        ({ instance }) =>
          !!instance && ('getVesselTrackSegments' in instance || 'getSegments' in instance)
      ),
    [layers]
  )

const getUserTrackHighlighterLabel = ({ chunk }: HighlighterCallbackFnArgs) => {
  return (chunk.props as TrackChunkProps)?.id || ''
}

const hasUniqueChunks = (segments: TrackSegment[]) => {
  return segments?.[0]?.some((segment) => segment.id)
}

export const useVesselTracksLayers = () => {
  const dataviews = useSelector(selectTimebarVesselsDataviews)
  const ids = useMemo(() => {
    return dataviews.map((d) => d.id)
  }, [dataviews])
  return useTrackLayersOnly(useGetDeckLayers<VesselLayer>(ids))
}

export const useTimebarTracksLayers = () => {
  const dataviews = useSelector(selectTimebarTrackDataviews)
  const ids = useMemo(() => {
    return dataviews.map((d) => d.id)
  }, [dataviews])
  return useTrackLayersOnly(useGetDeckLayers<VesselLayer | UserTracksLayer>(ids))
}

export const useTimebarLayers = () => {
  const timebarGraph = useSelector(selectTimebarGraph)
  const vesselTracksLayers = useVesselTracksLayers()
  const timebarTracksLayers = useTimebarTracksLayers()

  return timebarGraph === 'speed' || timebarGraph === 'elevation'
    ? vesselTracksLayers
    : timebarTracksLayers
}

const vesselTracksAtom = atom<VesselTrackAtom | undefined>(undefined)
export const useTimebarVesselTracksData = () => {
  return useAtomValue(vesselTracksAtom)
}

type TimebarChartDataProps = { segmentsOffsetY: boolean; color: string }
type VesselTrackAtom = TimebarChartData<any>
export const useTimebarVesselTracks = () => {
  const { timebarVisualisation } = useTimebarVisualisationConnect()
  const timebarGraph = useSelector(selectTimebarGraph)
  const debugOptions = useSelector(selectDebugOptions)
  const [tracks, setVesselTracks] = useAtom(vesselTracksAtom)

  const trackLayers = useTimebarLayers()
  const tracksLoaded = useMemo(
    () => trackLayers.flatMap((v) => (v.loaded ? v.id : [])).join(','),
    [trackLayers]
  )
  const tracksColorHash = useMemo(
    () =>
      trackLayers
        .flatMap((v) => {
          const color = v.instance.getColor()
          const cacheHash =
            'cacheHash' in v.instance && v.instance.cacheHash
              ? (v.instance.cacheHash as string)
              : ''
          if (!color && !cacheHash) {
            return []
          }
          return `${color}-${cacheHash}`
        })
        .join(','),
    [trackLayers]
  )

  useEffect(() => {
    if (!trackLayers?.length || timebarVisualisation !== TimebarVisualisations.Vessel) {
      return
    }
    setVesselTracks((tracks) => {
      if (!tracks?.length) {
        return tracks
      }
      return tracks.map((track, index) => {
        if (!trackLayers[index]) {
          return track
        }
        const color = trackLayers[index]?.instance?.getColor()
        return {
          ...track,
          color,
          chunks: track.chunks.map((chunk) => {
            return {
              ...chunk,
              color,
            }
          }),
        }
      })
    })
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [tracksColorHash, timebarVisualisation])

  useEffect(() => {
    requestAnimationFrame(() => {
      if (trackLayers?.length && timebarVisualisation === TimebarVisualisations.Vessel) {
        const vesselTracks = trackLayers.flatMap(({ instance, loaded }) => {
          const status = loaded ? ResourceStatus.Finished : ResourceStatus.Loading

          const trackGraphData: TimebarChartItem<TimebarChartDataProps> = {
            id: instance.id,
            color: instance.getColor(),
            chunks: [] as TimebarChartChunk<TimebarChartDataProps>[],
            status,
            props: {
              segmentsOffsetY: false,
            },
            getHighlighterLabel: getUserTrackHighlighterLabel,
            getHighlighterIcon: 'vessel',
          }

          if (status === ResourceStatus.Finished) {
            const segments = isVesselLayerInstance(instance)
              ? instance.getVesselTrackSegments({
                  ...((debugOptions?.vesselsAsPositions || instance?.props.gapSegmentThreshold) && {
                    includeMiddlePoints: true,
                  }),
                })
              : instance.getSegments()
            if (!trackGraphData.props) {
              trackGraphData.props = {} as TimebarChartDataProps
            }
            trackGraphData.props.segmentsOffsetY =
              !isVesselLayerInstance(instance) && hasUniqueChunks(segments)
            if (segments?.length) {
              trackGraphData.chunks = segments?.map((segment) => {
                const start = segment[0]?.timestamp
                const color = segment[0]?.color || instance.getColor()
                const end = segment[segment.length - 1]?.timestamp
                return {
                  start,
                  end,
                  props: { color },
                  values: segment,
                } as TimebarChartChunk<TimebarChartDataProps>
              })
            }
          }
          return trackGraphData
        })
        setVesselTracks(vesselTracks as any)
      } else {
        setVesselTracks(undefined)
      }
    })
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [tracksLoaded, timebarGraph, tracksColorHash, timebarVisualisation])

  return tracks
}

const vesselTracksGraphAtom = atom<VesselTrackAtom | undefined>(undefined)

const getTrackGraphSpeedHighlighterLabel = ({ value }: HighlighterCallbackFnArgs) =>
  value ? `${value.value?.toFixed(2)} knots` : ''
// Label only. The graph itself keeps the raw negative elevations: tracks-graph.tsx
// derives its scale domain from `Math.min(...steps)` and flips its colour comparison
// when the orientation is 'down', so negating the data would invert the chart.
const getTrackGraphElevationighlighterLabel = ({ value }: HighlighterCallbackFnArgs) =>
  value?.value !== undefined ? `${Math.abs(value.value)} m` : ''

export const useTimebarVesselTracksGraph = () => {
  const { timebarVisualisation } = useTimebarVisualisationConnect()
  const timebarGraph = useSelector(selectTimebarGraph)
  const [tracksGraph, setVesselTracksGraph] = useAtom(vesselTracksGraphAtom)
  const trackLayers = useTimebarLayers()

  const tracksLoaded = useMemo(
    () => trackLayers.flatMap((v) => (v.loaded ? v.id : [])).join(','),
    [trackLayers]
  )
  const tracksColor = useMemo(
    () => trackLayers.flatMap((v) => v.instance.getColor()).join(','),
    [trackLayers]
  )

  useEffect(() => {
    if (
      !trackLayers?.length ||
      trackLayers?.length > 2 ||
      timebarVisualisation !== TimebarVisualisations.Vessel
    ) {
      return
    }
    setVesselTracksGraph((tracks) => {
      if (!tracks?.length) {
        return tracks
      }
      return tracks.map((track, index) => {
        if (!trackLayers[index]) {
          return track
        }
        return {
          ...track,
          color: trackLayers[index]?.instance?.getColor(),
        }
      })
    })
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [tracksColor, timebarVisualisation])

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const showGraph = timebarGraph === TimebarGraphs.Speed || timebarGraph === TimebarGraphs.Depth
      if (
        showGraph &&
        trackLayers?.length &&
        trackLayers?.length <= 2 &&
        timebarVisualisation === TimebarVisualisations.Vessel
      ) {
        const vesselTracks = trackLayers.flatMap(({ instance, loaded }) => {
          const status = loaded ? ResourceStatus.Finished : ResourceStatus.Loading
          const trackGraphData: TimebarChartItem = {
            id: instance.id,
            color: instance.getColor(),
            chunks: [] as TimebarChartChunk[],
            status,
            getHighlighterLabel:
              timebarGraph === TimebarGraphs.Speed
                ? getTrackGraphSpeedHighlighterLabel
                : getTrackGraphElevationighlighterLabel,
            getHighlighterIcon: 'vessel',
            filters: {
              ...(isVesselLayerInstance(instance) ? instance.getFilters() : {}),
            },
          }

          if (status === ResourceStatus.Finished) {
            const segments = isVesselLayerInstance(instance)
              ? instance.getVesselTrackSegments({ includeMiddlePoints: true })
              : instance.getSegments()

            if (segments?.length) {
              trackGraphData.chunks = segments?.flatMap((segment) => {
                if (!segment) {
                  return []
                }
                return {
                  start: segment[0].timestamp || Number.POSITIVE_INFINITY,
                  // TODO This assumes that segments ends at last value's timestamp, which is probably incorrect
                  end: segment[segment.length - 1].timestamp || Number.NEGATIVE_INFINITY,
                  values: segment.map((segmentPoint) => {
                    const value = (segmentPoint as any)?.[timebarGraph]
                    return {
                      timestamp: segmentPoint.timestamp,
                      value,
                    }
                  }),
                } as TimebarChartChunk
              })
            }
          }
          return trackGraphData
        })
        setVesselTracksGraph(vesselTracks as any)
      } else {
        setVesselTracksGraph((currentTracksGraph) =>
          currentTracksGraph === undefined ? currentTracksGraph : undefined
        )
      }
    })
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [tracksLoaded, timebarGraph, timebarVisualisation])

  const tracksFiltersHash = useMemo(() => {
    return trackLayers
      .flatMap(({ instance }) => [
        isVesselLayerInstance(instance) ? Object.values(instance.getFilters()).filter(Boolean) : [],
      ])
      .join(',')
  }, [trackLayers])

  useEffect(() => {
    setVesselTracksGraph((tracksGraph) => {
      return tracksGraph?.map((graph) => {
        const trackLayerInstance = trackLayers.find(
          (layer) => layer.instance?.id === graph.id
        )?.instance
        if (!trackLayerInstance) {
          return graph
        }
        const filters = isVesselLayerInstance(trackLayerInstance)
          ? trackLayerInstance.getFilters()
          : {}
        return {
          ...graph,
          filters,
        } as TimebarChartItem
      })
    })
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [tracksFiltersHash])

  return tracksGraph
}

const getTrackEventHighlighterLabel = (
  { chunk, expanded }: HighlighterCallbackFnArgs,
  { source }: { source?: DatasetEventSource } = {}
): string => {
  const { description, descriptionGeneric } = getEventDescription(chunk as any, { source })
  if (chunk.cluster) {
    return `${descriptionGeneric} (${chunk.cluster.numChunks} ${t((t) => t.event.events)})`
  }
  if (expanded) {
    return description as string
  }
  return descriptionGeneric as string
}

export const useTimebarVesselEvents = () => {
  const { timebarVisualisation } = useTimebarVisualisationConnect()
  const timebarGraph = useSelector(selectTimebarGraph)
  const visibleEvents = useSelector(selectWorkspaceVisibleEventsArray)
  const trackDataviews = useSelector(selectTrackDataviews)
  const [timebarVesselEvents, setTimebarVesselEvents] =
    useState<TimebarChartData<TrackEventChunkProps> | null>(null)
  const vessels = useTimebarLayers()
  const vesselsWithEventsLoaded = useMemo(
    () => vessels.flatMap((v) => (v.loaded ? v.id : [])).join(','),
    [vessels]
  )
  const eventsColor = useMemo(
    () => vessels.flatMap((v) => v.instance.getColor()).join(','),
    [vessels]
  )

  useEffect(() => {
    requestAnimationFrame(() => {
      if (
        vessels?.length &&
        vesselsWithEventsLoaded.length &&
        visibleEvents?.length &&
        timebarVisualisation === TimebarVisualisations.Vessel
      ) {
        const vesselEvents: TimebarChartData<any> = vessels.map(({ instance }) => {
          const isVesselLayer = isVesselLayerInstance(instance)
          const loaded = isVesselLayer ? instance.getVesselTracksLayersLoaded() : instance.isLoaded
          const status = loaded ? ResourceStatus.Finished : ResourceStatus.Loading
          const dataview = trackDataviews?.find((d) => d.id === instance.id)
          const infoDataset = dataview?.datasets?.find((d) => d.type === DatasetTypes.Vessels)
          const source = getDatasetSource(infoDataset?.id)
          return {
            id: instance.id,
            color: instance.getColor(),
            chunks:
              status === ResourceStatus.Finished
                ? isVesselLayer
                  ? instance.getVesselEventsData(visibleEvents)
                  : []
                : [],
            status,
            defaultLabel: isVesselLayer ? instance.getVesselName() : '',
            getHighlighterLabel: (e) => getTrackEventHighlighterLabel(e, { source }),
            getHighlighterIcon: 'vessel',
          } as TimebarChartItem<any>
        })
        setTimebarVesselEvents(vesselEvents)
      } else {
        setTimebarVesselEvents(null)
      }
    })
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [vesselsWithEventsLoaded, timebarGraph, visibleEvents, eventsColor, timebarVisualisation])

  return timebarVesselEvents
}

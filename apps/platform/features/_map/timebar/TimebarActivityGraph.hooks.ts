import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useSelector } from 'react-redux'
import { useAtomValue } from 'jotai'

import { getUTCDate } from '@globalfishingwatch/data-transforms'
import { getMergedDataviewId } from '@globalfishingwatch/dataviews-client'
import {
  deckLayerInstancesAtom,
  getAvailableIntervalsInDataviews,
  useFourwingsLayer,
} from '@globalfishingwatch/deck-layer-composer'
import type { FourwingsColorObject, FourwingsLayer } from '@globalfishingwatch/deck-layers'
import { getFourwingsChunk, getSublayersVisibleValuesHash } from '@globalfishingwatch/deck-layers'
import { isMultiHueColorRampId, rgbaToString } from '@globalfishingwatch/deck-layers/utils'
import { FOURWINGS_REAL_TIME_INTERVALS } from '@globalfishingwatch/deck-loaders'
import type { ActivityTimeseriesFrame, TimebarColorScale } from '@globalfishingwatch/timebar'
import { useTimebar } from '@globalfishingwatch/timebar'

import {
  selectRealTimeTimerange,
  selectTimebarSelectedDataviews,
  selectTimebarSelectedVisualizationMode,
} from 'features/_map/timebar/timebar.selectors'
import { selectViewport } from 'features/_map/workspace/selectors/app.viewport.selectors'
import { selectIsRealTimeMode } from 'features/_map/workspace/workspace.selectors'

import {
  getColorScaleHash,
  getGraphDataFromFourwingsHeatmap,
  getGraphDataFromFourwingsPositions,
  getLegendColorScale,
} from './timebar.utils'

const EMPTY_ACTIVITY_DATA = [] as ActivityTimeseriesFrame[]
const lastLegendRampByLayer = new Map<string, { domain: number[]; colors: string[] }>()

export const useHeatmapActivityGraph = () => {
  const [data, setData] = useState<ActivityTimeseriesFrame[]>([])
  const viewport = useSelector(selectViewport)
  const viewportChangeHash = useMemo(() => {
    if (!viewport) return ''
    return [viewport.zoom, viewport.latitude, viewport.longitude].map((v) => v.toFixed(2)).join(',')
  }, [viewport])
  const dataviews = useSelector(selectTimebarSelectedDataviews)
  const visualizationMode = useSelector(selectTimebarSelectedVisualizationMode)
  const isRealTimeMode = useSelector(selectIsRealTimeMode)
  const realTimeTimerange = useSelector(selectRealTimeTimerange)
  const { start: rangeStart, end: rangeEnd } = useTimebar()
  const start = getUTCDate(rangeStart).getTime()
  const end = getUTCDate(rangeEnd).getTime()
  const id = dataviews?.length ? getMergedDataviewId(dataviews) : ''
  const availableIntervals = isRealTimeMode
    ? FOURWINGS_REAL_TIME_INTERVALS
    : getAvailableIntervalsInDataviews(dataviews)
  const chunk = getFourwingsChunk({
    start,
    end,
    availableIntervals,
    ...(isRealTimeMode &&
      realTimeTimerange && {
        intervalCacheMode: 'NONE',
        bufferedStartTime: getUTCDate(realTimeTimerange.start).getTime(),
        bufferedEndTime: getUTCDate(realTimeTimerange.end).getTime(),
      }),
  })
  const fourwingsActivityLayer = useFourwingsLayer(id)
  const { loaded, instance } = fourwingsActivityLayer || {}
  const layerInstances = useAtomValue(deckLayerInstancesAtom)

  // the fallback keeps the last legend colours while the layer is not ready
  const colorLayer = (instance ?? layerInstances.find((layer) => layer.id === id)) as
    FourwingsLayer | undefined
  const colorSublayers = colorLayer?.props?.sublayers
  // keyed on the colour scale inputs, not on the instance: instances are recreated every timebar
  // frame, and a new colorScale makes the timebar rebuild its whole graph
  const colorScaleHash = getColorScaleHash(colorLayer)

  const colorScale: TimebarColorScale = useMemo(() => {
    if (colorSublayers?.length !== 1 || !isMultiHueColorRampId(colorSublayers[0].colorRamp)) {
      return undefined
    }

    const { colorDomain, colorRange } = colorLayer?.getColorScale?.() ?? {}
    const domain = colorDomain as number[] | undefined
    const colors = (colorRange as FourwingsColorObject[][] | undefined)?.[0]?.map(rgbaToString)
    if (domain?.length && colors?.length) {
      lastLegendRampByLayer.set(id, { domain, colors })
    }
    const ramp = lastLegendRampByLayer.get(id)
    const legendScale = ramp && getLegendColorScale(ramp.domain, ramp.colors)
    return (value: number) => colorLayer?.getColorByValue?.(value) ?? legendScale?.(value)
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [id, colorScaleHash])

  const onViewportDataChange = useEffectEvent(() => {
    if (!loaded || !instance) {
      return
    }
    const { sublayers, aggregationOperation } = instance.props
    const range = { start: chunk.bufferedStart, end: chunk.bufferedEnd, interval: chunk.interval }
    if (visualizationMode === 'positions') {
      const positions = instance.getViewportPositions()
      setData(
        getGraphDataFromFourwingsPositions(positions, {
          ...range,
          sublayersLength: sublayers.length,
        }) || EMPTY_ACTIVITY_DATA
      )
    } else {
      const cells = instance.getViewportData({ onlyValuesAndStartFrame: true })
      setData(
        cells?.length
          ? getGraphDataFromFourwingsHeatmap(cells, { ...range, sublayers, aggregationOperation })
          : EMPTY_ACTIVITY_DATA
      )
    }
  })

  const sublayersVisibleValuesHash = getSublayersVisibleValuesHash(instance?.props.sublayers)
  // read from the rendered sublayer: the atom instance gets new props before deck updates it, and
  // the layer cacheHash change re-renders this hook once the filtered positions are ready.
  // Positions only: the heatmap graph ignores scenes, and getLayer() is briefly undefined while
  // deck rebuilds the sublayers on every timebar step, which flipped the hash between undefined
  // and ',' and recomputed the whole graph twice per step
  const highlightedScenesHash =
    visualizationMode === 'positions'
      ? (instance
          ?.getLayer()
          ?.props.sublayers?.map((sublayer) => sublayer.highlightedSceneId)
          .filter(Boolean)
          .join(',') ?? '')
      : ''

  useEffect(() => {
    onViewportDataChange()
  }, [
    loaded,
    id,
    visualizationMode,
    viewportChangeHash,
    // Chunk bounds only move when the playhead crosses a chunk, so playback frames
    // don't recompute identical graph data 60 times per second.
    chunk.bufferedStart,
    chunk.bufferedEnd,
    chunk.interval,
    sublayersVisibleValuesHash,
    highlightedScenesHash,
  ])

  return useMemo(
    () => ({ loading: !loaded, heatmapActivity: data, dataviews, colorScale }),
    [data, loaded, dataviews, colorScale]
  )
}

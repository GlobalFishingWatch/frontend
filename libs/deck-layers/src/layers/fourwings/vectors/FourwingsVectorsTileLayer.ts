import type { DefaultProps, Layer, LayerContext, LayersList, UpdateParameters } from '@deck.gl/core'
import type {
  _Tile2DHeader as Tile2DHeader,
  _TileLoadProps as TileLoadProps,
  TileLayerProps,
} from '@deck.gl/geo-layers'
import { parse } from '@loaders.gl/core'
import { debounce } from 'es-toolkit'

import type { FourwingsFeature, FourwingsInterval } from '@globalfishingwatch/deck-loaders'
import { FourwingsVectorsLoader, getFourwingsInterval } from '@globalfishingwatch/deck-loaders'

import { IS_TEST_ENV } from '#config/layers.config'
import { getViewportFeatures } from '#layers/_shared/tiles.utils'
import {
  DYNAMIC_RAMP_VECTOR_CHANGE_THRESHOLD,
  HEATMAP_API_TILES_URL,
  MAX_RAMP_VALUES,
  VECTORS_MAX_ZOOM,
} from '#layers/fourwings/fourwings.config'
import { removeOutliers } from '#layers/fourwings/fourwings.stats'
import type {
  BaseFourwingsLayerProps,
  FourwingsDeckVectorSublayer,
  FourwingsPickingObject,
} from '#layers/fourwings/fourwings.types'
import { getFourwingsChunk, getIntervalFrames } from '#layers/fourwings/fourwings.utils'
import {
  EMPTY_FOURWINGS_TILE_DATA,
  getSublayersCacheKey,
} from '#layers/fourwings/fourwings-tile.utils'
import { FourwingsBaseTileLayer } from '#layers/fourwings/FourwingsBaseTileLayer'
import { FourwingsTileLayer } from '#layers/fourwings/FourwingsTileLayer'
import { fetchFourwingsTileBuffers } from '#layers/fourwings/heatmap/fourwings-heatmap.fetch'
import type {
  FourwingsChunk,
  FourwingsHeatmapTilesCache,
} from '#layers/fourwings/heatmap/fourwings-heatmap.types'
import { FourwingsAggregationOperation } from '#layers/fourwings/heatmap/fourwings-heatmap.types'
import {
  getDataUrl,
  getSublayersVisibleValuesHash,
  getTileDataCache,
  sliceCellValues,
} from '#layers/fourwings/heatmap/fourwings-heatmap.utils'
import { hexToRgbaString } from '#utils'

import { FourwingsVectorsLayer } from './FourwingsVectorsLayer'

export type FourwingsVectorsTileLayerState = {
  error: string
  tilesCache: FourwingsHeatmapTilesCache
  maxVelocity: number
  rampDirty: boolean
  viewportLoaded: boolean
  highlightedFeatures?: FourwingsPickingObject[]
}

const emptyHighlightedFeatures = [] as FourwingsPickingObject[]

// No extra chunks buffer, to avoid loading a lot of extra data
const VECTORS_CHUNKS_BUFFER = 0

// 'u' (eastward) first: the tile request lists datasets in this order, so value index 0 is 'u',
// and getFourwingsLayers must report the same sublayer. Copies, never reorders the props array
const sortVectorSublayers = (sublayers: FourwingsDeckVectorSublayer[]) =>
  [...sublayers].sort((a, b) => Number(b.vector === 'u') - Number(a.vector === 'u'))

export type _FourwingsVectorsTileLayerProps<DataT = FourwingsFeature> = Omit<
  BaseFourwingsLayerProps,
  'sublayers'
> & {
  data?: DataT
  debugTiles?: boolean
  availableIntervals?: FourwingsInterval[]
  sublayers: FourwingsDeckVectorSublayer[]
  temporalAggregation?: boolean
}

// TODO: decide if we intergrate it into the generic FourwingsLayer
export type FourwingsVectorsTileLayerProps = _FourwingsVectorsTileLayerProps &
  Partial<TileLayerProps<FourwingsFeature[]>>

const defaultProps: DefaultProps<FourwingsVectorsTileLayerProps> = {
  maxRequests: 100,
  debounceTime: 500,
  maxZoom: VECTORS_MAX_ZOOM,
  tilesUrl: HEATMAP_API_TILES_URL,
}

export class FourwingsVectorsTileLayer extends FourwingsBaseTileLayer<
  FourwingsVectorsTileLayerProps,
  FourwingsVectorsTileLayerState
> {
  static layerName = 'FourwingsVectorsTileLayer'
  static defaultProps = defaultProps

  initializeState(context: LayerContext) {
    super.initializeState(context)
    this.state = {
      error: '',
      tilesCache: getTileDataCache({
        zoom: Math.round(this.context.viewport.zoom),
        startTime: this.props.startTime,
        endTime: this.props.endTime,
        availableIntervals: this.props.availableIntervals,
        chunksBuffer: VECTORS_CHUNKS_BUFFER,
        temporalAggregation: this.props.temporalAggregation,
      }),
      maxVelocity: 0,
      rampDirty: false,
      viewportLoaded: false,
      highlightedFeatures: [],
    }
  }

  _getHighlightedFeatures() {
    return this.state.highlightedFeatures || emptyHighlightedFeatures
  }

  setHighlightedFeatures(highlightedFeatures: FourwingsPickingObject[]) {
    if (!this.state) {
      return
    }
    this.setState({ highlightedFeatures })
  }

  get cacheHash(): string {
    const { id, startTime, endTime } = this.props
    const colors = Array.from(new Set(this.props.sublayers.map((s) => s.color))).join(',')
    return `${id}-${startTime}-${endTime}-${colors}-${this.state?.rampDirty ?? false}-${this.viewportLoaded}-${getSublayersVisibleValuesHash(this.props.sublayers)}`
  }

  _calculateMaxVelocity = (): number => {
    const { startTime, endTime, availableIntervals, temporalAggregation } = this.props
    const currentZoomData = this.getData()
    if (!currentZoomData.length) {
      return this.state.maxVelocity
    }

    const { startFrame, endFrame } = getIntervalFrames({
      startTime,
      endTime,
      availableIntervals,
      bufferedStart:
        getTileDataCache({
          zoom: Math.round(this.context.viewport.zoom),
          startTime: this.props.startTime,
          endTime: this.props.endTime,
          availableIntervals: this.props.availableIntervals,
          chunksBuffer: VECTORS_CHUNKS_BUFFER,
        })?.bufferedStart || 0,
    })

    const dataSample =
      currentZoomData.length > MAX_RAMP_VALUES
        ? currentZoomData.filter(
            (d, i) => i % Math.ceil(currentZoomData.length / MAX_RAMP_VALUES) === 0
          )
        : currentZoomData

    const allVelocities = dataSample.flatMap((feature) => {
      if (!feature.properties?.velocities || !feature.properties.velocities.length) {
        return []
      }
      if (temporalAggregation) {
        return feature.properties.velocities
      }
      const slicedValues = sliceCellValues({
        values: feature.properties.velocities,
        startFrame,
        endFrame,
        startOffset: feature.properties.startOffsets?.[0] ?? 0,
      })
      return slicedValues.filter(Boolean)
    })

    if (!allVelocities.length) {
      return this.state.maxVelocity
    }

    const dataFiltered = removeOutliers({
      allValues: allVelocities,
      aggregationOperation: FourwingsAggregationOperation.Avg,
    })

    if (!dataFiltered.length) {
      return this.state.maxVelocity
    }

    const sorted = [...dataFiltered].sort((a, b) => a - b)
    return sorted[sorted.length - 1] || 1
  }

  updateMaxVelocity = debounce(
    () => {
      requestAnimationFrame(() => {
        const { maxVelocity: oldMaxVelocity } = this.state
        const newMaxVelocity = this._calculateMaxVelocity()
        let avgChange = Infinity

        if (oldMaxVelocity && oldMaxVelocity > 0) {
          const change = (Math.abs(newMaxVelocity - oldMaxVelocity) / oldMaxVelocity) * 100
          avgChange = change
        }

        if (avgChange > DYNAMIC_RAMP_VECTOR_CHANGE_THRESHOLD || !oldMaxVelocity) {
          this.setState({
            maxVelocity: newMaxVelocity,
            rampDirty: false,
            viewportLoaded: true,
          })
        } else {
          this.setState({ rampDirty: false, viewportLoaded: true })
        }
      })
    },
    (defaultProps.debounceTime as number) + 1
  )

  _onViewportLoad = (tiles: Tile2DHeader[]) => {
    this.updateMaxVelocity()
    if (this.props.onViewportLoad) {
      this.props.onViewportLoad(tiles)
    }
  }

  _fetchTileData = async (tile: TileLoadProps): Promise<unknown> => {
    const { startTime, endTime, sublayers, tilesUrl, extentStart, availableIntervals } = this.props
    const { temporalAggregation } = this.props
    const vectorLayers = sortVectorSublayers(sublayers)
    const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
    const chunk = this.getChunk()

    this.setState({ rampDirty: true })

    const url = getDataUrl({
      tile,
      chunk,
      sublayers: vectorLayers,
      mergeSublayerDatasets: false,
      tilesUrl,
      extentStart,
      temporalAggregation,
    })

    // u and v ride in one request, so a single url covers both sublayers
    const { buffers, headers } = await fetchFourwingsTileBuffers({
      urls: [url],
      signal: tile.signal,
    })

    if (tile.signal?.aborted || !buffers.length) {
      return EMPTY_FOURWINGS_TILE_DATA
    }

    const data = await parse(buffers[0], FourwingsVectorsLoader, {
      core: { worker: !IS_TEST_ENV },
      fourwingsVectors: {
        ...headers,
        bufferedStartDate: chunk.bufferedStart,
        interval,
        temporalAggregation,
        tile,
      },
    })

    return data
  }

  _getTileDataCacheKey = (): string => {
    // Needs to remove zoom to avoid double loading tiles as deck.gl internally trigger the funcion on zoom changes
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { zoom, ...tilesCache } = this.state.tilesCache
    const dataCache = Object.values(tilesCache || {}).join(',')
    return `${dataCache}-${getSublayersCacheKey(this.props.sublayers)}`
  }

  updateState({ props }: UpdateParameters<this>) {
    const { startTime, endTime, availableIntervals, temporalAggregation } = props
    const { tilesCache } = this.state
    const zoom = Math.round(this.context.viewport.zoom)
    const isStartOutRange = temporalAggregation
      ? startTime !== tilesCache.start
      : startTime < tilesCache.start
    const isEndOutRange = temporalAggregation
      ? endTime !== tilesCache.end
      : endTime > tilesCache.end
    const isDifferentZoom = zoom !== tilesCache.zoom
    const isDifferentTemporalAggregation = temporalAggregation !== tilesCache.temporalAggregation

    // TODO debug why not re-rendering on out of range
    // TODO debug why re-renders when not needed
    const needsCacheKeyUpdate =
      isStartOutRange ||
      isEndOutRange ||
      isDifferentTemporalAggregation ||
      getFourwingsInterval(startTime, endTime, availableIntervals) !== tilesCache.interval ||
      isDifferentZoom

    if (needsCacheKeyUpdate) {
      requestAnimationFrame(() => {
        this.setState({
          tilesCache: getTileDataCache({
            zoom,
            startTime,
            endTime,
            availableIntervals,
            chunksBuffer: VECTORS_CHUNKS_BUFFER,
            temporalAggregation,
          }),
        })
      })
    }
  }

  getZoomOffset = () => {
    const zoom = this.context.viewport.zoom
    return zoom < 0.5 ? 0 : zoom < 1.5 ? -1 : -2
  }

  renderLayers(): Layer<Record<string, unknown>> | LayersList {
    const { zoom, latitude, longitude } = this.context.viewport as any
    if (zoom === undefined || (latitude === 0 && longitude === 0 && zoom === 0)) {
      return []
    }
    const { tilesCache, maxVelocity } = this.state
    const { maxRequests, debounceTime, maxZoom } = this.props
    const highlightedFeatures = this._getHighlightedFeatures()

    const cacheKey = this._getTileDataCacheKey()
    const zoomOffset = this.getZoomOffset()

    return new FourwingsTileLayer<FourwingsFeature[]>(
      this.props,
      this.getSubLayerProps({
        id: `tiles-vectors-${zoomOffset}`,
        tilesCache,
        onTileError: this._onLayerError,
        maxZoom: maxZoom || 8,
        refinementStrategy: 'never',
        zoomOffset,
        opacity: 1,
        maxRequests,
        debounceTime,
        getTileData: this._getTileData,
        updateTriggers: {
          getTileData: [cacheKey, zoomOffset],
          renderSubLayers: [maxVelocity, highlightedFeatures],
        },
        onViewportLoad: this._onViewportLoad,
        renderSubLayers: (props: any) => {
          return new FourwingsVectorsLayer({
            ...props,
            visible: maxVelocity > 0,
            maxVelocity,
            highlightedFeatures,
          })
        },
      })
    )
  }

  getFourwingsLayers() {
    return [sortVectorSublayers(this.props.sublayers)[0]]
  }

  getAggregationOperation() {
    return FourwingsAggregationOperation.Avg
  }

  /** The chunk the tiles are requested with */
  getChunk = (): FourwingsChunk => {
    const { startTime, endTime, availableIntervals, temporalAggregation } = this.props
    if (temporalAggregation) {
      const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
      return {
        id: `${startTime}-${endTime}-${interval}-${temporalAggregation}`,
        interval,
        start: startTime,
        end: endTime,
        bufferedStart: startTime,
        bufferedEnd: endTime,
      }
    }
    return getFourwingsChunk({
      start: startTime,
      end: endTime,
      availableIntervals,
      chunksBuffer: VECTORS_CHUNKS_BUFFER,
    })
  }

  getViewportCells() {
    return getViewportFeatures(this.context.viewport, this.getData())
  }

  getMaxVelocity = () => {
    return this.state?.maxVelocity
  }

  getVisualizationMode = () => {
    return 'vectors'
  }

  getColorScale = () => {
    if (!this.state?.maxVelocity) {
      return {
        colorDomain: [],
        colorRange: [],
        colorDomainFits: undefined,
        colorDomainExtents: undefined,
      }
    }
    return {
      colorDomainFits: undefined,
      colorDomainExtents: undefined,
      colorDomain: [
        this.state.maxVelocity * 0.25,
        this.state.maxVelocity * 0.5,
        this.state.maxVelocity * 0.75,
        this.state.maxVelocity,
      ],
      colorRange: [
        hexToRgbaString(this.props.sublayers[0].color, 0.25),
        hexToRgbaString(this.props.sublayers[0].color, 0.5),
        hexToRgbaString(this.props.sublayers[0].color, 0.75),
        hexToRgbaString(this.props.sublayers[0].color, 1),
      ],
    }
  }
}

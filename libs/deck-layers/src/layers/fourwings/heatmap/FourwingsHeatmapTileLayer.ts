import type {
  Color,
  DefaultProps,
  Layer,
  LayerContext,
  LayersList,
  UpdateParameters,
} from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import type {
  _Tile2DHeader as Tile2DHeader,
  _TileLoadProps as TileLoadProps,
  TileLayerProps,
} from '@deck.gl/geo-layers'
import { TileLayer } from '@deck.gl/geo-layers'
import { scaleLinear } from 'd3-scale'
import { debounce, isEqual, sum } from 'es-toolkit'

import { filterFeaturesByBounds } from '@globalfishingwatch/data-transforms'
import type {
  FourwingsFeature,
  FourwingsValuesAndStartFrameFeature,
} from '@globalfishingwatch/deck-loaders'
import { getFourwingsInterval, getTimeRangeKey } from '@globalfishingwatch/deck-loaders'

import type { ColorRampId } from '#config/colorRamps.config'
import {
  COLOR_RAMP_BIVARIATE_NUM_STEPS,
  COLOR_RAMP_DEFAULT_NUM_STEPS,
  TIME_COMPARE_COLOR_RAMP,
} from '#config/colorRamps.config'
import {
  DYNAMIC_RAMP_CHANGE_THRESHOLD,
  FOURWINGS_MAX_CACHE_BYTE_SIZE,
  FOURWINGS_MAX_ZOOM,
  FOURWINGS_TILE_SIZE,
  HEATMAP_API_TILES_URL,
  MAX_RAMP_VALUES,
} from '#layers/fourwings/fourwings.config'
import { getSteps, removeOutliers } from '#layers/fourwings/fourwings.stats'
import type {
  FourwingsColorDomainWithExtent,
  FourwingsColorObject,
  FourwingsDeckSublayer,
  FourwingsRampFit,
  FourwingsTileLayerColorDomain,
  FourwingsTileLayerColorRange,
  FourwingsTileLayerColorScale,
  GetViewportDataParams,
} from '#layers/fourwings/fourwings.types'
import {
  EMPTY_FOURWINGS_TILE_DATA,
  fourwingsRefinementStrategy,
  getAreTilePositionsAvailable,
} from '#layers/fourwings/fourwings-tile.utils'
import { hexToRgb } from '#utils'
import { getBivariateRamp, getColorRamp } from '#utils/colorRamps'

import { fetchFourwingsTileData } from './fourwings-heatmap.fetch'
import type {
  FourwingsChunk,
  FourwingsHeatmapTileLayerProps,
  FourwingsTileLayerState,
  FourwinsTileLayerScale,
} from './fourwings-heatmap.types'
import { FourwingsAggregationOperation, FourwingsComparisonMode } from './fourwings-heatmap.types'
import {
  aggregateCell,
  compareCell,
  filterCells,
  getDataUrl,
  getFourwingsChunk,
  getFourwingsColorDomain,
  getIntervalFrames,
  getRampFitsHash,
  getSublayersRampFitHash,
  getTileDataCache,
  getZoomOffsetByResolution,
} from './fourwings-heatmap.utils'
import { FourwingsHeatmapLayer } from './FourwingsHeatmapLayer'

const defaultProps: DefaultProps<FourwingsHeatmapTileLayerProps> = {
  maxRequests: 100,
  debounceTime: 500,
  comparisonMode: FourwingsComparisonMode.Compare,
  aggregationOperation: FourwingsAggregationOperation.Sum,
  tilesUrl: HEATMAP_API_TILES_URL,
  skipColorDomainSampling: false,
  resolution: 'default',
}

export class FourwingsHeatmapTileLayer extends CompositeLayer<FourwingsHeatmapTileLayerProps> {
  static layerName = 'FourwingsHeatmapTileLayer'
  static defaultProps = defaultProps
  initialBinsLoad = false
  declare state: FourwingsTileLayerState

  initializeState(context: LayerContext) {
    super.initializeState(context)
    this.state = {
      error: '',
      scales: [],
      viewportLoaded: false,
      tilesCache: this._getTilesCache(),
      colorDomain: [],
      colorRanges: this._getColorRanges(),
      rampDirty: false,
      tilesCacheUpdateTimeout: null,
    }
  }

  _getTilesCache = (zoom = Math.round(this.context.viewport.zoom)) => {
    const {
      startTime,
      endTime,
      availableIntervals,
      compareStart,
      compareEnd,
      intervalCacheMode,
      bufferedStartTime,
      bufferedEndTime,
      extentStart,
    } = this.props
    return getTileDataCache({
      zoom,
      startTime,
      endTime,
      availableIntervals,
      compareStart,
      compareEnd,
      intervalCacheMode,
      bufferedStartTime,
      bufferedEndTime,
      extentStart,
    })
  }

  finalizeState(context: LayerContext) {
    super.finalizeState(context)
    this._clearPendingTilesCacheUpdate()
  }

  _clearPendingTilesCacheUpdate() {
    const { tilesCacheUpdateTimeout } = this.state
    if (tilesCacheUpdateTimeout !== null) {
      clearTimeout(tilesCacheUpdateTimeout)
      this.state.tilesCacheUpdateTimeout = null
    }
  }

  get cacheHash(): string {
    if (!this.state) {
      return ''
    }
    const colorRamps = this.props.sublayers?.map(({ colorRamp }) => colorRamp).join(',')
    return `${this._getTileDataCacheKey()}|${this.props.comparisonMode}|${colorRamps}|${this.state.rampDirty}|${this.state.viewportLoaded}|${getSublayersRampFitHash(this.props.sublayers)}`
  }

  get debounceTime(): number {
    return this.props.debounceTime ?? 0
  }

  get viewportLoaded(): boolean {
    return this.state?.viewportLoaded ?? false
  }

  getError(): string {
    return this.state?.error
  }

  _onLayerError = (error: Error) => {
    console.warn(error.message)
    this.setState({ error: error.message })
    return true
  }

  _getColorRanges = () => {
    if (this.props.comparisonMode === FourwingsComparisonMode.Bivariate) {
      return getBivariateRamp(this.props.sublayers.map((s) => s?.colorRamp) as ColorRampId[])
    }
    if (this.props.comparisonMode === FourwingsComparisonMode.TimeCompare) {
      return [TIME_COMPARE_COLOR_RAMP].map((ramp) =>
        ramp.map((color) => hexToRgb(color) as FourwingsColorObject)
      )
    }
    return this.props.sublayers.map(({ colorRamp }) =>
      getColorRamp({ rampId: colorRamp as ColorRampId, whiteEnd: this.props.colorRampWhiteEnd })
    )
  }

  _getCurrentColorDomain = (): FourwingsColorDomainWithExtent => ({
    domain: this.getColorDomain(),
    extents: this.state?.colorDomainExtents,
    fits: this.state?.colorDomainFits,
  })

  _calculateColorDomain = (): FourwingsColorDomainWithExtent => {
    const {
      comparisonMode,
      aggregationOperation,
      startTime,
      endTime,
      availableIntervals,
      skipColorDomainSampling,
      sublayers,
    } = this.props

    const currentZoomData = this.getData()
    if (!currentZoomData.length) {
      return this._getCurrentColorDomain()
    }

    const { startFrame, endFrame } = getIntervalFrames({
      startTime,
      endTime,
      availableIntervals,
      bufferedStart: this._getTilesCache()?.bufferedStart || 0,
    })

    const timeRangeKey = getTimeRangeKey(startFrame, endFrame)

    const dataSample =
      currentZoomData.length > MAX_RAMP_VALUES || skipColorDomainSampling
        ? currentZoomData.filter((d, i) => filterCells(d, i))
        : currentZoomData

    if (comparisonMode === FourwingsComparisonMode.Bivariate) {
      const allValues: [number[], number[]] = [[], []]
      dataSample.forEach((feature) => {
        feature.properties?.values.forEach((sublayerValues, sublayerIndex) => {
          // pass the raw values: filtering out empty entries would compact the
          // array and break the start offset alignment in sliceCellValues,
          // besides allocating a copy per cell
          const sublayerAggregation = aggregateCell({
            cellValues: [sublayerValues],
            aggregationOperation,
            startFrame,
            endFrame,
            cellStartOffsets: [feature.properties.startOffsets?.[sublayerIndex]],
          })
          allValues[sublayerIndex].push(
            ...sublayerAggregation.filter((value): value is number => value !== undefined)
          )
        })
      })
      if (!allValues.length) {
        return this._getCurrentColorDomain()
      }

      const steps = allValues.map((sublayerValues) =>
        sublayerValues.length
          ? getSteps(
              removeOutliers({ allValues: sublayerValues, aggregationOperation }),
              COLOR_RAMP_BIVARIATE_NUM_STEPS
            )
          : []
      )
      return { domain: steps }
    }

    if (comparisonMode === FourwingsComparisonMode.TimeCompare) {
      const allPositiveValues = []
      const allNegativeValues = []
      for (const feature of dataSample) {
        const aggregatedCellValues = compareCell({
          cellValues: feature.properties.values,
          aggregationOperation,
        })
        if (aggregatedCellValues[0] !== undefined) {
          if (aggregatedCellValues[0] >= 0) {
            allPositiveValues.push(aggregatedCellValues[0])
          } else {
            allNegativeValues.push(aggregatedCellValues[0])
          }
        }
      }
      if (!allNegativeValues.length || !allPositiveValues.length) {
        return this._getCurrentColorDomain()
      }
      const negativeValuesFiltered = removeOutliers({
        allValues: allNegativeValues,
        aggregationOperation,
      })

      const positiveValuesFiltered = removeOutliers({
        allValues: allPositiveValues,
        aggregationOperation,
      })
      const negativeSteps = getSteps(negativeValuesFiltered, COLOR_RAMP_DEFAULT_NUM_STEPS / 2 - 1)
      const positiveSteps = getSteps(positiveValuesFiltered, COLOR_RAMP_DEFAULT_NUM_STEPS / 2)
      return { domain: [...negativeSteps, 0, ...positiveSteps] }
    }

    const domainParams = {
      features: currentZoomData,
      aggregationOperation,
      startFrame,
      endFrame,
      timeRangeKey,
      skipColorDomainSampling,
    }
    const { domain, extents, fits } = getFourwingsColorDomain({ ...domainParams, sublayers })
    return domain.length ? { domain, extents, fits } : this._getCurrentColorDomain()
  }

  updateColorDomain = debounce(() => {
    requestAnimationFrame(() => {
      const { comparisonMode } = this.props
      const { colorDomain: oldColorDomain } = this.state
      const {
        domain: newColorDomain,
        extents: newColorDomainExtents,
        fits: newColorDomainFits,
      } = this._calculateColorDomain()
      let avgChange = Infinity
      let change: number[] = []
      if (oldColorDomain.length) {
        if (comparisonMode === FourwingsComparisonMode.Bivariate) {
          change = (oldColorDomain as number[][]).flatMap(
            (oldColorDomainAxis, oldColorDomainAxisIndex) => {
              if (!oldColorDomainAxis || !oldColorDomainAxis.length) {
                return []
              }
              return (
                oldColorDomainAxis.flatMap((oldValue, i) => {
                  const newValue = (newColorDomain as number[][])[oldColorDomainAxisIndex]?.[i]
                  if (!newValue) {
                    return []
                  }
                  return (Math.abs(newValue - oldValue) / oldValue) * 100 || []
                }) || []
              )
            }
          )
        } else if (comparisonMode === FourwingsComparisonMode.Compare) {
          change = (oldColorDomain as number[]).map((oldValue, i) => {
            const newValue = newColorDomain[i] as number
            return (Math.abs(newValue - oldValue) / oldValue) * 100 || 0
          })
        }
        if (change.length) {
          avgChange = sum(change) / change.length
        }
      }
      if (avgChange > DYNAMIC_RAMP_CHANGE_THRESHOLD) {
        const colorRanges = this._getColorRanges()
        const scales = this._getColorScales(newColorDomain, colorRanges, newColorDomainFits)
        this.setState({
          colorDomain: newColorDomain,
          colorDomainExtents: newColorDomainExtents,
          colorDomainFits: newColorDomainFits,
          colorRanges,
          scales,
          rampDirty: false,
          viewportLoaded: true,
        })
      } else if (
        this.state.rampDirty ||
        !this.state.viewportLoaded ||
        getRampFitsHash(newColorDomainFits) !== getRampFitsHash(this.state.colorDomainFits) ||
        `${newColorDomainExtents}` !== `${this.state.colorDomainExtents}`
      ) {
        this.setState({
          rampDirty: false,
          viewportLoaded: true,
          colorDomainExtents: newColorDomainExtents,
          colorDomainFits: newColorDomainFits,
          scales: this._getColorScales(
            this.state.colorDomain,
            this.state.colorRanges,
            newColorDomainFits
          ),
        })
      }
    })
  }, 500)

  _getColorScales = (
    colorDomain: FourwingsTileLayerColorDomain,
    colorRanges: FourwingsTileLayerColorRange,
    fits?: (FourwingsRampFit | undefined)[]
  ): FourwinsTileLayerScale[] => {
    if (
      this.props.comparisonMode === FourwingsComparisonMode.Bivariate &&
      Array.isArray(colorDomain[0])
    ) {
      return (colorDomain as number[][])
        .map((cd, i) => {
          if (!colorRanges[i]) return null
          return scaleLinear(cd, colorRanges[i] as FourwingsColorObject[]).clamp(true)
        })
        .filter(Boolean) as FourwinsTileLayerScale[]
    }
    if (this.props.comparisonMode === FourwingsComparisonMode.TimeCompare) {
      return [
        scaleLinear(colorDomain as number[], colorRanges[0] as FourwingsColorObject[]).clamp(true),
      ]
    }
    return colorRanges.map((cr, i) =>
      scaleLinear(
        fits?.[i]?.domain ?? (colorDomain as number[]),
        cr as FourwingsColorObject[]
      ).clamp(true)
    )
  }

  _onViewportLoad = (tiles: Tile2DHeader[]) => {
    this.updateColorDomain()
    if (this.props.onViewportLoad) {
      this.props.onViewportLoad(tiles)
    }
  }

  _getTimeCompareSublayers = () => {
    const { startTime, endTime, availableIntervals, compareStart, compareEnd } = this.props
    if (!compareStart || !compareEnd) {
      throw new Error('Missing compare start or end')
    }
    const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
    if (!interval) {
      throw new Error('Missing valid interval in time compare mode')
    }
    const visibleSublayers = this.props.sublayers.filter((sublayer) => sublayer.visible)
    const sublayerDatasets = Array.from(new Set(visibleSublayers.flatMap((d) => d.datasets)))
    const sublayers: (FourwingsDeckSublayer & { chunk: FourwingsChunk })[] = [
      {
        ...visibleSublayers[0],
        id: `${startTime}-${endTime}`,
        datasets: sublayerDatasets,
        chunk: {
          id: `${startTime}-${endTime}`,
          start: startTime,
          bufferedStart: startTime,
          end: endTime,
          bufferedEnd: endTime,
          interval,
        },
      },
      {
        ...visibleSublayers[0],
        id: `${compareStart}-${compareEnd}`,
        datasets: sublayerDatasets,
        chunk: {
          id: `${compareStart}-${compareEnd}`,
          start: compareStart,
          bufferedStart: compareStart,
          end: compareEnd,
          bufferedEnd: compareEnd,
          interval,
        },
      },
    ]
    return sublayers
  }

  _fetchTimeCompareTileData: any = async (tile: TileLoadProps) => {
    const {
      startTime,
      endTime,
      aggregationOperation,
      availableIntervals,
      tilesUrl,
      compareStart,
      compareEnd,
      intervalCacheMode,
    } = this.props
    if (!compareStart || !compareEnd) {
      throw new Error('Missing compare start or end')
    }
    const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
    if (!interval) {
      throw new Error('Invalid interval')
    }
    const sublayers = this._getTimeCompareSublayers()

    this.setState({ rampDirty: true })

    // each compare sublayer carries its own chunk, so the url cannot come from a shared one
    return await fetchFourwingsTileData({
      tile,
      chunk: sublayers[0].chunk,
      interval,
      sublayers,
      startTime,
      endTime,
      aggregationOperation,
      getUrl: (sublayer) =>
        getDataUrl({
          tile,
          chunk: sublayer.chunk,
          sublayer,
          tilesUrl,
          intervalCacheMode,
        }) as string,
    })
  }

  _fetchTimeseriesTileData: any = async (tile: TileLoadProps) => {
    const {
      startTime,
      endTime,
      sublayers,
      aggregationOperation,
      availableIntervals,
      comparisonMode,
      tilesUrl,
      extentStart,
      intervalCacheMode,
      bufferedStartTime,
      bufferedEndTime,
    } = this.props
    const { colorDomain, colorRanges } = this.state
    const visibleSublayers = sublayers.filter((sublayer) => sublayer.visible)
    const interval = getFourwingsInterval(startTime, endTime, availableIntervals)
    const chunk = getFourwingsChunk({
      start: startTime,
      end: endTime,
      availableIntervals,
      intervalCacheMode,
      bufferedStartTime,
      bufferedEndTime,
    })
    this.setState({ rampDirty: true })

    return await fetchFourwingsTileData({
      tile,
      chunk,
      interval,
      sublayers: visibleSublayers,
      startTime,
      endTime,
      aggregationOperation,
      tilesUrl,
      extentStart,
      intervalCacheMode,
      onBins: (bins) => {
        if (
          !colorDomain?.length &&
          !this.initialBinsLoad &&
          comparisonMode === FourwingsComparisonMode.Compare &&
          bins.length === COLOR_RAMP_DEFAULT_NUM_STEPS
        ) {
          const scales = this._getColorScales(bins, colorRanges)
          this.setState({ colorDomain: bins, scales })
          this.initialBinsLoad = true
        }
      },
    })
  }

  _getTileData: TileLayerProps['getTileData'] = (tile) => {
    if (tile.signal?.aborted) {
      return EMPTY_FOURWINGS_TILE_DATA
    }
    if (this.state.viewportLoaded) {
      this.setState({ viewportLoaded: false })
    }
    const cacheKey = this._getTileDataCacheKey()
    const fetchPromise =
      this.props.comparisonMode === FourwingsComparisonMode.TimeCompare
        ? this._fetchTimeCompareTileData(tile)
        : this._fetchTimeseriesTileData(tile)
    return fetchPromise.then((data: unknown) => {
      // discard results landing after the chunk moved on so a stale chunk's
      // features are never committed as tile content
      if (tile.signal?.aborted || this._getTileDataCacheKey() !== cacheKey) {
        return null
      }
      return data
    })
  }

  _getTileDataCacheKey = (): string => {
    // Needs to remove zoom to avoid double loading tiles as deck.gl internally trigger the funcion on zoom changes
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { zoom, start, end, ...tilesCache } = this.state.tilesCache
    // Keyed on the requested date-range, not the chunk bounds: crossing a chunk boundary moves
    // start/end while the clamped URL stays identical, and refetching every tile then is pure waste.
    // bufferedStart stays in the key, the parser uses it as the frame base. Time compare and
    // temporal aggregation build their requests from the raw times, so they keep start/end
    const keepTimes =
      tilesCache.temporalAggregation ||
      this.props.comparisonMode === FourwingsComparisonMode.TimeCompare
    const dataCache = [...(keepTimes ? [start, end] : []), ...Object.values(tilesCache)].join(',')
    const sublayersIds = this.props.sublayers?.map((s) => s.id).join(',')
    const sublayersDatasets = this.props.sublayers?.flatMap((s) => s.datasets || []).join(',')
    const sublayersFilters = this.props.sublayers?.flatMap((s) => s.filter || []).join(',')
    const sublayersVesselGroups = this.props.sublayers?.map((s) => s.vesselGroups || []).join(',')
    return [
      dataCache,
      sublayersIds,
      sublayersDatasets,
      sublayersFilters,
      sublayersVesselGroups,
    ].join('-')
  }

  updateState({ props, oldProps }: UpdateParameters<this>) {
    const { startTime, endTime, compareStart, compareEnd, availableIntervals, comparisonMode } =
      props

    const { tilesCache, colorRanges } = this.state
    const zoom = Math.round(this.context.viewport.zoom)
    const newSublayerColorRanges = this._getColorRanges()
    const sublayersHaveNewColors = !isEqual(colorRanges, newSublayerColorRanges)
    const newMode = oldProps.comparisonMode && comparisonMode !== oldProps.comparisonMode
    // toggling the ramp fit, or moving a bound while fitted, has to recalculate right away: the
    // only other trigger is a viewport load, and it is gated by DYNAMIC_RAMP_CHANGE_THRESHOLD
    const newRampFit =
      getSublayersRampFitHash(props.sublayers) !== getSublayersRampFitHash(oldProps.sublayers)
    const deferredStateUpdates: Partial<FourwingsTileLayerState> = {}

    const needsColorUpdate = newMode || newRampFit || sublayersHaveNewColors
    if (needsColorUpdate) {
      const recalculateDomain = newMode || newRampFit
      const {
        domain: newColorDomain,
        extents: newColorDomainExtents,
        fits: newColorDomainFits,
      } = recalculateDomain ? this._calculateColorDomain() : this._getCurrentColorDomain()
      const scales = this._getColorScales(
        newColorDomain,
        newSublayerColorRanges,
        newColorDomainFits
      )
      this.setState({
        colorRanges: newSublayerColorRanges,
        colorDomain: newColorDomain,
        colorDomainExtents: newColorDomainExtents,
        colorDomainFits: newColorDomainFits,
        scales,
        rampDirty: false,
      })
    }

    const isStartOutRange = startTime < tilesCache.start
    const isCompareStartOutRange = compareStart ? compareStart < tilesCache.compareStart! : false
    const isCompareEndOutRange = compareEnd ? compareEnd > tilesCache.compareEnd! : false
    const isEndOutRange = endTime > tilesCache.end
    const isDifferentZoom = zoom !== tilesCache.zoom
    const isTimeRangeOutOfCache =
      isStartOutRange || isCompareStartOutRange || isEndOutRange || isCompareEndOutRange
    // zoom and interval changes are discrete events and update the cache right
    // away, while time range changes are debounced below as scrubbing the
    // timebar emits a burst of them
    const needsImmediateCacheUpdate =
      getFourwingsInterval(startTime, endTime, availableIntervals) !== tilesCache.interval ||
      isDifferentZoom

    if (needsImmediateCacheUpdate) {
      this._clearPendingTilesCacheUpdate()
      deferredStateUpdates.tilesCache = this._getTilesCache(zoom)
    } else if (isTimeRangeOutOfCache && this.state.tilesCacheUpdateTimeout === null) {
      // Coalesces a scrub across several chunk boundaries into one tile
      // refetch round per debounceTime window instead of one round per
      // boundary crossed. Reads this.props at fire time to use the latest range
      this.state.tilesCacheUpdateTimeout = setTimeout(() => {
        this.state.tilesCacheUpdateTimeout = null
        this.setState({ tilesCache: this._getTilesCache() })
      }, this.debounceTime)
    }

    if (Object.keys(deferredStateUpdates).length > 0) {
      requestAnimationFrame(() => {
        this.setState(deferredStateUpdates)
      })
    }
  }

  renderLayers(): Layer<Record<string, unknown>> | LayersList {
    const { zoom } = this.context.viewport
    if (zoom === undefined) {
      return []
    }
    const { resolution, comparisonMode } = this.props
    const { colorDomain, colorRanges, tilesCache, scales } = this.state
    const cacheKey = this._getTileDataCacheKey()
    return new TileLayer(
      this.props,
      this.getSubLayerProps({
        id: `tiles-${resolution}`,
        tileSize: FOURWINGS_TILE_SIZE,
        refinementStrategy: fourwingsRefinementStrategy,
        colorDomain,
        colorRanges,
        comparisonMode,
        tilesCache,
        scales,
        minZoom: -1, // fixes global report when zoom is 0
        onTileError: this._onLayerError,
        maxZoom: this.props.maxZoom ?? FOURWINGS_MAX_ZOOM,
        // Bounds bytes retained in the tileset cache during long sessions,
        // using the byteLength the fourwings loader stamps on parsed tiles
        maxCacheByteSize: FOURWINGS_MAX_CACHE_BYTE_SIZE,
        zoomOffset: getZoomOffsetByResolution(resolution!, zoom),
        opacity: 1,
        maxRequests: this.props.maxRequests,
        debounceTime: this.props.debounceTime,
        getTileData: this._getTileData,
        updateTriggers: {
          getTileData: [cacheKey],
        },
        onViewportLoad: this._onViewportLoad,
        renderSubLayers: (props: any) => {
          return new FourwingsHeatmapLayer(props)
        },
      })
    )
  }

  getLayerInstance() {
    const layer = this.getSubLayers()[0] as TileLayer
    return layer
  }

  getTilesData() {
    const layer = this.getLayerInstance()
    const tiles = layer?.state?.tileset?.selectedTiles ?? []

    if (!layer || !tiles.length) {
      return [[]] as FourwingsFeature[][]
    }

    return tiles.flatMap((tile) => {
      if (!tile.isSelected || !tile.isVisible || !tile.isLoaded) {
        return []
      }
      const subLayer = tile.layers?.[0] as FourwingsHeatmapLayer
      const data = subLayer?.getData?.() ?? []
      return data.length ? [data] : []
    })
  }

  getData() {
    return this.getTilesData().flat()
  }

  getIsPositionsAvailable() {
    const { startTime, endTime, availableIntervals } = this.props
    const { startFrame, endFrame } = getIntervalFrames({
      startTime,
      endTime,
      availableIntervals,
      bufferedStart: this.state.tilesCache?.bufferedStart ?? 0,
    })
    return getAreTilePositionsAvailable({
      tilesData: this.getTilesData(),
      viewport: this.context.viewport,
      startFrame,
      endFrame,
      maxPositions: this.props.maxPositionsPerTile,
      sublayers: this.props.sublayers,
      aggregationOperation: this.props.aggregationOperation,
    })
  }

  getViewportData(params = {} as GetViewportDataParams) {
    const data = this.getData()
    const { viewport } = this.context
    const [west, north] = viewport.unproject([0, 0])
    const [east, south] = viewport.unproject([viewport.width, viewport.height])
    if (data?.length) {
      const dataFiltered = filterFeaturesByBounds({
        features: data,
        bounds: { north, south, west, east },
        ...params,
      })
      return dataFiltered as FourwingsFeature[] | FourwingsValuesAndStartFrameFeature[]
    }
    return []
  }

  getFourwingsLayers() {
    const sublayers =
      this.props.comparisonMode === FourwingsComparisonMode.TimeCompare
        ? this._getTimeCompareSublayers()
        : this.props.sublayers
    return sublayers
  }

  getInterval = () => {
    const { startTime, endTime, availableIntervals } = this.props
    return getFourwingsInterval(startTime, endTime, availableIntervals)
  }

  getChunk = () => {
    const {
      startTime,
      endTime,
      availableIntervals,
      intervalCacheMode,
      bufferedStartTime,
      bufferedEndTime,
    } = this.props
    return getFourwingsChunk({
      start: startTime,
      end: endTime,
      availableIntervals,
      intervalCacheMode,
      bufferedStartTime,
      bufferedEndTime,
    })
  }

  getColorDomain = (): FourwingsTileLayerColorDomain => {
    const { colorDomain } = this.state || {}
    const modeIsBivariate = this.props.comparisonMode === FourwingsComparisonMode.Bivariate
    if (modeIsBivariate !== Array.isArray(colorDomain?.[0])) {
      return modeIsBivariate ? [[], []] : []
    }
    return colorDomain
  }

  getColorRange = () => {
    return this.state?.colorRanges
  }

  getColorScale = () => {
    return {
      colorRange: this.getColorRange(),
      colorDomain: this.getColorDomain(),
      colorDomainFits: this.state?.colorDomainFits,
      colorDomainExtents: this.state?.colorDomainExtents,
    } as FourwingsTileLayerColorScale
  }

  getColorByValue = (value: number, sublayerIndex = 0): Color | undefined => {
    const color = this.state?.scales?.[sublayerIndex]?.(value)
    return color ? [color.r, color.g, color.b, Math.round(color.a * 255)] : undefined
  }
}

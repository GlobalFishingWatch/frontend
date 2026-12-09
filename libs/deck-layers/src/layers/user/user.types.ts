import type { Accessor, LayerExtension, PickingInfo } from '@deck.gl/core'
import type { DataFilterExtensionProps } from '@deck.gl/extensions'
import type { _Tile2DHeader as Tile2DHeader } from '@deck.gl/geo-layers'
import type { Feature, Geometry } from 'geojson'

import type { TimeFilterType } from '@globalfishingwatch/api-types'

import type { ContextFeatureBaseProperties, ContextLayerConfig } from '#layers/context/index'
import type { DeckLayerProps, DeckPickingObject } from '#types'

export type FilterExtensionProps = {
  extensions: LayerExtension<unknown>[]
  filterRange: DataFilterExtensionProps['filterRange']
  getFilterValue: DataFilterExtensionProps['getFilterValue']
}

export type BaseUserLayerProps = {
  id: string
  layers: ContextLayerConfig<string>[]
  /**
   * Global timerange config filter timestamps
   */
  startTime?: number
  endTime?: number
  /**
   * Feature property to drive timestamps filtering
   */
  startTimeProperty?: string
  endTimeProperty?: string
  timeFilterType?: TimeFilterType
}

export type UserPolygonsLayerProps = DeckLayerProps<
  BaseUserLayerProps & {
    /**
     * Custom color ramp for filled layers
     */
    steps?: number[]
    /**
     * Property to get value to display the ramp
     * legacy known as pickValueAt
     */
    stepsPickValue?: string
  }
>

export type UserPointsLayerProps = DeckLayerProps<
  BaseUserLayerProps & {
    /**
     * Fixed point radius for all points, used in drawn layers
     */
    staticPointRadius?: number
    /**
     * Feature property to drive circle radius
     */
    circleRadiusProperty?: string
    /**
     * min max values of the circleRadiusProperty
     * circle radius linear interpolation will be based on this range
     */
    circleRadiusRange?: number[]
    /**
     * min point size of the values range lower end
     */
    minPointSize?: number
    /**
     * man point size of the values range higher end
     */
    maxPointSize?: number
  }
>

export type UserTrackLayerProps = DeckLayerProps<
  BaseUserLayerProps & {
    highlightStartTime?: number
    highlightEndTime?: number
    getTimestamp?: Accessor<any, number>
    singleTrack?: boolean
    /**
     * Width of the hover target, in pixels. The track is drawn at `getWidth`;
     * then the vertex shader widens it to this only during the picking pass
     * @default 15
     */
    pickWidth?: number
  }
>

export type AnyUserLayerProps = UserPolygonsLayerProps | UserPointsLayerProps | UserTrackLayerProps

export type UserLayerFeature = Feature<Geometry, Record<string, any>>

export type UserLayerPickingObject = DeckPickingObject<
  UserLayerFeature & ContextFeatureBaseProperties,
  'user'
>

export type UserLayerPickingInfo = PickingInfo<UserLayerPickingObject, { tile?: Tile2DHeader }>

import type { Color, PickingInfo } from '@deck.gl/core'
import type { _Tile2DHeader as Tile2DHeader } from '@deck.gl/geo-layers'
import type { GeoJsonLayerProps } from '@deck.gl/layers'
import type { Feature, Point } from 'geojson'

import type { DeckPickingObject } from '#types'

export type RulerPointProperties = {
  id?: number
  order: 'start' | 'center' | 'end'
  bearing?: number
  text?: string
  lengthLabel?: string
}

export type RulerData = {
  id: number
  start: {
    latitude: number
    longitude: number
  }
  end: {
    latitude: number
    longitude: number
  }
}

export type RulerUnit = 'km' | 'nm'

export type RulersLayerProps = GeoJsonLayerProps & {
  rulers: RulerData[]
  color?: Color
  unit?: RulerUnit
}

export type RulerFeature = Feature<Point, RulerPointProperties>
export type RulerPickingObject = DeckPickingObject<RulerFeature, 'ruler'>
export type RulerPickingInfo = PickingInfo<RulerPickingObject, { tile?: Tile2DHeader }>

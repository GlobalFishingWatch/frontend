import type { Accessor, Color } from '@deck.gl/core'
import type { TileLayerProps } from '@deck.gl/geo-layers'

import type { ContextFeature } from '#layers/context/index'
import type { DeckLayerProps } from '#types'

export type PMTilesFeatureProperties = {
  id: string
  title: string
  color: string
  value: string | number
  datasetId: string
  link?: string
}

export type PMTileLayerProps = DeckLayerProps<{
  id: string
  data: string
  color: string
  thickness: number
  pickable?: boolean
  idProperty?: string
  valueProperties?: string[]
  getFillColor?: Accessor<ContextFeature, Color>
  stroked?: boolean
}> &
  Omit<TileLayerProps, 'data' | 'renderSubLayers' | 'getTileData'>

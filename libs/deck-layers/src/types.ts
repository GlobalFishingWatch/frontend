import type { Layer } from '@deck.gl/core'

import type { DataviewCategory, DataviewType } from '@globalfishingwatch/api-types'

import type { BaseMapLayer } from './layers/basemap/BasemapLayer'
import type { TilesBoundariesLayer } from './layers/basemap/TilesBoundariesLayer'
import type { BathymetryContourPickingObject } from './layers/bathymetry-contour'
import type { ContextPickingInfo, ContextPickingObject } from './layers/context'
import type { ContextLayer } from './layers/context/ContextLayer'
import type { DrawLayer, DrawPickingInfo, DrawPickingObject } from './layers/draw'
import type {
  FourwingsClusterPickingInfo,
  FourwingsClusterPickingObject,
  FourwingsClustersLayer,
  FourwingsPickingInfo,
  FourwingsPickingObject,
} from './layers/fourwings'
import type { FourwingsLayer } from './layers/fourwings/FourwingsLayer'
import type { PMTilesLayer } from './layers/pm-tiles/PMTilesLayer'
import type { PolygonPickingObject } from './layers/polygons'
import type { RulerPickingInfo, RulerPickingObject } from './layers/rulers'
import type { RulersLayer } from './layers/rulers/RulersLayer'
import type { UserLayerPickingObject } from './layers/user'
import type {
  VesselEventPickingInfo,
  VesselEventPickingObject,
  VesselTrackPickingObject,
} from './layers/vessel'
import type { VesselLayer } from './layers/vessel/VesselLayer'
import type { WorkspacesPickingObject } from './layers/workspaces'

export type DeckLayerCategory = `${DataviewCategory}` | 'rulers' | 'draw'
export type DeckLayerSubcategory = `${DataviewType}` | 'draw-polygons' | 'draw-points'

export type DeckLayerProps<G> = {
  id: string
  category: DeckLayerCategory
  subcategory?: DeckLayerSubcategory
} & G

/** `kind` is the discriminant of `DeckLayerPickingObject`: narrow with `switch (object.kind)` */
export type PickingObjectKind =
  | 'fourwings-cell'
  | 'fourwings-position'
  | 'fourwings-cluster'
  | 'context'
  | 'user'
  | 'vessel-track'
  | 'vessel-event'
  | 'ruler'
  | 'draw'
  | 'polygon'
  | 'bathymetry-contour'
  | 'workspace'

export type DeckPickingObject<G, K extends PickingObjectKind> = {
  kind: K
  id: string
  title?: string
  count?: number
  layerId: string
  color?: string
  category: DeckLayerCategory
  subcategory?: DeckLayerSubcategory
  uniqueFeatureInteraction?: boolean
  groupFeatureInteraction?: boolean
} & G

export type AnyDeckLayer<D extends object = object> =
  | Layer<D>
  | BaseMapLayer
  | ContextLayer
  | FourwingsLayer
  | VesselLayer
  | RulersLayer
  | PMTilesLayer
  | TilesBoundariesLayer

export type LayerWithIndependentSublayersLoadState = VesselLayer

export type DeckLayerPickingObject =
  | FourwingsPickingObject
  | ContextPickingObject
  | UserLayerPickingObject
  | FourwingsClusterPickingObject
  | RulerPickingObject
  | VesselTrackPickingObject
  | VesselEventPickingObject
  | DrawPickingObject
  | PolygonPickingObject
  | BathymetryContourPickingObject
  | WorkspacesPickingObject

export type DeckLayerInteractionPickingInfo =
  | (FourwingsPickingInfo & { layer: FourwingsLayer })
  | (ContextPickingInfo & { layer: ContextLayer })
  | (FourwingsClusterPickingInfo & { layer: FourwingsClustersLayer })
  | (RulerPickingInfo & { layer: RulersLayer })
  | (VesselEventPickingInfo & { layer: VesselLayer })
  | (DrawPickingInfo & { layer: DrawLayer })

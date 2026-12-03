import type { PickingInfo } from '@deck.gl/core'
import { CompositeLayer } from '@deck.gl/core'
import { ScatterplotLayer } from '@deck.gl/layers'

import { LayerGroup } from '#config/sort.config'
import { getLayerGroupOffset } from '#utils'

import type {
  WorkspacesFeature,
  WorkspacesLayerProps,
  WorkspacesPickingInfo,
} from './workspaces.types'

export class WorkspacesLayer extends CompositeLayer<WorkspacesLayerProps> {
  static layerName = 'WorkspacesLayer'
  static defaultProps = {}

  getPickingInfo({ info }: { info: PickingInfo<WorkspacesFeature> }): WorkspacesPickingInfo {
    if (!info.object) return { ...info, object: undefined }
    return {
      ...info,
      object: {
        ...info.object,
        kind: 'workspace',
        id: info.object.properties.id,
        layerId: this.props.id,
        category: this.props.category,
      },
    }
  }

  renderLayers() {
    return new ScatterplotLayer<WorkspacesFeature>({
      id: `${this.props.id}-points`,
      data: this.props.data as WorkspacesFeature[],
      getPosition: (d) => new Float64Array(d.geometry.coordinates),
      radiusUnits: 'pixels',
      radiusMinPixels: 10,
      getFillColor: [255, 255, 255, 255],
      lineWidthUnits: 'pixels',
      lineWidthMinPixels: 5,
      getLineColor: [255, 255, 255, 50],
      pickable: true,
      stroked: true,
      getPolygonOffset: (params) => getLayerGroupOffset(LayerGroup.Overlay, params),
    })
  }
}

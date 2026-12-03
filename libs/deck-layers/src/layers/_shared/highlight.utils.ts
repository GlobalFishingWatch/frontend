import type { GeoJsonLayerProps } from '@deck.gl/layers'
import { GeoJsonLayer } from '@deck.gl/layers'

import { COLOR_HIGHLIGHT_LINE, DEFAULT_BACKGROUND_COLOR } from '#config/colors.config'
import { LayerGroup } from '#config/sort.config'
import { getLayerGroupOffset } from '#utils'

const HIGHLIGHT_LINES = [
  { kind: 'bg', lineWidth: 4, color: DEFAULT_BACKGROUND_COLOR },
  { kind: 'fg', lineWidth: 2, color: COLOR_HIGHLIGHT_LINE },
] as const

type HighlightLinesParams = {
  /** ids are `${idPrefix}-highlight-lines-{bg|fg}${idSuffix}`: keep them stable, or deck re-tessellates */
  idPrefix: string
  idSuffix?: string
  visible: boolean
  /** Outline width of a feature: `lineWidth` (or more) when highlighted, 0 otherwise */
  getLineWidth: (d: any, lineWidth: number) => number
  /** Everything `getLineWidth` reads */
  lineWidthTriggers: unknown[]
  /** Extra props for both layers, e.g. the filter extension */
  props?: Partial<GeoJsonLayerProps>
}

/** The highlight outline: a wide background line under a narrow highlight-colour line */
export function getHighlightLineLayers(
  /** The sublayer props of the tile (or the data), shared with the other sublayers */
  baseProps: object,
  { idPrefix, idSuffix = '', visible, getLineWidth, lineWidthTriggers, props }: HighlightLinesParams
) {
  return HIGHLIGHT_LINES.map(
    ({ kind, lineWidth, color }) =>
      new GeoJsonLayer<any>(baseProps as Partial<GeoJsonLayerProps>, {
        id: `${idPrefix}-highlight-lines-${kind}${idSuffix}`,
        lineWidthMinPixels: 0,
        lineWidthUnits: 'pixels',
        filled: false,
        lineJointRounded: true,
        lineCapRounded: true,
        visible,
        ...props,
        getPolygonOffset: (params) =>
          getLayerGroupOffset(LayerGroup.OutlinePolygonsHighlighted, params),
        getLineWidth: (d) => getLineWidth(d, lineWidth),
        getLineColor: color,
        updateTriggers: { ...props?.updateTriggers, getLineWidth: lineWidthTriggers },
      })
  )
}

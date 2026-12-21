import type { AccessorFunction, ChangeFlags, DefaultProps, UpdateParameters } from '@deck.gl/core'
import type { PathLayerProps } from '@deck.gl/layers'
import { PathLayer } from '@deck.gl/layers'
import type { NumericArray } from '@math.gl/core/types'

import type { ThinningLevels } from '@globalfishingwatch/api-client'
import type { VesselTrackData, VesselTrackGraphExtent } from '@globalfishingwatch/deck-loaders'
import { toRelativeTimestamp } from '@globalfishingwatch/deck-loaders'

import { MAX_FILTER_VALUE, TRACK_PICK_WIDTH, TRACK_VISIBLE_WIDTH } from '#config/layers.config'
import { getWGSLUniformsSource } from '#layers/_shared/wgsl.utils'
import { getUTCDateTime } from '#utils'
import { colorToVec, hexToDeckColor } from '#utils/colors'

import type { VesselsColorByProperty } from './vessel.config'
import { COLOR_BY, DEFAULT_HIGHLIGHT_COLOR_VEC } from './vessel.config'
import { getTrackBbox } from './vessel.track.utils'
import { generateVesselGraphSteps, VESSEL_GRAPH_STEPS } from './vessel.utils'

/** `value<i>` / `color<i>` track uniforms for the speed or depth colour steps */
export function getGraphStepUniforms(
  trackGraphExtent?: VesselTrackGraphExtent,
  colorBy?: VesselsColorByProperty
) {
  const steps =
    trackGraphExtent && colorBy ? generateVesselGraphSteps(trackGraphExtent, colorBy) : []
  const uniforms: Record<string, number | number[]> = {}
  steps.forEach((step, index) => {
    uniforms[`value${index}`] = step.value
    uniforms[`color${index}`] = hexToDeckColor(step.color).map((c) => colorToVec(c)) as number[]
  })
  return uniforms
}

export type TrackShaderAttributeFlags = {
  includeSpeed: boolean
  includeElevation: boolean
  includeGap: boolean
}

export type TrackShaderLayoutProps = Pick<
  _VesselTrackPathLayerProps,
  | 'colorBy'
  | 'minSpeedFilter'
  | 'maxSpeedFilter'
  | 'minElevationFilter'
  | 'maxElevationFilter'
  | 'gapSegmentThreshold'
>

export function getTrackShaderAttributeFlags(
  props: TrackShaderLayoutProps
): TrackShaderAttributeFlags {
  return {
    includeSpeed:
      props.colorBy === 'speed' ||
      props.minSpeedFilter !== undefined ||
      props.maxSpeedFilter !== undefined,
    includeElevation:
      props.colorBy === 'elevation' ||
      props.minElevationFilter !== undefined ||
      props.maxElevationFilter !== undefined,
    includeGap: Boolean(props.gapSegmentThreshold),
  }
}

export function getTrackShaderLayoutKey(props: TrackShaderLayoutProps): string {
  const { includeSpeed, includeElevation, includeGap } = getTrackShaderAttributeFlags(props)
  const key = [includeSpeed ? 's' : '', includeElevation ? 'e' : '', includeGap ? 'g' : ''].join('')
  return key || 'base'
}

/** Properties added by track. */
export type _VesselTrackPathLayerProps<DataT = any> = {
  id: string
  /**
   * The start time of the track in milliseconds
   * @default 0
   */
  startTime: number
  /**
   * The end time of the track in milliseconds
   * @default 0
   */
  endTime: number
  /**
   * Uses the startDate and endDate to define the start and end time of the track without any chunk
   * @default false
   */
  strictTimeRange?: boolean
  /**
   * The start time to highlight the track in milliseconds
   * @default 0
   */
  highlightStartTime?: number
  /**
   * The end time to highlight the track in milliseconds
   * @default 0
   */
  highlightEndTime?: number
  /**
   * The time to highlight the track in milliseconds
   * @default 0
   */
  hoveredTime?: number
  /**
   * The start time of an event to thicken the track in milliseconds
   * @default 0
   */
  highlightEventStartTime?: number
  /**
   * The end time of an event to thicken the track in milliseconds
   * @default 0
   */
  highlightEventEndTime?: number
  /**
   * The low speed filter
   * @default 0
   */
  minSpeedFilter?: number
  /**
   * The high speed filter
   * @default 999999999999999
   */
  maxSpeedFilter?: number
  /**
   * The low speed filter
   * @default -999999999999999
   */
  minElevationFilter?: number
  /**
   * The high speed filter
   * @default 999999999999999
   */
  maxElevationFilter?: number
  /**
   * The maximum time gap in hours to split the track into segments
   */
  gapSegmentThreshold?: number
  /**
   * Width of the hover target, in pixels. The track is drawn at `getWidth`;
   * then the vertex shader widens it to this only during the picking pass
   * @default 15
   */
  pickWidth?: number
  // /**
  //  * Color to be used as a highlight path
  //  * @default [255, 255, 255, 255]
  //  */
  // getHighlightColor?: Accessor<DataT, Color | Color[]>
  /**
   * Timestamp accessor.
   */
  getTimestamp?: AccessorFunction<DataT, NumericArray>
  getSpeed?: AccessorFunction<DataT, NumericArray>
  getElevation?: AccessorFunction<DataT, NumericArray>
  getGap?: AccessorFunction<DataT, NumericArray>
  /**
   * Callback on data changed to update
   */
  onDataChange?: (dataChange: ChangeFlags['dataChanged']) => void
  /**
   * Track API url accessor.
   */
  trackUrl?: string
  /**
   * Track API url accessor.
   */
  colorBy?: VesselsColorByProperty
  /**
   * Tracks thinning config {[minZoomLevel]: params }
   * e.g. To apply Insane between 0 and 4 zoom levels, and Aggresive for higher
   * { 0: ThinningLevels.Insane, 4: ThinningLevels.Aggressive }
   */
  trackThinningZoomConfig?: Record<number, ThinningLevels>
  /**
   * Domain for the speed or elevation graph
   */
  trackGraphExtent?: VesselTrackGraphExtent
}

function generateShaderColorSteps({
  property,
  operation,
  stepsNum = VESSEL_GRAPH_STEPS,
  color = 'color',
}: {
  property: 'vSpeed' | 'vElevation'
  operation: '>=' | '<='
  stepsNum?: number
  /** `*color` in WGSL, where the hook receives a pointer */
  color?: 'color' | '*color'
}) {
  return [...Array(stepsNum)]
    .map((_, index) => {
      if (index === stepsNum - 1) {
        return `{ ${color} = track.color${index}; }`
      }
      return `if (${property} ${operation} track.value${index}) { ${color} = track.color${index}; }`
    })
    .join(' else ')
}

// Example of how to use pass an accesor to the shaders
// not needed anymore as the highlighted color is fixed
// const DEFAULT_HIGHLIGHT_COLOR_RGBA = [255, 255, 255, 255] as Color

const defaultProps: DefaultProps<VesselTrackPathLayerProps> = {
  _pathType: 'open',
  pickWidth: { type: 'number', value: TRACK_PICK_WIDTH, min: 0 },
  endTime: { type: 'number', value: 0, min: 0 },
  startTime: { type: 'number', value: 0, min: 0 },
  highlightStartTime: { type: 'number', value: 0, min: 0 },
  highlightEndTime: { type: 'number', value: 0, min: 0 },
  highlightEventStartTime: { type: 'number', value: 0, min: 0 },
  highlightEventEndTime: { type: 'number', value: 0, min: 0 },
  getPath: { type: 'accessor', value: () => [0, 0] },
  getTimestamp: { type: 'accessor', value: (d) => d },
  getSpeed: { type: 'accessor', value: (d) => d },
  getElevation: { type: 'accessor', value: (d) => d },
  getGap: { type: 'accessor', value: () => [0] },
  onDataChange: { type: 'function', value: () => {} },
  getColor: { type: 'accessor', value: () => [255, 255, 255, 100] },
  // getHighlightColor: { type: 'accessor', value: DEFAULT_HIGHLIGHT_COLOR_RGBA },
  trackUrl: { type: 'accessor', value: '' },
}

/** All properties supported by track. */
export type VesselTrackPathLayerProps<DataT = any> = _VesselTrackPathLayerProps<DataT> &
  PathLayerProps<DataT>

const uniformBlock = `
  uniform trackUniforms {
    uniform float startTime;
    uniform float endTime;
    uniform float highlightStartTime;
    uniform float highlightEndTime;
    uniform float highlightEventStartTime;
    uniform float highlightEventEndTime;
    uniform float minSpeedFilter;
    uniform float maxSpeedFilter;
    uniform float minElevationFilter;
    uniform float maxElevationFilter;
    uniform float value0;
    uniform float value1;
    uniform float value2;
    uniform float value3;
    uniform float value4;
    uniform float value5;
    uniform float value6;
    uniform float value7;
    uniform float value8;
    uniform float value9;
    uniform vec4 color0;
    uniform vec4 color1;
    uniform vec4 color2;
    uniform vec4 color3;
    uniform vec4 color4;
    uniform vec4 color5;
    uniform vec4 color6;
    uniform vec4 color7;
    uniform vec4 color8;
    uniform vec4 color9;
    uniform float colorBy;
    uniform float gapSegmentThreshold;
    uniform float pickWidthRatio;
  } track;
`

const trackUniformTypes = {
  startTime: 'f32',
  endTime: 'f32',
  highlightStartTime: 'f32',
  highlightEndTime: 'f32',
  highlightEventStartTime: 'f32',
  highlightEventEndTime: 'f32',
  minSpeedFilter: 'f32',
  maxSpeedFilter: 'f32',
  minElevationFilter: 'f32',
  maxElevationFilter: 'f32',
  value0: 'f32',
  value1: 'f32',
  value2: 'f32',
  value3: 'f32',
  value4: 'f32',
  value5: 'f32',
  value6: 'f32',
  value7: 'f32',
  value8: 'f32',
  value9: 'f32',
  color0: 'vec4<f32>',
  color1: 'vec4<f32>',
  color2: 'vec4<f32>',
  color3: 'vec4<f32>',
  color4: 'vec4<f32>',
  color5: 'vec4<f32>',
  color6: 'vec4<f32>',
  color7: 'vec4<f32>',
  color8: 'vec4<f32>',
  color9: 'vec4<f32>',
  colorBy: 'f32',
  gapSegmentThreshold: 'f32',
  pickWidthRatio: 'f32',
} as const

const trackLayerUniforms = {
  name: 'track',
  vs: uniformBlock,
  fs: uniformBlock,
  source: getWGSLUniformsSource('track', trackUniformTypes),
  uniformTypes: trackUniformTypes,
}

export class VesselTrackPathLayer<
  DataT = any,
  ExtraProps = Record<string, unknown>,
> extends PathLayer<DataT, VesselTrackPathLayerProps & ExtraProps> {
  declare state: PathLayer<DataT>['state'] & {
    graphStepUniforms?: ReturnType<typeof getGraphStepUniforms>
  }
  static layerName = 'VesselTrackPathLayer'
  static defaultProps = defaultProps

  getShaders() {
    const shaders = super.getShaders()
    const { includeSpeed, includeElevation, includeGap } = getTrackShaderAttributeFlags(this.props)
    shaders.modules = [...(shaders.modules || []), trackLayerUniforms]
    shaders.plugins = [
      ...(shaders.plugins || []),
      {
        name: 'VesselTrackPathLayer',
        // luma declares these in both GLSL and WGSL, before the hook functions that read them
        vertexInputs: {
          instanceTimestamps: 'f32',
          ...(includeSpeed && { instanceSpeeds: 'f32' }),
          ...(includeElevation && { instanceElevations: 'f32' }),
          ...(includeGap && { instanceGaps: 'f32' }),
        },
        interStageVariables: {
          vTime: { type: 'f32' },
          vSpeed: { type: 'f32' },
          vElevation: { type: 'f32' },
          vGap: { type: 'f32' },
        },
        injections: {
          'glsl:vs:DECKGL_FILTER_SIZE': /*glsl*/ `
        vTime = instanceTimestamps;
        ${includeSpeed ? 'vSpeed = instanceSpeeds;' : 'vSpeed = 0.0;'}
        ${includeElevation ? 'vElevation = instanceElevations;' : 'vElevation = 0.0;'}
        ${includeGap ? 'vGap = instanceGaps;' : 'vGap = 0.0;'}
        if (vTime > track.highlightEventStartTime && vTime < track.highlightEventEndTime) {
          size *= 4.0;
        }
        // Widen the stroke to the hover target, but only in the picking pass. Keeps one layer
        // doing both jobs without paying for the wide band's fragments on every drawn frame.
        if (picking.isActive > 0.5) {
          size *= track.pickWidthRatio;
        }
        `,
          'glsl:vs:#main-end': /*glsl*/ `
        if(vTime > track.highlightStartTime && vTime < track.highlightEndTime) {
          gl_Position.z = 1.0;
        }
      `,
          // Drop the segments outside of the time window
          'glsl:fs:#main-start': /*glsl*/ `
        if (vTime <= track.startTime || vTime >= track.endTime) {
          discard;
        }
      `,
          'glsl:fs:DECKGL_FILTER_COLOR': /*glsl*/ `
        if(track.colorBy == ${COLOR_BY.speed}.0) {
          ${generateShaderColorSteps({
            property: 'vSpeed',
            operation: '<=',
          })}
        } else if(track.colorBy == ${COLOR_BY.elevation}.0){
          ${generateShaderColorSteps({
            property: 'vElevation',
            operation: '>=',
          })}
        }

        // Filtered-out segments stay visible but faded, and are not pickable.
        if (vSpeed < track.minSpeedFilter ||
            vSpeed > track.maxSpeedFilter ||
            vElevation < track.minElevationFilter ||
            vElevation > track.maxElevationFilter)
        {
          if (picking.isActive > 0.5) {
            discard;
          }
          color.a = 0.25;
        }

        // Hide segments whose time gap to the next point exceeds gapSegmentThreshold.
        // Only in the draw pass: a hidden gap stays pickable, as it was when picking ran on a
        // separate layer built without gapSegmentThreshold.
        if (picking.isActive < 0.5 && track.gapSegmentThreshold > 0.0 && vGap > track.gapSegmentThreshold) {
          discard;
        }

        // TODO how can we fade the rest of the track?
        // if(vTime <= track.highlightEventStartTime || vTime >= track.highlightEventEndTime) {
        //   color.a = 0.25;
        // }

        if (vTime > track.highlightStartTime && vTime < track.highlightEndTime) {
          color = vec4(${DEFAULT_HIGHLIGHT_COLOR_VEC.join(',')});
        }
      `,
          // WebGPU twin of the GLSL hooks above: keep both in sync.
          // WGSL path passes the half width in pixels (GLSL: common units); both only scale it.
          'wgsl:vs:DECKGL_FILTER_SIZE': /* wgsl */ `
        vTime = instanceTimestamps;
        ${includeSpeed ? 'vSpeed = instanceSpeeds;' : 'vSpeed = 0.0;'}
        ${includeElevation ? 'vElevation = instanceElevations;' : 'vElevation = 0.0;'}
        ${includeGap ? 'vGap = instanceGaps;' : 'vGap = 0.0;'}
        if (vTime > track.highlightEventStartTime && vTime < track.highlightEventEndTime) {
          *size *= 4.0;
        }
        if (picking.isActive > 0.5) {
          *size *= track.pickWidthRatio;
        }
        `,
          // WGSL #main-end lands after the entry point's return, so this hook does its job
          'wgsl:vs:DECKGL_FILTER_GL_POSITION': /* wgsl */ `
        if (vTime > track.highlightStartTime && vTime < track.highlightEndTime) {
          (*position).z = 1.0;
        }
      `,
          // the #main-start discard lives here so it reads vTime after luma copies the varying in
          'wgsl:fs:DECKGL_FILTER_COLOR': /* wgsl */ `
        if (vTime <= track.startTime || vTime >= track.endTime) {
          discard;
        }
        if (track.colorBy == ${COLOR_BY.speed}.0) {
          ${generateShaderColorSteps({ property: 'vSpeed', operation: '<=', color: '*color' })}
        } else if (track.colorBy == ${COLOR_BY.elevation}.0) {
          ${generateShaderColorSteps({ property: 'vElevation', operation: '>=', color: '*color' })}
        }
        if (vSpeed < track.minSpeedFilter ||
            vSpeed > track.maxSpeedFilter ||
            vElevation < track.minElevationFilter ||
            vElevation > track.maxElevationFilter)
        {
          if (picking.isActive > 0.5) {
            discard;
          }
          (*color).a = 0.25;
        }
        if (picking.isActive < 0.5 && track.gapSegmentThreshold > 0.0 && vGap > track.gapSegmentThreshold) {
          discard;
        }
        if (vTime > track.highlightStartTime && vTime < track.highlightEndTime) {
          *color = vec4<f32>(${DEFAULT_HIGHLIGHT_COLOR_VEC.join(',')});
        }
      `,
        },
      },
    ]
    return shaders
  }

  getPropsInstancedAttributes() {
    const { includeSpeed, includeElevation, includeGap } = getTrackShaderAttributeFlags(this.props)
    return {
      ...(includeElevation && {
        elevations: {
          size: 1,
          accessor: 'getElevation',
          shaderAttributes: {
            instanceElevations: {},
          },
        },
      }),
      ...(includeSpeed && {
        speeds: {
          size: 1,
          accessor: 'getSpeed',
          shaderAttributes: {
            instanceSpeeds: {},
          },
        },
      }),
      ...(includeGap && {
        gaps: {
          size: 1,
          accessor: 'getGap',
          shaderAttributes: {
            instanceGaps: {},
          },
        },
      }),
    }
  }

  initializeState() {
    super.initializeState()
    const attributeManager = this.getAttributeManager()

    if (attributeManager) {
      attributeManager.addInstanced({
        timestamps: {
          size: 1,
          accessor: 'getTimestamp',
          shaderAttributes: {
            instanceTimestamps: {},
          },
        },
        ...this.getPropsInstancedAttributes(),
      })
    }
  }

  updateState(params: UpdateParameters<this>) {
    super.updateState(params)
    const { props, oldProps } = params
    if (
      !this.state.graphStepUniforms ||
      props.trackGraphExtent !== oldProps.trackGraphExtent ||
      props.colorBy !== oldProps.colorBy
    ) {
      this.setState({
        graphStepUniforms: getGraphStepUniforms(props.trackGraphExtent, props.colorBy),
      })
    }
  }

  draw(params: any) {
    const {
      startTime,
      endTime,
      highlightStartTime = 0,
      highlightEndTime = 0,
      highlightEventStartTime = 0,
      highlightEventEndTime = 0,
      minSpeedFilter = -MAX_FILTER_VALUE,
      maxSpeedFilter = MAX_FILTER_VALUE,
      minElevationFilter = -MAX_FILTER_VALUE,
      maxElevationFilter = MAX_FILTER_VALUE,
      colorBy,
      gapSegmentThreshold = 0,
      pickWidth = TRACK_PICK_WIDTH,
      getWidth,
    } = this.props

    const { model, graphStepUniforms } = this.state
    if (!model) {
      return
    }

    const timestampBase = (this.props.data as VesselTrackData)?.timestampBase || 0
    const rebase = (time: number) => (time ? toRelativeTimestamp(time, timestampBase) : time)

    model.shaderInputs.setProps({
      track: {
        startTime: rebase(startTime),
        endTime: rebase(endTime),
        highlightStartTime: rebase(highlightStartTime),
        highlightEndTime: rebase(highlightEndTime),
        highlightEventStartTime: rebase(highlightEventStartTime),
        highlightEventEndTime: rebase(highlightEventEndTime),
        minSpeedFilter,
        maxSpeedFilter,
        minElevationFilter,
        maxElevationFilter,
        colorBy: colorBy ? COLOR_BY[colorBy] : COLOR_BY.track,
        gapSegmentThreshold,
        pickWidthRatio: pickWidth / (typeof getWidth === 'number' ? getWidth : TRACK_VISIBLE_WIDTH),
        ...graphStepUniforms,
      },
    })

    super.draw(params)
  }

  getData(): VesselTrackData {
    return this.props.data as VesselTrackData
  }

  getGraphExtent(graph: 'speed' | 'elevation'): VesselTrackGraphExtent {
    const selector = graph === 'speed' ? 'getSpeed' : 'getElevation'
    const extent = this.getData().attributes?.[selector]?.extent
    return extent
  }

  getBbox(params = {} as { startDate?: number | string; endDate?: number | string }) {
    return getTrackBbox(this.getData(), {
      startTime: params.startDate
        ? getUTCDateTime(params.startDate).toMillis()
        : this.props.startTime,
      endTime: params.endDate ? getUTCDateTime(params.endDate).toMillis() : this.props.endTime,
    })
  }
}

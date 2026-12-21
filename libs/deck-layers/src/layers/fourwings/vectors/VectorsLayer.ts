import type { Accessor, DefaultProps, LayerDataSource } from '@deck.gl/core'
import type { ScatterplotLayerProps } from '@deck.gl/layers'
import { ScatterplotLayer } from '@deck.gl/layers'
import { Geometry, Model } from '@luma.gl/engine'

import { getWGSLUniformsSource } from '#layers/_shared/wgsl.utils'

type _VectorsLayerProps<DataT> = {
  data: LayerDataSource<DataT>
  getVelocity?: Accessor<DataT, number>
  getDirection?: Accessor<DataT, number>
  maxVelocity?: number
}

export type VectorsLayerProps<DataT = unknown> = _VectorsLayerProps<DataT> &
  ScatterplotLayerProps<DataT>

const defaultProps: DefaultProps<VectorsLayerProps> = {
  data: { type: 'data', value: [] },
  getVelocity: { type: 'accessor', value: (d: any) => d.velocity || 0 },
  getDirection: { type: 'accessor', value: (d: any) => d.direction || 0 },
  maxVelocity: 1,
}

const uniformBlock = `
  uniform vectorsUniforms {
    uniform float maxVelocity;
  } vectors;
`

const uniformTypes = {
  maxVelocity: 'f32',
} as const

const vectorsLayerUniforms = {
  name: 'vectors',
  vs: uniformBlock,
  fs: uniformBlock,
  // WebGPU twin of uniformBlock, generated from the same uniformTypes
  source: getWGSLUniformsSource('vectors', uniformTypes),
  uniformTypes,
}

export default class VectorsLayer<
  DataT = unknown,
  ExtraPropsT extends object = object,
> extends ScatterplotLayer<DataT, ExtraPropsT & Required<_VectorsLayerProps<DataT>>> {
  static defaultProps = defaultProps
  static layerName: string = 'CurrentsLayer'

  protected _getModel() {
    // Define the vertices of an arrow shape based
    const positions = new Float32Array([
      // Left triangle (tip to bottom-left via notch)
      0.0,
      0.5, // top tip
      -0.5,
      -0.5, // bottom left
      0.0,
      -0.286, // notch point
      // Right triangle (tip to bottom-right via notch)
      0.0,
      0.5, // top tip
      0.0,
      -0.286, // notch point
      0.5,
      -0.5, // bottom right
    ])

    return new Model(this.context.device, {
      ...this.getShaders(),
      id: this.props.id,
      bufferLayout: this.getAttributeManager()!.getBufferLayouts(),
      geometry: new Geometry({
        topology: 'triangle-list',
        attributes: {
          positions: { size: 2, value: positions },
        },
      }),
      isInstanced: true,
    })
  }

  initializeState() {
    super.initializeState()
    const attributeManager = this.getAttributeManager()
    if (attributeManager) {
      attributeManager.addInstanced({
        directions: {
          size: 1,
          accessor: 'getDirection',
          shaderAttributes: {
            instanceDirections: {},
          },
        },
        velocity: {
          size: 1,
          accessor: 'getVelocity',
          shaderAttributes: {
            instanceVelocity: {},
          },
        },
      })
    }
  }

  getShaders() {
    const shaders = super.getShaders()
    shaders.modules = [...(shaders.modules || []), vectorsLayerUniforms]
    return {
      ...shaders,
      plugins: [
        ...(shaders.plugins || []),
        {
          name: 'VectorsLayer',
          // luma declares these in both GLSL and WGSL, before the hook functions that read them
          vertexInputs: { instanceDirections: 'f32', instanceVelocity: 'f32' },
          interStageVariables: {
            vVelocity: { type: 'f32' },
            vNormalizedVelocity: { type: 'f32' },
          },
          injections: {
            'glsl:vs:#decl': `
          vec2 rotate_by_angle(vec2 vertex, float angle) {
            float angle_radian = angle * PI / 180.0;
            float cos_angle = cos(angle_radian);
            float sin_angle = sin(angle_radian);
            mat2 rotationMatrix = mat2(cos_angle, -sin_angle, sin_angle, cos_angle);
            return rotationMatrix * vertex;
          }
        `,
            'glsl:vs:DECKGL_FILTER_SIZE': `
          // Don't render triangles with invalid or zero velocity
          if (instanceVelocity <= 0.0) {
            size.xy = vec2(0.0);
            return;
          }
          // Normalize velocity by maxVelocity and clamp to [0, 1] range
          float normalizedVelocity = clamp(instanceVelocity / vectors.maxVelocity, 0.0, 1.0);

          // Use a simple power curve for size scaling (makes lower velocities smaller)
          float sizeFactor = pow(normalizedVelocity, 0.7);
          float baseLength = mix(0.2, 0.65, sizeFactor);
          float baseWidth = mix(0.2, 0.45, sizeFactor);

          // Apply size scaling
          size.x *= baseWidth;
          size.y *= baseLength;

          // Rotate by direction
          float normalizedDirection = mod(instanceDirections, 360.0);
          size.xy = rotate_by_angle(size.xy, normalizedDirection);
        `,
            'glsl:vs:#main-end': `
          // Normalize velocity and pass to fragment shader
          float normalizedVelocity = instanceVelocity > 0.0 ? clamp(instanceVelocity / vectors.maxVelocity, 0.0, 1.0) : 0.0;
          vNormalizedVelocity = normalizedVelocity;
          vVelocity = normalizedVelocity;
        `,
            'glsl:fs:DECKGL_FILTER_COLOR': `
          // Don't render if velocity is invalid or zero
          if (vNormalizedVelocity <= 0.0) {
            discard;
          }

          // Opacity based on normalized velocity (already normalized by dynamic maxVelocity)
          float minOpacity = 0.1;
          float maxOpacity = 1.0;
          float baseSpeedOpacity = mix(minOpacity, maxOpacity, vVelocity);

          // Apply gradient along triangle (tip more visible than base)
          float gradientFactor = mix(0.8, 1.4, geometry.uv.y);

          // Combine velocity-based opacity with gradient
          color.a *= baseSpeedOpacity * gradientFactor;
          color.a = clamp(color.a, 0.0, 1.0);
        `,
            // WebGPU twin of the GLSL hooks above: keep both in sync
            'wgsl:vs:#decl': /* wgsl */ `
          fn vectors_rotateByAngle(vertex: vec2<f32>, angle: f32) -> vec2<f32> {
            let angleRadian = angle * PI / 180.0;
            let cosAngle = cos(angleRadian);
            let sinAngle = sin(angleRadian);
            return mat2x2<f32>(cosAngle, -sinAngle, sinAngle, cosAngle) * vertex;
          }
        `,
            'wgsl:vs:DECKGL_FILTER_SIZE': /* wgsl */ `
          if (instanceVelocity <= 0.0) {
            *size = vec3<f32>(0.0, 0.0, (*size).z);
            return;
          }
          let normalizedVelocity = clamp(instanceVelocity / vectors.maxVelocity, 0.0, 1.0);
          let sizeFactor = pow(normalizedVelocity, 0.7);
          let baseLength = mix(0.2, 0.65, sizeFactor);
          let baseWidth = mix(0.2, 0.45, sizeFactor);
          (*size).x *= baseWidth;
          (*size).y *= baseLength;
          // GLSL mod() floors; WGSL % truncates
          let normalizedDirection = instanceDirections - 360.0 * floor(instanceDirections / 360.0);
          *size = vec3<f32>(vectors_rotateByAngle((*size).xy, normalizedDirection), (*size).z);
        `,
            // WGSL #main-end lands after the entry point's return, so this hook does its job
            'wgsl:vs:DECKGL_FILTER_GL_POSITION': /* wgsl */ `
          vNormalizedVelocity = select(
            0.0,
            clamp(instanceVelocity / vectors.maxVelocity, 0.0, 1.0),
            instanceVelocity > 0.0
          );
          vVelocity = vNormalizedVelocity;
        `,
            'wgsl:fs:DECKGL_FILTER_COLOR': /* wgsl */ `
          if (vNormalizedVelocity <= 0.0) {
            discard;
          }
          let baseSpeedOpacity = mix(0.1, 1.0, vVelocity);
          let gradientFactor = mix(0.8, 1.4, geometry.uv.y);
          (*color).a = clamp((*color).a * baseSpeedOpacity * gradientFactor, 0.0, 1.0);
        `,
          },
        },
      ],
    }
  }

  draw(params: any) {
    const maxVelocity = this.props.maxVelocity ?? 1.0

    if (this.state.model) {
      this.state.model.shaderInputs.setProps({
        vectors: {
          maxVelocity,
        },
      })
    }

    super.draw(params)
  }
}

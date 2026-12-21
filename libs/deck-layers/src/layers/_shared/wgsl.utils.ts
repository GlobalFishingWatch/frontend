/**
 * WGSL source for a uniform-only shader module, generated from the same `uniformTypes` luma uses
 * to pack the buffer, so the WebGPU struct cannot drift from the GLSL block's field order.
 * The struct is named `<Name>Uniforms` and bound as `var<uniform> <name>`.
 */
export function getWGSLUniformsSource(name: string, uniformTypes: Record<string, string>): string {
  const structName = `${name[0].toUpperCase()}${name.slice(1)}Uniforms`
  const fields = Object.entries(uniformTypes)
    .map(([field, type]) => `  ${field}: ${type},`)
    .join('\n')
  return /* wgsl */ `
struct ${structName} {
${fields}
};
@group(0) @binding(auto) var<uniform> ${name}: ${structName};
`
}

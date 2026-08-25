import { vec3, uniform } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import type { Vector3 } from "three";
import { shadeLight } from "./brdf";
import type { MaterialParams } from "./material-params";

/** A directional light defined in world space (direction points toward the light). */
export interface DirLight {
  dir: [number, number, number];
  color: [number, number, number];
}

/**
 * Default three-point rig, expressed in world space. The initial directions
 * seed the live `lightDirUniforms`; the gizmo in main.ts mutates those
 * uniforms (value-level change, no rebuild).
 */
export const DEFAULT_LIGHTS: DirLight[] = [
  { dir: [-0.4, 0.6, -0.7], color: [1.1, 1.05, 0.95] }, // key (warm, front-upper-left)
  { dir: [0.6, 0.2, -0.4], color: [0.35, 0.42, 0.6] }, // fill (cool)
  { dir: [0.1, -0.5, 0.8], color: [0.55, 0.55, 0.65] }, // rim (from behind)
];

function normalize3(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Live world-space light directions, one persistent uniform per default-rig
 * light. Mutated by the TransformControls gizmo; read by accumulateLighting.
 */
export const lightDirUniforms: UniformNode<"vec3", Vector3>[] =
  DEFAULT_LIGHTS.map((light) => uniform(vec3(...normalize3(light.dir))));

export const AMBIENT: [number, number, number] = [0.14, 0.15, 0.19];

/**
 * Accumulate physically-based lighting over the default rig using Three's BSDF
 * modules. `normal` and `viewDir` are world space; light directions come from
 * the persistent `lightDirUniforms` (world space), so gizmo edits are
 * value-level uniform mutations.
 */
export function accumulateLighting(
  material: MaterialParams,
  normal: Node<"vec3">,
  viewDir: Node<"vec3">,
  lights: DirLight[] = DEFAULT_LIGHTS,
): Node<"vec3"> {
  const diffuseColor = material.diffuseColor;
  const f0 = material.f0;
  const roughness = material.roughness;

  // Ambient/hemispheric fill so unlit sides are not pure black.
  let acc: Node<"vec3"> = diffuseColor.mul(vec3(...AMBIENT));

  for (let i = 0; i < lights.length; i++) {
    const light = lights[i];
    const lightDir = lightDirUniforms[i].normalize();
    acc = acc.add(
      shadeLight({
        normal,
        viewDir,
        lightDir,
        lightColor: vec3(...light.color),
        diffuseColor,
        f0,
        roughness,
      }),
    );
  }

  return acc;
}

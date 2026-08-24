import { vec3, cameraWorldMatrix } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { shadeLight } from "./brdf";
import type { MaterialParams } from "./material-params";

/** A directional light defined in camera space (direction points toward the light). */
export interface DirLight {
  dir: [number, number, number];
  color: [number, number, number];
}

/**
 * Default three-point rig, expressed in camera space. Directions are rotated
 * into world space by the live camera's world matrix so the lights stay fixed
 * relative to the viewer (headlamp rig) while the camera orbits the surface.
 */
export const DEFAULT_LIGHTS: DirLight[] = [
  { dir: [-0.4, 0.6, -0.7], color: [1.1, 1.05, 0.95] }, // key (warm, front-upper-left)
  { dir: [0.6, 0.2, -0.4], color: [0.35, 0.42, 0.6] }, // fill (cool)
  { dir: [0.1, -0.5, 0.8], color: [0.55, 0.55, 0.65] }, // rim (from behind)
];

export const AMBIENT: [number, number, number] = [0.14, 0.15, 0.19];

function normalize3(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Accumulate physically-based lighting over the default rig using Three's BSDF
 * modules. `normal` and `viewDir` are world space; camera-space light
 * directions are rotated to world space by `cameraWorldMatrix` (auto-updated
 * from the scene camera each frame).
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
  const camRot = cameraWorldMatrix.toMat3();

  // Ambient/hemispheric fill so unlit sides are not pure black.
  let acc: Node<"vec3"> = diffuseColor.mul(vec3(...AMBIENT));

  for (const light of lights) {
    const lightDir = camRot.mul(vec3(...normalize3(light.dir))).normalize();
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

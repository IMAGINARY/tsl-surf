import { float, vec3 } from "three/tsl";
import {
  BRDF_Lambert,
  D_GGX,
  F_Schlick,
  V_GGX_SmithCorrelated,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";

/** Generic TSL node (any element type); use Node<"vec3"> etc. where known. */
export type TSLNode = Node;

export interface ShadeInputs {
  normal: Node<"vec3">; // unit surface normal (world/ray space)
  viewDir: Node<"vec3">; // unit direction from hit point toward the camera
  lightDir: Node<"vec3">; // unit direction from hit point toward the light
  lightColor: Node<"vec3">; // vec3 radiance of the light
  diffuseColor: Node<"vec3">; // vec3 albedo scaled by (1 - metalness)
  f0: Node<"vec3">; // vec3 specular reflectance at normal incidence
  roughness: Node<"float">; // perceptual roughness in (0, 1]
}

/**
 * Physically-based contribution of a single punctual light, assembled entirely
 * from Three.js' own TSL BSDF building blocks (Lambert diffuse + GGX specular).
 * All geometric terms use the exact ray-traced hit normal and view direction,
 * so no geometry-derived globals are involved.
 *
 * Mirrors the math of Three's PhysicalLightingModel.direct().
 */
export function shadeLight(inp: ShadeInputs): Node<"vec3"> {
  const { normal, viewDir, lightDir, lightColor, diffuseColor, f0, roughness } =
    inp;

  const dotNL = normal.dot(lightDir).clamp();
  const dotNV = normal.dot(viewDir).clamp();

  const halfDir = lightDir.add(viewDir).normalize();
  const dotNH = normal.dot(halfDir).clamp();
  const dotVH = viewDir.dot(halfDir).clamp();

  const alpha = roughness.mul(roughness);

  // Upstream @types/three types the BSDF helpers as returning OperatorNode
  // (no method chaining); at runtime they are full float nodes.
  const F = F_Schlick({ f0, f90: float(1), dotVH }) as unknown as Node<"float">;
  const D = D_GGX({ alpha, dotNH }) as unknown as Node<"float">;
  const V = V_GGX_SmithCorrelated({
    alpha,
    dotNL,
    dotNV,
  }) as unknown as Node<"float">;
  const specular = F.mul(D.mul(V));

  const diffuse = BRDF_Lambert({ diffuseColor }) as unknown as Node<"float">;

  const irradiance = dotNL.mul(lightColor);
  return irradiance.mul(vec3(diffuse).add(specular));
}

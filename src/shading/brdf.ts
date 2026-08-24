import { float, vec3 } from "three/tsl";
import {
  BRDF_Lambert,
  D_GGX,
  F_Schlick,
  V_GGX_SmithCorrelated,
} from "three/tsl";

export type TSLNode = any;

export interface ShadeInputs {
  normal: TSLNode; // unit surface normal (world/ray space)
  viewDir: TSLNode; // unit direction from hit point toward the camera
  lightDir: TSLNode; // unit direction from hit point toward the light
  lightColor: TSLNode; // vec3 radiance of the light
  diffuseColor: TSLNode; // vec3 albedo scaled by (1 - metalness)
  f0: TSLNode; // vec3 specular reflectance at normal incidence
  roughness: TSLNode; // perceptual roughness in (0, 1]
}

/**
 * Physically-based contribution of a single punctual light, assembled entirely
 * from Three.js' own TSL BSDF building blocks (Lambert diffuse + GGX specular).
 * All geometric terms use the exact ray-traced hit normal and view direction,
 * so no geometry-derived globals are involved.
 *
 * Mirrors the math of Three's PhysicalLightingModel.direct().
 */
export function shadeLight(inp: ShadeInputs): TSLNode {
  const { normal, viewDir, lightDir, lightColor, diffuseColor, f0, roughness } =
    inp;

  const dotNL = normal.dot(lightDir).clamp();
  const dotNV = normal.dot(viewDir).clamp();

  const halfDir = lightDir.add(viewDir).normalize();
  const dotNH = normal.dot(halfDir).clamp();
  const dotVH = viewDir.dot(halfDir).clamp();

  const alpha = roughness.mul(roughness);

  const F = F_Schlick({ f0, f90: float(1), dotVH });
  const D = D_GGX({ alpha, dotNH });
  const V = V_GGX_SmithCorrelated({ alpha, dotNL, dotNV });
  const specular = F.mul(D.mul(V));

  const diffuse = BRDF_Lambert({ diffuseColor });

  const irradiance = dotNL.mul(lightColor);
  return irradiance.mul(vec3(diffuse).add(specular));
}

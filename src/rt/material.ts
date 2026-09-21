import { uniform, color, vec3, float, mix } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { Color } from "three";

/**
 * One side's standard (metal/rough) surface material properties, exposed as
 * TSL uniforms plus the derived physically-based quantities (diffuse albedo
 * and F0) consumed by the BSDF. Mirrors the parameter set of Three's
 * `MeshStandardMaterial` (hence the name) and holds only properties, no
 * shading internals — sibling classes would cover other families (phong,
 * physical, …). Side-agnostic: which side (front/back) this set drives is
 * known only to the caller that owns it; a surface's `material` is the inline
 * pair `{ front, back }`.
 */
export class SurfaceStandardMaterialProperties {
  readonly baseColor = uniform(color("#e01e3f"));
  readonly metalness = uniform(0.0);
  readonly roughness = uniform(0.22);
  readonly alpha = uniform(1.0);

  /** Diffuse albedo: dielectric keeps color, metal has no diffuse. */
  get diffuseColor(): Node<"vec3"> {
    return this.baseColor.rgb.mul(float(1).sub(this.metalness));
  }

  /** Specular reflectance at normal incidence: 0.04 for dielectrics, albedo for metals. */
  get f0(): Node<"vec3"> {
    return mix(vec3(0.04), this.baseColor.rgb, this.metalness);
  }

  setBaseColor(hex: string): void {
    this.baseColor.value = new Color(hex);
  }
  setMetalness(v: number): void {
    this.metalness.value = v;
  }
  setRoughness(v: number): void {
    this.roughness.value = Math.max(0.02, v);
  }
  setAlpha(v: number): void {
    this.alpha.value = v;
  }
}

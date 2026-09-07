import { uniform, color, vec3, float, mix } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { Color } from "three";

/**
 * Surface material parameters exposed as TSL uniforms plus the derived
 * physically-based quantities (diffuse albedo and F0) consumed by the BSDF.
 *
 * Front and back sides are separate sets (gradient-oriented: front = side
 * whose outward normal is the expression gradient ∇F — see shade.ts), each
 * with its own alpha: the per-hit select picks the side's opacity before the
 * front-to-back premultiplied accumulation. `backEqualsFront` (1/0)
 * collapses the per-hit select onto the front set when the UI's "same
 * material on back side" is checked.
 */
export class MaterialParams {
  readonly baseColor = uniform(color("#3b82f6"));
  readonly metalness = uniform(0.1);
  readonly roughness = uniform(0.35);
  readonly alpha = uniform(1.0);
  readonly backAlpha = uniform(1.0);
  readonly backBaseColor = uniform(color("#e0533d"));
  readonly backMetalness = uniform(0.1);
  readonly backRoughness = uniform(0.35);
  /** 1 → shade back hits with the front material, 0 → use the back set. */
  readonly backEqualsFront = uniform(1.0);

  /** Diffuse albedo: dielectric keeps color, metal has no diffuse. */
  get diffuseColor(): Node<"vec3"> {
    return this.baseColor.rgb.mul(float(1).sub(this.metalness));
  }

  /** Specular reflectance at normal incidence: 0.04 for dielectrics, albedo for metals. */
  get f0(): Node<"vec3"> {
    return mix(vec3(0.04), this.baseColor.rgb, this.metalness);
  }

  /** Back-side diffuse albedo. */
  get backDiffuseColor(): Node<"vec3"> {
    return this.backBaseColor.rgb.mul(float(1).sub(this.backMetalness));
  }

  /** Back-side specular reflectance at normal incidence. */
  get backF0(): Node<"vec3"> {
    return mix(vec3(0.04), this.backBaseColor.rgb, this.backMetalness);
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
  setBackAlpha(v: number): void {
    this.backAlpha.value = v;
  }
  setBackBaseColor(hex: string): void {
    this.backBaseColor.value = new Color(hex);
  }
  setBackMetalness(v: number): void {
    this.backMetalness.value = v;
  }
  setBackRoughness(v: number): void {
    this.backRoughness.value = Math.max(0.02, v);
  }
  setBackEqualsFront(v: boolean): void {
    this.backEqualsFront.value = v ? 1 : 0;
  }
}

import { uniform, color, vec3, float, mix } from "three/tsl";
import { Color } from "three";

export type TSLNode = any;

/**
 * Surface material parameters exposed as TSL uniforms plus the derived
 * physically-based quantities (diffuse albedo and F0) consumed by the BSDF.
 */
export class MaterialParams {
  readonly baseColor = uniform(color("#3b82f6"));
  readonly metalness = uniform(0.1);
  readonly roughness = uniform(0.35);
  readonly alpha = uniform(1.0);
  /** 1 → flip normal toward the viewer (two-sided), 0 → keep geometric orientation. */
  readonly twoSided = uniform(1.0);

  /** Diffuse albedo: dielectric keeps color, metal has no diffuse. */
  get diffuseColor(): TSLNode {
    return vec3(this.baseColor).mul(float(1).sub(this.metalness));
  }

  /** Specular reflectance at normal incidence: 0.04 for dielectrics, albedo for metals. */
  get f0(): TSLNode {
    return mix(vec3(0.04), vec3(this.baseColor), this.metalness);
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
  setTwoSided(v: boolean): void {
    this.twoSided.value = v ? 1 : 0;
  }
}

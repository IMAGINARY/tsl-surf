import { uniform, color, vec3, float, mix } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { Color } from "three";

/**
 * Base for one side's user-facing surface material properties, exposed as TSL
 * uniforms and mutated value-level through setters. Every lighting model has a
 * base color and an opacity; richer families add their own channels. Holds only
 * properties, no shading internals (mirrors Three's material hierarchy).
 *
 * A surface's `material` is the inline pair `{ front, back }`
 * (`SurfaceMaterialPair`); which side a set drives is known only to the caller
 * that owns it.
 */
export class SurfaceMaterialProperties {
  readonly baseColor = uniform(color("#e01e3f"));
  readonly alpha = uniform(1.0);

  setBaseColor(hex: string): void {
    this.baseColor.value = new Color(hex);
  }
  setAlpha(v: number): void {
    this.alpha.value = v;
  }
}

/** One surface's front/back material property sets. */
export interface SurfaceMaterialPair<M extends SurfaceMaterialProperties> {
  readonly front: M;
  readonly back: M;
}

/** Unlit Basic: color + opacity only. */
export class SurfaceBasicMaterialProperties extends SurfaceMaterialProperties {}

/** Lambert (diffuse-only Phong): color + opacity only. */
export class SurfaceLambertMaterialProperties extends SurfaceMaterialProperties {}

/** Toon (banded diffuse): color + opacity only. */
export class SurfaceToonMaterialProperties extends SurfaceMaterialProperties {}

/** Phong: color + specular highlight + opacity. */
export class SurfacePhongMaterialProperties extends SurfaceMaterialProperties {
  /** Specular highlight color (Three's `MeshPhongMaterial.specular`). */
  readonly specularColor = uniform(color("#111111"));
  /** Specular exponent (Three's `MeshPhongMaterial.shininess`). */
  readonly shininess = uniform(30.0);

  setSpecularColor(hex: string): void {
    this.specularColor.value = new Color(hex);
  }
  setShininess(v: number): void {
    this.shininess.value = v;
  }
}

/**
 * Metal/rough standard surface, exposed as TSL uniforms plus the derived
 * physically-based quantities (diffuse albedo and F0) consumed by the BSDF.
 * Mirrors the parameter set of Three's `MeshStandardMaterial` (hence the name)
 * and holds only properties, no shading internals.
 */
export class SurfaceStandardMaterialProperties extends SurfaceMaterialProperties {
  readonly metalness = uniform(0.0);
  readonly roughness = uniform(0.22);

  /** Diffuse albedo: dielectric keeps color, metal has no diffuse. */
  get diffuseColor(): Node<"vec3"> {
    return this.baseColor.rgb.mul(float(1).sub(this.metalness));
  }

  /** Specular reflectance at normal incidence: 0.04 for dielectrics, albedo for metals. */
  get f0(): Node<"vec3"> {
    return mix(vec3(0.04), this.baseColor.rgb, this.metalness);
  }

  setMetalness(v: number): void {
    this.metalness.value = v;
  }
  setRoughness(v: number): void {
    this.roughness.value = Math.max(0.02, v);
  }
}

/**
 * Physically-based surface (Three's `MeshPhysicalMaterial`). With all optional
 * features off it shares the Standard parameter set; the class exists so the
 * model has its own property type and can grow feature fields (ticket 06).
 */
export class SurfacePhysicalMaterialProperties extends SurfaceStandardMaterialProperties {}

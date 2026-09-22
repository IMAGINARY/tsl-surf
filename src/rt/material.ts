import { uniform, color, vec3, float, mix } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { Color } from "three";

/**
 * Base for one side's user-facing surface material properties, exposed as TSL
 * uniforms and mutated value-level through setters. Every lighting model has a
 * color and an opacity; richer families add their own channels. Holds only
 * properties, no shading internals (mirrors Three's material hierarchy).
 *
 * Naming convention: each property `x` drives the stock node material's `xNode`
 * (`color` → `colorNode`, `opacity` → `opacityNode`, `metalness` →
 * `metalnessNode`, …), so the shading backends can map a property set onto a
 * stock material mechanically.
 *
 * A surface's `material` is the inline pair `{ front, back }`
 * (`SurfaceMaterialPair`); which side a set drives is known only to the caller
 * that owns it.
 */
export class SurfaceMaterialProperties {
  readonly color = uniform(color("#e01e3f"));
  readonly opacity = uniform(1.0);

  setColor(hex: string): void {
    this.color.value = new Color(hex);
  }
  setOpacity(v: number): void {
    this.opacity.value = v;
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
  readonly specular = uniform(color("#111111"));
  /** Specular exponent (Three's `MeshPhongMaterial.shininess`). */
  readonly shininess = uniform(30.0);

  setSpecular(hex: string): void {
    this.specular.value = new Color(hex);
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
    return this.color.rgb.mul(float(1).sub(this.metalness));
  }

  /** Specular reflectance at normal incidence: 0.04 for dielectrics, albedo for metals. */
  get f0(): Node<"vec3"> {
    return mix(vec3(0.04), this.color.rgb, this.metalness);
  }

  setMetalness(v: number): void {
    this.metalness.value = v;
  }
  setRoughness(v: number): void {
    this.roughness.value = Math.max(0.02, v);
  }
}

/**
 * Physically-based surface (Three's `MeshPhysicalMaterial`). Beyond the
 * Standard parameter set it carries the optional lighting-model feature
 * channels. Which features the shader actually compiles is a build-time
 * `PhysicalFeatures` choice (structural); these fields are persistent uniforms
 * mutated value-level, so editing a value never recompiles.
 *
 * The defaults are deliberately non-zero so that simply enabling a feature
 * (e.g. via `?features=clearcoat`) shows its effect without a UI. `sheen` is a
 * straight vec3 color (the node material's `sheenNode`), not Three's
 * intensity×color pair.
 */
export class SurfacePhysicalMaterialProperties extends SurfaceStandardMaterialProperties {
  readonly ior = uniform(1.5);
  readonly specularColor = uniform(color("#ffffff"));
  readonly specularIntensity = uniform(1.0);
  readonly clearcoat = uniform(1.0);
  readonly clearcoatRoughness = uniform(0.1);
  readonly sheen = uniform(color("#9aa0a6"));
  readonly sheenRoughness = uniform(0.3);
  readonly iridescence = uniform(1.0);
  readonly iridescenceIOR = uniform(1.3);
  readonly iridescenceThickness = uniform(300.0);
  readonly retroreflectivity = uniform(1.0);

  setClearcoat(v: number): void {
    this.clearcoat.value = v;
  }
  setClearcoatRoughness(v: number): void {
    this.clearcoatRoughness.value = Math.max(0.02, v);
  }
  setSheen(hex: string): void {
    this.sheen.value = new Color(hex);
  }
  setSheenRoughness(v: number): void {
    this.sheenRoughness.value = v;
  }
  setIridescence(v: number): void {
    this.iridescence.value = v;
  }
  setIridescenceIOR(v: number): void {
    this.iridescenceIOR.value = v;
  }
  setIridescenceThickness(v: number): void {
    this.iridescenceThickness.value = v;
  }
  setRetroreflectivity(v: number): void {
    this.retroreflectivity.value = v;
  }
  setIor(v: number): void {
    this.ior.value = v;
  }
  setSpecularColor(hex: string): void {
    this.specularColor.value = new Color(hex);
  }
  setSpecularIntensity(v: number): void {
    this.specularIntensity.value = v;
  }
}

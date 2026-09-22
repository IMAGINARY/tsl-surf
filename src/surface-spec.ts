import { uniform } from "three/tsl";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import {
  SurfaceStandardMaterialProperties,
  type SurfaceMaterialPair,
  type SurfaceMaterialProperties,
} from "./rt";

/**
 * Per-surface configuration container: one row of the surface list.
 * The expression source is re-parsed on every structural rebuild (cheap, and
 * it keeps parse errors attributable per surface); the material is a
 * persistent uniform set that survives rebuilds (value-level edits never
 * recompile the shader).
 *
 * `M` is the selected lighting model's material property class. Presets/demos
 * default to the Standard model; `main.ts` builds specs with the active
 * model's class via `createMaterialPair`.
 *
 * `approxDegree` is the fallback interpolation degree for non-polynomial
 * expressions (structural when changed).
 */
export interface SurfaceSpec<
  M extends SurfaceMaterialProperties = SurfaceStandardMaterialProperties,
> {
  /** Expression source, `f(x,y,z) = 0` (may carry `name = expr; …` defs). */
  expression: string;
  /** Front/back material uniforms (value-level, persistent). */
  material: SurfaceMaterialPair<M>;
  /** Fallback degree for non-polynomial expressions (structural). */
  approxDegree: number;
  /** Value-level enable uniform (bool). Toggles never rebuild the shader. */
  readonly enabled: UniformNode<"bool", boolean>;
}

/** Fresh Standard front/back pair (the default when no material is given). */
function defaultMaterialPair(): SurfaceMaterialPair<SurfaceStandardMaterialProperties> {
  return {
    front: new SurfaceStandardMaterialProperties(),
    back: new SurfaceStandardMaterialProperties(),
  };
}

/** Create a spec with an explicit material pair (the selected model's class). */
export function makeSurfaceSpec<M extends SurfaceMaterialProperties>(
  expression: string,
  material: SurfaceMaterialPair<M>,
  approxDegree?: number,
): SurfaceSpec<M>;
/** Create a Standard spec (enabled by default). */
export function makeSurfaceSpec(
  expression: string,
  approxDegree?: number,
): SurfaceSpec<SurfaceStandardMaterialProperties>;
export function makeSurfaceSpec(
  expression: string,
  materialOrDegree?: SurfaceMaterialPair<SurfaceMaterialProperties> | number,
  approxDegree = 8,
): SurfaceSpec<SurfaceMaterialProperties> {
  const material =
    typeof materialOrDegree === "object"
      ? materialOrDegree
      : defaultMaterialPair();
  const degree =
    typeof materialOrDegree === "number" ? materialOrDegree : approxDegree;
  return {
    expression,
    material,
    approxDegree: degree,
    enabled: uniform(true),
  };
}

/** The default single-surface scene (matches the historical defaults). */
export function defaultSurfaceSpecs(): SurfaceSpec[] {
  return [makeSurfaceSpec("x^2+y^2+z^2+x*y*z-4*a")];
}

/**
 * Hardcoded multi-surface demo (ticket 02): two offset balls, distinct
 * front/back colors so per-surface materials are visible. Offset 0.4 keeps
 * both r=0.5 balls inside the unit clip sphere (extents ±0.9).
 *
 * `makeMaterial` supplies the active model's pair (defaults to Standard), so
 * the demo renders through whichever model is selected.
 */
export function demoSurfaceSpecs(
  makeMaterial: () => SurfaceMaterialPair<SurfaceMaterialProperties> = defaultMaterialPair,
): SurfaceSpec<SurfaceMaterialProperties>[] {
  const left = makeSurfaceSpec("(x+0.4)^2+y^2+z^2-0.25", makeMaterial());
  left.material.front.setBaseColor("#3b82f6"); // blue
  left.material.back.setBaseColor("#e0533d"); // red-orange
  const right = makeSurfaceSpec("(x-0.4)^2+y^2+z^2-0.25", makeMaterial());
  right.material.front.setBaseColor("#22c55e"); // green
  right.material.back.setBaseColor("#eab308"); // yellow
  return [left, right];
}

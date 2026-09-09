import { uniform } from "three/tsl";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import { MaterialParams } from "./rt";

/**
 * Per-surface configuration container: one row of the (future) surface list.
 * The expression source is re-parsed on every structural rebuild (cheap, and
 * it keeps parse errors attributable per surface); the material is a
 * persistent uniform set that survives rebuilds (value-level edits never
 * recompile the shader).
 *
 * `approxDegree` is the fallback interpolation degree for non-polynomial
 * expressions (structural when changed).
 */
export interface SurfaceSpec {
  /** Expression source, `f(x,y,z) = 0` (may carry `name = expr; …` defs). */
  expression: string;
  /** Front/back material uniforms (value-level, persistent). */
  material: MaterialParams;
  /** Fallback degree for non-polynomial expressions (structural). */
  approxDegree: number;
  /** Value-level enable uniform (bool). Toggles never rebuild the shader. */
  readonly enabled: UniformNode<"bool", boolean>;
}

/** Create a spec (enabled by default). */
export function makeSurfaceSpec(
  expression: string,
  material?: MaterialParams,
  approxDegree = 8,
): SurfaceSpec {
  return {
    expression,
    material: material ?? new MaterialParams(),
    approxDegree,
    enabled: uniform(true),
  };
}

/** The default single-surface scene (matches the historical defaults). */
export function defaultSurfaceSpecs(): SurfaceSpec[] {
  return [makeSurfaceSpec("x^2+y^2+z^2+x*y*z-4*a")];
}

/** Hardcoded multi-surface demo (ticket 02): two offset balls, distinct
 *  front/back colors so per-surface materials are visible. Offset 0.4 keeps
 *  both r=0.5 balls inside the unit clip sphere (extents ±0.9). */
export function demoSurfaceSpecs(): SurfaceSpec[] {
  const left = makeSurfaceSpec("(x+0.4)^2+y^2+z^2-0.25");
  left.material.setBaseColor("#3b82f6"); // blue
  left.material.setBackBaseColor("#e0533d"); // red-orange
  const right = makeSurfaceSpec("(x-0.4)^2+y^2+z^2-0.25");
  right.material.setBaseColor("#22c55e"); // green
  right.material.setBackBaseColor("#eab308"); // yellow
  return [left, right];
}

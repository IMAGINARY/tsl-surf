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
}

/** The default single-surface scene (matches the historical defaults). */
export function defaultSurfaceSpecs(): SurfaceSpec[] {
  return [
    {
      expression: "x^2+y^2+z^2+x*y*z-4*a",
      material: new MaterialParams(),
      approxDegree: 8,
    },
  ];
}

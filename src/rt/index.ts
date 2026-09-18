/**
 * The ray-tracing shader toolkit for the implicit-surface renderer.
 *
 * One factory per shader artifact, assembled by `buildRtParts` (parts.ts):
 *
 *   ray.ts       — buildRay(): box-local ray from the camera/position
 *                  built-ins (call inside Fn)
 *   transform.ts — point/direction transforms between local / world / view
 *                  (TSL Fn()s)
 *   evaluator.ts — makeEvaluators(): per-surface Fᵢ / ∇Fᵢ as TSL Fn()s
 *                  (shader functions — called per sample, not inlined)
 *   clip.ts      — clipToUnitSphere(): ray → [l, u] + valid (pure values)
 *   shade.ts     — the shared stock lighting pipeline (lights() +
 *                  PhysicalLightingModel via overrideNodes), the branch-safe
 *                  selectMaterial() side pick, and the split hit pipeline:
 *                  normal orientation → shadeHit (one lighting emission) →
 *                  compositeHit (color + depth) → finalizeFragment
 *                  (premultiplied → straight alpha)
 *   intersect.ts — intersect(ray, [{desc, F, enabled}], bounds, onRoot, opts)
 *                  — nsign-sum union (ADR-0001), DFS → per-surface
 *                  refinement → onRoot(t, contributor). Root finding only;
 *                  the caller resolves the unit-sphere clip (`clip.ts`),
 *                  gates on `valid`, and owns shading/compositing.
 *   intersect/   — the algorithm internals: bernstein.ts (sample + B ·
 *                  samples), sign-count.ts (sign changes), isolate.ts
 *                  (composes the two into the sign-count Fn), refine.ts
 *                  (bisection, runtime Loop), traverse.ts (binary-heap DFS,
 *                  runtime Loop)
 *   parts.ts     — buildRtParts(): constructs all of the above, owns the
 *                  per-surface shade Fns + contributor dispatch + compositing,
 *                  and the pre-wired intersectAll() pipeline
 *   material.ts  — MaterialParams (front/back uniform sets)
 *   types.ts     — Vec3Node / NormalizedVec3Node / NormalizedRay brands
 *
 * Invariants: degree N is a build-time JS constant — everything N-dependent
 * is unrolled in JS; no dynamic array indexing; control flow only inside a
 * caller's Fn body (see AGENTS.md). The runtime loops are the DFS traversal
 * and the bisection refinement; the bisection's maxIterations is a
 * build-time number (structural) while its tolerance is a runtime uniform
 * (value-level).
 */

export { buildRtParts } from "./parts";
export type {
  IntersectAllOptions,
  RtParts,
  RtPartsConfig,
  RtSurfaceInput,
  RtSurfacePart,
} from "./parts";
export { defaultMaxSteps, intersect } from "./intersect";
export type {
  IntersectBounds,
  IntersectOptions,
  IntersectSurface,
  SurfaceIntersectionDesc,
} from "./intersect";
export { clipToUnitSphere } from "./clip";
export type { ClipResult } from "./clip";
export {
  countBernsteinSignChanges,
  makeSignCounter,
} from "./intersect/isolate";
export { bernsteinCoefficients } from "./intersect/bernstein";
export { countSignChanges } from "./intersect/sign-count";
export { makeBisector } from "./intersect/refine";
export { gets, next, traverseIntervals } from "./intersect/traverse";
export type { RootFinder, TraverseOpts } from "./intersect/traverse";
export { buildRay } from "./ray";
export type { BoxLocalRay } from "./ray";
export {
  localPointToView,
  localPointToWorld,
  localVectorToView,
  localVectorToWorld,
  viewPointToLocal,
  viewPointToWorld,
  viewVectorToLocal,
  viewVectorToWorld,
  worldPointToLocal,
  worldPointToView,
  worldVectorToLocal,
  worldVectorToView,
} from "./transform";
export { makeEvaluators } from "./evaluator";
export type { SurfaceEvaluators } from "./evaluator";
export {
  AMBIENT,
  DEFAULT_LIGHTS,
  buildLightsNode,
  compositeHit,
  finalizeFragment,
  makeCompositor,
  selectMaterial,
  shadeHit,
} from "./shade";
export type {
  Compositor,
  DirLight,
  HitLighting,
  LightingMaterial,
  ShadeValues,
  StockLighting,
} from "./shade";
export { MaterialParams } from "./material";
export { normalizedRay, normalizedVec3 } from "./types";
export type {
  RayFn,
  Vec3Node,
  NormalizedVec3Node,
  NormalizedRay,
} from "./types";

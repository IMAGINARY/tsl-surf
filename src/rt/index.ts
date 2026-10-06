/**
 * The ray-tracing shader toolkit for the implicit-surface renderer.
 *
 * One factory per shader artifact, assembled by the material's `setup`
 * (`implicit-surface-node-material.ts`):
 *
 *   ray.ts       — buildRay(): box-local ray from the camera/position
 *                  built-ins (call inside Fn)
 *   transform.ts — point/direction transforms between local / world / view
 *                  (TSL Fn()s)
 *   evaluator.ts — makeEvaluators(): per-surface Fᵢ / ∇Fᵢ as TSL Fn()s
 *                  (shader functions — called per sample, not inlined)
 *   clip.ts      — clipToUnitSphere(): ray → [l, u] + valid; recenterRay():
 *                  reparametrize about the unit-sphere chord for robust root
 *                  finding at far origins (both robust, emit .toVar())
 *   shade.ts     — the GENERIC hit pipeline: the premultiplied compositor
 *                  (compositeHit + finalizeFragment) over an injected
 *                  `ShadingBackend`. Lighting/material specifics live behind
 *                  that seam, never in this core.
 *   shading/     — the injected shading backends and their contract:
 *                  types.ts (ShadingBackend / PreparedShading), one backend
 *                  per model (standard/basic/lambert/phong/toon/physical),
 *                  geometry.ts (shared hit-geometry overrides), model.ts
 *                  (SurfaceModelKind registry) and README.md (channel map).
 *                  See AGENTS.md.
 *   intersect.ts — intersect(ray, [{desc, F, enabled}], bounds, onRoot, opts)
 *                  — nsign-sum union (ADR-0001), DFS → per-surface
 *                  refinement → onRoot(t, contributor). Root finding only;
 *                  the caller resolves the unit-sphere clip (`clip.ts`),
 *                  gates on `valid`, and owns shading/compositing.
 *   intersect/   — the algorithm internals: nsign.ts (sample + B · samples,
 *                  sign changes, the sign-count Fn), refine.ts (bisection,
 *                  runtime Loop), traverse.ts (binary-heap DFS, runtime Loop)
 *   material.ts  — the per-model material property classes
 *                  (SurfaceMaterialProperties base; Standard/Physical share
 *                  it). One side's uniform properties; a surface's
 *                  front/back pair is `SurfaceMaterialPair`.
 *   types.ts     — Vec3Node / NormalizedVec3Node / NormalizedRay brands
 *
 * Invariants: degree N is a build-time JS constant — everything N-dependent
 * is unrolled in JS; no dynamic array indexing; control flow only inside a
 * caller's Fn body (see AGENTS.md). The runtime loops are the DFS traversal
 * and the bisection refinement; the bisection's maxIterations is a
 * build-time number (structural) while its tolerance is a runtime uniform
 * (value-level).
 */

export { defaultMaxSteps, intersect } from "./intersect";
export type {
  IntersectBounds,
  IntersectOptions,
  IntersectSurface,
  SurfaceIntersectionDesc,
} from "./intersect";
export { clipToUnitSphere, recenterRay } from "./clip";
export type { ClipResult, RecenteredClip } from "./clip";
export {
  bernsteinCoefficients,
  countBernsteinSignChanges,
  countSignChanges,
  makeSignCounter,
} from "./intersect/nsign";
export { makeBisector } from "./intersect/refine";
export { gets, interval, next, traverseIntervals } from "./intersect/traverse";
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
export { compositeHit, finalizeFragment, makeCompositor } from "./shade";
export type { Compositor } from "./shade";
export { BasicBackend } from "./shading/basic";
export { LambertBackend } from "./shading/lambert";
export { PhongBackend } from "./shading/phong";
export { JsurfPhongBackend } from "./shading/jsurf-phong";
export type { JsurfPhongParams } from "./shading/jsurf-phong";
export { ToonBackend } from "./shading/toon";
export { PhysicalBackend } from "./shading/physical";
export {
  FEATURE_CHANNELS,
  NO_PHYSICAL_FEATURES,
  PHYSICAL_FEATURES_INFEASIBLE,
  PHYSICAL_FEATURE_NAMES,
  parsePhysicalFeatures,
  physicalFeatureEnabled,
} from "./shading/physical";
export type { PhysicalFeatureName, PhysicalFeatures } from "./shading/physical";
export { StandardBackend } from "./shading/standard";
export type {
  ChannelValues,
  HitShadingInputs,
  MaterialPropsOf,
  PreparedShading,
  ShadingBackend,
} from "./shading/types";
export {
  DEFAULT_SURFACE_MODEL,
  SURFACE_MODEL_KINDS,
  createMaterialPair,
  createShadingBackend,
  isSurfaceModelKind,
  parseSurfaceModelKind,
} from "./shading/model";
export type { SurfaceModelKind } from "./shading/model";
export {
  SurfaceBasicMaterialProperties,
  SurfaceLambertMaterialProperties,
  SurfaceMaterialProperties,
  SurfacePhongMaterialProperties,
  SurfacePhysicalMaterialProperties,
  SurfaceStandardMaterialProperties,
  SurfaceToonMaterialProperties,
} from "./material";
export type { SurfaceMaterialPair } from "./material";
export { normalizedRay, normalizedVec3 } from "./types";
export { CameraType } from "./types";
export type {
  RayFn,
  Vec3Node,
  NormalizedVec3Node,
  NormalizedRay,
} from "./types";

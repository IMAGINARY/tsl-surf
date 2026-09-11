/**
 * The ray-tracing shader toolkit for the implicit-surface renderer.
 *
 * Pipeline per fragment (all box-local space until shading):
 *   ray.ts     — box-local ray from the camera/position built-ins
 *   clip.ts    — unit-sphere quadratic clip → [l, u] + valid
 *   isolate.ts — Bernstein sign count (root isolation)
 *   refine.ts  — bisection (root refinement; runtime Loop, tolerance Break)
 *   traverse.ts— binary-heap DFS over [l, u] (runtime Loop)
 *   finder.ts  — composed RootFinder: clip → DFS(isolate, refine) → onHit
 *   normal.ts  — gradient normal, oriented face-forward
 *   shade.ts   — lighting + premultiplied over-compositing + hit depth
 *   lights.ts / material.ts — stock lighting pipeline (lights() +
 *                PhysicalLightingModel) driven per-hit via overrideNodes
 *
 * Invariants: degree N is a build-time JS constant — everything N-dependent is
 * unrolled in JS; no dynamic array indexing; control flow only inside a
 * caller's Fn body (see AGENTS.md). The runtime loops are the DFS traversal
 * and the bisection refinement; the bisection's maxIterations is a build-time
 * number (structural) while its tolerance is a runtime uniform (value-level).
 */

export { buildRootFinderTSL } from "./finder";
export type {
  RootFinder,
  RootFinderConfig,
  SurfaceEval,
  SurfaceFinderConfig,
} from "./finder";
export { clipToUnitSphere } from "./clip";
export type { ClipResult } from "./clip";
export { makeSignCounter } from "./isolate";
export { makeBisector } from "./refine";
export { gets, next, traverseIntervals } from "./traverse";
export type { TraverseOpts } from "./traverse";
export { boxLocalRay } from "./ray";
export type { BoxLocalRay } from "./ray";
export { faceForwardNormal } from "./normal";
export { makeHitShader, makeCompositeHitShader } from "./shade";
export type { HitShader, CompositeHitShader } from "./shade";
export { AMBIENT, DEFAULT_LIGHTS, buildLightsNode } from "./lights";
export type { DirLight, HitLighting } from "./lights";
export { MaterialParams } from "./material";
export { normalizedRay, normalizedVec3 } from "./types";
export type {
  RayFn,
  Vec3Node,
  NormalizedVec3Node,
  NormalizedRay,
} from "./types";

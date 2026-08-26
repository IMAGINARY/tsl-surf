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
 *   brdf.ts / lights.ts / material.ts — own BSDF lighting loop (not the stock
 *                lights/LightingModel pipeline; see AGENTS.md)
 *
 * Invariants: degree N is a build-time JS constant — everything N-dependent is
 * unrolled in JS; no dynamic array indexing; control flow only inside a
 * caller's Fn body (see AGENTS.md). The runtime loops are the DFS traversal
 * and the bisection refinement; the bisection's maxIterations is a build-time
 * number (structural) while its tolerance is a runtime uniform (value-level).
 */

export { buildRootFinderTSL } from "./finder";
export type { RootFinder, RootFinderConfig } from "./finder";
export { clipToUnitSphere } from "./clip";
export type { ClipResult } from "./clip";
export { makeSignCounter } from "./isolate";
export { makeBisector } from "./refine";
export { gets, next, traverseIntervals } from "./traverse";
export type { TraverseOpts } from "./traverse";
export { boxLocalRay } from "./ray";
export type { BoxLocalRay } from "./ray";
export { faceForwardNormal } from "./normal";
export { makeHitShader } from "./shade";
export type { HitShader } from "./shade";
export { shadeLight } from "./brdf";
export type { ShadeInputs } from "./brdf";
export {
  AMBIENT,
  DEFAULT_LIGHTS,
  accumulateLighting,
  lightDirUniforms,
} from "./lights";
export type { DirLight } from "./lights";
export { MaterialParams } from "./material";
export type { RayFn, Vec3Node } from "./types";

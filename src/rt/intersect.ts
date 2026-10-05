import { Fn, dot, select, uint } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import { makeSignCounter } from "./intersect/nsign";
import { makeBisector } from "./intersect/refine";
import { traverseIntervals } from "./intersect/traverse";
import type { NodeType } from "../algorithm/interpolation";
import type { NormalizedRay, Vec3Node } from "./types";

/**
 * One surface's build-time intersection signature: the degree-dependent
 * interpolation data. The nodes li and the Bernstein matrix B are built
 * from (degree, nodeType) inside `makeSignCounter` via `buildInterpolation`.
 * Everything derived from it (node sampling, B-matrix multiply, Bernstein
 * sign count) is unrolled in JavaScript per surface into
 * straight-line TSL (AGENTS.md invariant 1) — no dynamic array indexing, no
 * runtime loops bounded by Nᵢ (invariant 2).
 */
export interface SurfaceIntersectionDesc {
  /** Interpolation degree Nᵢ (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation node family (equidistant / chebyshev / …). */
  nodeType: NodeType;
}

/**
 * One surface at search time: the box-local evaluator Fᵢ and its
 * interpolation signature. The intersector composes p(t) = Fᵢ(ray(t)) from
 * the ray it is given. It is root-finding only — it classifies each interval,
 * refines the contributor's root, and reports `(t, contributor)` to the
 * caller's `onRoot`. Shading and material resolution are the caller's concern
 * (see `buildSurfaceColorNode` in `implicit-surface-node-material.ts`, which
 * builds the per-surface dispatch and keeps the single lighting read outside
 * it).
 */
export interface IntersectSurface {
  desc: SurfaceIntersectionDesc;
  /** Fᵢ(point) in box-local space — `intersect` composes it with the ray. */
  F: (point: Vec3Node) => TSLNode;
  /**
   * ∇Fᵢ(point) in box-local space. The multiplicity classifier uses it to
   * test whether `p' = ∇Fᵢ·ray.dir` changes sign on a terminal interval
   * (even-multiplicity / tangential roots), evaluated directly rather than
   * from Bernstein coefficient differences (cancellation-free at the tiny
   * terminal interval width).
   */
  grad: (point: Vec3Node) => Vec3Node;
  /**
   * Value-level enable flag: false skips the surface (its nsign contributes
   * 0 to the per-interval sum, so it is never the contributor). Toggling
   * never rebuilds the shader.
   */
  enabled: Node<"bool">;
}

/**
 * The resolved search interval `[l, u]`. The caller owns the unit-sphere
 * clip and any other clamping; `intersect` searches exactly this interval.
 */
export interface IntersectBounds {
  l: TSLNode;
  u: TSLNode;
}

export interface IntersectOptions {
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
  /** DFS step cap — use `defaultMaxSteps(totalDegree, K)` for the tuned
   *  default. The summed count classifies the union like a degree-ΣNᵢ object
   *  (ADR-0001), and disjoint surfaces need extra DFS nodes to isolate their
   *  separate clusters, so the cap grows with K. */
  maxSteps: number;
}

/**
 * Tuned default DFS step cap: `min((ΣNᵢ + 8·(K−1)) · 16 + 256, 1024)`.
 *
 * `IntersectOptions.maxSteps` is required, so callers that want the default
 * opt in here (the app's ray tracer and the GPU tests). The summed count
 * classifies the union like a degree-ΣNᵢ object (ADR-0001), and disjoint
 * surfaces need extra DFS nodes to isolate their separate clusters, so the cap
 * grows with K. The multiplicity classifier subdivides a multiple root down to
 * the terminal width (`tolerance`) before emitting, which needs ~`2·log₂(range/
 * tolerance)` extra nodes per root; the DFS `Break`s as soon as it drains, so a
 * generous cap costs nothing on the common path.
 */
export function defaultMaxSteps(totalDegree: number, K: number): number {
  return Math.min((totalDegree + (K - 1) * 8) * 16 + 256, 1024);
}

/**
 * An intersector over K implicit surfaces, emitted as TSL nodes:
 * per-interval nsign-sum isolation over the K surfaces → per-surface
 * bisection refinement (intersect/refine.ts) → binary-heap DFS traversal
 * (intersect/traverse.ts). The caller resolves the unit-sphere clip
 * (clip.ts) and passes the resulting interval as `bounds`.
 *
 * The multi-surface scheme is the nsign-sum of ADR-0001, wired as one
 * `{boundRoots, derivSign, refine}` RootFinder per surface (traverse.ts): each
 * DFS interval computes `cnt = Σᵢ boundRootsᵢ(a,b)` plus the last surface index
 * with a positive count (unrolled in JS over K). `cnt == 0` prunes, `cnt == 1`
 * runs the unrolled `If(contributor == i)` dispatch — the contributing
 * surface's refiner produces the root — then `onRoot(t, contributor)` reports
 * it (contributor is the surface index as `uint`) for the caller to shade +
 * composite. The sum carries non-contributing surfaces: a surface with
 * boundRootsᵢ == 0 on an interval is never re-searched in that subtree.
 *
 * Multiplicity > 1 (ADR-0002): a root of multiplicity m gives `cnt == m`, so
 * `cnt > 1` cannot be refined by sign bisection. `traverse.ts` subdivides to a
 * terminal width (`tolerance`), then emits when the single contributor's count
 * is odd (a sign-changing odd-multiple root) or even with `derivSign` true (a
 * touching even-multiple root, emitted at the interval midpoint); an even
 * count with no `p'` sign change is a positive dip and is pruned.
 * Sub-tolerance overlapping roots resolve in reverse surface order (last
 * contributor wins — accepted v1 limitation).
 *
 * The runtime loops are the DFS interval search and the bisection
 * refinement. Emits `If`/`Loop` control flow: call `intersect` from within
 * the caller's Fn body (AGENTS.md invariant 3) — fragment or compute context
 * alike.
 *
 * Search every surface's Fᵢ(ray(·)) on the caller-provided interval
 * `[bounds.l, bounds.u]` (the caller resolves the sphere clip and any
 * clamping; call only inside `If(valid, …)`), front-to-back, reporting each
 * accepted root to `onRoot`. `surfaces[i].desc` must match the interpolation
 * signature the caller classified the surface with. `onRoot(t, contributor)`
 * receives the refined t and the contributing surface's index (`uint`) — the
 * caller resolves that surface's shade values, runs the single stock lighting
 * read outside any per-surface dispatch, and composites, returning the stop
 * flag (true ends the traversal, e.g. accumulated opacity saturated).
 */
export function intersect(
  ray: NormalizedRay,
  surfaces: readonly IntersectSurface[],
  bounds: IntersectBounds,
  onRoot: (t: TSLNode, index: Node<"uint">) => Node<"bool">,
  opts: IntersectOptions,
): void {
  if (surfaces.length === 0) return;

  // Per-surface root finders (concept-named in traverse.ts):
  // boundRoots = the Bernstein sign count gated by the value-level
  // enable flag (disabled surfaces contribute 0 to the per-interval
  // sum, so they are never the contributor), refine = the bisector Fn.
  // The ray composition p(t) = Fᵢ(ray(t)) happens once per evaluator and is
  // shared by both consumers.
  const finders = surfaces.map((s) => {
    const p = (t: TSLNode) => s.F(ray.at(t));
    const countSigns = makeSignCounter(p, s.desc.degree, s.desc.nodeType);
    const boundRoots = (a: TSLNode, b: TSLNode): Node<"uint"> =>
      select(s.enabled, countSigns(a, b), uint(0));
    // p'(t) = ∇Fᵢ(ray(t)) · ray.dir, evaluated directly at the interval
    // endpoints. Only called on terminal intervals of the contributor; a
    // sign change means an even-multiplicity (touching) root there.
    const derivSign = Fn(([a, b]: [TSLNode, TSLNode]): Node<"bool"> => {
      const da = dot(s.grad(ray.at(a)), ray.dir);
      const db = dot(s.grad(ray.at(b)), ray.dir);
      return da.mul(db).lessThan(0.0);
    });
    const refine = makeBisector(p, opts.tolerance, opts.maxIterations);
    return { boundRoots, derivSign, refine };
  });

  traverseIntervals(bounds.l, bounds.u, finders, onRoot, {
    maxSteps: opts.maxSteps,
    tolerance: opts.tolerance,
  });
}

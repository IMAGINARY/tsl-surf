import { If, float, select } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import { clipToUnitSphere } from "./clip";
import { makeSignCounter } from "./intersect/isolate";
import { makeBisector } from "./intersect/refine";
import { traverseIntervals } from "./intersect/traverse";
import type { NodeType } from "../algorithm/interpolation";
import type { NormalizedRay } from "./types";

/**
 * One surface's build-time intersection signature: the degree-dependent
 * interpolation data. The nodes li and the Bernstein matrix B are built
 * from (degree, nodeType) inside `makeSignCounter` via `buildInterpolation`.
 * Everything derived from it (node sampling, B-matrix
 * multiply, Bernstein sign count) is unrolled in JavaScript per surface into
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
 * One surface at search time: p(t) = Fᵢ(ray(t)). The intersector is
 * root-finding only — it classifies each interval, refines the contributor's
 * root, and reports `(t, contributor)` to the caller's `onRoot`. Shading and
 * material resolution are the caller's concern (see `buildRtParts`, which
 * builds the per-surface dispatch and keeps the single lighting read outside
 * it).
 */
export interface IntersectSurface {
  desc: SurfaceIntersectionDesc;
  /** p(t) = the surface evaluator at ray(t) — typically an evalF Fn call. */
  p: (t: TSLNode) => TSLNode;
  /**
   * Value-level enable flag: false skips the surface (its nsign contributes
   * 0 to the per-interval sum, so it is never the contributor). Toggling
   * never rebuilds the shader.
   */
  enabled: Node<"bool">;
}

export interface IntersectOptions {
  /**
   * Clamp on the sphere-clipped interval: effective interval is
   * `[max(clipL, l), min(clipU, u)]`. Omitting a side leaves the sphere clip
   * in charge (an unbounded upper end is simply `u` absent — no infinity
   * literal enters the shader).
   */
  bounds: { l?: TSLNode; u?: TSLNode };
  /** DFS step cap — use `defaultMaxSteps(totalDegree, K)` for the tuned
   *  default. The summed count classifies the union like a degree-ΣNᵢ object
   *  (ADR-0001), and disjoint surfaces need extra DFS nodes to isolate their
   *  separate clusters, so the cap grows with K. */
  maxSteps: number;
  /**
   * Runs once per accepted root with the refined t and the contributing
   * surface's index (`int`). The caller resolves that surface's shade values,
   * runs the single stock lighting read, and composites — with the lighting
   * read outside any per-surface dispatch. The returned stop flag ends the
   * traversal when true (e.g. accumulated opacity saturated).
   */
  onRoot: (t: TSLNode, index: Node<"int">) => Node<"bool">;
}

/**
 * Tuned default DFS step cap: `min((ΣNᵢ + 8·(K−1)) · 8, 160)`.
 *
 * `IntersectOptions.maxSteps` is required, so callers that want the default
 * opt in here (the app's `intersectAll` and the GPU tests). The summed count
 * classifies the union like a degree-ΣNᵢ object (ADR-0001), and disjoint
 * surfaces need extra DFS nodes to isolate their separate clusters, so the cap
 * grows with K.
 */
export function defaultMaxSteps(totalDegree: number, K: number): number {
  return Math.min((totalDegree + (K - 1) * 8) * 8, 160);
}

export interface IntersectorConfig {
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
}

/**
 * An intersector over K implicit surfaces, emitted as TSL nodes:
 * unit-sphere clip (clip.ts) → per-interval nsign-sum isolation over the K
 * surfaces → per-surface bisection refinement (intersect/refine.ts) →
 * binary-heap DFS traversal (intersect/traverse.ts).
 *
 * The multi-surface scheme is the nsign-sum of ADR-0001, wired as one
 * `{boundRoots, refine}` RootFinder per surface (traverse.ts): each DFS
 * interval computes `cnt = Σᵢ boundRootsᵢ(a,b)` plus the last surface index
 * with a positive count (both unrolled in JS over K). `cnt == 0` prunes,
 * `cnt > 1` descends, `cnt == 1` runs the unrolled `If(contributor == i)`
 * dispatch — the contributing surface's refiner produces the root — then
 * `onRoot(t, contributor)` reports it (contributor is the surface index as
 * `int`) for the caller to shade + composite. The sum
 * carries non-contributing surfaces: a surface with boundRootsᵢ == 0 on an
 * interval is never re-searched in that subtree. Sub-tolerance overlapping
 * roots resolve in reverse surface order (last contributor wins — accepted
 * v1 limitation).
 *
 * The runtime loops are the DFS interval search and the bisection
 * refinement. Emits `If`/`Loop` control flow: call `intersect` from within
 * the caller's Fn body (AGENTS.md invariant 3) — fragment or compute context
 * alike.
 */
export interface Intersector {
  /**
   * Search every surface's p(·) on the sphere-clipped interval (additionally
   * clamped by `opts.bounds`), front-to-back (nearest root first), reporting
   * each accepted root to `opts.onRoot`. `surfaces[i].desc` must match the
   * interpolation signature the caller classified the surface with.
   */
  intersect(
    ray: NormalizedRay,
    surfaces: readonly IntersectSurface[],
    opts: IntersectOptions,
  ): void;
}

export function makeIntersector(cfg: IntersectorConfig): Intersector {
  const { tolerance, maxIterations } = cfg;

  return {
    intersect(ray, surfaces, opts) {
      const K = surfaces.length;
      if (K === 0) return;

      // Per-surface root finders (concept-named in traverse.ts):
      // boundRoots = the Bernstein sign count gated by the value-level
      // enable flag (disabled surfaces contribute 0 to the per-interval
      // sum, so they are never the contributor), refine = the bisector Fn.
      // The ray composition p(t) happens once per evaluator.
      const finders = surfaces.map((s) => ({
        boundRoots: (a: TSLNode, b: TSLNode): TSLNode =>
          select(
            s.enabled,
            makeSignCounter(s.p, s.desc.degree, s.desc.nodeType)(a, b),
            float(0),
          ),
        refine: makeBisector(s.p, tolerance, maxIterations),
      }));

      const { l, u, valid } = clipToUnitSphere(ray);
      // clamp the sphere interval to the caller's bounds (absent side = clip
      // value, so an omitted bound never widens the search)
      const lEff = opts.bounds.l ? l.max(opts.bounds.l) : l;
      const uEff = opts.bounds.u ? u.min(opts.bounds.u) : u;

      If(valid, () => {
        traverseIntervals(lEff, uEff, finders, opts.onRoot, {
          maxSteps: opts.maxSteps,
        });
      });
    },
  };
}

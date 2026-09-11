import { If, float, select } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import { clipToUnitSphere } from "./clip";
import { makeSignCounter } from "./isolate";
import { makeBisector } from "./refine";
import { traverseIntervals } from "./traverse";
import type { NormalizedRay, Vec3Node } from "./types";

/** Per-surface build-time configuration (degree-dependent, unrolled in JS). */
export interface SurfaceFinderConfig {
  /** Interpolation degree Nᵢ (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation nodes li on [0,1], length degree + 1. */
  nodes: number[];
  /** Bernstein interpolation matrix, (degree+1) × (degree+1). */
  B: number[][];
}

export interface RootFinderConfig {
  /** The K surfaces. K is a build-time constant (structural on add/remove). */
  surfaces: SurfaceFinderConfig[];
  /** Monomial coefficients of the quadratic clip through p(-2), p(0), p(2). */
  B3: number[][];
  /** DFS step cap; defaults to min((ΣNᵢ + 8·(K−1)) * 8, 160). The summed
   *  count classifies the union like a degree-ΣNᵢ object (ADR-0001), and
   *  disjoint surfaces need extra DFS nodes to isolate their separate
   *  clusters, so the cap grows with K. */
  maxSteps?: number;
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
}

/** Per-surface evaluator: Fᵢ(point) with the caller's zoom/param binding. */
export interface SurfaceEval<V, S, B> {
  evalF: (point: V) => S;
  /**
   * Value-level enable flag: true searches the surface, false skips it (its
   * nsign contributes 0 to the sum, so a disabled surface is never the
   * contributor). Toggling never rebuilds the shader.
   */
  enabled: B;
}

/**
 * A root finder over TSL value space: V = Node<"vec3">, S = TSL float node,
 * B = Node<"bool">.
 */
export interface RootFinder<V, S, B> {
  /**
   * Search every surface's Fᵢ(ray(·)) on the sphere-clipped interval,
   * additionally clamped to `opts.bounds` when given: effective interval is
   * `[max(clipL, bounds.l), min(clipU, bounds.u)]`. Omitting a side leaves the
   * sphere clip in charge (so an unbounded upper end is simply `u` absent —
   * no infinity literal enters the shader). Each Fᵢ receives points in ray
   * space (the caller applies its own zoom/parameter binding). Traversal is
   * front-to-back (nearest root first). `onHit` fires once per accepted root
   * with the bisected t, the hit point ray(t), and `surfaceIndex` as a
   * RUNTIME TSL value (the contributor var) — it runs outside the
   * per-surface dispatch branches, so a single downstream evaluation (e.g.
   * the shared stock lighting context, which cannot be emitted twice per
   * fragment) sees the contributing surface's inputs via value-level
   * select()s, not via branch-local re-reads. It returns a stop flag — true
   * ends the traversal (e.g. accumulated opacity saturated), false continues
   * with the next root.
   */
  find(
    ray: NormalizedRay,
    F: readonly SurfaceEval<V, S, B>[],
    opts: { bounds?: { l?: S; u?: S } },
    onHit: (t: S, point: V, surfaceIndex: S) => B,
  ): void;
}

/**
 * The intersection finder, emitted as TSL nodes: unit-sphere clip (clip.ts) →
 * per-interval nsign-sum isolation over the K surfaces → per-surface
 * bisection refinement (refine.ts) → binary-heap DFS traversal
 * (traverse.ts, untouched).
 *
 * The multi-surface scheme is the nsign-sum of ADR-0001: each DFS interval
 * computes `cnt = Σᵢ nsignᵢ(a,b)` plus `lastIdx` = the last surface index
 * with a positive count (both unrolled in JS over K — no dynamic indexing,
 * invariant 2). `cnt == 0` prunes, `cnt == 1` bisects the contributing
 * surface through an unrolled `If(lastIdx.equal(i))` dispatch over the K
 * bisectors and fires that surface's `onHit`, `cnt > 1` descends. The sum
 * carries non-contributing surfaces: a surface with nsignᵢ == 0 on an
 * interval is never re-searched in that subtree. Sub-tolerance overlapping
 * roots resolve in reverse surface order (last contributor wins — accepted
 * v1 limitation).
 *
 * Everything degree-dependent is unrolled in JS per surface (AGENTS.md
 * invariant 1); the runtime loops are the DFS interval search and the
 * bisection refinement. Control flow runs inside the caller's Fn body
 * (invariant 3): call `find` from within Fn(() => { ... }) — fragment or
 * compute context alike.
 */
export function buildRootFinderTSL(
  cfg: RootFinderConfig,
): RootFinder<Vec3Node, TSLNode, Node<"bool">> {
  const { surfaces, B3, tolerance, maxIterations } = cfg;
  const totalDegree = surfaces.reduce((acc, s) => acc + s.degree, 0);
  const K = surfaces.length;
  const maxSteps =
    cfg.maxSteps ?? Math.min((totalDegree + (K - 1) * 8) * 8, 160);

  return {
    find(ray, F, opts, onHit) {
      if (K === 0 || F.length !== K)
        throw new Error(
          `RootFinder.find: expected ${K} surface evaluators, got ${F.length}.`,
        );

      // Per-surface sign counters and bisectors (closures, unrolled per
      // surface below; the ray composition happens once per evaluator).
      const nsigns = surfaces.map((s, i) =>
        makeSignCounter((t) => F[i].evalF(ray.at(t)), s.degree, s.nodes, s.B),
      );
      const bisectors = surfaces.map((_, i) =>
        makeBisector((t) => F[i].evalF(ray.at(t)), tolerance, maxIterations),
      );
      const enabled = F.map((f) => f.enabled);

      // nsign-sum over the K surfaces: cnt = Σᵢ nsignᵢ(a,b), with lastIdx =
      // the last surface whose gated count was positive. Disabled surfaces
      // contribute 0 (value-level). All JS-unrolled over K.
      const nsignSum = (a: TSLNode, b: TSLNode): TSLNode => {
        const lastIdx = float(-1).toVar();
        let cnt: TSLNode = float(0);
        for (let i = 0; i < K; i++) {
          const c = select(enabled[i], nsigns[i](a, b), float(0)).toVar();
          cnt = cnt.add(c);
          If(c.greaterThan(0.5), () => {
            lastIdx.assign(float(i));
          });
        }
        // Stash the contributor for the bisect/onHit dispatch: traverse
        // evaluates nsign once per interval and (on cnt == 1) calls bisect on
        // the same interval, so a module-level-per-find var survives — the
        // bisect closure re-reads it.
        contributor.assign(lastIdx);
        return cnt;
      };
      const contributor = float(-1).toVar();

      // Bisect only the contributing polynomial: unrolled dispatch over the
      // K bisectors (no dynamic indexing, invariant 2).
      const bisectDispatched = (a: TSLNode, b: TSLNode): TSLNode => {
        const t = float(0).toVar();
        for (let i = 0; i < K; i++) {
          If(contributor.equal(float(i)), () => {
            t.assign(bisectors[i](a, b));
          });
        }
        return t;
      };

      const { l, u, valid } = clipToUnitSphere(ray, B3);
      // clamp the sphere interval to the caller's bounds (absent side = clip
      // value, so an omitted bound never widens the search)
      const lEff = opts.bounds?.l ? l.max(opts.bounds.l) : l;
      const uEff = opts.bounds?.u ? u.min(opts.bounds.u) : u;

      If(valid, () => {
        traverseIntervals(
          lEff,
          uEff,
          nsignSum,
          bisectDispatched,
          { maxSteps },
          (t) => {
            // Fire the hit shader once, OUTSIDE the per-surface dispatch:
            // onHit receives the contributor var and folds per-surface
            // values with select()s. A per-branch dispatch here would scope
            // the hit shader's emissions (notably the stock lighting
            // context) inside `If(contributor == 0)`, leaving later branches
            // to read stale accumulators (black surface).
            return onHit(t, ray.at(t), contributor);
          },
        );
      });
    },
  };
}

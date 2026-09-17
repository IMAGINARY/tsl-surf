import { If, bool, float, select } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import { clipToUnitSphere } from "./clip";
import { makeSignCounter } from "./intersect/isolate";
import { makeBisector } from "./intersect/refine";
import { traverseIntervals } from "./intersect/traverse";
import type { NodeType } from "../algorithm/interpolation";
import type { NormalizedRay, NormalizedVec3Node, Vec3Node } from "./types";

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
 * One surface at search time: p(t) = Fᵢ(ray(t)) plus the per-hit shade
 * input. The dispatch branch calls the surface's `shade(t, point)` — PURE
 * value math (no `.toVar()`, no control flow) — and the result is folded
 * across surfaces with `select()`, value-level (the dispatch is a
 * JS-unrolled `If(contributor == i)` chain whose emissions must stay
 * side-effect free: `compileProgram`/`Fn` calls inside a branch can lose
 * their defs vars or misorder vs. the branch's control flow — the TSL
 * builder's var stack is not branch-scoped).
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
  /**
   * The surface's shade values at the bisected root t and hit point ray(t):
   * the unit gradient (box-local geometry) plus the side-selected material.
   * Pure value math only — branch-safe, evaluated unconditionally and
   * select()ed across surfaces by the contributor. Omit for surfaces the
   * caller does not shade (compute-only searches): the dispatch then skips
   * the fold entirely.
   */
  shade?: (t: TSLNode, point: Vec3Node) => {
    gradient: NormalizedVec3Node;
    diffuse: Node<"vec3">;
    specular: Node<"vec3">;
    roughness: Node<"float">;
    alpha: Node<"float">;
  };
}

export interface IntersectOptions {
  /**
   * Extra clamp on the sphere-clipped interval: effective interval is
   * `[max(clipL, l), min(clipU, u)]`. Omitting a side leaves the sphere clip
   * in charge (an unbounded upper end is simply `u` absent — no infinity
   * literal enters the shader).
   */
  bounds?: { l?: TSLNode; u?: TSLNode };
  /** DFS step cap; defaults to min((ΣNᵢ + 8·(K−1)) · 8, 160). The summed
   *  count classifies the union like a degree-ΣNᵢ object (ADR-0001), and
   *  disjoint surfaces need extra DFS nodes to isolate their separate
   *  clusters, so the cap grows with K. */
  maxSteps?: number;
  /**
   * Runs once per accepted root with the refined t and the folded shade
   * values (the contributing surface's, picked value-level via select()) —
   * outside every dispatch branch. This is where dispatch-free hit
   * processing lives (the single lighting evaluation + compositing). The
   * returned stop flag ends the traversal when true (e.g. accumulated
   * opacity saturated). Consulted only when at least one surface carries a
   * `shade` callback.
   */
  onRoot?: (
    t: TSLNode,
    shaded: {
      gradient: NormalizedVec3Node;
      diffuse: Node<"vec3">;
      specular: Node<"vec3">;
      roughness: Node<"float">;
      alpha: Node<"float">;
    },
  ) => Node<"bool">;
}

export interface IntersectorConfig {
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
}

/** select()-based fold of the per-surface shade values: pure value math, no
 *  control flow, no dynamic indexing (invariant 2). `acc === null` only on the
 *  first contributing surface. */
function foldShadeValues(
  acc: {
    gradient: NormalizedVec3Node;
    diffuse: Node<"vec3">;
    specular: Node<"vec3">;
    roughness: Node<"float">;
    alpha: Node<"float">;
  } | null,
  pick: Node<"bool">,
  input: {
    gradient: NormalizedVec3Node;
    diffuse: Node<"vec3">;
    specular: Node<"vec3">;
    roughness: Node<"float">;
    alpha: Node<"float">;
  },
): {
  gradient: NormalizedVec3Node;
  diffuse: Node<"vec3">;
  specular: Node<"vec3">;
  roughness: Node<"float">;
  alpha: Node<"float">;
} {
  if (acc === null) return input;
  return {
    gradient: select(pick, input.gradient, acc.gradient) as NormalizedVec3Node,
    diffuse: select(pick, input.diffuse, acc.diffuse) as Node<"vec3">,
    specular: select(pick, input.specular, acc.specular) as Node<"vec3">,
    roughness: select(pick, input.roughness, acc.roughness) as Node<"float">,
    alpha: select(pick, input.alpha, acc.alpha) as Node<"float">,
  };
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
 * dispatch — the contributing surface's refiner produces the root — and
 * `onRoot(t, input)` consumes it (dispatch-free): the per-surface shade
 * inputs (pure value math, evaluated unconditionally) are select()ed by the
 * contributor and handed over folded. The sum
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
   * clamped by `opts.bounds` when given), front-to-back (nearest root
   * first). `surfaces[i].desc` must match the interpolation signature the
   * caller classified the surface with.
   */
  intersect(
    ray: NormalizedRay,
    surfaces: readonly IntersectSurface[],
    opts?: IntersectOptions,
  ): void;
}

export function makeIntersector(cfg: IntersectorConfig): Intersector {
  const { tolerance, maxIterations } = cfg;

  return {
    intersect(ray, surfaces, opts = {}) {
      const K = surfaces.length;
      if (K === 0) return;
      const totalDegree = surfaces.reduce((acc, s) => acc + s.desc.degree, 0);
      const maxSteps =
        opts.maxSteps ?? Math.min((totalDegree + (K - 1) * 8) * 8, 160);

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

      const anyShade = surfaces.some((s) => s.shade);

      const { l, u, valid } = clipToUnitSphere(ray);
      // clamp the sphere interval to the caller's bounds (absent side = clip
      // value, so an omitted bound never widens the search)
      const lEff = opts.bounds?.l ? l.max(opts.bounds.l) : l;
      const uEff = opts.bounds?.u ? u.min(opts.bounds.u) : u;

      If(valid, () => {
        traverseIntervals(
          lEff,
          uEff,
          finders,
          (t, contributor) => {
            if (!anyShade) return bool(false);
            // The shade fold is NOT branch-scoped: each surface's shade() is
            // pure value math (AGENTS.md: branch-safe), evaluated
            // unconditionally and select()ed by the contributor — a
            // branch-scoped evalGrad/compileProgram call loses its defs vars
            // (the TSL builder's var stack is not branch-scoped) and breaks
            // the fold.
            const point = ray.at(t);
            const first = surfaces.findIndex((s) => s.shade);
            // Start from the first shaded surface (its values are the fold's
            // `acc === null` result) and select the rest by contributor.
            let shaded = surfaces[first].shade!(t, point);
            for (let i = first + 1; i < K; i++) {
              const s = surfaces[i];
              if (!s.shade) continue;
              shaded = foldShadeValues(
                shaded,
                contributor.equal(float(i)),
                s.shade(t, point),
              );
            }
            return opts.onRoot?.(t, shaded) ?? bool(false);
          },
          { maxSteps },
        );
      });
    },
  };
}

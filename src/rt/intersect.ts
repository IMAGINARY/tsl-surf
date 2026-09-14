import { If, bool, float, select } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import { clipToUnitSphere } from "./clip";
import { makeSignCounter } from "./intersect/isolate";
import { makeBisector } from "./intersect/refine";
import { traverseIntervals } from "./intersect/traverse";
import type { NodeType } from "../algorithm/interpolation";
import type { NormalizedRay, Vec3Node } from "./types";
import type { ShadeInput } from "./shade";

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
   * The surface's shade input at the bisected root t and hit point ray(t).
   * Pure value math only — branch-safe. Returns `null` for surfaces the
   * caller does not shade (compute-only searches): the dispatch then skips
   * the fold entirely.
   */
  shade?: (t: TSLNode, point: Vec3Node) => ShadeInput;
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
   * Runs once per accepted root with the bisected t and the folded shade
   * input (the contributing surface's, picked value-level via select()),
   * AFTER the per-surface dispatch, outside every branch. This is where
   * dispatch-free hit processing lives (the single lighting evaluation +
   * compositing). The returned stop flag ends the traversal when true (e.g.
   * accumulated opacity saturated). When NO surface carries a `shade`
   * callback the dispatch folds nothing and `input` is `null`.
   */
  afterDispatch?: (t: TSLNode, input: ShadeInput | null) => Node<"bool">;
}

export interface IntersectorConfig {
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
}

/** select()-based fold of the per-surface shade inputs: pure value math, no
 *  control flow, no dynamic indexing (invariant 2). */
function foldShadeInput(
  acc: ShadeInput | null,
  pick: Node<"bool">,
  input: ShadeInput,
): ShadeInput {
  if (acc === null) return input;
  return {
    worldGrad: select(pick, input.worldGrad, acc.worldGrad) as Vec3Node,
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
 * The multi-surface scheme is the nsign-sum of ADR-0001: each DFS interval
 * computes `cnt = Σᵢ nsignᵢ(a,b)` plus the last surface index with a positive
 * count (both unrolled in JS over K). `cnt == 0` prunes, `cnt > 1` descends,
 * `cnt == 1` runs the unrolled `If(contributor == i)` dispatch — the
 * contributing surface's bisector refines the root, then the per-surface
 * shade inputs (pure value math, evaluated unconditionally) are select()ed
 * by the contributor — and finally `afterDispatch` consumes the hit
 * (dispatch-free). The sum
 * carries non-contributing surfaces: a surface with nsignᵢ == 0 on an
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

      // Per-surface sign counters and bisectors (closures, unrolled per
      // surface below; the ray composition p(t) happens once per evaluator).
      const nsigns = surfaces.map((s) =>
        makeSignCounter(s.p, s.desc.degree, s.desc.nodeType),
      );
      const bisectors = surfaces.map((s) =>
        makeBisector(s.p, tolerance, maxIterations),
      );

      // nsign-sum over the K surfaces: cnt = Σᵢ nsignᵢ(a,b), with
      // contributor = the last surface whose gated count was positive.
      // Disabled surfaces contribute 0 (value-level). All JS-unrolled over K.
      const contributor = float(-1).toVar();
      const anyShade = surfaces.some((s) => s.shade);
      const nsignSum = (a: TSLNode, b: TSLNode): TSLNode => {
        const lastIdx = float(-1).toVar();
        let cnt: TSLNode = float(0);
        for (let i = 0; i < K; i++) {
          const c = select(
            surfaces[i].enabled,
            nsigns[i](a, b),
            float(0),
          ).toVar();
          cnt = cnt.add(c);
          If(c.greaterThan(0.5), () => {
            lastIdx.assign(float(i));
          });
        }
        // Stash the contributor for the dispatch: traverse evaluates nsign
        // once per interval and (on cnt == 1) bisects the same interval, so
        // this var survives — the dispatch closure re-reads it.
        contributor.assign(lastIdx);
        return cnt;
      };

      const { l, u, valid } = clipToUnitSphere(ray);
      // clamp the sphere interval to the caller's bounds (absent side = clip
      // value, so an omitted bound never widens the search)
      const lEff = opts.bounds?.l ? l.max(opts.bounds.l) : l;
      const uEff = opts.bounds?.u ? u.min(opts.bounds.u) : u;

      If(valid, () => {
        traverseIntervals(
          lEff,
          uEff,
          nsignSum,
          (a, b) => {
            // Unrolled dispatch over the K bisectors (no dynamic indexing,
            // invariant 2): bisect the contributing surface — control flow
            // + Fn calls share the branch, which is safe.
            const t = float(0).toVar();
            for (let i = 0; i < K; i++) {
              If(contributor.equal(float(i)), () => {
                t.assign(bisectors[i](a, b));
              });
            }
            // The shade-input fold is NOT branch-scoped: each surface's
            // shade() is pure value math (AGENTS.md: branch-safe), evaluated
            // unconditionally and select()ed by the contributor — a
            // branch-scoped evalGrad/compileProgram call loses its defs vars
            // (the TSL builder's var stack is not branch-scoped) and breaks
            // the fold.
            let input: ShadeInput | null = null;
            if (anyShade) {
              const point = ray.at(t);
              for (let i = 0; i < K; i++) {
                const s = surfaces[i];
                if (!s.shade) continue;
                input = foldShadeInput(
                  input,
                  contributor.equal(float(i)),
                  s.shade(t, point),
                );
              }
            }
            return { t, payload: input };
          },
          {
            maxSteps,
            afterDispatch: opts.afterDispatch as
              | ((t: TSLNode, payload: ShadeInput | null) => Node<"bool">)
              | undefined,
          },
          (t) => {
            // Hit consumer without afterDispatch: nothing dispatch-free to
            // do — the search simply continues until the DFS exhausts.
            void t;
            return bool(false);
          },
        );
      });
    },
  };
}

import { Fn } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import { makeClassifier } from "./intersect/nsign";
import { makeBisector } from "./intersect/refine";
import { traverseIntervals } from "./intersect/traverse";
import type { NodeType } from "../algorithm/interpolation";
import type { NormalizedRay, TSLFn, Vec3Node } from "./types";

/**
 * One surface's build-time intersection signature: the degree-dependent
 * interpolation data. The nodes li and the Bernstein matrix B are built
 * from (degree, nodeType) inside `makeClassifier` via `buildInterpolation`.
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
   * Value-level enable flag: false skips the surface (its classifier reports
   * zeros, so it never contributes an interior root and never emits an
   * endpoint root). Toggling never rebuilds the shader.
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
}

/**
 * An intersector over K implicit surfaces, emitted as TSL nodes:
 * per-interval nsign-sum isolation over the K surfaces → per-surface
 * bisection refinement (intersect/refine.ts) → binary-heap DFS traversal
 * (intersect/traverse.ts). The caller resolves the unit-sphere clip
 * (clip.ts) and passes the resulting interval as `bounds`.
 *
 * The multi-surface scheme is the nsign-sum of ADR-0001, wired as one
 * `{classify, refine}` RootFinder per surface (traverse.ts): each DFS
 * interval computes `cnt = Σᵢ classifyᵢ(a,b).x` plus the last surface index
 * with a positive count (both unrolled in JS over K). `cnt == 0` prunes,
 * `cnt > 1` descends, `cnt == 1` runs the unrolled `If(contributor == i)`
 * dispatch — the contributing surface's refiner produces the root — then
 * `onRoot(t, contributor, multiplicity)` reports it (contributor is the
 * surface index as `uint`) for the caller to shade + composite. A root that
 * falls exactly on an interval endpoint is detected via the classifier's
 * endpoint multiplicities and reported without refinement (see traverse.ts).
 * The sum carries non-contributing surfaces: a surface whose classifier
 * reports 0 on an interval is never re-searched in that subtree.
 * A sub-tolerance interval (width below the tolerance) is terminal: for every
 * surface whose sign count `cnt >= 2` the lower endpoint advanced by one ULP
 * (`nextUp(a)`, the point just inside the interval) is reported once as a root
 * of multiplicity `cnt`, highest surface index first (reverse surface order,
 * matching the last-contributor-wins tie-break; ADR-0003).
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
 * signature the caller classified the surface with. `onRoot(t, contributor,
 * multiplicity)` receives the refined t, the contributing surface's index
 * (`uint`) and the hit's root multiplicity (1 for a refined simple interior
 * root, the zero-run length for an endpoint root, the sign-count bound for a
 * sub-tolerance multiple/cluster root) — the caller resolves that surface's shade
 * values, runs the single stock lighting read outside any per-surface
 * dispatch, and composites, returning the stop flag (true ends the traversal,
 * e.g. accumulated opacity saturated).
 */
export function intersect(
  ray: NormalizedRay,
  surfaces: readonly IntersectSurface[],
  bounds: IntersectBounds,
  onRoot: (
    t: TSLNode,
    index: Node<"uint">,
    multiplicity: Node<"uint">,
  ) => Node<"bool">,
  opts: IntersectOptions,
): void {
  if (surfaces.length === 0) return;

  // Per-surface root finders (concept-named in traverse.ts):
  // classify = the Bernstein classifier (interior sign count + endpoint root
  // multiplicities), gated by the value-level enable flag inside
  // makeClassifier (a disabled surface reports zeros, so it is never the
  // contributor and never emits an endpoint root), refine = the bisector Fn.
  // The ray composition p(t) = Fᵢ(ray(t)) happens once per evaluator and is
  // shared by both consumers.
  const finders = surfaces.map((s) => {
    const p: TSLFn<[TSLNode], TSLNode> = Fn(([t]: [TSLNode]): TSLNode =>
      s.F(ray.at(t)),
    );
    const classify = makeClassifier(
      p,
      s.desc.degree,
      s.desc.nodeType,
      s.enabled,
    );
    const refine = makeBisector(p, opts.tolerance);
    return { classify, refine };
  });

  traverseIntervals(bounds.l, bounds.u, finders, onRoot, {
    tolerance: opts.tolerance,
  });
}

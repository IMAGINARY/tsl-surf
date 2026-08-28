import { If } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import { clipToUnitSphere } from "./clip";
import { makeSignCounter } from "./isolate";
import { makeBisector } from "./refine";
import { traverseIntervals } from "./traverse";
import type { RayFn, Vec3Node } from "./types";

export interface RootFinderConfig {
  /** Interpolation degree N (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation nodes li on [0,1], length degree + 1. */
  nodes: number[];
  /** Bernstein interpolation matrix, (degree+1) × (degree+1). */
  B: number[][];
  /** Monomial coefficients of the quadratic clip through p(-2), p(0), p(2). */
  B3: number[][];
  /** DFS step cap; defaults to min(degree * 8, 80). */
  maxSteps?: number;
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
}

/**
 * A root finder over TSL value space: V = Node<"vec3">, S = TSL float node,
 * B = Node<"bool">.
 */
export interface RootFinder<V, S, B> {
  /**
   * Search F(ray(·)) on the sphere-clipped interval, additionally clamped to
   * `opts.bounds` when given: effective interval is
   * `[max(clipL, bounds.l), min(clipU, bounds.u)]`. Omitting a side leaves the
   * sphere clip in charge (so an unbounded upper end is simply `u` absent —
   * no infinity literal enters the shader). F receives points in ray space
   * (the caller applies its own zoom/parameter binding). `backToFront`
   * selects translucent (all roots) vs opaque (first root) traversal; it is
   * typically a runtime bool node derived from the alpha uniform.
   * `onHit` fires once per accepted root, in traversal order, with the
   * bisected t and the hit point ray(t).
   */
  find(
    ray: RayFn,
    F: (point: V) => S,
    opts: { backToFront: B; bounds?: { l?: S; u?: S } },
    onHit: (t: S, point: V) => void,
  ): void;
}

/**
 * The intersection finder, emitted as TSL nodes: unit-sphere clip (clip.ts) →
 * Bernstein sign-count isolation (isolate.ts) → bisection refinement
 * (refine.ts) → binary-heap DFS traversal (traverse.ts). Everything
 * degree-dependent is unrolled in JS (AGENTS.md invariant 1); the runtime
 * loops are the DFS interval search and the bisection refinement. Control flow
 * runs inside the caller's Fn body (invariant 3): call `find` from within
 * Fn(() => { ... }) — fragment or compute context alike.
 */
export function buildRootFinderTSL(
  cfg: RootFinderConfig,
): RootFinder<Vec3Node, TSLNode, Node<"bool">> {
  const { degree: N, nodes: li, B, B3, tolerance, maxIterations } = cfg;
  const maxSteps = cfg.maxSteps ?? Math.min(N * 8, 80);

  return {
    find(ray, F, opts, onHit) {
      const Fray = (t: TSLNode): TSLNode => F(ray(t));
      const nsign = makeSignCounter(Fray, N, li, B);
      const bisectf = makeBisector(Fray, tolerance, maxIterations);
      const { l, u, valid } = clipToUnitSphere(ray, B3);
      // clamp the sphere interval to the caller's bounds (absent side = clip
      // value, so an omitted bound never widens the search)
      const lEff = opts.bounds?.l ? l.max(opts.bounds.l) : l;
      const uEff = opts.bounds?.u ? u.min(opts.bounds.u) : u;

      If(valid, () => {
        traverseIntervals(
          lEff,
          uEff,
          nsign,
          bisectf,
          { backToFront: opts.backToFront, maxSteps },
          (t) => onHit(t, ray(t)),
        );
      });
    },
  };
}

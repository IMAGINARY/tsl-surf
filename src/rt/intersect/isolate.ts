import { Fn } from "three/tsl";
import type { TSLNode } from "../../expression/compile-tsl";
import {
  buildInterpolation,
  NodeType,
  type Interpolation,
} from "../../algorithm/interpolation";
import { bernsteinCoefficients } from "./bernstein";
import { countSignChanges } from "./sign-count";

/**
 * Root isolation via the Bernstein sign count.
 *
 * `countBernsteinSignChanges(f, interp, a, b)` composes the two primitives:
 * `bernsteinCoefficients` samples f on [a,b] and maps the samples through the
 * interpolation matrix B to the Bernstein coefficients, and `countSignChanges`
 * counts the sign changes of those coefficients.
 *
 * `makeSignCounter(f, N, nodeType)` wraps that in a TSL `Fn` (a real WGSL
 * function) returning the sign-change count of f on (a,b). The interpolation
 * descriptor (nodes + matrix B) is built here from N and the node type (a
 * per-surface build-time cost, same class as the caller's rebuild). Exact for
 * polynomials of degree ≤ N; a heuristic classifier otherwise (bisection still
 * refines on the true f).
 *
 * Everything N-dependent is unrolled in JS into straight-line TSL inside
 * the Fn body (AGENTS.md invariant 1); pure value math, no control flow —
 * and as a Fn the count is a function CALL per DFS interval, not an inlined
 * re-emission, so the intersector's nsign-sum calls stay compact in WGSL.
 */

/**
 * Sign-change count of the Bernstein coefficients of the interpolant of `f`
 * on `[a,b]`: `countSignChanges(bernsteinCoefficients(f, interp, a, b))`.
 * The connector between the two primitives — both are pure build-time
 * node-graph builders, so this runs wherever the samples are built (inside a
 * Fn body).
 */
export function countBernsteinSignChanges(
  f: (t: TSLNode) => TSLNode,
  interp: Interpolation,
  a: TSLNode,
  b: TSLNode,
): TSLNode {
  return countSignChanges(bernsteinCoefficients(f, interp, a, b));
}

export function makeSignCounter(
  f: (t: TSLNode) => TSLNode,
  N: number,
  nodeType: NodeType,
): (a: TSLNode, b: TSLNode) => TSLNode {
  const interp = buildInterpolation(N, nodeType);
  return Fn(([a, b]: [TSLNode, TSLNode]): TSLNode =>
    countBernsteinSignChanges(f, interp, a, b),
  );
}

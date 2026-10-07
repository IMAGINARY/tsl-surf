import { Fn, abs, add, float, mix, sign } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../../expression/compile-tsl";
import type { TSLFn } from "../types";
import {
  buildInterpolation,
  NodeType,
  type Interpolation,
} from "../../algorithm/interpolation";

/**
 * Root isolation via the Bernstein sign count (`nsign`).
 *
 * The pipeline, composed bottom-up: `bernsteinCoefficients` samples f at the
 * interpolation nodes on [a,b] and maps the samples through the interpolation
 * matrix B to the Bernstein coefficients; `countSignChanges` counts the sign
 * changes of that coefficient sequence; `countBernsteinSignChanges` chains the
 * two; `makeSignCounter` wraps the chain in a TSL `Fn` (a real WGSL function)
 * returning the sign-change count of f on (a,b).
 *
 * The interpolation descriptor (nodes + matrix B) is built once here from N
 * and the node type (a per-surface build-time cost, same class as the caller's
 * rebuild). The count is exact for polynomials of degree ≤ N; a heuristic
 * classifier otherwise (bisection still refines on the true f).
 *
 * Everything N-dependent is unrolled in JS into straight-line TSL (AGENTS.md
 * invariants 1–2): no dynamic indexing, no control flow, so it runs wherever
 * the samples are built (inside the caller's Fn). `makeSignCounter`'s Fn is a
 * function CALL per DFS interval, not an inlined re-emission, so the
 * intersector's nsign-sum calls stay compact in WGSL.
 */

/**
 * Bernstein coefficients of the degree-N interpolant of `f` on `[a, b]`,
 * given the interpolation descriptor (nodes + matrix B): sample `f`
 * at the N+1 nodes, then map the samples through B (`poly = B · samples`).
 */
export function bernsteinCoefficients(
  f: TSLFn<[TSLNode], TSLNode>,
  { nodes, B }: Interpolation,
  a: TSLNode,
  b: TSLNode,
): TSLNode[] {
  const samples = nodes.map((t) => f(mix(a, b, t)));
  return mulMatVec(B, samples);
}

/**
 * Matrix-vector product `M · v` for a dense build-time matrix `M` and a TSL
 * node vector `v`, unrolled in JS into straight-line TSL (AGENTS.md
 * invariants 1–2): no dynamic indexing, no control flow. `M` must be square
 * with `v.length` rows and columns.
 */
function mulMatVec(
  M: readonly (readonly number[])[],
  v: readonly TSLNode[],
): TSLNode[] {
  const n = v.length;
  const out: TSLNode[] = [];
  for (let i = 0; i < n; i++) {
    let acc: TSLNode = v[0].mul(M[i][0]);
    for (let j = 1; j < n; j++) {
      acc = add(acc, v[j].mul(M[i][j]));
    }
    out.push(acc);
  }
  return out;
}

/**
 * Number of sign changes of a coefficient sequence, as a TSL node:
 * |sign(a) − sign(b)| / 2 per consecutive pair, so a zero coefficient counts
 * as half a change on each side. The half-integer sum is rounded toward zero
 * (`trunc`) and returned as a `uint`. Build-time unrolled over the sequence
 * into straight-line TSL (AGENTS.md invariant 1); no control flow.
 */
export function countSignChanges(poly: TSLNode[]): Node<"uint"> {
  let cnt: TSLNode = float(0.0);
  for (let k = 1; k < poly.length; k++) {
    cnt = cnt.add(abs(sign(poly[k]).sub(sign(poly[k - 1]))).mul(0.5));
  }
  return cnt.trunc().toUint();
}

/**
 * Sign-change count of the Bernstein coefficients of the interpolant of `f`
 * on `[a,b]`: `countSignChanges(bernsteinCoefficients(f, interp, a, b))` —
 * a truncated `uint`. The connector between the two primitives — both are
 * pure build-time node-graph builders, so this runs wherever the samples are
 * built (inside a Fn body).
 */
export function countBernsteinSignChanges(
  f: TSLFn<[TSLNode], TSLNode>,
  interp: Interpolation,
  a: TSLNode,
  b: TSLNode,
): Node<"uint"> {
  return countSignChanges(bernsteinCoefficients(f, interp, a, b));
}

export function makeSignCounter(
  f: TSLFn<[TSLNode], TSLNode>,
  N: number,
  nodeType: NodeType,
): TSLFn<[TSLNode, TSLNode], Node<"uint">> {
  const interp = buildInterpolation(N, nodeType);
  return Fn(([a, b]: [TSLNode, TSLNode]): Node<"uint"> =>
    countBernsteinSignChanges(f, interp, a, b),
  );
}

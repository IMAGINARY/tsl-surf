import { Fn, add, float, mix, not, select, sign } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../../expression/compile-tsl";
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
  f: (t: TSLNode) => TSLNode,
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
 * Number of sign changes of a coefficient sequence, as a TSL node. Zeros are
 * skipped — the standard Descartes/Bernstein convention, so `[+, 0, +]` has
 * zero changes and `[+, 0, −]` has one. Carrying the last nonzero sign through
 * the sequence is required for the count's parity to bound the number of roots
 * counted with multiplicity, which the multiplicity classifier relies on.
 *
 * Do NOT replace this with a naive adjacent-pair difference
 * (`Σ |sign(bₖ) − sign(bₖ₋₁)| / 2`): half credit per zero adjacency scores a
 * zero run between two same-signed coefficients as 1.0 (e.g. `[1, 0, 1]` → 1),
 * which is not a sign change and corrupts the parity. Skipping zeros — i.e.
 * carrying `last` — is the point.
 *
 * Build-time unrolled over the sequence into straight-line TSL (AGENTS.md
 * invariant 1); no control flow.
 */
export function countSignChanges(poly: TSLNode[]): Node<"uint"> {
  let cnt: TSLNode = float(0.0);
  let last: TSLNode = float(0.0);
  for (const coeff of poly) {
    const s = sign(coeff);
    const isZero = s.equal(0.0);
    const changed = not(isZero)
      .and(not(last.equal(0.0)))
      .and(not(s.equal(last)));
    cnt = cnt.add(select(changed, float(1.0), float(0.0)));
    last = select(isZero, last, s);
  }
  return cnt.toUint();
}

/**
 * Sign-change count of the derivative's Bernstein coefficients. The first
 * differences `Δbᵢ = bᵢ₊₁ − bᵢ` are proportional (by the positive factor
 * `N/(b−a)`) to the Bernstein coefficients of `p'` on `[a,b]`, so their
 * zero-skipping sign count classifies `p'`. The intersector classifies the
 * derivative from the direct gradient instead (cancellation-free at the
 * terminal interval); this helper pins the coefficient-side count in the GPU
 * sign-counter suite.
 */
export function derivativeSignChanges(poly: TSLNode[]): Node<"uint"> {
  const d: TSLNode[] = [];
  for (let i = 0; i + 1 < poly.length; i++) d.push(poly[i + 1].sub(poly[i]));
  return countSignChanges(d);
}

/**
 * Sign-change count of the Bernstein coefficients of the interpolant of `f`
 * on `[a,b]`: `countSignChanges(bernsteinCoefficients(f, interp, a, b))` —
 * a truncated `uint`. The connector between the two primitives — both are
 * pure build-time node-graph builders, so this runs wherever the samples are
 * built (inside a Fn body).
 */
export function countBernsteinSignChanges(
  f: (t: TSLNode) => TSLNode,
  interp: Interpolation,
  a: TSLNode,
  b: TSLNode,
): Node<"uint"> {
  return countSignChanges(bernsteinCoefficients(f, interp, a, b));
}

export function makeSignCounter(
  f: (t: TSLNode) => TSLNode,
  N: number,
  nodeType: NodeType,
): (a: TSLNode, b: TSLNode) => Node<"uint"> {
  const interp = buildInterpolation(N, nodeType);
  return Fn(([a, b]: [TSLNode, TSLNode]): Node<"uint"> =>
    countBernsteinSignChanges(f, interp, a, b),
  );
}

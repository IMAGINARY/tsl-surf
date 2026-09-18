import { add, mix } from "three/tsl";
import type { TSLNode } from "../../expression/compile-tsl";
import type { Interpolation } from "../../algorithm/interpolation";

/**
 * Bernstein coefficients of the degree-N interpolant of `f` on `[a, b]`,
 * given the interpolation descriptor (nodes + matrix B): sample `f`
 * at the N+1 nodes, then map the samples through B (`poly = B · samples`).
 *
 * The sampling is unrolled in JS into straight-line TSL (AGENTS.md invariants
 * 1–2), with no dynamic indexing and no control flow, so it runs wherever the
 * samples are built (inside the caller's Fn). `interpolation` owns degree, nodes
 * and B together, so the sample count and the matrix dimension cannot disagree.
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

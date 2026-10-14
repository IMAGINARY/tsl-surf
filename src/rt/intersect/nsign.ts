import {
  Fn,
  abs,
  add,
  float,
  mix,
  select,
  sign,
  struct,
  uint,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type StructNode from "three/src/nodes/core/StructNode.js";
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

/**
 * Relative threshold for treating a Bernstein coefficient as zero when
 * detecting a root on an interval endpoint: a coefficient counts as zero when
 * `|b_k| <= ENDPOINT_ZERO_EPS * max_j |b_j|`. The test is scale-invariant
 * (invariant under a global rescaling of `f`). f32 carries ~1e-7 relative
 * precision and the endpoint value is reconstructed from the N+1 samples, so
 * some slack is needed. Tuned against the GPU endpoint cases in
 * `test/gpu/cases.mjs` (dyadic roots, clip-boundary roots, tangent roots).
 */
export const ENDPOINT_ZERO_EPS = 1e-6;

/**
 * The classifier's return type — interior root count plus the endpoint root
 * multiplicities, all `uint`. A named struct rather than a packed vector, so
 * the traversal reads `cnt` / `multA` / `multB` by name (`.get(...)`) instead
 * of positional components. Defined once and shared across all surfaces.
 */
export const ClassifierResult = struct(
  { cnt: "uint", multA: "uint", multB: "uint" },
  "ClassifierResult",
);

/**
 * Per-interval classifier: interior root count plus the endpoint root
 * multiplicities, from a single Bernstein-coefficient pass.
 *
 * Returns an inlined TSL `Fn` `(a, b) => ClassifierResult` (a struct), called
 * once per DFS interval per surface:
 * - `cnt`   — sign changes of the interior coefficients, i.e. the
 *   open-interval root count (identical to `makeSignCounter`);
 * - `multA` — length of the all-zero leading run of the coefficient vector
 *   (`> 0` iff `p(a) = 0`), the root multiplicity at the lower endpoint `a`;
 * - `multB` — length of the all-zero trailing run, the multiplicity at the
 *   upper endpoint `b`.
 *
 * The leading/trailing zero-run length is the endpoint multiplicity (F2), so
 * the DFS can detect roots that fall exactly on an interval endpoint — which
 * the open-interval sign count cannot see. Everything N-dependent is
 * unrolled in JS (AGENTS.md invariants 1–2): no dynamic indexing, no control
 * flow. The value-level `enabled` flag is applied to each member (a `select`
 * over the whole struct is not portable); a disabled surface reports zeros.
 */
export function makeClassifier(
  f: TSLFn<[TSLNode], TSLNode>,
  N: number,
  nodeType: NodeType,
  enabled: Node<"bool">,
): TSLFn<[TSLNode, TSLNode], StructNode> {
  const interp = buildInterpolation(N, nodeType);
  return Fn(([a, b]: [TSLNode, TSLNode]): StructNode => {
    const poly = bernsteinCoefficients(f, interp, a, b);
    const cnt = countSignChanges(poly);
    let scale: TSLNode = poly[0].abs();
    for (let k = 1; k < poly.length; k++) scale = scale.max(poly[k].abs());
    const thr = scale.mul(ENDPOINT_ZERO_EPS);
    const isZero = (z: TSLNode): Node<"uint"> =>
      select(z.abs().lessThan(thr), uint(1), uint(0));
    let multA: Node<"uint"> = uint(0);
    let prefix: Node<"uint"> = uint(1);
    for (let k = 0; k < poly.length; k++) {
      prefix = prefix.mul(isZero(poly[k]));
      multA = multA.add(prefix);
    }
    let multB: Node<"uint"> = uint(0);
    let suffix: Node<"uint"> = uint(1);
    for (let k = poly.length - 1; k >= 0; k--) {
      suffix = suffix.mul(isZero(poly[k]));
      multB = multB.add(suffix);
    }
    return ClassifierResult(
      select(enabled, cnt, uint(0)),
      select(enabled, multA, uint(0)),
      select(enabled, multB, uint(0)),
    );
  });
}

import { Fn, abs, float, sign } from "three/tsl";
import type { TSLNode } from "../../expression/compile-tsl";
import {
  generateNodes,
  bernsteinInterpolationMatrix,
  NodeType,
} from "../../algorithm/interpolation";

/**
 * Root isolation via the Bernstein sign count.
 *
 * `makeSignCounter(Fray, N, nodeType)` returns `nsign(a, b)` as a TSL `Fn`
 * (a real WGSL function): the number of sign changes of F(ray(·)) on (a,b),
 * estimated by sampling F at the N+1 interpolation nodes, mapping the
 * samples through the Bernstein interpolation matrix B, and counting sign
 * changes of the resulting coefficients. The nodes and matrix are built
 * here from N and the node type (a per-surface build-time cost, same class
 * as the caller's rebuild). Exact for polynomials of degree ≤ N; a
 * heuristic classifier otherwise (bisection still refines on the true F).
 *
 * Everything N-dependent is unrolled in JS into straight-line TSL inside
 * the Fn body (AGENTS.md invariant 1); pure value math, no control flow —
 * and as a Fn the count is a function CALL per DFS interval, not an inlined
 * re-emission, so the intersector's nsign-sum calls stay compact in WGSL.
 */
export function makeSignCounter(
  Fray: (t: TSLNode) => TSLNode,
  N: number,
  nodeType: NodeType,
): (a: TSLNode, b: TSLNode) => TSLNode {
  const nodes = generateNodes(nodeType, N);
  const B = bernsteinInterpolationMatrix(nodes);
  return Fn(([a, b]: [TSLNode, TSLNode]): TSLNode => {
    const range = b.sub(a);
    const samples: TSLNode[] = [];
    for (let k = 0; k <= N; k++) {
      samples.push(Fray(a.add(range.mul(nodes[k]))));
    }
    // poly = B * samples  (Bernstein coefficients on [a,b])
    const poly: TSLNode[] = [];
    for (let i = 0; i <= N; i++) {
      let acc: TSLNode | null = null;
      for (let j = 0; j <= N; j++) {
        const c = B[i][j];
        if (c === 0) continue;
        const term = samples[j].mul(c);
        acc = acc === null ? term : acc.add(term);
      }
      poly.push(acc === null ? float(0.0) : acc);
    }
    // count sign changes: |sign(a) - sign(b)| / 2 per consecutive pair
    // (zero coefficient counts as half a change on each side)
    let cnt: TSLNode = float(0.0);
    for (let k = 1; k <= N; k++) {
      cnt = cnt.add(abs(sign(poly[k]).sub(sign(poly[k - 1]))).mul(0.5));
    }
    return cnt;
  });
}

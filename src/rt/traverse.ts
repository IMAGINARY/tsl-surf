import { If, Loop, float, select } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";

// s = 2^floor(log2(id))  (heap-index level)
export function gets(id: TSLNode): TSLNode {
  const s = float(1.0).toVar();
  for (let i = 0; i < 15; i++) {
    If(s.mul(2.0).lessThanEqual(id), () => {
      s.assign(s.mul(2.0));
    });
  }
  return s;
}

// next DFS node in the binary heap
export function next(id: TSLNode): TSLNode {
  const r = id.add(1.0).toVar();
  for (let i = 0; i < 15; i++) {
    If(r.mod(2.0).equal(0.0), () => {
      r.assign(r.div(2.0).floor());
    });
  }
  If(r.equal(1.0), () => {
    r.assign(0.0);
  });
  return r;
}

export interface TraverseOpts {
  /** Runtime traversal order: back-to-front (translucent, all roots) vs
   * front-to-back (opaque, first root). */
  backToFront: Node<"bool">;
  /** DFS step cap. */
  maxSteps: number;
}

/**
 * DFS over the clipped interval [l,u] using binary-heap interval indices — a
 * runtime loop over TSL Vars (AGENTS.md invariant 1: everything
 * degree-dependent is unrolled in JS; the other runtime loop is the bisection
 * in refine.ts). `nsign` isolates, `bisect` refines; `onHit` fires once per
 * accepted root in traversal order.
 *
 * Emits `If`/`Loop` control flow: call from within the caller's Fn body
 * (invariant 3). Keep the `id/s - 1` interval offsets intact — easy to drop.
 */
export function traverseIntervals(
  l: TSLNode,
  u: TSLNode,
  nsign: (a: TSLNode, b: TSLNode) => TSLNode,
  bisect: (a: TSLNode, b: TSLNode) => TSLNode,
  opts: TraverseOpts,
  onHit: (t: TSLNode) => void,
): void {
  const { backToFront: findAllRoots, maxSteps } = opts;
  const id = float(1.0).toVar();
  Loop(maxSteps, () => {
    If(id.greaterThan(0.0), () => {
      const s = gets(id);
      const rangeLU = u.sub(l);
      // back-to-front (translucent) vs front-to-back (opaque) traversal
      const aBack = u.sub(rangeLU.mul(id.add(1.0).div(s).sub(1.0)));
      const bBack = u.sub(rangeLU.mul(id.add(0.0).div(s).sub(1.0)));
      const aFront = l.add(rangeLU.mul(id.add(0.0).div(s).sub(1.0)));
      const bFront = l.add(rangeLU.mul(id.add(1.0).div(s).sub(1.0)));
      const a = select(findAllRoots, aBack, aFront).toVar();
      const b = select(findAllRoots, bBack, bFront).toVar();

      const cnt = nsign(a, b);
      If(cnt.greaterThan(0.5).and(cnt.lessThan(1.5)), () => {
        onHit(bisect(a, b));
        // translucent: continue DFS; opaque: stop
        id.assign(select(findAllRoots, next(id), float(0.0)));
      })
        .ElseIf(cnt.lessThan(0.5), () => {
          id.assign(next(id));
        })
        .Else(() => {
          id.assign(id.mul(2.0)); // subdivide: visit first child
        });
    });
  });
}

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
  /** DFS step cap. */
  maxSteps: number;
}

/**
 * DFS over the clipped interval [l,u] using binary-heap interval indices — a
 * runtime loop over TSL Vars (AGENTS.md invariant 1: everything
 * degree-dependent is unrolled in JS; the other runtime loop is the bisection
 * in refine.ts). Traversal is always front-to-back (near to far). `nsign`
 * isolates, `bisect` refines; `onHit` fires once per accepted root and
 * returns a stop flag — true ends the traversal (e.g. accumulated opacity
 * saturated), false continues the DFS.
 *
 * Single-surface callers pass one surface's sign count and bisector. The
 * multi-surface union (ADR-0001) passes the nsign-SUM over all surfaces as
 * `nsign` and a last-contributor dispatch as `bisect`/`onHit` — the sum,
 * contributor var, and dispatch all live in closures built by finder.find,
 * so this traversal stays unchanged for K surfaces.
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
  onHit: (t: TSLNode) => Node<"bool">,
): void {
  const { maxSteps } = opts;
  const id = float(1.0).toVar();
  Loop(maxSteps, () => {
    If(id.greaterThan(0.0), () => {
      const s = gets(id);
      const rangeLU = u.sub(l);
      // front-to-back: heap child k of level s covers [l + (k/s - 1)·(u-l), …]
      const a = l.add(rangeLU.mul(id.add(0.0).div(s).sub(1.0))).toVar();
      const b = l.add(rangeLU.mul(id.add(1.0).div(s).sub(1.0))).toVar();

      const cnt = nsign(a, b);
      If(cnt.greaterThan(0.5).and(cnt.lessThan(1.5)), () => {
        const stop = onHit(bisect(a, b));
        // stop flag set: end traversal; else continue DFS
        id.assign(select(stop, float(0.0), next(id)));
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

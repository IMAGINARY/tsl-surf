import { If, Loop, float, select } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../../expression/compile-tsl";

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

export interface TraverseOpts<T = TSLNode> {
  /** DFS step cap. */
  maxSteps: number;
  /**
   * Runs once per accepted root, AFTER the caller's dispatch fragment, with
   * the bisected t and the payload the dispatch folded (e.g. the per-hit
   * shade input — picked value-level via select()s, so it is valid outside
   * the dispatch branches). This hook performs the dispatch-free part of
   * hit processing (the single stock lighting evaluation, which cannot be
   * emitted inside a branch). The returned stop flag ends the traversal
   * when true.
   */
  afterDispatch?: (t: TSLNode, payload: T) => Node<"bool">;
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
 * `nsign` and a last-contributor dispatch as `bisect` — the sum, contributor
 * var, and dispatch all live in closures built by `makeIntersector`
 * (../intersect.ts), which also passes `afterDispatch` for the
 * dispatch-free part of hit processing. `bisect` returns the refined root
 * plus a payload (the folded shade input) handed straight to afterDispatch.
 *
 * Emits `If`/`Loop` control flow: call from within the caller's Fn body
 * (invariant 3). Keep the `id/s - 1` interval offsets intact — easy to drop.
 */
export function traverseIntervals<T = TSLNode>(
  l: TSLNode,
  u: TSLNode,
  nsign: (a: TSLNode, b: TSLNode) => TSLNode,
  bisect: (a: TSLNode, b: TSLNode) => { t: TSLNode; payload: T },
  opts: TraverseOpts<T>,
  onHit: (t: TSLNode) => Node<"bool">,
): void {
  const { maxSteps, afterDispatch } = opts;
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
        // bisect refines the bracketed root; when afterDispatch is set the
        // caller's dispatch ran inside `bisect` and this hook does the
        // dispatch-free hit processing with the folded payload — otherwise
        // onHit is the hit consumer directly.
        const { t, payload } = bisect(a, b);
        const stop = afterDispatch ? afterDispatch(t, payload) : onHit(t);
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

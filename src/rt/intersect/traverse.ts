import { If, Loop, float, select, uint } from "three/tsl";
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

export interface TraverseOpts {
  /** DFS step cap. */
  maxSteps: number;
}

/**
 * One surface's root-finding pair, concept-named: `boundRoots` bounds the
 * number of roots on an interval (implemented by the Bernstein sign count
 * in nsign.ts), `refine` converges a bracketed root (implemented by
 * bisection in refine.ts, a TSL Fn — structurally branch-safe).
 */
export interface RootFinder {
  boundRoots: (a: TSLNode, b: TSLNode) => Node<"uint">;
  refine: (a: TSLNode, b: TSLNode) => TSLNode;
}

/**
 * DFS over the clipped interval [l,u] using binary-heap interval indices — a
 * runtime loop over TSL Vars (AGENTS.md invariant 1: everything
 * degree-dependent is unrolled in JS; the other runtime loop is the bisection
 * in refine.ts). Traversal is always front-to-back (near to far).
 *
 * Multi-surface union (ADR-0001): each interval computes the per-finder
 * counts `cᵢ = finders[i].boundRoots(a,b)` (JS-unrolled over K, invariant 2),
 * `cnt = Σ cᵢ`, and the last positive contributor. `cnt == 0` prunes,
 * `cnt > 1` descends, `cnt == 1` runs the unrolled `If(contributor == i)`
 * dispatch — the contributing finder's `refine` produces the root — and
 * `onRoot(t, contributor)` consumes it, returning a stop flag (true ends the
 * traversal, e.g. accumulated opacity saturated). `contributor` is the
 * contributing surface's index as a `uint`; the intersector is root-finding
 * only — the caller resolves that surface's shade values and runs the single
 * stock lighting read outside its own per-surface dispatch. `onRoot` runs
 * OUTSIDE the refine dispatch branches.
 *
 * Emits `If`/`Loop` control flow: call from within the caller's Fn body
 * (invariant 3). Keep the `id/s - 1` interval offsets intact — easy to drop.
 */
export function traverseIntervals(
  l: TSLNode,
  u: TSLNode,
  finders: readonly RootFinder[],
  onRoot: (t: TSLNode, contributor: Node<"uint">) => Node<"bool">,
  opts: TraverseOpts,
): void {
  const { maxSteps } = opts;
  const K = finders.length;
  const id = float(1.0).toVar();
  Loop(maxSteps, () => {
    If(id.greaterThan(0.0), () => {
      const s = gets(id);
      const rangeLU = u.sub(l);
      // front-to-back: heap child k of level s covers [l + (k/s - 1)·(u-l), …]
      const a = l.add(rangeLU.mul(id.add(0.0).div(s).sub(1.0))).toVar();
      const b = l.add(rangeLU.mul(id.add(1.0).div(s).sub(1.0))).toVar();

      // Per-finder counts + last positive contributor (unrolled over K).
      // Sentinel = surface count (out of the valid 0..K-1 range); unreachable
      // at emit: onRoot only runs in the cnt == 1 branch, where a contributor
      // was assigned.
      const contributor = uint(K).toVar();
      let cnt: Node<"uint"> = uint(0);
      for (let i = 0; i < K; i++) {
        const c = finders[i].boundRoots(a, b).toVar();
        cnt = cnt.add(c);
        If(c.greaterThan(uint(0)), () => {
          contributor.assign(uint(i));
        });
      }

      const emitRefinedRootAndSetIdToSiblingOrStop = () => {
        // Unrolled dispatch over the K refiners (no dynamic indexing,
        // invariant 2): refine the contributing surface's root. The
        // refiners are TSL Fns — function-local state, structurally
        // branch-safe.
        const t = float(0).toVar();
        for (let i = 0; i < K; i++) {
          If(contributor.equal(uint(i)), () => {
            t.assign(finders[i].refine(a, b));
          });
        }
        // onRoot runs branch-free, after the dispatch.
        const stop = onRoot(t, contributor);
        // stop flag set: end traversal; else continue DFS
        id.assign(select(stop, float(0.0), next(id)));
      };
      const setIdToSibling = () => void id.assign(next(id));
      const setIdToFirstChild = () => void id.assign(id.mul(2.0));

      // Traverse the tree. Refine isolated roots and emit.
      If(cnt.equal(uint(1)), emitRefinedRootAndSetIdToSiblingOrStop)
        .ElseIf(cnt.equal(uint(0)), setIdToSibling)
        .Else(setIdToFirstChild);
    });
  });
}

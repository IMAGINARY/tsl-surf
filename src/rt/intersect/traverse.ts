import {
  Break,
  Continue,
  If,
  Loop,
  bool,
  countLeadingZeros,
  countTrailingZeros,
  float,
  select,
  uint,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../../expression/compile-tsl";
import type { TSLFn } from "../types";

// s = 2^floor(log2(id))  (heap-index level). `id > 0` is guaranteed by the
// caller, so 31 - clz is the index of the highest set bit. Exact over the full
// uint range (depth ≤ 31), unlike the old 15-step doubling loop.
export function gets(id: Node<"uint">): Node<"uint"> {
  // clz is >= 0, so it's safe to typecast to uint
  const clz = countLeadingZeros(id) as unknown as Node<"uint">;
  return uint(1).shiftLeft(uint(31).sub(clz));
}

// next DFS node in the binary heap. Strip trailing zeros of id+1 (id > 0, so
// id+1 ≥ 2 and countTrailingZeros is well-defined); the root's successor 1
// maps to the 0 end-of-traversal sentinel.
export function next(id: Node<"uint">): Node<"uint"> {
  const r = id.add(uint(1)).toVar();
  const ctz = countTrailingZeros(r) as unknown as Node<"uint">;
  r.assign(r.shiftRight(ctz));
  return select(r.equal(uint(1)), uint(0), r) as Node<"uint">;
}

/**
 * Heap node `id`'s sub-interval [a, b] of [l, u] — front-to-back. The
 * numerator stays integer (`id mod s`), so the fraction is exact for s ≤ 2^24
 * and correctly rounded above; `1/s` is exact (s is a power of two) and
 * `b - a == step` exactly.
 */
export function interval(
  l: TSLNode,
  u: TSLNode,
  id: Node<"uint">,
): { a: TSLNode; b: TSLNode; size: TSLNode } {
  const s = gets(id); // 2^k
  const invS = float(1).div(float(s)); // exact reciprocal (power of two)
  const size = u.sub(l).mul(invS).toVar(); // interval width (u-l)/s
  const a = l.add(size.mul(float(id.sub(s)))).toVar(); // id.sub(s) == id mod s
  const b = a.add(size).toVar();
  return { a, b, size };
}

export interface TraverseOpts {
  /** Interval-width early-stop tolerance (the refinement tolerance, s-units). */
  tolerance: TSLNode;
}

/**
 * One surface's root-finding pair, concept-named: `boundRoots` bounds the
 * number of roots on an interval (implemented by the Bernstein sign count
 * in nsign.ts), `refine` converges a bracketed root (implemented by
 * bisection in refine.ts, a TSL Fn — structurally branch-safe).
 */
export interface RootFinder {
  boundRoots: (a: TSLNode, b: TSLNode) => Node<"uint">;
  refine: TSLFn<[TSLNode, TSLNode], TSLNode>;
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
 * (invariant 3). The `id/s - 1` interval offsets live in `interval()`.
 */
export function traverseIntervals(
  l: TSLNode,
  u: TSLNode,
  finders: readonly RootFinder[],
  onRoot: (t: TSLNode, contributor: Node<"uint">) => Node<"bool">,
  opts: TraverseOpts,
): void {
  const { tolerance } = opts;
  const K = finders.length;
  const id = uint(1).toVar();
  // @types/three omits Loop's boolean-condition (while) overload; the runtime
  // supports it. Traversal ends via Break (id == 0, or sub-tolerance width).
  // @ts-expect-error TS2769: No overload matches this call for bool(true)
  Loop(bool(true), () => {
    If(id.equal(uint(0)), () => {
      Break();
    }).Else(() => {
      const { a, b, size } = interval(l, u, id);
      // TODO: assume root of multiplicity > 1 for size <= tolerance.
      //       Classify and emit!
      If(size.lessThan(tolerance), () => {
        id.assign(next(id));
        Continue();
      });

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
        id.assign(select(stop, uint(0), next(id)));
      };
      const setIdToSibling = () => void id.assign(next(id));
      const setIdToFirstChild = () => void id.assign(id.shiftLeft(uint(1)));

      // Traverse the tree. Refine isolated roots and emit.
      If(cnt.equal(uint(1)), emitRefinedRootAndSetIdToSiblingOrStop)
        .ElseIf(cnt.equal(uint(0)), setIdToSibling)
        .Else(setIdToFirstChild);
    });
  });
}

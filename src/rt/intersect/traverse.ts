import {
  Break,
  If,
  Loop,
  and,
  bitAnd,
  bool,
  countLeadingZeros,
  countTrailingZeros,
  float,
  or,
  select,
  uint,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../../expression/compile-tsl";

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
): { a: TSLNode; b: TSLNode } {
  const s = gets(id); // 2^k
  const invS = float(1).div(float(s)); // exact reciprocal (power of two)
  const step = u.sub(l).mul(invS).toVar(); // interval width (u-l)/s
  const a = l.add(step.mul(float(id.sub(s)))).toVar(); // id.sub(s) == id mod s
  const b = a.add(step).toVar();
  return { a, b };
}

export interface TraverseOpts {
  /** DFS step cap (a safety bound; the loop breaks once the DFS drains). */
  maxSteps: number;
  /**
   * Terminal interval width at which a non-simple root is classified. The
   * traversal subdivides while the interval's sign count exceeds 1, then at
   * `width ≤ tolerance` decides multiple-root vs no-root. Value-level (the
   * same uniform as the bisection early stop).
   */
  tolerance: TSLNode;
}

/**
 * One surface's root-finding triple, concept-named: `boundRoots` bounds the
 * number of roots on an interval (implemented by the Bernstein sign count
 * in nsign.ts), `derivSign` reports whether `p' = ∇F·ray.dir` changes sign on
 * the interval (direct gradient evaluation — the even-multiplicity test),
 * and `refine` converges a bracketed root (implemented by bisection in
 * refine.ts, a TSL Fn — structurally branch-safe).
 */
export interface RootFinder {
  boundRoots: (a: TSLNode, b: TSLNode) => Node<"uint">;
  derivSign: (a: TSLNode, b: TSLNode) => Node<"bool">;
  refine: (a: TSLNode, b: TSLNode) => TSLNode;
}

/**
 * DFS over the clipped interval [l,u] using binary-heap interval indices — a
 * runtime loop over TSL Vars (AGENTS.md invariant 1: everything
 * degree-dependent is unrolled in JS; the other runtime loop is the bisection
 * in refine.ts). Traversal is always front-to-back (near to far). The loop
 * `Break`s at the 0 end-of-traversal sentinel, so the step cap is a pure
 * safety bound and may be generous.
 *
 * Multi-surface union (ADR-0001): each interval computes the per-finder
 * counts `cᵢ = finders[i].boundRoots(a,b)` (JS-unrolled over K, invariant 2),
 * `cnt = Σ cᵢ`, the last positive contributor, the number of positive
 * contributors, and — on terminal intervals only — whether the contributor's
 * `p'` changes sign.
 *
 * Classification (multiplicity-aware): a root of multiplicity m yields `c = m`
 * on every interval holding it, so `cnt == 1` isolates a simple root. `cnt > 1`
 * is NOT refined directly (sign bisection has no bracket for an even-multiple
 * root and cannot separate an odd one from its siblings); the interval
 * subdivides until `width ≤ tolerance`, then:
 *  - one contributor with an odd count -> odd-multiplicity root -> emit;
 *  - one contributor with an even count and `p'` changing sign -> even
 *    multiplicity (touching) root -> emit;
 *  - one contributor with an even count and no `p'` sign change -> no root
 *    (a positive dip is pruned here) -> sibling;
 *  - multiple contributors at sub-tolerance width -> reverse-order
 *    last-contributor-wins (ADR-0001 v1) -> emit.
 * A genuine multiple root is emitted on the viewer-facing side of the
 * terminal interval — half a step before the near endpoint — not at the root:
 * `∇F = m·G^{m-1}·∇G` vanishes on the surface, so the normal is undefined at
 * the root and its sign is numerical noise there; half a step out keeps the
 * residual bounded away from zero so the sign is stable. Simple roots keep the
 * bisected t.
 *
 * `onRoot(t, contributor)` consumes the emit, returning a stop flag (true ends
 * the traversal, e.g. accumulated opacity saturated). `contributor` is the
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
  const { maxSteps, tolerance } = opts;
  const K = finders.length;
  const id = uint(1).toVar();
  // Inset the search interval by a tiny relative pad so a root that happens to
  // sit on a dyadic subdivision point (e.g. t = ±0.5 for a ray through the
  // origin) is never exactly a child boundary. A sign-change count sees an
  // endpoint root as a non-root (`p` does not change sign across the endpoint),
  // so without the inset such a root is silently split away and lost. The pad
  // is a fraction of the interval, far below the bisection tolerance; only
  // roots within `pad` of the clip endpoints are affected.
  const span = u.sub(l);
  const pad = span.mul(1e-6);
  const lIn = l.add(pad);
  const uIn = u.sub(pad);
  Loop(maxSteps, () => {
    // End as soon as the DFS drains (sentinel 0) instead of spinning the false
    // branch to the cap.
    If(id.equal(uint(0)), () => {
      Break();
    });
    If(id.greaterThan(uint(0)), () => {
      const { a, b } = interval(lIn, uIn, id);
      const terminal = b.sub(a).lessThanEqual(tolerance);

      // Per-finder counts + last positive contributor (unrolled over K).
      // Sentinel = surface count (out of the valid 0..K-1 range); unreachable
      // at emit: onRoot only runs after a positive count assigned it.
      const contributor = uint(K).toVar();
      const contribCount = uint(0).toVar();
      const positiveCount = uint(0).toVar();
      const contribDeriv = bool(false).toVar();
      let cnt: Node<"uint"> = uint(0);
      for (let i = 0; i < K; i++) {
        const c = finders[i].boundRoots(a, b).toVar();
        cnt = cnt.add(c);
        If(c.greaterThan(uint(0)), () => {
          contributor.assign(uint(i));
          contribCount.assign(c);
          positiveCount.assign(positiveCount.add(uint(1)));
          // The gradient test is only consulted at the terminal width, for the
          // (single) contributor; skip it everywhere else.
          If(terminal, () => {
            contribDeriv.assign(finders[i].derivSign(a, b));
          });
        });
      }

      const single = positiveCount.equal(uint(1));
      const oddCount = bitAnd(contribCount, uint(1)).equal(uint(1));
      // Even-multiplicity (touching) root: one contributor, even count > 1,
      // and p' changes sign across the terminal interval.
      const evenTouch = and(
        single,
        and(
          contribCount.greaterThan(uint(1)),
          and(oddCount.not(), contribDeriv),
        ),
      );
      // Emit when the interval isolates a simple root, or at the terminal
      // width when a multiple root is confirmed (odd count, or even count with
      // a p' sign change) or several contributors collapse into the width.
      // Computed once so `onRoot` is emitted exactly once (a single emit
      // branch keeps the caller's shade dispatch from being duplicated).
      const shouldEmit = or(
        cnt.equal(uint(1)),
        and(
          terminal,
          or(
            or(evenTouch, and(single, oddCount)),
            positiveCount.greaterThan(uint(1)),
          ),
        ),
      );

      const emitRootAndAdvance = () => {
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
        // Multiple root: ∇F = m·G^{m-1}·∇G vanishes on the surface, so the
        // gradient — and the normal derived from it — is undefined at the
        // root. Emit on the viewer-facing side of the terminal interval, half
        // a step before the near endpoint `a` (still on the near side, but
        // bounded away from the root by ≥ half the terminal width so the
        // gradient sign is not lost to cancellation at a root hugging `a`).
        // The normal, the front/back select and the lighting are then stable.
        // Simple roots keep the bisected t (their gradient is nonzero there).
        If(and(single, contribCount.greaterThan(uint(1))), () => {
          t.assign(a.sub(b.sub(a).mul(0.5)));
        });
        // onRoot runs branch-free, after the dispatch.
        const stop = onRoot(t, contributor);
        // stop flag set: end traversal; else continue DFS
        id.assign(select(stop, uint(0), next(id)));
      };
      const setIdToSibling = () => void id.assign(next(id));
      const setIdToFirstChild = () => void id.assign(id.shiftLeft(uint(1)));

      // Traverse the tree. Emit when a root is isolated (simple, or a
      // confirmed multiple root at the terminal width); prune empty and
      // terminal-but-unconfirmed intervals; else descend.
      If(cnt.equal(uint(0)), setIdToSibling)
        .ElseIf(shouldEmit, emitRootAndAdvance)
        .ElseIf(terminal, setIdToSibling)
        .Else(setIdToFirstChild);
    });
  });
}

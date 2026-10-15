import {
  Break,
  Continue,
  If,
  Loop,
  bool,
  countLeadingZeros,
  countTrailingZeros,
  float,
  floatBitsToInt,
  int,
  intBitsToFloat,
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
 * The next representable float32 strictly greater than `x` — WGSL has no
 * `nextafter`, so this biases the IEEE-754 bit pattern by one ULP.
 *
 * Why it is correct:
 * - For a fixed sign the float32 bit pattern is monotonic in magnitude, so
 *   `bits ± 1` is the immediate successor value with NOTHING skipped. A carry
 *   out of an all-ones mantissa into the exponent is intended and correct —
 *   it yields the next power of two (`0x3FFFFFFF → 0x40000000`, largest
 *   subnormal → smallest normal).
 * - The step must follow the sign: increasing the pattern grows the magnitude,
 *   so a POSITIVE `x` steps `+1` toward +∞ and a NEGATIVE `x` steps `-1`
 *   (magnitude shrinks → toward +∞). `bits+1` on a negative `x` would move the
 *   wrong way.
 * - Range ends: `nextUp(+FLT_MAX)` overflows to `+Inf` — which is exactly
 *   `nextafter(+FLT_MAX, +∞)`; only `±Inf`/NaN inputs (unreachable here — `a`
 *   is a finite interval endpoint) would produce NaN.
 * - `±0.0`: `x >= 0` is true for `-0.0`, but its pattern is `0x80000000`, so the
 *   sign step would go the wrong way; both zeros are mapped to the smallest
 *   positive subnormal `0x00000001` = `nextafter(±0, +∞)`.
 */
function nextUp(x: TSLNode): TSLNode {
  // @types/three types BitcastNode without the Node methods (`add`) and as
  // `Node<unknown>`, so the intermediate nodes are cast (cf. the documented
  // TSL typing gaps in standard.ts).
  const bits = floatBitsToInt(x) as unknown as Node<"int">;
  const stepped = intBitsToFloat(
    bits.add(select(x.greaterThan(float(0)), int(1), int(-1))),
  ) as unknown as TSLNode;
  return select(
    x.equal(float(0)),
    intBitsToFloat(int(1)) as unknown as TSLNode,
    stepped,
  ) as unknown as TSLNode;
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
 * One surface's root-finding pair, concept-named: `classify` reports the
 * open-interval (interior) root count plus the endpoint root multiplicities —
 * the Bernstein classifier in nsign.ts, returning a `ClassifierResult` struct
 * (`cnt` / `multA` / `multB`) — and `refine` converges a bracketed interior
 * root (bisection in refine.ts, a TSL Fn — structurally branch-safe).
 */
export interface RootFinder {
  classify: TSLFn<[TSLNode, TSLNode], Node>;
  refine: TSLFn<[TSLNode, TSLNode], TSLNode>;
}

/**
 * DFS over the clipped interval [l,u] using binary-heap interval indices — a
 * runtime loop over TSL Vars (AGENTS.md invariant 1: everything
 * degree-dependent is unrolled in JS; the other runtime loop is the bisection
 * in refine.ts). Traversal is always front-to-back (near to far).
 *
 * Multi-surface union (ADR-0001): each interval computes the per-finder
 * `classifyᵢ(a,b) = (cntᵢ, multAᵢ, multBᵢ)` (JS-unrolled over K, invariant 2),
 * `cnt = Σ cntᵢ`, the last interior contributor, and the last lower/upper
 * endpoint contributors. `cnt == 0` prunes (after emitting any endpoint root
 * it owns), `cnt > 1` descends, `cnt == 1` refines the contributor's interior
 * root via the unrolled `If(contributor == i)` dispatch. `onRoot(t,
 * contributor, multiplicity)` consumes each root (refined simple interior
 * root: multiplicity 1; endpoint root: the zero-run multiplicity;
 * sub-tolerance multiple/cluster root: the sign-count bound) and returns a
 * stop flag (true ends the traversal, e.g. accumulated opacity saturated).
 * `contributor` is the
 * contributing surface's index as a `uint`; the intersector is root-finding
 * only — the caller resolves that surface's shade values and runs the single
 * stock lighting read outside its own per-surface dispatch. `onRoot` runs
 * OUTSIDE the refine dispatch branches.
 *
 * Endpoint roots: a root exactly on an interval endpoint is invisible to the
 * open-interval sign count, so it is detected from the classifier's endpoint
 * multiplicities. An interior dyadic point is emitted once, by the first
 * NON-descending interval on the left spine, as that point's lower endpoint
 * (a descending interval re-visits the same lower edge, so it never emits).
 * The global upper endpoint `u` has no successor, so the first non-descending
 * interval on the right spine (`id == 2*s - 1`) emits it. An interval whose
 * interior contributor has a root at its upper endpoint is deferred (never
 * refined across a root).
 *
 * Sub-tolerance roots (ADR-0003): a branch that survives subdivision down to
 * the tolerance holds a multiple root, or a cluster the classifier cannot
 * separate. Such an interval is terminal without refinement: for every
 * surface whose sign count `cnt >= 2`, its MIDPOINT is emitted once with `cnt`
 * as multiplicity, highest surface index first (reverse surface order,
 * matching the last-contributor-wins tie-break). A simple root (`cnt == 1`)
 * is always isolated and refined before reaching the tolerance. `cnt` is only
 * an upper bound on the real roots, so a tight cluster of simple real roots
 * or a near-axis complex conjugate pair is indistinguishable from a genuine
 * multiple root and collapses to one point with that multiplicity.
 *
 * Emits `If`/`Loop` control flow: call from within the caller's Fn body
 * (invariant 3). The `id/s - 1` interval offsets live in `interval()`.
 */
export function traverseIntervals(
  l: TSLNode,
  u: TSLNode,
  finders: readonly RootFinder[],
  onRoot: (
    t: TSLNode,
    contributor: Node<"uint">,
    multiplicity: Node<"uint">,
  ) => Node<"bool">,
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
      const subTol = size.lessThan(tolerance).toVar();

      // Rightmost interval at its level iff `id == 2*s - 1` (`s = gets(id)`),
      // i.e. its upper edge is the global search bound `u`. Exact integer
      // test — no float comparison against `u`. Used to emit a root sitting
      // exactly on the global upper endpoint: unlike an interior dyadic
      // point, `u` has no successor interval to (re)attribute it to.
      const s = gets(id);
      const isRightmost = id.equal(s.shiftLeft(uint(1)).sub(uint(1)));

      // Per-classifier aggregation (unrolled over K, invariant 2); sentinels
      // = surface count (outside 0..K-1). `contributor` = last surface with
      // an interior root; `loContrib`/`hiContrib` = last surface with a root
      // on the lower/upper endpoint; `contribHi` = the interior contributor's
      // upper-endpoint multiplicity (only that surface's polynomial blocks a
      // bisection across `b`). Every aggregate is read only in the branch
      // that emits it.
      const contributor = uint(K).toVar();
      const loContrib = uint(K).toVar();
      const hiContrib = uint(K).toVar();
      const loMult = uint(0).toVar();
      const hiMult = uint(0).toVar();
      const contribHi = uint(0).toVar();
      let cnt: Node<"uint"> = uint(0);
      const cis: Node<"uint">[] = [];
      for (let i = 0; i < K; i++) {
        const cls = finders[i].classify(a, b);
        const ci = cls.get("cnt") as Node<"uint">;
        cis.push(ci);
        const mi = cls.get("multA") as Node<"uint">;
        const mbi = cls.get("multB") as Node<"uint">;
        cnt = cnt.add(ci);
        If(ci.greaterThan(uint(0)), () => {
          contributor.assign(uint(i));
        });
        If(mi.greaterThan(uint(0)), () => {
          loContrib.assign(uint(i));
          loMult.assign(mi);
        });
        If(mbi.greaterThan(uint(0)), () => {
          hiContrib.assign(uint(i));
          hiMult.assign(mbi);
        });
        If(ci.greaterThan(uint(0)).and(mbi.greaterThan(uint(0))), () => {
          contribHi.assign(mbi);
        });
      }

      // Sub-tolerance multiple-root/cluster emission (ADR-0003). Only this case
      // short-circuits the tolerance: a branch that survives subdivision down to
      // the tolerance with `cnt >= 2` holds a multiple root (or a cluster we
      // cannot separate). Emit the lower endpoint advanced by one ULP (`nextUp`,
      // the point just inside [a, b]) once per contributing surface,
      // multiplicity = its sign count, highest surface index first (reverse
      // surface order, matching the last-contributor-wins tie-break). A
      // `cnt <= 1` interval does NOT short-circuit: it falls through to the
      // terminal branch below, which emits its endpoint roots and refines an
      // isolated simple root — at a sub-tolerance width the bisector returns the
      // midpoint — so a simple root whose interval is already narrower than the
      // tolerance is not dropped.
      If(subTol.and(cnt.greaterThanEqual(uint(2))), () => {
        const t = nextUp(a).toVar();
        const stop = bool(false).toVar();
        for (let i = K - 1; i >= 0; i--) {
          If(cis[i].greaterThanEqual(uint(2)), () => {
            stop.assign(stop.or(onRoot(t, uint(i), cis[i])));
          });
        }
        id.assign(select(stop, uint(0), next(id)));
        Continue();
      });

      // Refine the isolated (single) interior root and report it. Unrolled
      // dispatch over the K refiners (no dynamic indexing, invariant 2); the
      // refiners are TSL Fns — function-local state, structurally
      // branch-safe.
      const emitRefinedRootAndSetIdToSiblingOrStop = () => {
        const t = float(0).toVar();
        for (let i = 0; i < K; i++) {
          If(contributor.equal(uint(i)), () => {
            t.assign(finders[i].refine(a, b));
          });
        }
        // onRoot runs branch-free, after the dispatch. An interior root has
        // multiplicity 1 (a cnt == 1 interval holds one simple interior root).
        const rootStop = onRoot(t, contributor, uint(1));
        // stop flag set: end traversal; else continue DFS
        id.assign(select(rootStop, uint(0), next(id)));
      };
      const setIdToSibling = () => void id.assign(next(id));
      const setIdToFirstChild = () => void id.assign(id.shiftLeft(uint(1)));

      // Descend when more than one interior root, or when the interior
      // contributor has a root at the upper endpoint (defer: never refine a
      // bracket across a root). Otherwise the interval is terminal: emit the
      // endpoint roots it owns, then refine an isolated interior root.
      // Never descend once sub-tolerance: a cnt <= 1 sub-tolerance interval is
      // terminal (handled below); a cnt >= 2 one already emitted above.
      const descend = cnt
        .greaterThanEqual(uint(2))
        .or(cnt.equal(uint(1)).and(contribHi.greaterThan(uint(0))))
        .and(subTol.not());

      const stop = bool(false).toVar();
      If(descend, setIdToFirstChild).Else(() => {
        // A root at an interior dyadic point is owned (emitted once) by the
        // first NON-descending interval on the left spine, as that point's
        // lower endpoint. The global upper endpoint `u`, which has no
        // successor, is instead emitted by the first non-descending interval
        // on the right spine. Descending intervals never emit (so the point
        // is not re-emitted at every level); the first non-descending one has
        // no children, so it emits exactly once.
        If(loMult.greaterThan(uint(0)), () => {
          stop.assign(stop.or(onRoot(a, loContrib, loMult)));
        });
        If(hiMult.greaterThan(uint(0)).and(isRightmost), () => {
          stop.assign(stop.or(onRoot(u, hiContrib, hiMult)));
        });
        If(stop, () => {
          id.assign(uint(0));
          Continue();
        }).Else(() => {
          If(cnt.equal(uint(0)), setIdToSibling).Else(
            emitRefinedRootAndSetIdToSiblingOrStop,
          );
        });
      });
    });
  });
}

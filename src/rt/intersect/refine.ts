import { Break, Fn, If, Loop, bool, float } from "three/tsl";
import type { TSLNode } from "../../expression/compile-tsl";
import type { TSLFn } from "../types";

/**
 * Root refinement: bisect a bracketed root of F(ray(·)) on (a,b), returned
 * as a TSL `Fn` (a real WGSL function). All internal state (`x0/x1/v0/m`)
 * is function-local, so the bisector is branch-safe structurally: the
 * per-surface dispatch (`If(contributor == i)` in intersect.ts) can call it
 * without depending on builder var-stack behavior inside branches.
 *
 * Runs as an unbounded runtime `Loop` (a WGSL `while`), breaking once the
 * bracket is tighter than `tolerance` (a runtime float uniform, value-level)
 * or the midpoint stops making progress (the bracket reached float
 * resolution — without this a `tolerance` at or below the float ULP would
 * never terminate). The Fn call must happen inside the caller's Fn body
 * (AGENTS.md invariant 3).
 */
export function makeBisector(
  f: TSLFn<[TSLNode], TSLNode>,
  tolerance: TSLNode,
): TSLFn<[TSLNode, TSLNode], TSLNode> {
  return Fn(([a, b]: [TSLNode, TSLNode]): TSLNode => {
    const x0 = float(a).toVar();
    const x1 = float(b).toVar();
    const v0 = f(x0).toVar();
    const m = x0.add(x1).mul(0.5).toVar();
    // @types/three omits Loop's boolean-condition (while) overload; the
    // runtime supports it. The bracket/convergence Breaks end the loop.
    // @ts-expect-error TS2769: No overload matches this call for bool(true)
    Loop(bool(true), () => {
      // early out once the bracket is tighter than the tolerance
      If(x1.sub(x0).lessThan(tolerance), () => {
        Break();
      });
      m.assign(x0.add(x1).mul(0.5));
      // no progress: the midpoint rounds to an endpoint, so the bracket is at
      // float resolution and a tighter tolerance is unreachable — stop.
      If(m.equal(x0).or(m.equal(x1)), () => {
        Break();
      });
      const vm = f(m).toVar();
      If(
        v0.min(vm).lessThanEqual(0.0).and(v0.max(vm).greaterThanEqual(0.0)),
        () => {
          x1.assign(m);
        },
      ).Else(() => {
        x0.assign(m);
        v0.assign(vm);
      });
    });
    return m;
  });
}

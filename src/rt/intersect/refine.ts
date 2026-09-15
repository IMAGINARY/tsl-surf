import { Break, Fn, If, Loop, float } from "three/tsl";
import type { TSLNode } from "../../expression/compile-tsl";

/**
 * Root refinement: bisect a bracketed root of F(ray(·)) on (a,b), returned
 * as a TSL `Fn` (a real WGSL function). All internal state (`x0/x1/v0/m`)
 * is function-local, so the bisector is branch-safe structurally: the
 * per-surface dispatch (`If(contributor == i)` in intersect.ts) can call it
 * without depending on builder var-stack behavior inside branches.
 *
 * Runs as a runtime `Loop(maxIterations)` with an early `Break()` once the
 * bracket is tighter than `tolerance`. `maxIterations` is a build-time JS
 * number (structural — changing it recompiles the shader); `tolerance` is a
 * runtime float uniform (value-level). The Fn call must happen inside the
 * caller's Fn body (AGENTS.md invariant 3).
 *
 * maxIterations = 0 yields zero iterations: the initial midpoint is returned.
 */
export function makeBisector(
  Fray: (t: TSLNode) => TSLNode,
  tolerance: TSLNode,
  maxIterations: number,
): (a: TSLNode, b: TSLNode) => TSLNode {
  return Fn(([a, b]: [TSLNode, TSLNode]): TSLNode => {
    const x0 = float(a).toVar();
    const x1 = float(b).toVar();
    const v0 = Fray(x0).toVar();
    const m = x0.add(x1).mul(0.5).toVar();
    Loop(maxIterations, () => {
      // early out once the bracket is tighter than the tolerance
      If(x1.sub(x0).lessThan(tolerance), () => {
        Break();
      });
      m.assign(x0.add(x1).mul(0.5));
      const vm = Fray(m).toVar();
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

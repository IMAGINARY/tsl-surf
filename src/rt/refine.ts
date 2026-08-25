import { If, float } from "three/tsl";
import type { TSLNode } from "../expression/compile-tsl";

/**
 * Root refinement: bisect a bracketed root of F(ray(·)) on (a,b).
 * Fixed 11 iterations, unrolled in JS; the `If`/`assign` control flow runs
 * inside the caller's Fn body (AGENTS.md invariant 3).
 */
export function makeBisector(
  Fray: (t: TSLNode) => TSLNode,
): (a: TSLNode, b: TSLNode) => TSLNode {
  return (a, b) => {
    const x0 = float(a).toVar();
    const x1 = float(b).toVar();
    const v0 = Fray(x0).toVar();
    const m = x0.add(x1).mul(0.5).toVar();
    for (let i = 0; i < 11; i++) {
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
    }
    return m;
  };
}

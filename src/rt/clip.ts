import { float } from "three/tsl";
import { invert } from "../algorithm/interpolation";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import type { NormalizedRay } from "./types";

/**
 * Matrix `B3` mapping [p(-2), p(0), p(2)] to monomial coefficients [a0, a1, a2]
 * of the interpolating quadratic. Used for the sphere-clip discriminant.
 */
function quadraticClipMatrix(): number[][] {
  const cs = [-2, 0, 2];
  const M = cs.map((c) => [c ** 0, c ** 1, c ** 2]);
  return invert(M);
}

const B3 = quadraticClipMatrix();

/** Result of clipping a ray against the unit sphere (box-local space). */
export interface ClipResult {
  /** Ray parameter where the ray enters the sphere. */
  l: TSLNode;
  /** Ray parameter where the ray leaves the sphere. */
  u: TSLNode;
  /** True when the ray hits the sphere (non-negative discriminant). */
  valid: Node<"bool">;
}

/**
 * Unit-sphere clip: S(t) = |ray(t)|² - 1, sampled at t = -2, 0, 2 and
 * reconstructed as a quadratic via the B3 interpolation matrix (monomial
 * coefficients). The interval [l, u] between the two roots brackets the
 * ray's passage through the unit sphere, where the surface lives.
 *
 * Pure value math — safe to call inside any Fn body; emits no control flow.
 */
export function clipToUnitSphere(ray: NormalizedRay): ClipResult {
  const Sval = (t: number): TSLNode => {
    const r = ray.at(float(t));
    return r.dot(r).sub(1.0);
  };
  const svals = [Sval(-2), Sval(0), Sval(2)];
  const clipCoeff = (row: number): TSLNode => {
    let acc: TSLNode | null = null;
    for (let j = 0; j < 3; j++) {
      const c = B3[row][j];
      if (c === 0) continue;
      const term = svals[j].mul(c);
      acc = acc === null ? term : acc.add(term);
    }
    return acc === null ? float(0.0) : acc;
  };
  const a0 = clipCoeff(0); // constant coefficient
  const a1 = clipCoeff(1); // linear coefficient
  const a2 = clipCoeff(2); // quadratic coefficient
  const D = a1.mul(a1).sub(a2.mul(a0).mul(4.0));

  // The sqrt/roots are only consumed under `If(valid, …)` in the finder, so
  // evaluating them here with D < 0 (NaN) is unobservable.
  const sq = D.sqrt();
  const denom = a2.mul(2.0);
  const l = a1.negate().sub(sq).div(denom); // entering
  const u = a1.negate().add(sq).div(denom); // leaving
  return { l, u, valid: D.greaterThanEqual(0.0) };
}

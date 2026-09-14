import { float, select } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import type { NormalizedRay } from "./types";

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
 * Unit-sphere clip via the numerically stable ray-sphere intersection of
 * Haines, Günther & Akenine-Möller, "Precision Improvements for Ray/Sphere
 * Intersection", Ray Tracing Gems (2019), ch. 7.
 *
 * The ray direction is normalized, so with f = origin − center (center = 0,
 * radius = 1) the quadratic |f + t·d|² = 1 has a = 1, b = f·d,
 * c = |f|² − 1, and discriminant D = b² − c. Origin and direction are
 * recovered from the ray as ray(0) and ray(1) − ray(0).
 *
 * Roots come from the stable intermediate q = −(b + sign(b)·√D): the roots
 * q and c/q sum to −2b without catastrophic cancellation (the naive
 * −b ± √D cancels when |b| ≈ √D, i.e. far from the sphere).
 *
 * Pure value math — safe to call inside any Fn body; emits no control flow.
 */
export function clipToUnitSphere(ray: NormalizedRay): ClipResult {
  const origin = ray.at(float(0));
  const direction = ray.at(float(1)).sub(origin);

  const f = origin; // origin − center, center = (0,0,0)
  const b = f.dot(direction);
  const c = f.dot(f).sub(1.0); // |f|² − radius², radius = 1
  const D = b.mul(b).sub(c);

  // The sqrt/roots are only consumed under `If(valid, …)` in the intersector,
  // so evaluating them here with D < 0 (NaN) is unobservable.
  const sq = D.sqrt();
  // sign_nonzero: never 0, so q is never 0 when D ≥ 0 (q = 0 would need
  // b = 0 and D = 0 simultaneously, and sign(0) = 1 keeps q = −√D ≠ 0 unless
  // D = 0, where both roots coincide anyway).
  const sign = select(b.greaterThanEqual(0.0), float(1.0), float(-1.0));
  const q = b.add(sign.mul(sq)).negate();

  const t0 = q; // a = 1, so q / a = q
  const t1 = c.div(q);
  const l = t0.min(t1); // entering
  const u = t0.max(t1); // leaving
  return { l, u, valid: D.greaterThanEqual(0.0) };
}

import { float } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import type { NormalizedRay, Vec3Node } from "./types";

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
 * A ray reparametrized about the unit-sphere chord, for numerically robust
 * root finding at large camera distance.
 *
 * `ray.at(s) = center + s · direction` with `center` the perpendicular foot
 * (the point on the ray closest to the sphere centre, `|center| ≤ 1` on a hit)
 * and `direction` unit. The search interval is `[-h, h]`, `h` the half-chord:
 * `h = sqrt(1 - |center|²)`. Both `center` and `h` are O(1), so the DFS
 * interval math, the Bernstein sampling and the bisection stay well-conditioned
 * regardless of how far the camera (the original ray origin) is.
 */
export interface RecenteredClip {
  /** Recentered ray; `at(s) = center + s·direction`, `direction` unit. */
  ray: NormalizedRay;
  /** Half-chord length `h = sqrt(1 - |center|²)`; search `s ∈ [-h, h]`. */
  h: TSLNode;
  /** `b = origin·direction`; the camera sits at parameter `s = b` (not 0). */
  b: TSLNode;
  /** True when the ray hits the sphere (`|center| ≤ 1`). */
  valid: Node<"bool">;
}

/**
 * Shared robust ray/unit-sphere geometry (Haines, Günther & Akenine-Möller,
 * "Precision Improvements for Ray/Sphere Intersection", Ray Tracing Gems
 * (2019), ch. 7, in the perpendicular-foot form).
 *
 * Rather than the naive quadratic `D = b² − c` (which cancels catastrophically
 * when the origin is far: `b²` and `c` are both ~|origin|² while `D ≤ 1`), this
 * computes the perpendicular foot `center = origin − (origin·direction)·direction`
 * first; then `D = 1 − |center|²` is O(1) and cancellation-free. On a hit the
 * foot is the chord midpoint, so the roots are `center ± h·direction` about a
 * point of O(1) magnitude.
 *
 * Emits `.toVar()` bindings (the foot and half-chord are shared across the
 * traversal and the hit report) — call inside an active Fn body (AGENTS.md
 * invariant 3).
 */
function sphereClip(ray: NormalizedRay): {
  direction: Vec3Node;
  b: TSLNode;
  center: Vec3Node;
  h: TSLNode;
  valid: Node<"bool">;
} {
  const origin = ray.at(float(0));
  const direction = ray.at(float(1)).sub(origin);
  const b = origin.dot(direction).toVar();
  const center = origin.sub(direction.mul(b)).toVar();
  const d2 = center.dot(center);
  const valid = d2.lessThanEqual(1.0) as Node<"bool">;
  const h = d2.oneMinus().max(0.0).sqrt().toVar();
  return { direction, b, center, h, valid };
}

/**
 * Unit-sphere clip: the ray's entry/exit parameters `[l, u]` in the ORIGINAL
 * ray parameter, plus validity. Computed robustly from the perpendicular foot
 * (`l = −b − h`, `u = −b + h`) — see {@link sphereClip}.
 *
 * The caller owns any further clamping. Emits `.toVar()` — call inside a Fn.
 */
export function clipToUnitSphere(ray: NormalizedRay): ClipResult {
  const { b, h, valid } = sphereClip(ray);
  return { l: b.negate().sub(h), u: h.sub(b), valid };
}

/**
 * Reparametrize the ray about the unit-sphere chord for robust root finding:
 * `at(s) = center + s·direction`, search `s ∈ [-h, h]` (see
 * {@link RecenteredClip}). `center`/`h` are O(1), so the intersection of
 * `F(ray(s))` is computed in a distance-independent frame; the hit point read
 * back as `center + s·direction` avoids the `origin + t·direction` cancellation
 * for far origins.
 *
 * Emits `.toVar()` — call inside a Fn body (AGENTS.md invariant 3).
 */
export function recenterRay(ray: NormalizedRay): RecenteredClip {
  const { direction, b, center, h, valid } = sphereClip(ray);
  return {
    ray: {
      at: (s: TSLNode): Vec3Node => center.add(direction.mul(s)),
      dir: ray.dir,
    },
    h,
    b,
    valid,
  };
}

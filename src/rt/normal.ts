import type Node from "three/src/nodes/core/Node.js";
import type { NormalizedVec3Node, Vec3Node } from "./types";

/**
 * Surface normal from the expression gradient, oriented to face the viewer so
 * that whichever side of the surface a ray strikes is lit consistently.
 * Matches the intent of the reference's two-sided normal handling.
 *
 * `gradient` may be box-local or world space — only its direction matters.
 */
export function faceForwardNormal(
  gradient: Vec3Node,
  viewDir: NormalizedVec3Node,
): Node<"vec3"> {
  const n = gradient.normalize();
  // Flip when pointing away from the camera (n·v < 0).
  const s = n.dot(viewDir).sign();
  return n.mul(s);
}

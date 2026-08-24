import type Node from "three/src/nodes/core/Node.js";

/**
 * Orient the gradient-derived normal to face the viewer so that whichever side
 * of the surface a ray strikes is lit consistently. Matches the intent of the
 * reference's two-sided normal handling.
 */
export function faceForwardNormal(
  gradient: Node<"vec3">,
  viewDir: Node<"vec3">,
): Node<"vec3"> {
  const n = gradient.normalize();
  // Flip when pointing away from the camera (n·v < 0).
  const s = n.dot(viewDir).sign();
  return n.mul(s);
}

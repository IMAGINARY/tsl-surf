import { overrideNodes } from "three/tsl";
import { TSL } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";

/**
 * Geometry globals must be the SAME node instances the stock material's
 * lighting model reads. The TSL namespace of three/webgpu carries the
 * canonical instances bundled with the stock node materials; importing from
 * three/tsl yields a different instance and the override silently misses.
 *
 * `normalViewGeometry` is read directly by the stock specular-AA term
 * (`getRoughness`/`getGeometryRoughness`); `positionView` matters for the
 * point and rect-area lights, whose nodes derive the light vector from it. It
 * is harmless to override a global a given model never reads.
 */
export const {
  normalView,
  normalViewGeometry,
  positionView,
  positionViewDirection,
  clearcoatNormalView,
} = TSL as unknown as {
  normalView: Node<"vec3">;
  normalViewGeometry: Node<"vec3">;
  positionView: Node<"vec3">;
  positionViewDirection: Node<"vec3">;
  clearcoatNormalView: Node<"vec3">;
};

/** Orient a unit normal toward the viewer (box-local; same frame as viewDir). */
export function faceForwardNormal(
  gradient: Node<"vec3">,
  viewDir: Node<"vec3">,
): Node<"vec3"> {
  const s = gradient.dot(viewDir).sign();
  return gradient.mul(s);
}

/**
 * Wrap a shade-Fn *call* so the stock material's geometry-global reads
 * (`normalView`, `normalViewGeometry`, `positionViewDirection`, `positionView`)
 * resolve to module-scope per-hit slots assigned by the function body.
 *
 * The override MUST wrap the call, not the body: with a layout the body is
 * built in a nested flow where an inside-the-body override no longer applies.
 */
export function overrideHitGeometry(
  call: Node<any>,
  slots: {
    normal: Node<"vec3">;
    viewDir: Node<"vec3">;
    position: Node<"vec3">;
  },
): Node<"vec4"> {
  return overrideNodes(
    [
      [normalView, slots.normal],
      [normalViewGeometry, slots.normal],
      [positionViewDirection, slots.viewDir],
      [positionView, slots.position],
      // Clearcoat reads its own normal; map it to the same per-hit normal.
      // Harmless when clearcoat is off (the node is never read).
      [clearcoatNormalView, slots.normal],
    ],
    call,
  ) as unknown as Node<"vec4">;
}

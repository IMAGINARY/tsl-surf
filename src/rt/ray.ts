import {
  cameraPosition,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  positionLocal,
  vec4,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import type { RayFn, Vec3Node } from "./types";

export interface BoxLocalRay {
  /** ray(t) = camLocal + t * dirLocal — affine in t, as the finder expects. */
  ray: RayFn;
  /** World-space direction from the hit point toward the camera (unit). */
  viewDir: Vec3Node;
  /** Maps box-local direction vectors to world space (rigid transforms only). */
  localToWorldDir: Node<"mat3">;
}

/**
 * Ray in box-local space from camera and box-fragment positions.
 * `cameraPosition` is world space; `modelWorldMatrixInverse` maps it into the
 * box frame. `positionLocal` is the fragment's box-local coordinate on the box
 * surface. The ray starts at the camera, so the finder's unit-sphere clip
 * (box space) is unchanged regardless of box coverage.
 *
 * Emits `.toVar()` bindings — call from within the caller's Fn body
 * (AGENTS.md invariant 3).
 */
export function boxLocalRay(): BoxLocalRay {
  const camLocal = modelWorldMatrixInverse
    .mul(vec4(cameraPosition, 1.0))
    .xyz.toVar();
  const dirLocal = positionLocal.sub(camLocal).normalize().toVar();

  const ray = (t: TSLNode): Vec3Node => camLocal.add(dirLocal.mul(t));

  // Shading happens in world space: directions map through
  // mat3(modelWorldMatrix) (rigid box transforms keep directions orthonormal
  // after normalize()).
  const localToWorldDir = modelWorldMatrix.toMat3();
  const viewDir = localToWorldDir.mul(dirLocal.negate()).normalize().toVar();

  return { ray, viewDir, localToWorldDir };
}

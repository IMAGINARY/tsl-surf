import {
  cameraPosition,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  positionLocal,
  vec4,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import {
  normalizedRay,
  normalizedVec3,
  type NormalizedRay,
  type NormalizedVec3Node,
} from "./types";

export interface BoxLocalRay {
  /** The box-local ray with a normalized direction, as the intersector expects. */
  nRay: NormalizedRay;
  /** World-space direction from the hit point toward the camera (unit). */
  nViewDir: NormalizedVec3Node;
  /** Maps box-local direction vectors to world space (rigid transforms only). */
  localToWorldDir: Node<"mat3">;
}

/**
 * Ray in box-local space from camera and box-fragment positions.
 * `cameraPosition` is world space; `modelWorldMatrixInverse` maps it into the
 * box frame. `positionLocal` is the fragment's box-local coordinate on the box
 * surface. The ray starts at the camera, so the intersector's unit-sphere clip
 * (box space) is unchanged regardless of box coverage.
 *
 * Emits `.toVar()` bindings — call from within the caller's Fn body
 * (AGENTS.md invariant 3).
 */
export function buildRay(): BoxLocalRay {
  const camLocal = modelWorldMatrixInverse
    .mul(vec4(cameraPosition, 1.0))
    .xyz.toVar();

  // The raw fragment-to-camera direction is handed to the constructor RAW;
  // normalizedRay() owns the .normalize() call, so no cast here. ray(t) =
  // camLocal + t * dir — affine in t, as the intersector expects.
  const nRayDir = normalizedVec3(positionLocal.sub(camLocal));
  const nRay = normalizedRay(camLocal, nRayDir);

  // Shading happens in world space: directions map through
  // mat3(modelWorldMatrix) (rigid box transforms keep directions orthonormal
  // after normalize()). The constructor owns this .normalize() too.
  const localToWorldDir = modelWorldMatrix.toMat3();
  const nViewDir = normalizedVec3(localToWorldDir.mul(nRayDir.negate()));

  return { nRay, nViewDir, localToWorldDir };
}

import {
  cameraPosition,
  cameraWorldMatrix,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  positionLocal,
  positionView,
  vec4,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import {
  CameraType,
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

/** Build the box-local ray for the given projection type. Call inside a Fn body. */
export function buildRay(cameraType: CameraType): BoxLocalRay {
  return cameraType === CameraType.orthographic
    ? buildOrthographicRay()
    : buildPerspectiveRay();
}

/**
 * Perspective ray: origin at the camera (`cameraPosition` in box-local space),
 * direction toward the fragment (`positionLocal`). Call inside a Fn body.
 */
export function buildPerspectiveRay(): BoxLocalRay {
  const localToWorldDir = modelWorldMatrix.toMat3();
  const camLocal = modelWorldMatrixInverse
    .mul(vec4(cameraPosition, 1.0))
    .xyz.toVar();

  // normalizedRay() owns the .normalize(); ray(t) = camLocal + t·dir.
  const nRayDir = normalizedVec3(positionLocal.sub(camLocal));
  const nRay = normalizedRay(camLocal, nRayDir);
  const nViewDir = normalizedVec3(localToWorldDir.mul(nRayDir.negate()));

  return { nRay, nViewDir, localToWorldDir };
}

/**
 * Orthographic ray: parallel. Direction is the camera forward in box-local
 * space; origin is the fragment's camera-space position with depth 0
 * (camera-plane projection) mapped to box-local — coplanar and outside the
 * unit sphere, avoiding the clip's tangency/inside-origin failure. Call
 * inside a Fn body.
 */
export function buildOrthographicRay(): BoxLocalRay {
  const localToWorldDir = modelWorldMatrix.toMat3();

  const dirWorld = cameraWorldMatrix.mul(vec4(0.0, 0.0, -1.0, 0.0)).xyz;
  const dirLocal = modelWorldMatrixInverse
    .toMat3()
    .mul(dirWorld)
    .normalize()
    .toVar();

  const viewOrigin = vec4(positionView.x, positionView.y, 0.0, 1.0);
  const origin = modelWorldMatrixInverse
    .mul(cameraWorldMatrix.mul(viewOrigin))
    .xyz.toVar();

  const nRayDir = normalizedVec3(dirLocal);
  const nRay = normalizedRay(origin, nRayDir);
  const nViewDir = normalizedVec3(localToWorldDir.mul(dirLocal.negate()));

  return { nRay, nViewDir, localToWorldDir };
}

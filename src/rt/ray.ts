import {
  cameraPosition,
  cameraWorldMatrix,
  positionLocal,
  positionView,
  vec3,
  vec4,
} from "three/tsl";
import {
  CameraType,
  normalizedRay,
  normalizedVec3,
  type NormalizedRay,
  type NormalizedVec3Node,
} from "./types";
import {
  viewPointToLocal,
  worldPointToLocal,
  worldVectorToLocal,
} from "./transform";

export interface BoxLocalRay {
  /** The box-local ray with a normalized direction, as the intersector expects. */
  nRay: NormalizedRay;
  /** Box-local unit direction from the hit point toward the camera. */
  nViewDir: NormalizedVec3Node;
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
 *
 * Emits `.toVar()` bindings — call from within the caller's Fn body
 * (AGENTS.md invariant 3).
 */
export function buildPerspectiveRay(): BoxLocalRay {
  const camLocal = worldPointToLocal(cameraPosition).toVar();

  // The raw fragment-to-camera direction is handed to the constructor RAW;
  // normalizedRay() owns the .normalize() call, so no cast here. ray(t) =
  // camLocal + t * dir — affine in t, as the intersector expects.
  const nRayDir = normalizedVec3(positionLocal.sub(camLocal));
  const nRay = normalizedRay(camLocal, nRayDir);

  // The view direction is the ray direction negated, so it stays box-local
  // (shading's box→world→view mapping happens in shade.ts's `shadeHit`).
  // The constructor owns this .normalize() too.
  const nViewDir = normalizedVec3(nRayDir.negate());

  return { nRay, nViewDir };
}

/**
 * Orthographic ray: parallel. Direction is the camera forward in box-local
 * space; origin is the fragment's camera-space position with depth 0
 * (camera-plane projection) mapped to box-local — coplanar and outside the
 * unit sphere, avoiding the clip's tangency/inside-origin failure. Call
 * inside a Fn body.
 */
export function buildOrthographicRay(): BoxLocalRay {
  const dirWorld = cameraWorldMatrix.mul(vec4(0.0, 0.0, -1.0, 0.0)).xyz;
  const dirLocal = worldVectorToLocal(dirWorld).normalize().toVar();

  const viewOrigin = vec3(positionView.x, positionView.y, 0.0);
  const origin = viewPointToLocal(viewOrigin).toVar();

  const nRayDir = normalizedVec3(dirLocal);
  const nRay = normalizedRay(origin, nRayDir);
  const nViewDir = normalizedVec3(nRayDir.negate());

  return { nRay, nViewDir };
}

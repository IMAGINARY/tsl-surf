import { cameraPosition, positionLocal } from "three/tsl";
import {
  normalizedRay,
  normalizedVec3,
  type NormalizedRay,
  type NormalizedVec3Node,
} from "./types";
import { worldPointToLocal } from "./transform";

export interface BoxLocalRay {
  /** The box-local ray with a normalized direction, as the intersector expects. */
  nRay: NormalizedRay;
  /** Box-local unit direction from the hit point toward the camera. */
  nViewDir: NormalizedVec3Node;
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

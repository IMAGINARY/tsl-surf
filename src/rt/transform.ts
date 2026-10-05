import {
  Fn,
  cameraViewMatrix,
  cameraWorldMatrix,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  vec4,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { Vec3Node } from "./types";

/**
 * Point/direction transforms between the three frames the renderer works in:
 *
 * - **local** — the proxy box's frame (the intersector's domain)
 * - **world** — the scene frame (the lights live here)
 * - **view** — the stock lighting model's frame (camera at the origin)
 *
 * Each transform is a TSL `Fn()`: no `.toVar()` and no control flow, so it is
 * safe to define at module scope and call from inside any shader body. The
 * `*PointTo*` family applies translation; the `*VectorTo*` family transforms
 * directions only (no translation) and does NOT normalize — callers normalize
 * when they need a unit result.
 */

/** local point → world point. */
export const localPointToWorld = Fn(
  ([p]: [Vec3Node]): Node<"vec3"> => modelWorldMatrix.mul(vec4(p, 1.0)).xyz,
);

/** local point → view point. */
export const localPointToView = Fn(
  ([p]: [Vec3Node]): Node<"vec3"> =>
    cameraViewMatrix.mul(modelWorldMatrix.mul(vec4(p, 1.0))).xyz,
);

/** world point → local point. */
export const worldPointToLocal = Fn(
  ([p]: [Vec3Node]): Node<"vec3"> =>
    modelWorldMatrixInverse.mul(vec4(p, 1.0)).xyz,
);

/** world point → view point. */
export const worldPointToView = Fn(
  ([p]: [Vec3Node]): Node<"vec3"> => cameraViewMatrix.mul(vec4(p, 1.0)).xyz,
);

/** view point → world point. */
export const viewPointToWorld = Fn(
  ([p]: [Vec3Node]): Node<"vec3"> => cameraWorldMatrix.mul(vec4(p, 1.0)).xyz,
);

/** view point → local point. */
export const viewPointToLocal = Fn(
  ([p]: [Vec3Node]): Node<"vec3"> =>
    modelWorldMatrixInverse.mul(cameraWorldMatrix.mul(vec4(p, 1.0))).xyz,
);

/** local direction → world direction. */
export const localVectorToWorld = Fn(([v]: [Vec3Node]): Node<"vec3"> =>
  modelWorldMatrix.transformDirection(v),
);

/** local direction → view direction. */
export const localVectorToView = Fn(([v]: [Vec3Node]): Node<"vec3"> =>
  cameraViewMatrix.transformDirection(modelWorldMatrix.transformDirection(v)),
);

/** world direction → local direction. */
export const worldVectorToLocal = Fn(([v]: [Vec3Node]): Node<"vec3"> =>
  modelWorldMatrixInverse.transformDirection(v),
);

/** world direction → view direction. */
export const worldVectorToView = Fn(([v]: [Vec3Node]): Node<"vec3"> =>
  cameraViewMatrix.transformDirection(v),
);

/** view direction → world direction. */
export const viewVectorToWorld = Fn(([v]: [Vec3Node]): Node<"vec3"> =>
  cameraWorldMatrix.transformDirection(v),
);

/** view direction → local direction. */
export const viewVectorToLocal = Fn(([v]: [Vec3Node]): Node<"vec3"> =>
  modelWorldMatrixInverse.transformDirection(
    cameraWorldMatrix.transformDirection(v),
  ),
);

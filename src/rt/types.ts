import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";

/** Generic 3-component node used for ray/surface points. */
export type Vec3Node = Node<"vec3">;

/**
 * Affine ray in box-local space: `ray(t) = origin + t * dir`.
 * The finder evaluates F(ray(t)) and returns hit points as `ray(t)`.
 */
export type RayFn = (t: TSLNode) => Vec3Node;

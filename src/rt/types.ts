import type Node from "three/src/nodes/core/Node.js";
import type { FnNode } from "three/src/nodes/tsl/TSLCore.js";
import type { TSLNode } from "../expression/compile-tsl";

/** Projection type the box-local ray is built for. */
export enum CameraType {
  perspective = "perspective",
  orthographic = "orthographic",
}

/**
 * Brand a value with a symbol.
 */
export function brand<T, B extends symbol>(value: Object | Function, brand: B): T {
  Object.defineProperty(value, brand, {
    value: true,
    enumerable: false,
  });
  return value as T;
}

/**
 * Runtime brand check.
 */
export function isBrandedType<T, B extends symbol>(
  value: unknown,
  brand: B,
): value is T & Record<B, true> {
  const type = typeof value;
  if (type !== "object" && type !== "function" && type !== "string") return false;
  if (value === null) return false;
  return (value as Record<symbol, unknown>)[brand] === true;
}

/** Generic 3-component node used for ray/surface points. */
export type Vec3Node = Node<"vec3">;

/**
 * A TSL `Fn` — a callable node the shader backend calls as a real WGSL
 * function. `@types/three` declares it (`FnNode`) but, unlike the `Fn`
 * factory, does not re-export it from `three/tsl`, hence the deep type import
 * above. Declaring factory return types with this alias keeps the Fn identity
 * (encapsulation) instead of erasing it to a plain function type.
 */
export type TSLFn<TArgs extends readonly unknown[], TReturn> = FnNode<
  TArgs,
  TReturn
>;

/** Runtime brand key: a real symbol so it can be stamped on and read back. */
const normalizedBrand: unique symbol = Symbol("tsl-surf/NormalizedVec3");

/**
 * Vec3 node guaranteed unit length. Only `normalizedVec3()` mints the brand,
 * so a plain `Vec3Node` is NOT assignable. Brand is also a runtime property.
 */
export type NormalizedVec3Node = Vec3Node & {
  readonly [normalizedBrand]: true;
};

/**
 * Normalize `v` and tag it unit length — the single brand mint (no call-site
 * casts). Brand stamped at runtime (non-enumerable) for `normalizedRay`.
 */
export function normalizedVec3(v: Vec3Node): NormalizedVec3Node {
  return brand(v.normalize(), normalizedBrand);
}

/** Runtime check for the brand set by `normalizedVec3`. */
function isNormalizedVec3(v: unknown): v is NormalizedVec3Node {
  return isBrandedType(v, normalizedBrand);
}

/** Affine ray `ray(t) = origin + t * dir`; hits are returned as `ray(t)`. */
export type RayFn = (t: TSLNode) => Vec3Node;

/**
 * Ray with normalized direction (compile-time tagged). Read-only accessors
 * only — no field/setter. Build via `normalizedRay()`.
 */
export interface NormalizedRay {
  at: RayFn;
}

/**
 * Construct a normalized ray.
 */
export function normalizedRay(
  origin: Vec3Node,
  dir: NormalizedVec3Node,
): NormalizedRay {
  const d: NormalizedVec3Node = isNormalizedVec3(dir)
    ? dir
    : normalizedVec3(dir);
  return {
    at: (t) => origin.add(d.mul(t)),
  };
}

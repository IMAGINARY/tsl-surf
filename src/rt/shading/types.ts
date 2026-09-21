import type Node from "three/src/nodes/core/Node.js";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type { NormalizedVec3Node, Vec3Node } from "../types";

/** TSL value types a backend channel can carry. */
export type ChannelType = "float" | "vec3" | "vec4" | "color";

/** One per-hit material channel: the dispatch key plus its TSL type. */
export interface ChannelSpec {
  readonly name: string;
  readonly type: ChannelType;
}

/** Per-hit material channel values, keyed by `ChannelSpec.name`. */
export type ChannelValues = Record<string, Node<any>>;

/**
 * Geometry of one ray hit, in box-local space. `normal` is the unit gradient
 * (pre-flip); the backend owns orientation and the view-space mapping.
 */
export interface HitShadingInputs {
  readonly point: Vec3Node;
  readonly normal: Node<"vec3">;
  readonly viewDir: NormalizedVec3Node;
}

/**
 * Per-fragment-scope shading, built once by a backend. `shadeCore` is the
 * per-hit read: it assigns the hit geometry and channel values into whatever
 * globals the lighting model reads, evaluates lighting once, and returns the
 * hit's straight-alpha RGBA.
 */
export interface PreparedShading {
  shadeCore(inputs: HitShadingInputs, values: ChannelValues): Node<"vec4">;
}

/**
 * The injected shading contract. A backend owns the lighting-model and
 * material specifics: which channels exist, how front/back material
 * properties select per hit, and how a hit is lit. The ray-tracer core
 * depends only on this interface.
 */
export interface ShadingBackend<P> {
  /** Material channels carried across the per-surface dispatch. */
  readonly channels: readonly ChannelSpec[];
  /** Build the per-fragment-scope shading (call inside the ray tracer's Fn). */
  prepare(builder: NodeBuilder, lightsNode: LightsNode): PreparedShading;
  /** Per-surface channel values, front/back selected by the gradient side. */
  select(front: P, back: P, isFront: Node<"bool">): ChannelValues;
}

/** The material property type a backend consumes. */
export type MaterialPropsOf<B> = B extends ShadingBackend<infer P> ? P : never;

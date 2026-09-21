import {
  cameraProjectionMatrix,
  cameraViewMatrix,
  depth,
  float,
  modelWorldMatrix,
  vec4,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type {
  ChannelValues,
  HitShadingInputs,
  PreparedShading,
} from "./shading/types";

/**
 * The generic hit pipeline state: ONE premultiplied front-to-back accumulator,
 * the nearest-hit depth, and the injected per-hit shading. Construct inside
 * the caller's Fn body (the accumulator vars are single-declaration
 * `.toVar()`s — invariant 3).
 *
 * The lighting itself lives behind the injected `ShadingBackend`; this
 * compositor only maps the hit to clip space and composites the shaded RGBA.
 */
export interface Compositor {
  /** Premultiplied RGBA accumulator (starts transparent black). */
  color: Node<"vec4">;
  /** Nearest hit depth so far in clip space (1.0 = far plane / no hit). */
  hitDepth: Node<"float">;
  /**
   * Shade one hit through the injected backend, over-composite it
   * front-to-back into the premultiplied accumulator, and track the nearest
   * clip-space depth. Returns the traversal stop flag: true once the
   * accumulated opacity has saturated (≥ 1 − ε).
   *
   * Frames: `inputs.point`, `inputs.normal` and `inputs.viewDir` are
   * box-local — the intersector's ray.at(t) and the box-local direction to
   * the camera. The backend owns the box → view mapping and the lighting
   * read; this method reads the backend's `shadeCore` exactly ONCE per hit.
   */
  apply(inputs: HitShadingInputs, values: ChannelValues): Node<"bool">;
}

/**
 * Composite one shaded hit into the premultiplied front-to-back accumulator
 * and track the nearest clip-space depth. Front-to-back, so the hit
 * contributes α·(1−A_acc) against the accumulated alpha *before* its own
 * update. Returns the stop flag: true once accumulated opacity saturates
 * (≥ 1 − ε), so opaque materials end the traversal at the first root and
 * translucent ones early-out mid-DFS.
 *
 * Frames: `hitDepth` and `hitClipDepth` are clip space (the caller maps the
 * box-local hit point via `P·V·M`); `color`/`hitColor` are frame-free.
 */
export function compositeHit(
  color: Node<"vec4">,
  hitDepth: Node<"float">,
  hitClipDepth: Node<"float">,
  hitColor: Node<"vec4">,
): Node<"bool"> {
  // premultiplied over-compositing, front-to-back: the hit contributes
  // α·(1−A_acc) against the accumulated alpha
  const w = hitColor.a.mul(color.a.oneMinus());
  color.rgb.addAssign(hitColor.rgb.mul(w));
  color.a.addAssign(w);

  hitDepth.assign(hitDepth.min(hitClipDepth));

  // stop flag: accumulated opacity saturated (≥ 1 - ε)
  const epsilon = 1.0 - 1e-2;
  return color.a.greaterThanEqual(epsilon) as Node<"bool">;
}

/**
 * Finalize the fragment: write the nearest hit depth to the built-in depth
 * output and convert the premultiplied accumulator to straight alpha for the
 * material's normal transparent blending.
 *
 * The depth write overwrites the default positionView-based depth (setupDepth
 * runs before the color node, so this later assignment wins); `toStack` is
 * required because bare assigns at Fn top level are not emitted.
 */
export function finalizeFragment(
  color: Node<"vec4">,
  hitDepth: Node<"float">,
): Node<"vec4"> {
  depth.assign(hitDepth).toStack();

  const outA = color.a;
  const outRGB = color.rgb.div(outA.max(1e-4));
  return vec4(outRGB, outA) as Node<"vec4">;
}

/**
 * Build the shared compositor: the premultiplied accumulator, the nearest-hit
 * depth, and the injected per-hit shading. `apply` takes the box-local hit
 * geometry and the backend's channel values, calls `shadeCore` once, maps the
 * hit to clip space, and composites.
 */
export function makeCompositor(shading: PreparedShading): Compositor {
  const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();
  // fragment depth of the nearest hit so far (1.0 = far plane / no hit);
  // written to the built-in depth output so scene depth (wireframes etc.)
  // occludes the surface at the hit point, not at the box face
  const hitDepth = float(1.0).toVar();

  return {
    color,
    hitDepth,
    apply(inputs, values) {
      const hitColor = shading.shadeCore(inputs, values);
      const clipPos = cameraProjectionMatrix
        .mul(cameraViewMatrix)
        .mul(modelWorldMatrix)
        .mul(vec4(inputs.point, 1.0));
      return compositeHit(color, hitDepth, clipPos.z.div(clipPos.w), hitColor);
    },
  };
}

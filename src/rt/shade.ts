import {
  cameraProjectionMatrix,
  cameraViewMatrix,
  depth,
  float,
  modelWorldMatrix,
  vec4,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { Vec3Node } from "./types";

/**
 * The generic hit pipeline state: ONE premultiplied front-to-back accumulator
 * and the nearest-hit depth. Construct inside the caller's Fn body (the
 * accumulator vars are single-declaration `.toVar()`s — invariant 3).
 *
 * This compositor knows nothing about lighting: the per-hit shading lives
 * behind the injected `ShadingBackend` (see `rt/shading/`) and is evaluated by
 * the caller. `composite` only maps the hit to clip space and composites.
 */
export interface Compositor {
  /** Premultiplied RGBA accumulator (starts transparent black). */
  color: Node<"vec4">;
  /** Nearest hit depth so far in clip space (1.0 = far plane / no hit). */
  hitDepth: Node<"float">;
  /**
   * Composite one shaded hit into the premultiplied accumulator, update the
   * nearest clip-space depth, and return the traversal stop flag (true once
   * accumulated opacity saturates, ≥ 1 − ε).
   *
   * Called for the contributing surface inside its dispatch branch: the
   * backend evaluates lighting in a real WGSL function (function-local
   * state), so a branch-scoped call is safe.
   */
  composite(point: Vec3Node, hitColor: Node<"vec4">): Node<"bool">;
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
 * Build the shared compositor: the premultiplied accumulator and the
 * nearest-hit depth. `composite` maps a box-local hit point to clip space and
 * over-composites the caller-provided hit RGBA.
 */
export function makeCompositor(): Compositor {
  const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();
  // fragment depth of the nearest hit so far (1.0 = far plane / no hit);
  // written to the built-in depth output so scene depth (wireframes etc.)
  // occludes the surface at the hit point, not at the box face
  const hitDepth = float(1.0).toVar();

  return {
    color,
    hitDepth,
    composite(point, hitColor) {
      const clipPos = cameraProjectionMatrix
        .mul(cameraViewMatrix)
        .mul(modelWorldMatrix)
        .mul(vec4(point, 1.0));
      return compositeHit(color, hitDepth, clipPos.z.div(clipPos.w), hitColor);
    },
  };
}

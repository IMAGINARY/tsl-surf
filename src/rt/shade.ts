import {
  cameraProjectionMatrix,
  cameraViewMatrix,
  float,
  modelWorldMatrix,
  vec4,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { accumulateLighting } from "./lights";
import type { MaterialParams } from "./material";
import { faceForwardNormal } from "./normal";
import type { Vec3Node } from "./types";

/**
 * Per-hit shading + premultiplied over-compositing + depth tracking.
 * Construct inside the caller's Fn body: the returned `onHit` assigns the
 * shared `color`/`hitDepth` vars (AGENTS.md invariant 3).
 */
export interface HitShader {
  /**
   * Shade one accepted root and over-composite it into the premultiplied
   * accumulator; track the nearest clip-space depth.
   */
  onHit(point: Vec3Node): void;
  /** Premultiplied RGBA accumulator (starts transparent black). */
  color: Node<"vec4">;
  /** Nearest hit depth so far in clip space (1.0 = far plane / no hit). */
  hitDepth: Node<"float">;
}

/**
 * Build the hit shader for one surface fragment. `evalGrad` supplies the
 * expression gradient at a box-local point (the deliberate missing 1/zoom
 * chain-rule factor is a uniform scale that cancels under normalization —
 * AGENTS.md invariant 5).
 */
export function makeHitShader(
  material: MaterialParams,
  viewDir: Vec3Node,
  localToWorldDir: Node<"mat3">,
  evalGrad: (point: Vec3Node) => Vec3Node,
): HitShader {
  const alpha = material.alpha;

  // over-composite one shaded intersection into the premultiplied color var
  const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();
  // fragment depth of the nearest hit so far (1.0 = far plane / no hit);
  // written to the built-in depth output so scene depth (wireframes etc.)
  // occludes the surface at the hit point, not at the box face
  const hitDepth = float(1.0).toVar();

  const onHit = (point: Vec3Node): void => {
    const worldGrad = localToWorldDir.mul(evalGrad(point)).normalize();
    const normal = faceForwardNormal(worldGrad, viewDir);
    const shade = accumulateLighting(material, normal, viewDir);
    const oneMinusA = alpha.oneMinus();
    color.assign(
      vec4(
        color.rgb.mul(oneMinusA).add(shade.mul(alpha)),
        color.a.mul(oneMinusA).add(alpha),
      ),
    );
    // clip-space depth of this hit: P · V · M · point
    const clipPos = cameraProjectionMatrix
      .mul(cameraViewMatrix)
      .mul(modelWorldMatrix)
      .mul(vec4(point, 1.0));
    hitDepth.assign(hitDepth.min(clipPos.z.div(clipPos.w)));
  };

  return { onHit, color, hitDepth };
}

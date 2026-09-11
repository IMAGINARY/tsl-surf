import {
  cameraProjectionMatrix,
  cameraViewMatrix,
  float,
  modelWorldMatrix,
  select,
  vec4,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { AmbientLight, DirectionalLight } from "three";
import { buildLightsNode } from "./lights";
import type { MaterialParams } from "./material";
import { faceForwardNormal } from "./normal";
import type { NormalizedVec3Node, Vec3Node } from "./types";
import type { TSLNode } from "../expression/compile-tsl";

/**
 * Per-hit shading + premultiplied over-compositing + depth tracking.
 * Construct inside the caller's Fn body: the returned `onHit` assigns the
 * shared `color`/`hitDepth` vars (AGENTS.md invariant 3).
 */
export interface HitShader {
  /**
   * Shade one accepted root and over-composite it front-to-back into the
   * premultiplied accumulator; track the nearest clip-space depth. Returns
   * the traversal stop flag: true once the accumulated opacity has
   * saturated (≥ 1 − ε), false while more roots could still contribute.
   */
  onHit(point: Vec3Node): Node<"bool">;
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
  viewDir: NormalizedVec3Node,
  localToWorldDir: Node<"mat3">,
  evalGrad: (point: Vec3Node) => Vec3Node,
  sceneLights: DirectionalLight[],
  ambient?: AmbientLight,
): HitShader {
  // Build the stock lighting once (its internal accumulators are single-
  // declaration .toVar()s). Per-hit geometry AND the per-side material flow
  // in through the mutable override vars, assigned below before each read.
  const lighting = buildLightsNode(sceneLights, ambient);

  // over-composite one shaded intersection into the premultiplied color var
  const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();
  // fragment depth of the nearest hit so far (1.0 = far plane / no hit);
  // written to the built-in depth output so scene depth (wireframes etc.)
  // occludes the surface at the hit point, not at the box face
  const hitDepth = float(1.0).toVar();

  const onHit = (point: Vec3Node): Node<"bool"> => {
    const worldGrad = localToWorldDir.mul(evalGrad(point)).normalize();
    // Side test on the PRE-flip gradient: front = the side whose outward
    // normal (∇F) faces the approaching ray. The face-forward flip below
    // still orients the lighting normal; only the material pick uses the
    // pre-flip sign.
    const isFront = worldGrad.dot(viewDir).greaterThanEqual(0);
    // per-side opacity: the compositing weight uses the hit's side alpha
    const alphaHit = select(isFront, material.alpha, material.backAlpha);
    lighting.diffuse.assign(
      select(isFront, material.diffuseColor, material.backDiffuseColor),
    );
    lighting.specular.assign(select(isFront, material.f0, material.backF0));
    lighting.roughness.assign(
      select(isFront, material.roughness, material.backRoughness),
    );
    // the stock lighting model runs in view space: convert the world-space
    // gradient normal, and derive the view-space view direction from the
    // hit's view-space position
    const worldNormal = faceForwardNormal(worldGrad, viewDir);
    lighting.normalView.assign(
      cameraViewMatrix.transformDirection(worldNormal).normalize(),
    );
    const viewPos = cameraViewMatrix.mul(
      modelWorldMatrix.mul(vec4(point, 1.0)),
    );
    lighting.viewDirView.assign(viewPos.xyz.negate().normalize());
    const w = alphaHit.mul(color.a.oneMinus());
    color.rgb.addAssign(lighting.shade.mul(w));
    color.a.addAssign(w);
    // clip-space depth of this hit: P · V · M · point
    const clipPos = cameraProjectionMatrix
      .mul(cameraViewMatrix)
      .mul(modelWorldMatrix)
      .mul(vec4(point, 1.0));
    hitDepth.assign(hitDepth.min(clipPos.z.div(clipPos.w)));
    // stop flag: accumulated opacity saturated (≥ 1 - ε). Opaque
    // materials (α ≥ 1 - ε) saturate on the first hit, so the old
    // "opaque stops at first root" behaviour falls out for free.
    const epsilon = 1.0 - 1e-2;
    return color.a.greaterThanEqual(epsilon);
  };

  return { onHit, color, hitDepth };
}

/**
 * Multi-surface hit shading: ONE premultiplied front-to-back accumulator and
 * ONE shared stock lighting evaluation — the lighting context cannot be
 * evaluated twice per fragment: re-reading `shade` re-emits its internal
 * accumulator resets, so a second read returns black (verified in generated
 * WGSL: the final outgoingLight sum reads post-reset accumulators). A single
 * `buildLightsNode` is essential for the same reason (`lights()` carries
 * renderer-global state).
 *
 * So the per-surface dispatch must NOT wrap the shade. Instead, per accepted
 * root the hit's geometry and BOTH material sides are computed per surface
 * (pure value math), then `select(contributor == i, …)` folds them into one
 * input set — value-level, no control flow — and ONE lighting evaluation
 * shades the hit. The gradient/normal per surface is selected the same way.
 * Cost: K gradient evaluations + one PBR per accepted root.
 */
export interface CompositeHitShader {
  /** Premultiplied RGBA accumulator (starts transparent black). */
  color: Node<"vec4">;
  /** Nearest hit depth so far in clip space (1.0 = far plane / no hit). */
  hitDepth: Node<"float">;
  /**
   * The onHit for the union: `point` is the hit, `surfaceIndex` the
   * contributing surface as a RUNTIME TSL float (the finder's contributor
   * var). All per-surface inputs are folded by it via select() — no
   * branch-local emissions, so the single lighting evaluation stays valid.
   */
  onHit(point: Vec3Node, surfaceIndex: TSLNode): Node<"bool">;
  /** Register a surface (call in surface order, once per surface). */
  prepareSurface(
    material: MaterialParams,
    evalGrad: (point: Vec3Node) => Vec3Node,
  ): void;
}

export function makeCompositeHitShader(
  viewDir: NormalizedVec3Node,
  localToWorldDir: Node<"mat3">,
  sceneLights: DirectionalLight[],
  ambient?: AmbientLight,
): CompositeHitShader {
  const lighting = buildLightsNode(sceneLights, ambient);

  const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();
  const hitDepth = float(1.0).toVar();

  interface Prepared {
    material: MaterialParams;
    evalGrad: (point: Vec3Node) => Vec3Node;
  }
  const prepared: Prepared[] = [];

  return {
    color,
    hitDepth,
    prepareSurface(material, evalGrad) {
      prepared.push({ material, evalGrad });
    },
    onHit(point, surfaceIndex) {
      // Fold the per-surface inputs into one set by surfaceIndex. The first
      // surface initializes, each later one select()s over it — value-level
      // picks, no dynamic indexing (invariant 2).
      let worldGrad: Vec3Node | null = null;
      let diffuse: Node<"vec3"> | null = null;
      let specular: Node<"vec3"> | null = null;
      let roughness: Node<"float"> | null = null;
      let alphaHit: Node<"float"> | null = null;
      for (let i = 0; i < prepared.length; i++) {
        const { material, evalGrad } = prepared[i];
        const g = localToWorldDir.mul(evalGrad(point)).normalize();
        // Side test on the PRE-flip gradient: front = the side whose outward
        // normal (∇F) faces the approaching ray. The face-forward flip below
        // still orients the lighting normal; only the material pick uses the
        // pre-flip sign.
        const isFront = g.dot(viewDir).greaterThanEqual(0);
        const d = select(
          isFront,
          material.diffuseColor,
          material.backDiffuseColor,
        );
        const sp = select(isFront, material.f0, material.backF0);
        const r = select(isFront, material.roughness, material.backRoughness);
        const a = select(isFront, material.alpha, material.backAlpha);
        if (i === 0) {
          worldGrad = g;
          diffuse = d;
          specular = sp;
          roughness = r;
          alphaHit = a;
        } else {
          const pick = surfaceIndex.equal(float(i));
          worldGrad = select(pick, g, worldGrad) as Vec3Node;
          diffuse = select(pick, d, diffuse) as Node<"vec3">;
          specular = select(pick, sp, specular) as Node<"vec3">;
          roughness = select(pick, r, roughness) as Node<"float">;
          alphaHit = select(pick, a, alphaHit) as Node<"float">;
        }
      }

      // ONE lighting evaluation with the folded inputs.
      lighting.diffuse.assign(diffuse!);
      lighting.specular.assign(specular!);
      lighting.roughness.assign(roughness!);
      const worldNormal = faceForwardNormal(worldGrad!, viewDir);
      lighting.normalView.assign(
        cameraViewMatrix.transformDirection(worldNormal).normalize(),
      );
      const viewPos = cameraViewMatrix.mul(
        modelWorldMatrix.mul(vec4(point, 1.0)),
      );
      lighting.viewDirView.assign(viewPos.xyz.negate().normalize());

      const w = alphaHit!.mul(color.a.oneMinus());
      color.rgb.addAssign(lighting.shade.mul(w));
      color.a.addAssign(w);
      const clipPos = cameraProjectionMatrix
        .mul(cameraViewMatrix)
        .mul(modelWorldMatrix)
        .mul(vec4(point, 1.0));
      hitDepth.assign(hitDepth.min(clipPos.z.div(clipPos.w)));
      // stop flag: accumulated opacity saturated (≥ 1 - ε)
      const epsilon = 1.0 - 1e-2;
      return color.a.greaterThanEqual(epsilon);
    },
  };
}

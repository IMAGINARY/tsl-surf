import {
  cameraProjectionMatrix,
  cameraViewMatrix,
  depth,
  float,
  modelWorldMatrix,
  select,
  vec3,
  vec4,
} from "three/tsl";
import {
  lights,
  lightingContext,
  overrideNodes,
  normalView,
  positionViewDirection,
} from "three/tsl";
// The material property nodes must be the SAME node instances that
// PhysicalLightingModel reads internally, or overrideNodes (keyed by node
// identity) silently misses. Importing them from the source module
// (`three/src/nodes/core/PropertyNode.js`) yields a DIFFERENT instance than
// the one bundled into three/webgpu's PhysicalLightingModel (vite pre-bundle
// chunk split), so the override never applies and the property stays a
// zero-initialized WGSL global → black. The TSL namespace object (exported by
// three/webgpu, missing from @types/three) carries the canonical instances
// shared with the lighting model.
import { TSL, PhysicalLightingModel } from "three/webgpu";
import type { AmbientLight, DirectionalLight } from "three";
import type Node from "three/src/nodes/core/Node.js";
import type { MaterialParams } from "./material";
import type { NormalizedVec3Node, Vec3Node } from "./types";

const { diffuseContribution, specularColorBlended } = TSL as unknown as {
  diffuseContribution: Node<"vec3">;
  specularColorBlended: Node<"color">;
};
const { roughness } = TSL as unknown as { roughness: Node<"float"> };

/** A directional light defined in world space (direction points toward the light). */
export interface DirLight {
  dir: [number, number, number];
  color: [number, number, number];
}

/**
 * Default three-point rig, expressed in world space. `renderer.ts` turns each
 * entry into a real `DirectionalLight` (direction = position → origin); the
 * gizmo in main.ts moves those lights (value-level change, no rebuild).
 */
export const DEFAULT_LIGHTS: DirLight[] = [
  { dir: [-0.55, 0.75, -0.45], color: [1.9, 1.75, 1.5] }, // key (warm, front-upper-left)
  { dir: [0.7, 0.1, -0.55], color: [0.22, 0.28, 0.45] }, // fill (dim cool)
  { dir: [0.15, 0.55, 0.9], color: [0.9, 0.95, 1.2] }, // rim (hard, high-behind)
];

export const AMBIENT: [number, number, number] = [0.05, 0.055, 0.07];

/**
 * Per-hit PBR lighting from the stock pipeline: the scene's
 * `DirectionalLight`s evaluated by `PhysicalLightingModel`.
 *
 * The stock model runs in **view space** and reads per-fragment globals that
 * the vertex pipeline normally bakes (`normalView`, `positionViewDirection`)
 * plus the material property nodes (`diffuseContribution`,
 * `specularColorBlended`, `roughness`). We supply all of them per-hit via
 * `overrideNodes`, so the ray-traced hit — geometry AND the per-side material
 * — drives the shading instead of the proxy box's vertex varyings.
 * `PhysicalLightingModel` is constructed with all optional features off (no
 * clearcoat/sheen/…), so `direct()` reads only the overridden globals;
 * ambient comes from the scene's AmbientLight via the model's indirect term.
 *
 * Light positions/colors are read live from the `DirectionalLight` objects,
 * so gizmo edits are value-level (no shader rebuild).
 *
 * Build ONCE per fragment scope (AGENTS.md invariant 3): the lighting
 * context's internal accumulators (directDiffuse/…) are `.toVar()`s that
 * must be declared a single time, and `lights()` carries renderer-global
 * state — a second build aliases the first.
 */
export interface HitLighting {
  /** Outgoing light for the current var values — read ONCE per hit. */
  shade: Node<"vec3">;
  /** Per-hit view-space unit normal — assign before reading `shade`. */
  normalView: Node<"vec3">;
  /** Per-hit view-space unit view direction — assign before reading `shade`. */
  viewDirView: Node<"vec3">;
  /** Per-hit diffuse albedo — assign before reading `shade`. */
  diffuse: Node<"vec3">;
  /** Per-hit specular reflectance (F0) — assign before reading `shade`. */
  specular: Node<"vec3">;
  /** Per-hit roughness — assign before reading `shade`. */
  roughness: Node<"float">;
}

export function buildLightsNode(
  sceneLights: DirectionalLight[],
  ambient?: AmbientLight,
): HitLighting {
  // Mutable per-hit inputs, assigned before each `shade` read. Geometry in
  // view space, material values as straight quantities — the caller selects
  // front vs back per hit.
  const normalViewVar = vec3(0, 0, 1).toVar();
  const viewDirVar = vec3(0, 0, 1).toVar();
  const diffuseVar = vec3(0).toVar();
  const specularVar = vec3(0).toVar();
  const roughnessVar = float(0.5).toVar();

  const model = new PhysicalLightingModel();
  // Include the ambient light: its AmbientLightNode adds the fill irradiance
  // (`context.irradiance`) that feeds the model's indirect diffuse term.
  // Omitting it leaves the ray-traced surface darker than a mesh lit by the
  // same rig (the mesh's material picks the ambient up from the scene).
  const rig = ambient ? [...sceneLights, ambient] : sceneLights;
  const lighting = lightingContext(lights(rig), model);
  // overrideNodes(overrides, flowNode) wraps the lights flow node, mapping
  // each per-vertex global to our mutable per-hit var. The overrides apply
  // while the wrapped node compiles, so each `shade` evaluation reads the
  // current var values. Cast: OverrideContextNode isn't typed as vec3.
  const shade = overrideNodes(
    [
      [normalView, normalViewVar],
      [positionViewDirection, viewDirVar],
      [diffuseContribution, diffuseVar],
      [specularColorBlended, specularVar],
      [roughness, roughnessVar],
    ],
    lighting,
  ) as unknown as Node<"vec3">;

  return {
    shade,
    normalView: normalViewVar,
    viewDirView: viewDirVar,
    diffuse: diffuseVar,
    specular: specularVar,
    roughness: roughnessVar,
  };
}

/**
 * Surface normal from the expression gradient, oriented to face the viewer so
 * that whichever side of the surface a ray strikes is lit consistently.
 *
 * `gradient` may be box-local or world space — only its direction matters.
 */
function faceForwardNormal(
  gradient: Vec3Node,
  viewDir: NormalizedVec3Node,
): Node<"vec3"> {
  const n = gradient.normalize();
  // Flip when pointing away from the camera (n·v < 0).
  const s = n.dot(viewDir).sign();
  return n.mul(s);
}

/**
 * Everything one surface contributes to shading a hit, as pure value math —
 * safe to emit inside a control-flow branch (the intersector's per-surface
 * dispatch). The single stock lighting read happens AFTER the dispatch in
 * `composite`, because the lighting context cannot be evaluated twice per
 * fragment: re-reading `shade` re-emits its internal accumulator resets, so
 * a branch-local first read would leave later branches reading post-reset
 * (zero) accumulators → black surface (verified in generated WGSL).
 */
export interface ShadeInput {
  /** World-space unit gradient at the hit (pre-face-flip). */
  worldGrad: Vec3Node;
  /** The hit's side-selected diffuse albedo. */
  diffuse: Node<"vec3">;
  /** The hit's side-selected specular reflectance (F0). */
  specular: Node<"vec3">;
  /** The hit's side-selected roughness. */
  roughness: Node<"float">;
  /** The hit's side-selected opacity — the compositing weight source. */
  alpha: Node<"float">;
}

export interface SurfaceShade {
  /**
   * Compute this surface's shading inputs at `point` (box-local). Pure value
   * math: one evalGrad call + the front/back material select. Branch-safe.
   */
  fold(point: Vec3Node): ShadeInput;
}

/**
 * Per-surface shade factory: binds the surface's material and gradient
 * evaluator to the shared shading geometry (view direction, box→world
 * direction map). Front/back sides are gradient-oriented: front = the side
 * whose outward normal is ∇F; the side test runs on the PRE-flip gradient
 * (`faceForwardNormal` still orients the lighting normal; only the material
 * pick uses the sign).
 */
export function makeSurfaceShade(
  material: MaterialParams,
  evalGrad: (point: Vec3Node) => Vec3Node,
  viewDir: NormalizedVec3Node,
  localToWorldDir: Node<"mat3">,
): SurfaceShade {
  return {
    fold(point) {
      const worldGrad = localToWorldDir
        .mul(evalGrad(point))
        .normalize() as Vec3Node;
      const isFront = worldGrad.dot(viewDir).greaterThanEqual(0);
      return {
        worldGrad,
        diffuse: select(
          isFront,
          material.diffuseColor,
          material.backDiffuseColor,
        ) as Node<"vec3">,
        specular: select(isFront, material.f0, material.backF0) as Node<"vec3">,
        roughness: select(
          isFront,
          material.roughness,
          material.backRoughness,
        ) as Node<"float">,
        alpha: select(
          isFront,
          material.alpha,
          material.backAlpha,
        ) as Node<"float">,
      };
    },
  };
}

/**
 * The shared hit pipeline state: ONE premultiplied front-to-back accumulator
 * and ONE stock lighting evaluation per hit. Construct inside the caller's
 * Fn body (the accumulator vars and the lighting context's internal
 * accumulators are single-declaration `.toVar()`s — invariant 3).
 */
export interface Compositor {
  /** Premultiplied RGBA accumulator (starts transparent black). */
  color: Node<"vec4">;
  /** Nearest hit depth so far in clip space (1.0 = far plane / no hit). */
  hitDepth: Node<"float">;
  /**
   * Shade one hit with the given (side-selected) inputs, over-composite it
   * front-to-back into the premultiplied accumulator, and track the nearest
   * clip-space depth. Returns the traversal stop flag: true once the
   * accumulated opacity has saturated (≥ 1 − ε) — opaque materials saturate
   * on the first hit, translucent ones early-out mid-DFS.
   *
   * Reads `lighting.shade` — the stock lighting context — exactly ONCE.
   * Each read re-emits the context's accumulator resets and sums the current
   * override-var values, so one call per hit is exactly one lighting
   * evaluation per hit. Call it OUTSIDE any per-surface dispatch branch: a
   * branch-scoped read leaves later branches reading stale accumulators
   * (black surface — verified in generated WGSL).
   */
  apply(point: Vec3Node, input: ShadeInput): Node<"bool">;
}

/**
 * The surface point and its face-forwarded unit normal at a hit — the
 * geometry half of shading, independent of lighting. `point` is box-local
 * (ray.at(t)); `worldNormal` is oriented toward the viewer so whichever side
 * a ray strikes is lit consistently.
 */
export interface HitGeometry {
  point: Vec3Node;
  worldNormal: Node<"vec3">;
}

/**
 * Point + normal for one hit. Pure value math (no `.toVar()`): safe to call
 * inside a control-flow branch.
 */
export function surfacePointNormal(
  point: Vec3Node,
  input: ShadeInput,
  viewDir: NormalizedVec3Node,
): HitGeometry {
  return {
    point,
    worldNormal: faceForwardNormal(input.worldGrad, viewDir),
  };
}

/**
 * ONE stock-lighting evaluation from the hit geometry, the lights (already
 * bound in `lighting`) and the side-selected material params. The stock
 * model runs in view space, so this converts the world-space normal and
 * derives the view direction from the hit's view-space position, assigns the
 * `overrideNodes` vars, then reads `lighting.shade`; returns the hit's RGBA
 * (shaded rgb + the hit's side-selected alpha).
 *
 * The read re-emits the context's accumulator resets and sums the current
 * var values, so call this exactly ONCE per hit and OUTSIDE any per-surface
 * dispatch branch (see the Compositor doc / AGENTS.md).
 */
export function shadeHit(
  lighting: HitLighting,
  geometry: HitGeometry,
  input: ShadeInput,
): Node<"vec4"> {
  const viewPos = cameraViewMatrix.mul(
    modelWorldMatrix.mul(vec4(geometry.point, 1.0)),
  );
  lighting.normalView.assign(
    cameraViewMatrix.transformDirection(geometry.worldNormal).normalize(),
  );
  lighting.viewDirView.assign(viewPos.xyz.negate().normalize());
  lighting.diffuse.assign(input.diffuse);
  lighting.specular.assign(input.specular);
  lighting.roughness.assign(input.roughness);
  const shaded = lighting.shade.toVar() as Node<"vec3">;
  return vec4(shaded, input.alpha) as Node<"vec4">;
}

/**
 * Composite one shaded hit into the premultiplied front-to-back accumulator
 * and track the nearest clip-space depth. Front-to-back, so the hit
 * contributes α·(1−A_acc) against the accumulated alpha *before* its own
 * update. Returns the stop flag: true once accumulated opacity saturates
 * (≥ 1 − ε), so opaque materials end the traversal at the first root and
 * translucent ones early-out mid-DFS.
 */
export function compositeHit(
  color: Node<"vec4">,
  hitDepth: Node<"float">,
  point: Vec3Node,
  hitColor: Node<"vec4">,
): Node<"bool"> {
  // premultiplied over-compositing, front-to-back: the hit contributes
  // α·(1−A_acc) against the accumulated alpha
  const w = hitColor.a.mul(color.a.oneMinus());
  color.rgb.addAssign(hitColor.rgb.mul(w));
  color.a.addAssign(w);

  // clip-space depth of this hit: P · V · M · point
  const clipPos = cameraProjectionMatrix
    .mul(cameraViewMatrix)
    .mul(modelWorldMatrix)
    .mul(vec4(point, 1.0));
  hitDepth.assign(hitDepth.min(clipPos.z.div(clipPos.w)));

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

export function makeCompositor(
  viewDir: NormalizedVec3Node,
  sceneLights: DirectionalLight[],
  ambient?: AmbientLight,
): Compositor {
  const lighting = buildLightsNode(sceneLights, ambient);

  const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();
  // fragment depth of the nearest hit so far (1.0 = far plane / no hit);
  // written to the built-in depth output so scene depth (wireframes etc.)
  // occludes the surface at the hit point, not at the box face
  const hitDepth = float(1.0).toVar();

  return {
    color,
    hitDepth,
    // point/normal → lighting → compositing, in that order. The single stock
    // lighting read lives in `shadeHit`; this method runs dispatch-free (the
    // intersector's `onRoot`), so exactly one evaluation happens per hit.
    apply(point, input) {
      const geometry = surfacePointNormal(point, input, viewDir);
      const hitColor = shadeHit(lighting, geometry, input);
      return compositeHit(color, hitDepth, geometry.point, hitColor);
    },
  };
}

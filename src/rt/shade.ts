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
import { localPointToView, localVectorToView } from "./transform";
import type { AmbientLight, DirectionalLight } from "three";
import type Node from "three/src/nodes/core/Node.js";
import type { SurfaceStandardMaterialProperties } from "./material";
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
 * The stock lighting context's coordinate slots and its single read: the
 * scene's `DirectionalLight`s evaluated by `PhysicalLightingModel`, with the
 * per-fragment globals the vertex pipeline normally bakes (`normalView`,
 * `positionViewDirection`) supplied per-hit via `overrideNodes`. The
 * coordinate values are view-space (the stock model's frame); the assign
 * targets live in `LightingMaterial` and the read output is frame-free.
 * `PhysicalLightingModel` is constructed with all optional features off (no
 * clearcoat/sheen/…), so `direct()` reads only the overridden globals;
 * ambient comes from the scene's `AmbientLight` via the model's indirect
 * term. Light positions/colors are read live from the `DirectionalLight`
 * objects, so gizmo edits are value-level (no rebuild).
 *
 * Build ONCE per fragment scope (AGENTS.md invariant 3): the lighting
 * context's internal accumulators (directDiffuse/…) are `.toVar()`s declared
 * a single time, and `lights()` carries renderer-global state — a second
 * build aliases the first.
 */
export interface HitLighting {
  /** Outgoing light for the current var values — read ONCE per hit. */
  shade: Node<"vec3">;
  /** Per-hit unit surface normal, view space — assign before reading `shade`. */
  normal: Node<"vec3">;
  /** Per-hit unit view direction, view space — assign before reading `shade`. */
  viewDir: Node<"vec3">;
}

/** Frame-free assign targets of the stock material property nodes. */
export interface LightingMaterial {
  /** Per-hit diffuse albedo — assign before reading `HitLighting.shade`. */
  diffuse: Node<"vec3">;
  /** Per-hit specular reflectance (F0) — assign before reading `shade`. */
  specular: Node<"vec3">;
  /** Per-hit roughness — assign before reading `shade`. */
  roughness: Node<"float">;
}

/** `buildLightsNode` result: one stock lighting context and its material slots. */
export interface StockLighting {
  lighting: HitLighting;
  material: LightingMaterial;
}

export function buildLightsNode(
  sceneLights: DirectionalLight[],
  ambient?: AmbientLight,
): StockLighting {
  // Mutable per-hit inputs, assigned before each `shade` read. Geometry in
  // view space, material values as straight quantities — the caller selects
  // front vs back per hit.
  const normalVar = vec3(0, 0, 1).toVar();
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
      [normalView, normalVar],
      [positionViewDirection, viewDirVar],
      [diffuseContribution, diffuseVar],
      [specularColorBlended, specularVar],
      [roughness, roughnessVar],
    ],
    lighting,
  ) as unknown as Node<"vec3">;

  return {
    lighting: {
      shade,
      normal: normalVar,
      viewDir: viewDirVar,
    },
    material: {
      diffuse: diffuseVar,
      specular: specularVar,
      roughness: roughnessVar,
    },
  };
}

/**
 * Orient a unit surface normal to face the viewer so that whichever side of
 * the surface a ray strikes is lit consistently.
 *
 * `gradient` must already be unit length and in the same frame as `viewDir`
 * (any one — only their directions matter); the returned unit normal is in
 * that same frame. Only the sign of `gradient·viewDir` is used, and the
 * caller already derived the front/back side from that same dot — so the
 * normalize/side work is not repeated here.
 */
function faceForwardNormal(
  gradient: NormalizedVec3Node,
  viewDir: NormalizedVec3Node,
): Node<"vec3"> {
  // Flip when pointing away from the camera (gradient·viewDir < 0).
  const s = gradient.dot(viewDir).sign();
  return gradient.mul(s);
}

/**
 * The side-selected material values for a hit: the front/back uniform sets
 * picked value-level by the gradient-side sign test. Front/back sides are
 * gradient-oriented: front = the side whose outward normal is ∇F; the test
 * runs on the PRE-flip gradient (`faceForwardNormal` still orients the
 * lighting normal; only the material pick uses the sign).
 *
 * Pure value math (no control flow, no dynamic indexing), so it is safe to
 * emit inside the intersector's per-surface dispatch and select()ed across
 * surfaces when the contributor is picked.
 */
export function selectMaterial(
  front: SurfaceStandardMaterialProperties,
  back: SurfaceStandardMaterialProperties,
  isFront: Node<"bool">,
): {
  diffuse: Node<"vec3">;
  specular: Node<"vec3">;
  roughness: Node<"float">;
  alpha: Node<"float">;
} {
  return {
    diffuse: select(
      isFront,
      front.diffuseColor,
      back.diffuseColor,
    ) as Node<"vec3">,
    specular: select(isFront, front.f0, back.f0) as Node<"vec3">,
    roughness: select(
      isFront,
      front.roughness,
      back.roughness,
    ) as Node<"float">,
    alpha: select(isFront, front.alpha, back.alpha) as Node<"float">,
  };
}

/**
 * Per-hit values resolved by the caller's contributor dispatch: the unit
 * box-local gradient plus the side-selected material. Consumed by
 * `Compositor.apply` and handed over as the `onRoot` bundle. `alpha` is the
 * hit's side-selected opacity (feeds the premultiplied compositing weight).
 */
export interface ShadeValues {
  gradient: NormalizedVec3Node;
  diffuse: Node<"vec3">;
  specular: Node<"vec3">;
  roughness: Node<"float">;
  alpha: Node<"float">;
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
   * Frames: `point`, `shaded.gradient` and `viewDir` are box-local — the
   * intersector's ray.at(t) and the box-local direction to the camera.
   *
   * Reads `lighting.shade` — the stock lighting context — exactly ONCE.
   * Each read re-emits the context's accumulator resets and sums the current
   * override-var values, so one call per hit is exactly one lighting
   * evaluation per hit. Call it OUTSIDE any per-surface dispatch branch: a
   * branch-scoped read leaves later branches reading stale accumulators
   * (black surface — verified in generated WGSL).
   */
  apply(
    point: Vec3Node,
    shaded: ShadeValues,
    viewDir: NormalizedVec3Node,
  ): Node<"bool">;
}

/**
 * ONE stock-lighting evaluation from the view-space hit geometry, the lights
 * (already bound in `lighting`) and the side-selected material values.
 *
 * Frames (the stock model runs in view space):
 * - `lighting` must be in view space — the assigned `normal`/`viewDir` are
 *   read by `PhysicalLightingModel` as view-space quantities.
 * - `point`/`normal` must be in view space too: `point` is the view-space
 *   position (the view camera sits at the origin, so the view direction is
 *   `-normalize(point)`). The box → view map happens in `Compositor.apply`,
 *   outside this function.
 * - the material values are frame-free.
 *
 * Assigns the `overrideNodes` vars, then reads `lighting.shade`; returns the
 * hit's RGBA (shaded rgb + the hit's side-selected alpha).
 *
 * The read re-emits the context's accumulator resets and sums the current
 * var values, so call this exactly ONCE per hit and OUTSIDE any per-surface
 * dispatch branch (see the Compositor doc / AGENTS.md).
 */
export function shadeHit(
  lighting: HitLighting,
  point: Vec3Node,
  normal: Node<"vec3">,
  lightingMaterial: LightingMaterial,
  diffuse: Node<"vec3">,
  specular: Node<"vec3">,
  roughness: Node<"float">,
  alpha: Node<"float">,
): Node<"vec4"> {
  lighting.normal.assign(normal);
  lighting.viewDir.assign(point.negate().normalize());
  lightingMaterial.diffuse.assign(diffuse);
  lightingMaterial.specular.assign(specular);
  lightingMaterial.roughness.assign(roughness);
  const shaded = lighting.shade.toVar() as Node<"vec3">;
  return vec4(shaded, alpha) as Node<"vec4">;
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
 * depth, and the one stock lighting context. The lights are the scene's
 * world-space objects. `apply` takes box-local point/shaded/viewDir, maps the
 * hit geometry box → view inline, and computes the hit's clip-space depth.
 */
export function makeCompositor(
  sceneLights: DirectionalLight[],
  ambient?: AmbientLight,
): Compositor {
  const { lighting, material: lightingMaterial } = buildLightsNode(
    sceneLights,
    ambient,
  );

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
    apply(point, shaded, viewDir) {
      const normal = faceForwardNormal(shaded.gradient, viewDir);
      const viewPoint = localPointToView(point);
      const viewNormal = localVectorToView(normal).normalize();
      const hitColor = shadeHit(
        lighting,
        viewPoint,
        viewNormal,
        lightingMaterial,
        shaded.diffuse,
        shaded.specular,
        shaded.roughness,
        shaded.alpha,
      );
      const clipPos = cameraProjectionMatrix
        .mul(cameraViewMatrix)
        .mul(modelWorldMatrix)
        .mul(vec4(point, 1.0));
      return compositeHit(color, hitDepth, clipPos.z.div(clipPos.w), hitColor);
    },
  };
}

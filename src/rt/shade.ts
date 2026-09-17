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
 * Surface normal from the expression gradient, oriented to face the viewer so
 * that whichever side of the surface a ray strikes is lit consistently.
 *
 * `gradient` and `viewDir` must be in the same frame (any one — only their
 * directions matter); the returned unit normal is in that same frame.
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

/** The coordinate part of a surface's hit contribution, box-local. */
export interface ShadeGradient {
  /** Unit gradient at the hit (pre-face-flip), box-local. */
  gradient: Vec3Node;
}

/**
 * The frame-free material part of a surface's hit contribution. Colors,
 * roughness and opacity do not change with the geometric coordinate system,
 * so they are kept apart from `ShadeGradient`.
 */
export interface ShadeMaterial {
  /** The hit's side-selected diffuse albedo. */
  diffuse: Node<"vec3">;
  /** The hit's side-selected specular reflectance (F0). */
  specular: Node<"vec3">;
  /** The hit's side-selected roughness. */
  roughness: Node<"float">;
  /** The hit's side-selected opacity — the compositing weight source. */
  alpha: Node<"float">;
}

/**
 * Everything one surface contributes to shading a hit, as pure value math —
 * safe to emit inside a control-flow branch (the intersector's per-surface
 * dispatch). The single stock lighting read happens AFTER the dispatch, in
 * `Compositor.apply`, because the lighting context cannot be evaluated twice
 * per fragment: re-reading `shade` re-emits its internal accumulator resets,
 * so a branch-local first read would leave later branches reading post-reset
 * (zero) accumulators → black surface (verified in generated WGSL).
 *
 * Composite of the coordinate part (`geometry`, box-local — same frame as the
 * `fold` point) and the frame-free `material` part.
 */
export interface ShadeInput {
  geometry: ShadeGradient;
  material: ShadeMaterial;
}

export interface SurfaceShade {
  /**
   * Compute this surface's shading inputs at `point` (box-local). Pure value
   * math: one evalGrad call + the front/back material select. Branch-safe.
   * Returns `ShadeInput` in box-local space (same frame as `point`).
   */
  fold(point: Vec3Node): ShadeInput;
}

/**
 * Per-surface shade factory: binds the surface's material and box-local
 * gradient evaluator to the shared box-local view direction. Front/back sides
 * are gradient-oriented: front = the side whose outward normal is ∇F; the
 * side test runs on the PRE-flip gradient (`faceForwardNormal` still orients
 * the lighting normal; only the material pick uses the sign).
 *
 * Frames: `evalGrad` and `viewDir` are box-local, and `fold` takes/returns
 * box-local values. The side test's sign is invariant under the rigid box
 * transform, so the gradient is never world-mapped here.
 */
export function makeSurfaceShade(
  material: MaterialParams,
  evalGrad: (point: Vec3Node) => Vec3Node,
  viewDir: NormalizedVec3Node,
): SurfaceShade {
  return {
    fold(point) {
      const gradient = evalGrad(point).normalize() as Vec3Node;
      const isFront = gradient.dot(viewDir).greaterThanEqual(0);
      return {
        geometry: { gradient },
        material: {
          diffuse: select(
            isFront,
            material.diffuseColor,
            material.backDiffuseColor,
          ) as Node<"vec3">,
          specular: select(
            isFront,
            material.f0,
            material.backF0,
          ) as Node<"vec3">,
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
        },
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
   * Frames: `point`, `input` (coordinate part) and `viewDir` are box-local —
   * the intersector's ray.at(t) and the box-local direction to the camera.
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
    input: ShadeInput,
    viewDir: NormalizedVec3Node,
  ): Node<"bool">;
}

/**
 * The surface point and its face-forwarded unit normal at a hit — the
 * geometry half of shading, independent of lighting. Space-generic: `point`
 * and `normal` are in ONE common frame chosen by the producer (box-local in
 * the standard pipeline, where `point` is ray.at(t)). `normal` is oriented
 * toward the viewer so whichever side a ray strikes is lit consistently.
 */
export interface HitGeometry {
  point: Vec3Node;
  normal: Node<"vec3">;
}

/**
 * Point + normal for one hit. Pure value math (no `.toVar()`): safe to call
 * inside a control-flow branch.
 *
 * Frames: `point`, `gradient.gradient` and `viewDir` must be in the same
 * frame X; the returned `HitGeometry` is in X.
 */
export function surfacePointNormal(
  point: Vec3Node,
  gradient: ShadeGradient,
  viewDir: NormalizedVec3Node,
): HitGeometry {
  return {
    point,
    normal: faceForwardNormal(gradient.gradient, viewDir),
  };
}

/**
 * ONE stock-lighting evaluation from the view-space hit geometry, the lights
 * (already bound in `lighting`) and the side-selected material params.
 *
 * Frames (the stock model runs in view space):
 * - `lighting` must be in view space — the assigned `normal`/`viewDir` are
 *   read by `PhysicalLightingModel` as view-space quantities.
 * - `geometry` must be in view space too: `point` is the view-space position
 *   (the view camera sits at the origin, so the view direction is
 *   `-normalize(point)`). The box → view map happens in `Compositor.apply`,
 *   outside this function.
 * - `lightingMaterial`/`material` are frame-free.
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
  geometry: HitGeometry,
  lightingMaterial: LightingMaterial,
  material: ShadeMaterial,
): Node<"vec4"> {
  lighting.normal.assign(geometry.normal);
  lighting.viewDir.assign(geometry.point.negate().normalize());
  lightingMaterial.diffuse.assign(material.diffuse);
  lightingMaterial.specular.assign(material.specular);
  lightingMaterial.roughness.assign(material.roughness);
  const shaded = lighting.shade.toVar() as Node<"vec3">;
  return vec4(shaded, material.alpha) as Node<"vec4">;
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
 * world-space objects. `apply` takes box-local point/input/viewDir, maps the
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
    apply(point, input, viewDir) {
      const geometry = surfacePointNormal(point, input.geometry, viewDir);
      const viewPoint = localPointToView(geometry.point);
      const viewNormal = localVectorToView(geometry.normal).normalize();
      const hitColor = shadeHit(
        lighting,
        { point: viewPoint, normal: viewNormal },
        lightingMaterial,
        input.material,
      );
      const clipPos = cameraProjectionMatrix
        .mul(cameraViewMatrix)
        .mul(modelWorldMatrix)
        .mul(vec4(point, 1.0));
      return compositeHit(
        color,
        hitDepth,
        clipPos.z.div(clipPos.w),
        hitColor,
      );
    },
  };
}

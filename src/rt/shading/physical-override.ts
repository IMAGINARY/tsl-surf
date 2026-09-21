import {
  float,
  lightingContext,
  normalView,
  overrideNodes,
  positionView,
  positionViewDirection,
  select,
  vec3,
  vec4,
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
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
import { localPointToView, localVectorToView } from "../transform";
import type { SurfaceStandardMaterialProperties } from "../material";
import type { NormalizedVec3Node, Vec3Node } from "../types";
import type {
  ChannelSpec,
  ChannelValues,
  HitShadingInputs,
  PreparedShading,
  ShadingBackend,
} from "./types";

const { diffuseContribution, specularColorBlended } = TSL as unknown as {
  diffuseContribution: Node<"vec3">;
  specularColorBlended: Node<"color">;
};
const { roughness } = TSL as unknown as { roughness: Node<"float"> };

/**
 * The stock lighting context's coordinate slots and its single read: the
 * renderer-managed per-scene `LightsNode` evaluated by `PhysicalLightingModel`,
 * with the per-fragment globals the vertex pipeline normally bakes
 * (`normalView`, `positionViewDirection`) supplied per-hit via `overrideNodes`.
 * The coordinate values are view-space (the stock model's frame); the assign
 * targets live in `LightingMaterial` and the read output is frame-free.
 * `PhysicalLightingModel` is constructed with all optional features off (no
 * clearcoat/sheen/…), so `direct()` reads only the overridden globals; ambient
 * comes from the scene's `AmbientLight` (a member of the lights node) via the
 * model's indirect term. Light positions/colors are read live, so gizmo edits
 * are value-level (no rebuild); the light set is structural (the shader is
 * rebuilt when lights are added/removed).
 *
 * Build ONCE per fragment scope (AGENTS.md invariant 3): the lighting
 * context's internal accumulators (directDiffuse/…) are `.toVar()`s declared
 * a single time, and the shared `LightsNode` carries renderer-global state — a
 * second build aliases the first.
 */
export interface HitLighting {
  /** Outgoing light for the current var values — read ONCE per hit. */
  shade: Node<"vec3">;
  /** Per-hit unit surface normal, view space — assign before reading `shade`. */
  normal: Node<"vec3">;
  /** Per-hit view direction, view space — assign before reading `shade`. */
  viewDir: Node<"vec3">;
  /**
   * Per-hit surface position, view space — assign before reading `shade`.
   * Point/rect-area light nodes derive the light vector (and the LTC shading
   * point) from the global `positionView`, so this must be the hit, not the
   * box-face fragment. Unused by directional lights (harmless).
   */
  position: Node<"vec3">;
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

function buildLightsNode(lightsNode: LightsNode): StockLighting {
  // Mutable per-hit inputs, assigned before each `shade` read. Geometry in
  // view space, material values as straight quantities — the caller selects
  // front vs back per hit.
  const normalVar = vec3(0, 0, 1).toVar();
  const viewDirVar = vec3(0, 0, 1).toVar();
  const positionVar = vec3(0).toVar();
  const diffuseVar = vec3(0).toVar();
  const specularVar = vec3(0).toVar();
  const roughnessVar = float(0.5).toVar();

  const model = new PhysicalLightingModel();
  // The lights node already includes the scene's AmbientLight, whose
  // AmbientLightNode adds the fill irradiance (`context.irradiance`) that
  // feeds the model's indirect diffuse term. Omitting it would leave the
  // ray-traced surface darker than a mesh lit by the same rig.
  const lighting = lightingContext(lightsNode, model);
  // overrideNodes(overrides, flowNode) wraps the lights flow node, mapping
  // each per-vertex global to our mutable per-hit var. The overrides apply
  // while the wrapped node compiles, so each `shade` evaluation reads the
  // current var values. Cast: OverrideContextNode isn't typed as vec3.
  const shade = overrideNodes(
    [
      [normalView, normalVar],
      [positionViewDirection, viewDirVar],
      [positionView, positionVar],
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
      position: positionVar,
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
function selectMaterial(
  front: SurfaceStandardMaterialProperties,
  back: SurfaceStandardMaterialProperties,
  isFront: Node<"bool">,
): ChannelValues {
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
 * ONE stock-lighting evaluation from the view-space hit geometry, the lights
 * (already bound in `lighting`) and the side-selected material values.
 *
 * Frames (the stock model runs in view space):
 * - `lighting` must be in view space — the assigned `normal`/`viewDir` are
 *   read by `PhysicalLightingModel` as view-space quantities.
 * - `point`/`normal` must be in view space too: `point` is the view-space
 *   position (the view camera sits at the origin, so the view direction is
 *   `-normalize(point)`). The box → view map happens in the backend.
 * - the material values are frame-free.
 *
 * Assigns the `overrideNodes` vars, then reads `lighting.shade`; returns the
 * hit's RGBA (shaded rgb + the hit's side-selected alpha).
 *
 * The read re-emits the context's accumulator resets and sums the current
 * var values, so call this exactly ONCE per hit (see AGENTS.md).
 */
function shadeHit(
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
  lighting.position.assign(point);
  lightingMaterial.diffuse.assign(diffuse);
  lightingMaterial.specular.assign(specular);
  lightingMaterial.roughness.assign(roughness);
  const shaded = lighting.shade.toVar() as Node<"vec3">;
  return vec4(shaded, alpha) as Node<"vec4">;
}

/**
 * The override-based physical shading backend: the original per-hit
 * `PhysicalLightingModel` evaluation, with the vertex-pipeline globals and
 * the material property nodes supplied through `overrideNodes`. This is the
 * behavior-preserving first implementation of `ShadingBackend`; later
 * backends drive stock `Mesh*NodeMaterial`s instead.
 */
export class PhysicalOverrideBackend implements ShadingBackend<SurfaceStandardMaterialProperties> {
  readonly channels: readonly ChannelSpec[] = [
    { name: "diffuse", type: "vec3" },
    { name: "specular", type: "vec3" },
    { name: "roughness", type: "float" },
    { name: "alpha", type: "float" },
  ];

  prepare(_builder: NodeBuilder, lightsNode: LightsNode): PreparedShading {
    const { lighting, material } = buildLightsNode(lightsNode);
    return {
      shadeCore(inputs: HitShadingInputs, values: ChannelValues): Node<"vec4"> {
        const normal = faceForwardNormal(
          inputs.normal as NormalizedVec3Node,
          inputs.viewDir,
        );
        const viewPoint = localPointToView(inputs.point);
        const viewNormal = localVectorToView(normal).normalize();
        return shadeHit(
          lighting,
          viewPoint,
          viewNormal,
          material,
          values.diffuse as Node<"vec3">,
          values.specular as Node<"vec3">,
          values.roughness as Node<"float">,
          values.alpha as Node<"float">,
        );
      },
    };
  }

  select(
    front: SurfaceStandardMaterialProperties,
    back: SurfaceStandardMaterialProperties,
    isFront: Node<"bool">,
  ): ChannelValues {
    return selectMaterial(front, back, isFront);
  }
}

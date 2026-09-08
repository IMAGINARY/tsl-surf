import { float, vec3 } from "three/tsl";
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
 * Shade one ray-traced hit with the stock lighting pipeline: the scene's
 * `DirectionalLight`s evaluated by `PhysicalLightingModel`.
 *
 * The stock model runs in **view space** and reads per-fragment globals that
 * the vertex pipeline normally bakes (`normalView`, `positionViewDirection`)
 * plus the material property nodes (`diffuseContribution`,
 * `specularColorBlended`, `roughness`). We supply all of them per-hit via
 * `overrideNodes`, so the ray-traced normal/view/position drive the shading
 * instead of the proxy box's vertex varyings (the reason we bypassed the
 * stock pipeline before; see AGENTS.md).
 *
 * The returned `normalView`/`viewDirView`/`diffuse`/`specular`/`roughness`
 * are mutable vars; the caller assigns them per hit before reading `shade`,
 * which is how front/back material sets and the hit's geometry reach the
 * model. `PhysicalLightingModel` is constructed with all optional features
 * off (no clearcoat/sheen/…), so `direct()` reads only the overridden
 * globals — ambient comes from the scene's AmbientLight via the model's
 * indirect term.
 *
 * Light positions/colors are read live from the `DirectionalLight` objects,
 * so gizmo edits are value-level (no shader rebuild).
 */
export interface HitLighting {
  /** Recompute the outgoing light for the current var values (call after set). */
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

/**
 * Per-hit PBR lighting from the stock pipeline: the scene's `DirectionalLight`s
 * evaluated by `PhysicalLightingModel`.
 *
 * Build ONCE at Fn scope (AGENTS.md invariant 3): the lighting context's
 * internal accumulators (directDiffuse/…) are `.toVar()`s that must be
 * declared a single time. The per-hit geometry flows in through two mutable
 * override vars (`normalView`, `viewDirView`) that the caller assigns before
 * each read of `shade`.
 *
 * The stock model runs in **view space** and normally reads per-vertex
 * globals (`normalView`, `positionViewDirection`) plus material property
 * nodes (`diffuseContribution`, `specularColorBlended`, `roughness`). We
 * override all of them with mutable vars so the ray-traced hit — geometry
 * AND the per-side material — drives the shading instead of the proxy box's
 * vertex varyings (the reason we bypassed the stock pipeline before; see
 * AGENTS.md). `PhysicalLightingModel` is constructed with all optional
 * features off, so `direct()` reads only the overridden globals; ambient
 * comes from the scene's AmbientLight via the indirect term.
 *
 * Light positions/colors are read live from the `DirectionalLight` objects,
 * so gizmo edits are value-level (no shader rebuild).
 */
export function buildLightsNode(
  sceneLights: DirectionalLight[],
  ambient?: AmbientLight,
): HitLighting {
  // Mutable per-hit inputs, assigned before each `shade` read. Geometry in
  // view space, material values as straight quantities — the caller selects
  // front vs back per hit (shade.ts).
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
  // overrideNodes(overrides, flowNode) wraps the lights flow node, mapping each
  // per-vertex global to our mutable per-hit var. The overrides apply while
  // the wrapped node compiles, so each `shade` evaluation reads the current
  // var values. Cast: OverrideContextNode isn't typed as vec3.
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

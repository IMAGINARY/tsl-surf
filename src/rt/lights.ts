import { vec3, uniform } from "three/tsl";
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
import type { DirectionalLight } from "three";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import type { Vector3 } from "three";
import { shadeLight } from "./brdf";
import type { MaterialParams } from "./material";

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
 * Default three-point rig, expressed in world space. The initial directions
 * seed the live `lightDirUniforms`; the gizmo in main.ts mutates those
 * uniforms (value-level change, no rebuild).
 */
export const DEFAULT_LIGHTS: DirLight[] = [
  { dir: [-0.4, 0.6, -0.7], color: [1.1, 1.05, 0.95] }, // key (warm, front-upper-left)
  { dir: [0.6, 0.2, -0.4], color: [0.35, 0.42, 0.6] }, // fill (cool)
  { dir: [0.1, -0.5, 0.8], color: [0.55, 0.55, 0.65] }, // rim (from behind)
];

function normalize3(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Live world-space light directions, one persistent uniform per default-rig
 * light. Mutated by the TransformControls gizmo; read by accumulateLighting.
 */
export const lightDirUniforms: UniformNode<"vec3", Vector3>[] =
  DEFAULT_LIGHTS.map((light) => uniform(vec3(...normalize3(light.dir))));

export const AMBIENT: [number, number, number] = [0.14, 0.15, 0.19];

/**
 * Accumulate physically-based lighting over the default rig using Three's BSDF
 * modules. `normal` and `viewDir` are world space; light directions come from
 * the persistent `lightDirUniforms` (world space), so gizmo edits are
 * value-level uniform mutations.
 */
export function accumulateLighting(
  material: MaterialParams,
  normal: Node<"vec3">,
  viewDir: Node<"vec3">,
  lights: DirLight[] = DEFAULT_LIGHTS,
): Node<"vec3"> {
  const diffuseColor = material.diffuseColor;
  const f0 = material.f0;
  const roughness = material.roughness;

  // Ambient/hemispheric fill so unlit sides are not pure black.
  let acc: Node<"vec3"> = diffuseColor.mul(vec3(...AMBIENT));

  for (let i = 0; i < lights.length; i++) {
    const light = lights[i];
    const lightDir = lightDirUniforms[i].normalize();
    acc = acc.add(
      shadeLight({
        normal,
        viewDir,
        lightDir,
        lightColor: vec3(...light.color),
        diffuseColor,
        f0,
        roughness,
      }),
    );
  }

  return acc;
}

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
 * `hitNormalView` and `hitViewDirView` must already be view-space unit
 * vectors (the caller converts the world-space gradient normal and the
 * ray view direction). `PhysicalLightingModel` is constructed with all
 * optional features off (no clearcoat/sheen/…), so `direct()` reads only the
 * overridden globals — ambient comes from the scene's AmbientLight via the
 * model's indirect term.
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
 * override all of them so the ray-traced hit drives the shading instead of
 * the proxy box's vertex varyings (the reason we bypassed the stock pipeline
 * before; see AGENTS.md). `PhysicalLightingModel` is constructed with all
 * optional features off, so `direct()` reads only the overridden globals;
 * ambient comes from the scene's AmbientLight via the indirect term.
 *
 * Light positions/colors are read live from the `DirectionalLight` objects,
 * so gizmo edits are value-level (no shader rebuild).
 */
export function buildLightsNode(
  sceneLights: DirectionalLight[],
  material: MaterialParams,
): HitLighting {
  // Mutable per-hit inputs, assigned before each `shade` read.
  const normalViewVar = vec3(0, 0, 1).toVar();
  const viewDirVar = vec3(0, 0, 1).toVar();

  const model = new PhysicalLightingModel();
  const lighting = lightingContext(lights(sceneLights), model);
  // overrideNodes(overrides, flowNode) wraps the lights flow node, mapping each
  // per-vertex global to our mutable per-hit var. The overrides apply while
  // the wrapped node compiles, so each `shade` evaluation reads the current
  // var values. Cast: OverrideContextNode isn't typed as vec3.
  const shade = overrideNodes(
    [
      [normalView, normalViewVar],
      [positionViewDirection, viewDirVar],
      [diffuseContribution, material.diffuseColor],
      [specularColorBlended, material.f0],
      [roughness, material.roughness],
    ],
    lighting,
  ) as unknown as Node<"vec3">;

  return { shade, normalView: normalViewVar, viewDirView: viewDirVar };
}

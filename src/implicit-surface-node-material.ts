import { NodeMaterial, BackSide } from "three/webgpu";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import { buildSurfaceColorNode, type SurfaceConfig } from "./surface-node";

/**
 * The ray-traced implicit-surface material. A dedicated `NodeMaterial`
 * subclass rather than a repurposed `MeshBasicNodeMaterial`: the fragment
 * output is entirely procedural (the ray tracer), so the material owns the
 * transparent / back-side / depth-write contract.
 *
 * Lighting is NOT delegated to the stock material-level pass. The ray tracer
 * evaluates the stock `PhysicalLightingModel` per ray hit inside its own `Fn`
 * (see `rt/shade.ts`), so the material-level lighting pass is disabled
 * (`lights = false`). The lights themselves come from the material's own
 * `lightsNode` when set (selective lighting), otherwise the renderer-managed
 * per-scene `LightsNode` (`builder.lightsNode`), read once in `setup` — the
 * same node stock lit materials consume, so the surface is lit by whatever is
 * in the scene with no explicit light list.
 */
export class ImplicitSurfaceNodeMaterial extends NodeMaterial {
  constructor(private readonly cfg: SurfaceConfig) {
    super();
    // Lighting is evaluated per-hit inside the ray tracer's Fn; the
    // material-level pass would build the scene lights node a second time and
    // re-add ambient irradiance into the shared lighting globals.
    this.lights = false;
    this.transparent = true;
    this.side = BackSide;
    // The ray tracer writes the built-in depth output at the hit point (see
    // rt/shade.ts finalizeFragment) so overlays/future scene objects occlude
    // correctly.
    this.depthWrite = true;
  }

  setup(builder: NodeBuilder) {
    // Prefer the material's own `lightsNode` (selective lighting, the same
    // precedence NodeMaterial.setupLighting uses); otherwise fall back to the
    // renderer-managed per-scene lights node.
    //
    // NodeBuilder.lightsNode is public at runtime
    // (three/src/nodes/core/NodeBuilder.js:224) but missing from
    // @types/three's NodeBuilder declaration. This directive is a tripwire:
    // if @types/three ever declares the property, there is no error left to
    // suppress, TypeScript reports TS2578 "Unused '@ts-expect-error'
    // directive", and the build fails — forcing removal of this workaround.
    // @ts-expect-error NodeBuilder.lightsNode absent from @types/three
    const lightsNode: LightsNode | null = this.lightsNode ?? builder.lightsNode;
    if (lightsNode === null) {
      throw new Error(
        "ImplicitSurfaceNodeMaterial: builder.lightsNode is null; the material must " +
          "be rendered through a renderer with scene lighting enabled.",
      );
    }

    const surf = buildSurfaceColorNode(this.cfg, lightsNode);
    // Same shape as the previous MeshBasicNodeMaterial setup: the ray-traced
    // rgb feeds the diffuse color, its alpha feeds opacity. `setupDiffuseColor`
    // reads these before `super.setup` builds them.
    this.colorNode = surf.rgb;
    this.opacityNode = surf.a;
    return super.setup(builder);
  }
}

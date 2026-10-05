import { Fn, select, vec3, vec4 } from "three/tsl";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
import { Color } from "three";
import { localPointToView, localVectorToView } from "../transform";
import type { SurfaceMaterialProperties } from "../material";
import type { Vec3Node } from "../types";
import type {
  ChannelValues,
  HitShadingInputs,
  PreparedShading,
  ShadingBackend,
} from "./types";
import { faceForwardNormal, overrideHitGeometry } from "./geometry";

/** The channel whose value is the composited hit alpha. */
const ALPHA_CHANNEL = "opacity";

/**
 * Minimal structural view of a stock node material, as far as the shared
 * backend scaffold is concerned. Every concrete `Mesh*NodeMaterial` satisfies
 * it. The model-specific `*Node` inputs (`metalnessNode`, `specularNode`, …)
 * are not on this view — a {@link ShadingChannel} reaches them by name.
 */
export interface StockNodeMaterial {
  lights: boolean;
  colorNode: Node<any> | null;
  opacityNode: Node<any> | null;
  setupDiffuseColor(builder: NodeBuilder): unknown;
  setupVariants(builder: NodeBuilder): unknown;
  setupLighting(builder: NodeBuilder): unknown;
}

/**
 * One per-hit channel of a lighting model. A channel is named after a material
 * property and drives the stock material's `<name>Node` input (the naming
 * convention in `../material.ts`). The base derives the shade Fn's layout, the
 * per-hit argument assembly, the front/back `select`, and the stock material
 * node-input assignment from the channel list.
 */
export interface ShadingChannel<P> {
  /** Channel name; also the material property and the Fn layout input name. */
  readonly name: string;
  readonly type: "float" | "vec3";
  /** The material property node this channel reads (same field on both sides). */
  readonly source: (props: P) => Node<any>;
  /** Assign the stock material's `<name>Node` input that drives this channel. */
  readonly assign: (stock: StockNodeMaterial, node: Node<any>) => void;
}

/**
 * Build a `ShadingChannel.assign` that sets a named `*Node` input on the stock
 * material. The model-specific inputs are absent from {@link StockNodeMaterial}
 * (the shared view), so they are reached by name.
 */
export function setNode(
  name: string,
): (stock: StockNodeMaterial, node: Node<any>) => void {
  return (stock, node) => {
    (stock as unknown as Record<string, Node<any>>)[name] = node;
  };
}

/**
 * Derive a lighting model's per-hit channels from a material property class.
 * Every own enumerable property becomes one channel named after the property,
 * driving the stock material's `<name>Node` input. A `Color`-valued uniform is
 * a `vec3` channel read via `.rgb`; anything else is a `float`.
 *
 * `enabled` drops channels whose feature is not compiled in (used by Physical);
 * it defaults to all channels. `color` and `opacity` need no special handling:
 * the stock material wraps `colorNode` in `vec4(...)` itself, widening a vec3
 * with `1.0` (`NodeBuilder.format`), exactly as the reference sphere relies on.
 */
export function deriveChannels<P extends SurfaceMaterialProperties>(
  makeProps: () => P,
  enabled: (key: string) => boolean = () => true,
): readonly ShadingChannel<P>[] {
  const sample = makeProps() as unknown as Record<string, Node<any>>;
  const channels: ShadingChannel<P>[] = [];
  for (const key of Object.keys(sample)) {
    if (!enabled(key)) continue;
    const isColor = (sample[key] as { value?: unknown }).value instanceof Color;
    channels.push({
      name: key,
      type: isColor ? "vec3" : "float",
      source: (p) => {
        const node = (p as unknown as Record<string, Node<any>>)[key];
        return isColor ? (node as unknown as { rgb: Node<any> }).rgb : node;
      },
      assign: setNode(`${key}Node`),
    });
  }
  return channels;
}

/**
 * Shared `ShadingBackend` scaffold. Owns everything that does not depend on the
 * lighting model:
 *
 * - the per-hit geometry slots (`normalView` / `positionView` /
 *   `positionViewDirection` / `clearcoatNormalView`) and the `overrideNodes`
 *   wrapper around the shade Fn *call*;
 * - one self-contained shade `Fn` with a layout, so Three emits a real WGSL
 *   function and the lighting accumulators are function-local (branch-safe and
 *   re-entrant — see AGENTS.md);
 * - the shared prologue (box-local point/normal → view space), the
 *   `setupDiffuseColor` → `setupVariants` → `setupLighting` sequence, and the
 *   channel layout / argument assembly / front-back `select`.
 *
 * A subclass supplies only the stock material and the material property class;
 * {@link deriveChannels} turns the latter into the channel list. Enabling a
 * Physical feature is just enabling more channels — the layout, the per-hit
 * args, and the node inputs follow, so a disabled feature adds no code.
 */
export abstract class BaseShadingBackend<
  P extends SurfaceMaterialProperties,
> implements ShadingBackend<P> {
  /** Construct the stock material this backend drives (fresh per `prepare`). */
  protected abstract makeStockMaterial(): StockNodeMaterial;

  /** The material property class whose fields are this backend's channels. */
  protected abstract makeMaterialProps(): P;

  /** Drop channels whose feature is not compiled in (Physical overrides). */
  protected channelEnabled(_key: string): boolean {
    return true;
  }

  private _channels?: readonly ShadingChannel<P>[];

  private channels(): readonly ShadingChannel<P>[] {
    this._channels ??= deriveChannels(
      () => this.makeMaterialProps(),
      (key) => this.channelEnabled(key),
    );
    return this._channels;
  }

  prepare(builder: NodeBuilder, _lightsNode: LightsNode): PreparedShading {
    const stock = this.makeStockMaterial();
    // setupLighting builds the lighting context only when lights are on.
    stock.lights = true;

    // Per-hit geometry slots (module-scope `var<private>`). The function body
    // assigns these from its arguments; the model reads them through the
    // override map that wraps the call.
    const normalVar = vec3(0, 0, 1).toVar();
    const viewDirVar = vec3(0, 0, 1).toVar();
    const positionVar = vec3(0).toVar();

    const channels = this.channels();

    const layout: { [name: string]: string; return: string } = {
      return: "vec4",
      point: "vec3",
      normal: "vec3",
      viewDir: "vec3",
    };
    for (const c of channels) layout[c.name] = c.type;

    // Match three's native `positionViewDirection`: a constant `(0,0,1)` for
    // an orthographic camera, else the per-hit direction to the eye. An
    // orthographic camera's rays share one view direction, so using
    // `-viewPoint` here would shift the specular highlight off-center.
    const isOrthographic =
      (
        builder as unknown as {
          camera?: { isOrthographicCamera?: boolean };
        }
      ).camera?.isOrthographicCamera === true;

    const shadeFn = Fn(
      (a: Record<string, Node<any>>) => {
        const viewPoint = localPointToView(a.point as Vec3Node);
        const viewNormal = localVectorToView(
          faceForwardNormal(a.normal as Node<"vec3">, a.viewDir as Node<"vec3">),
        ).normalize();

        normalVar.assign(viewNormal);
        viewDirVar.assign(
          isOrthographic ? vec3(0, 0, 1) : viewPoint.negate().normalize(),
        );
        positionVar.assign(viewPoint);

        for (const c of channels) c.assign(stock, a[c.name]);

        stock.setupDiffuseColor(builder);
        stock.setupVariants(builder);
        const lit = stock.setupLighting(builder) as unknown as Node<"vec3">;

        return vec4(lit, a[ALPHA_CHANNEL] as Node<"float">);
      },
      layout,
    );

    return {
      shadeCore(inputs: HitShadingInputs, values: ChannelValues): Node<"vec4"> {
        const args: Record<string, Node<any>> = {
          point: inputs.point,
          normal: inputs.normal,
          viewDir: inputs.viewDir,
        };
        for (const c of channels) args[c.name] = values[c.name];
        const call = shadeFn(args);
        return overrideHitGeometry(call, {
          normal: normalVar,
          viewDir: viewDirVar,
          position: positionVar,
        });
      },
    };
  }

  select(front: P, back: P, isFront: Node<"bool">): ChannelValues {
    const out: ChannelValues = {};
    for (const c of this.channels()) {
      out[c.name] = select(isFront, c.source(front), c.source(back));
    }
    return out;
  }
}

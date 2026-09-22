import { Fn, select, vec3, vec4 } from "three/tsl";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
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
 * Declarative description of one model-specific channel (beyond the `color`
 * and `opacity` channels every model shares). A backend's `channels()` returns
 * the set its model reads; the base derives the shade Fn's layout, the
 * per-hit argument assembly, the front/back `select`, and the stock material
 * node-input assignment from it.
 */
export interface ShadingChannel<P> {
  /** Channel name; also the shade Fn's layout input name. */
  readonly name: string;
  readonly type: "float" | "vec3";
  /** The material property node this channel reads (same field on both sides). */
  readonly source: (props: P) => Node<any>;
  /** Assign the stock material's node input that drives this channel. */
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
 * Shared `ShadingBackend` scaffold. Owns everything that does not depend on the
 * lighting model:
 *
 * - the per-hit geometry slots (`normalView` / `positionView` /
 *   `positionViewDirection` / `clearcoatNormalView`) and the `overrideNodes`
 *   wrapper around the shade Fn *call*;
 * - one self-contained shade `Fn` with a layout, so Three emits a real WGSL
 *   function and the lighting accumulators are function-local (branch-safe and
 *   re-entrant — see AGENTS.md);
 * - the shared prologue (box-local point/normal → view space), the common
 *   `colorNode`/`opacityNode` wiring, the `setupDiffuseColor` → `setupVariants`
 *   → `setupLighting` sequence, and the `color`/`opacity` front/back `select`.
 *
 * A subclass supplies only the stock material and its model-specific channel
 * list. Enabling a Physical feature is just adding channels — the layout, the
 * per-hit args, and the node inputs follow, so a disabled feature adds no code.
 */
export abstract class BaseShadingBackend<
  P extends SurfaceMaterialProperties,
> implements ShadingBackend<P> {
  /** Construct the stock material this backend drives (fresh per `prepare`). */
  protected abstract makeStockMaterial(): StockNodeMaterial;

  /** Model-specific channels; `color`/`opacity` are handled by the base. */
  protected abstract channels(): readonly ShadingChannel<P>[];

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
      color: "vec3",
      opacity: "float",
    };
    for (const c of channels) layout[c.name] = c.type;

    const shadeFn = Fn(
      (a: Record<string, Node<any>>) => {
        const viewPoint = localPointToView(a.point as Vec3Node);
        const viewNormal = localVectorToView(
          faceForwardNormal(a.normal as Node<"vec3">, a.viewDir as Node<"vec3">),
        ).normalize();

        normalVar.assign(viewNormal);
        viewDirVar.assign(viewPoint.negate().normalize());
        positionVar.assign(viewPoint);

        stock.colorNode = vec4(a.color as Node<"vec3">, 1.0);
        stock.opacityNode = a.opacity as Node<"float">;
        for (const c of channels) c.assign(stock, a[c.name]);

        stock.setupDiffuseColor(builder);
        stock.setupVariants(builder);
        const lit = stock.setupLighting(builder) as unknown as Node<"vec3">;

        return vec4(lit, a.opacity as Node<"float">);
      },
      layout,
    );

    return {
      shadeCore(inputs: HitShadingInputs, values: ChannelValues): Node<"vec4"> {
        const args: Record<string, Node<any>> = {
          point: inputs.point,
          normal: inputs.normal,
          viewDir: inputs.viewDir,
          color: values.color,
          opacity: values.opacity,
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
    const out: ChannelValues = {
      color: select(
        isFront,
        front.color.rgb,
        back.color.rgb,
      ) as Node<"vec3">,
      opacity: select(isFront, front.opacity, back.opacity) as Node<"float">,
    };
    for (const c of this.channels()) {
      out[c.name] = select(isFront, c.source(front), c.source(back));
    }
    return out;
  }
}

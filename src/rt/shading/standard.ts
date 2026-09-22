import { MeshStandardNodeMaterial } from "three/webgpu";
import type { SurfaceStandardMaterialProperties } from "../material";
import {
  BaseShadingBackend,
  setNode,
  type ShadingChannel,
  type StockNodeMaterial,
} from "./base";

/**
 * The reference `ShadingBackend`: drives a stock `MeshStandardNodeMaterial`.
 * See `base.ts` for the shared layout-`Fn` / `overrideNodes` scaffold (the
 * non-obvious invariants live there and in AGENTS.md).
 *
 * Channels: `color` (vec3), `metalness` (float), `roughness` (float),
 * `opacity` (float).
 */
export class StandardBackend extends BaseShadingBackend<SurfaceStandardMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshStandardNodeMaterial();
  }

  protected channels(): readonly ShadingChannel<SurfaceStandardMaterialProperties>[] {
    return [
      {
        name: "metalness",
        type: "float",
        source: (p) => p.metalness,
        assign: setNode("metalnessNode"),
      },
      {
        name: "roughness",
        type: "float",
        source: (p) => p.roughness,
        assign: setNode("roughnessNode"),
      },
    ];
  }
}

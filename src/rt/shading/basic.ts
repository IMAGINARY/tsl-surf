import { MeshBasicNodeMaterial } from "three/webgpu";
import type { SurfaceBasicMaterialProperties } from "../material";
import {
  BaseShadingBackend,
  type ShadingChannel,
  type StockNodeMaterial,
} from "./base";

/**
 * `ShadingBackend` for the unlit Basic model, driving a stock
 * `MeshBasicNodeMaterial`. See `base.ts` for the shared layout-`Fn` /
 * `overrideNodes` scaffold and `standard.ts` for the reference backend.
 *
 * Channels: `color` (vec3), `opacity` (float) — no model-specific channels.
 */
export class BasicBackend extends BaseShadingBackend<SurfaceBasicMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshBasicNodeMaterial();
  }

  protected channels(): readonly ShadingChannel<SurfaceBasicMaterialProperties>[] {
    return [];
  }
}

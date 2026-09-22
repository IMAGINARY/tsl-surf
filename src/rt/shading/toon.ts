import { MeshToonNodeMaterial } from "three/webgpu";
import type { SurfaceToonMaterialProperties } from "../material";
import {
  BaseShadingBackend,
  type ShadingChannel,
  type StockNodeMaterial,
} from "./base";

/**
 * `ShadingBackend` for the banded Toon model, driving a stock
 * `MeshToonNodeMaterial`. See `base.ts` for the shared layout-`Fn` /
 * `overrideNodes` scaffold and `standard.ts` for the reference backend.
 *
 * Channels: `color` (vec3), `opacity` (float) — no model-specific channels.
 */
export class ToonBackend extends BaseShadingBackend<SurfaceToonMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshToonNodeMaterial();
  }

  protected channels(): readonly ShadingChannel<SurfaceToonMaterialProperties>[] {
    return [];
  }
}

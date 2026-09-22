import { MeshLambertNodeMaterial } from "three/webgpu";
import type { SurfaceLambertMaterialProperties } from "../material";
import {
  BaseShadingBackend,
  type ShadingChannel,
  type StockNodeMaterial,
} from "./base";

/**
 * `ShadingBackend` for the diffuse Lambert model, driving a stock
 * `MeshLambertNodeMaterial` (diffuse-only Phong). See `base.ts` for the shared
 * layout-`Fn` / `overrideNodes` scaffold and `standard.ts` for the reference
 * backend.
 *
 * Channels: `color` (vec3), `opacity` (float) — no model-specific channels.
 */
export class LambertBackend extends BaseShadingBackend<SurfaceLambertMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshLambertNodeMaterial();
  }

  protected channels(): readonly ShadingChannel<SurfaceLambertMaterialProperties>[] {
    return [];
  }
}

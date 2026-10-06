import { MeshBasicNodeMaterial } from "three/webgpu";
import { SurfaceBasicMaterialProperties } from "../material";
import { BaseShadingBackend, type StockNodeMaterial } from "./base";

/**
 * `ShadingBackend` for the unlit Basic model, driving a stock
 * `MeshBasicNodeMaterial`. See `base.ts` for the shared layout-`Fn` /
 * `overrideNodes` scaffold and the derived channel list.
 *
 * Channels: `color` (vec3), `opacity` (float) — no model-specific channels.
 */
export class BasicBackend extends BaseShadingBackend<SurfaceBasicMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshBasicNodeMaterial();
  }

  protected makeMaterialProps(): SurfaceBasicMaterialProperties {
    return new SurfaceBasicMaterialProperties();
  }
}

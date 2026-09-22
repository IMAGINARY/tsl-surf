import { MeshToonNodeMaterial } from "three/webgpu";
import { SurfaceToonMaterialProperties } from "../material";
import { BaseShadingBackend, type StockNodeMaterial } from "./base";

/**
 * `ShadingBackend` for the banded Toon model, driving a stock
 * `MeshToonNodeMaterial`. See `base.ts` for the shared layout-`Fn` /
 * `overrideNodes` scaffold and the derived channel list.
 *
 * Channels: `color` (vec3), `opacity` (float) — no model-specific channels.
 */
export class ToonBackend extends BaseShadingBackend<SurfaceToonMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshToonNodeMaterial();
  }

  protected makeMaterialProps(): SurfaceToonMaterialProperties {
    return new SurfaceToonMaterialProperties();
  }
}

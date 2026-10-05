import { MeshPhongNodeMaterial } from "three/webgpu";
import { SurfacePhongMaterialProperties } from "../material";
import { BaseShadingBackend, type StockNodeMaterial } from "./base";

/**
 * `ShadingBackend` for the Phong model, driving a stock
 * `MeshPhongNodeMaterial`. See `base.ts` for the shared layout-`Fn` /
 * `overrideNodes` scaffold and the derived channel list.
 *
 * Channels: `color` (vec3), `specular` (vec3), `shininess` (float),
 * `opacity` (float).
 */
export class PhongBackend extends BaseShadingBackend<SurfacePhongMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshPhongNodeMaterial();
  }

  protected makeMaterialProps(): SurfacePhongMaterialProperties {
    return new SurfacePhongMaterialProperties();
  }
}

import { MeshPhongNodeMaterial } from "three/webgpu";
import type { SurfacePhongMaterialProperties } from "../material";
import {
  BaseShadingBackend,
  setNode,
  type ShadingChannel,
  type StockNodeMaterial,
} from "./base";

/**
 * `ShadingBackend` for the Phong model, driving a stock
 * `MeshPhongNodeMaterial`. See `base.ts` for the shared layout-`Fn` /
 * `overrideNodes` scaffold and `standard.ts` for the reference backend.
 *
 * Channels: `color` (vec3), `specular` (vec3), `shininess` (float),
 * `alpha` (float).
 */
export class PhongBackend extends BaseShadingBackend<SurfacePhongMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshPhongNodeMaterial();
  }

  protected channels(): readonly ShadingChannel<SurfacePhongMaterialProperties>[] {
    return [
      {
        name: "specular",
        type: "vec3",
        source: (p) => p.specularColor.rgb,
        assign: setNode("specularNode"),
      },
      {
        name: "shininess",
        type: "float",
        source: (p) => p.shininess,
        assign: setNode("shininessNode"),
      },
    ];
  }
}

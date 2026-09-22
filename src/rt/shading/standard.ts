import { MeshStandardNodeMaterial } from "three/webgpu";
import { SurfaceStandardMaterialProperties } from "../material";
import { BaseShadingBackend, type StockNodeMaterial } from "./base";

/**
 * The reference `ShadingBackend`: drives a stock `MeshStandardNodeMaterial`.
 * See `base.ts` for the shared layout-`Fn` / `overrideNodes` scaffold and the
 * derived channel list (the non-obvious invariants live there and in AGENTS.md).
 *
 * Channels: `color` (vec3), `metalness` (float), `roughness` (float),
 * `opacity` (float).
 */
export class StandardBackend extends BaseShadingBackend<SurfaceStandardMaterialProperties> {
  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshStandardNodeMaterial();
  }

  protected makeMaterialProps(): SurfaceStandardMaterialProperties {
    return new SurfaceStandardMaterialProperties();
  }
}

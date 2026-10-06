import { MeshPhongNodeMaterial } from "three/webgpu";
import { sRGBTransferEOTF, sRGBTransferOETF, select, vec3 } from "three/tsl";
import { TSL } from "three/webgpu";
import LightingModel from "three/src/nodes/core/LightingModel.js";
import type { LightingModelDirectInput } from "three/src/nodes/core/LightingModel.js";
import type PhongLightingModel from "three/src/nodes/functions/PhongLightingModel.js";
import type Node from "three/src/nodes/core/Node.js";
import type NodeBuilder from "three/src/nodes/core/NodeBuilder.js";
import { SurfacePhongMaterialProperties } from "../material";
import { BaseShadingBackend, type StockNodeMaterial } from "./base";

/**
 * jsurf's Phong material/shading parameters. jsurf has no separate specular
 * color (its specular product is the light color scaled by intensity), so only
 * the diffuse/specular intensities and the shininess are needed. These are
 * jsurf shading internals: the backend owns the defaults and the renderer does
 * not pass them.
 */
export interface JsurfPhongParams {
  /** jsurf `diffuse_intensity`. */
  diffuseIntensity: number;
  /** jsurf `specular_intensity`. */
  specularIntensity: number;
  /** jsurf `shininess`. */
  shininess: number;
}

/** Default jsurf Phong parameters, applied when none are supplied. */
const JSURF_PHONG_DEFAULTS: JsurfPhongParams = {
  diffuseIntensity: 0.8,
  specularIntensity: 0.5,
  shininess: 30,
};

/**
 * The canonical property-node singletons, read from the `three/webgpu` `TSL`
 * namespace so they are the SAME instances the stock material assigns (the
 * source-module copies differ under Vite's chunk split and would read zero —
 * see AGENTS.md).
 */
const { diffuseColor, normalView, positionViewDirection } = TSL as unknown as {
  diffuseColor: Node<"vec4">;
  normalView: Node<"vec3">;
  positionViewDirection: Node<"vec3">;
};

/**
 * jsurf's Phong lighting model, evaluated in jsurf's raw (un-gamma-corrected)
 * display space. The material color is a canonical linear value, so it is
 * sRGB-encoded before shading (jsurf multiplies the display value) and the
 * accumulated light is sRGB-decoded before returning, so three's standard sRGB
 * output reproduces jsurf's bytes exactly.
 *
 * Reuses the shared scaffold (layout-`Fn`, per-hit geometry overrides, channel
 * layout) via {@link JsurfPhongNodeMaterial}; only the direct/indirect terms
 * and the final decode differ from the stock `PhongLightingModel`.
 */
export class JsurfPhongLightingModel extends LightingModel {
  constructor(private readonly params: JsurfPhongParams) {
    super();
  }

  /** The hit's material color in jsurf's display space. */
  private displayColor(): Node<"vec3"> {
    return sRGBTransferOETF(diffuseColor.rgb) as Node<"vec3">;
  }

  /**
   * jsurf `shadeWithMaterial`: `diffuse += (n·l) · color · diffuseIntensity`
   * and `specular += (n·h)^shininess · specularIntensity`, both scaled by the
   * light color and added only when `n·l > 0`.
   */
  direct(lightData: LightingModelDirectInput): void {
    const lightDirection = lightData.lightDirection as Node<"vec3">;
    const lightColor = lightData.lightColor as Node<"vec3">;
    const reflectedLight = lightData.reflectedLight as unknown as {
      directDiffuse: Node<"vec3">;
      directSpecular: Node<"vec3">;
    };
    const color = this.displayColor();

    const dotNL = normalView.dot(lightDirection).clamp();
    reflectedLight.directDiffuse.addAssign(
      dotNL.mul(lightColor).mul(this.params.diffuseIntensity).mul(color),
    );

    const halfDir = lightDirection.add(positionViewDirection).normalize();
    const dotNH = normalView.dot(halfDir).clamp();
    const specular = lightColor
      .mul(this.params.specularIntensity)
      .mul(dotNH.pow(this.params.shininess));

    reflectedLight.directSpecular.addAssign(
      select(dotNL.greaterThan(0), specular, vec3(0)),
    );
  }

  /** jsurf ambient: `color · ambientIntensity`, no `1/π` (BRDF_Lambert). */
  indirect(builder: NodeBuilder): void {
    const { irradiance, reflectedLight, ambientOcclusion } =
      builder.context as unknown as {
        irradiance: Node<"vec3">;
        reflectedLight: { indirectDiffuse: Node<"vec3"> };
        ambientOcclusion: Node<"float">;
      };
    reflectedLight.indirectDiffuse.addAssign(
      irradiance.mul(this.displayColor()).mul(ambientOcclusion),
    );
  }

  /** jsurf clamps the sum to `[0,1]`; decode to linear for the sRGB output. */
  finish(builder: NodeBuilder): void {
    const { outgoingLight } = builder.context as unknown as {
      outgoingLight: Node<"vec3">;
    };
    outgoingLight.assign(
      sRGBTransferEOTF(outgoingLight.clamp(0, 1)) as Node<"vec3">,
    );
  }
}

/**
 * Stock `MeshPhongNodeMaterial` driving {@link JsurfPhongLightingModel}. Only
 * the lighting model is swapped; the channel plumbing (`colorNode`,
 * `specularNode`, `shininessNode`) and the geometry overrides stay stock.
 */
class JsurfPhongNodeMaterial extends MeshPhongNodeMaterial {
  constructor(private readonly params: JsurfPhongParams) {
    super();
  }

  setupLightingModel(): PhongLightingModel {
    return new JsurfPhongLightingModel(
      this.params,
    ) as unknown as PhongLightingModel;
  }
}

/**
 * `ShadingBackend` for jsurf's Phong model. Unlike the stock `PhongBackend`
 * (used by the main app), this drives {@link JsurfPhongNodeMaterial} so the
 * direct/indirect terms reproduce jsurf exactly.
 *
 * Channels: `color` (vec3), `specular` (vec3, unused), `shininess` (float),
 * `opacity` (float).
 */
export class JsurfPhongBackend extends BaseShadingBackend<SurfacePhongMaterialProperties> {
  constructor(private readonly params: JsurfPhongParams = JSURF_PHONG_DEFAULTS) {
    super();
  }

  protected makeStockMaterial(): StockNodeMaterial {
    return new JsurfPhongNodeMaterial(this.params);
  }

  protected makeMaterialProps(): SurfacePhongMaterialProperties {
    return new SurfacePhongMaterialProperties();
  }
}

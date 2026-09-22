import { Fn, select, vec3, vec4 } from "three/tsl";
import { MeshPhongNodeMaterial } from "three/webgpu";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
import { localPointToView, localVectorToView } from "../transform";
import type { SurfacePhongMaterialProperties } from "../material";
import type { Vec3Node } from "../types";
import type {
  ChannelValues,
  HitShadingInputs,
  PreparedShading,
  ShadingBackend,
} from "./types";
import { faceForwardNormal, overrideHitGeometry } from "./geometry";

/**
 * `ShadingBackend` for the Phong model, driving a stock
 * `MeshPhongNodeMaterial`. See `standard.ts` for the layout-`Fn` /
 * `overrideNodes` rationale.
 *
 * Channels: `color` (vec3), `specular` (vec3), `shininess` (float),
 * `alpha` (float).
 */
export class PhongBackend implements ShadingBackend<SurfacePhongMaterialProperties> {
  prepare(builder: NodeBuilder, _lightsNode: LightsNode): PreparedShading {
    const stock = new MeshPhongNodeMaterial();
    stock.lights = true;

    const normalVar = vec3(0, 0, 1).toVar();
    const viewDirVar = vec3(0, 0, 1).toVar();
    const positionVar = vec3(0).toVar();

    const shadeFn = Fn(
      ({
        point,
        normal,
        viewDir,
        color,
        specular,
        shininess,
        alpha,
      }: {
        point: Vec3Node;
        normal: Node<"vec3">;
        viewDir: Node<"vec3">;
        color: Node<"vec3">;
        specular: Node<"vec3">;
        shininess: Node<"float">;
        alpha: Node<"float">;
      }) => {
        const viewPoint = localPointToView(point);
        const viewNormal = localVectorToView(
          faceForwardNormal(normal, viewDir),
        ).normalize();

        normalVar.assign(viewNormal);
        viewDirVar.assign(viewPoint.negate().normalize());
        positionVar.assign(viewPoint);

        stock.colorNode = vec4(color, 1.0);
        stock.shininessNode = shininess;
        stock.specularNode = specular;
        stock.opacityNode = alpha;

        stock.setupDiffuseColor(builder);
        stock.setupVariants(builder);
        const lit = stock.setupLighting(builder) as unknown as Node<"vec3">;

        return vec4(lit, alpha);
      },
      {
        return: "vec4",
        point: "vec3",
        normal: "vec3",
        viewDir: "vec3",
        color: "vec3",
        specular: "vec3",
        shininess: "float",
        alpha: "float",
      },
    );

    return {
      shadeCore(inputs: HitShadingInputs, values: ChannelValues): Node<"vec4"> {
        const call = shadeFn({
          point: inputs.point,
          normal: inputs.normal,
          viewDir: inputs.viewDir,
          color: values.color as Node<"vec3">,
          specular: values.specular as Node<"vec3">,
          shininess: values.shininess as Node<"float">,
          alpha: values.alpha as Node<"float">,
        });
        return overrideHitGeometry(call, {
          normal: normalVar,
          viewDir: viewDirVar,
          position: positionVar,
        });
      },
    };
  }

  select(
    front: SurfacePhongMaterialProperties,
    back: SurfacePhongMaterialProperties,
    isFront: Node<"bool">,
  ): ChannelValues {
    return {
      color: select(
        isFront,
        front.baseColor.rgb,
        back.baseColor.rgb,
      ) as Node<"vec3">,
      specular: select(
        isFront,
        front.specularColor.rgb,
        back.specularColor.rgb,
      ) as Node<"vec3">,
      shininess: select(
        isFront,
        front.shininess,
        back.shininess,
      ) as Node<"float">,
      alpha: select(isFront, front.alpha, back.alpha) as Node<"float">,
    };
  }
}

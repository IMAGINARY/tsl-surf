import { Fn, float, select, vec3, vec4 } from "three/tsl";
import { MeshPhysicalNodeMaterial } from "three/webgpu";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
import { localPointToView, localVectorToView } from "../transform";
import type { SurfacePhysicalMaterialProperties } from "../material";
import type { Vec3Node } from "../types";
import type {
  ChannelValues,
  HitShadingInputs,
  PreparedShading,
  ShadingBackend,
} from "./types";
import { faceForwardNormal, overrideHitGeometry } from "./geometry";

/**
 * `ShadingBackend` for the physically-based model, driving a stock
 * `MeshPhysicalNodeMaterial` with every optional feature off (clearcoat,
 * sheen, iridescence, anisotropy, transmission, dispersion, retroreflection
 * all default to 0). See `standard.ts` for the layout-`Fn` / `overrideNodes`
 * rationale.
 *
 * The stock material falls back to `builder.material` (our
 * `ImplicitSurfaceNodeMaterial`) for its IOR / specular-intensity / specular
 * color, which lacks those properties, so all three are supplied as nodes.
 * With `ior = 1.5`, `specularColor = white`, `specularIntensity = 1` the
 * specular response matches Standard's fixed 0.04 dielectric F0.
 *
 * Channels: `color` (vec3), `metalness` (float), `roughness` (float),
 * `alpha` (float).
 */
export class PhysicalBackend implements ShadingBackend<SurfacePhysicalMaterialProperties> {
  prepare(builder: NodeBuilder, _lightsNode: LightsNode): PreparedShading {
    const stock = new MeshPhysicalNodeMaterial();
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
        metalness,
        roughness,
        alpha,
      }: {
        point: Vec3Node;
        normal: Node<"vec3">;
        viewDir: Node<"vec3">;
        color: Node<"vec3">;
        metalness: Node<"float">;
        roughness: Node<"float">;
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
        stock.metalnessNode = metalness;
        stock.roughnessNode = roughness;
        stock.iorNode = float(1.5);
        stock.specularColorNode = vec3(1.0);
        stock.specularIntensityNode = float(1.0);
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
        metalness: "float",
        roughness: "float",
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
          metalness: values.metalness as Node<"float">,
          roughness: values.roughness as Node<"float">,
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
    front: SurfacePhysicalMaterialProperties,
    back: SurfacePhysicalMaterialProperties,
    isFront: Node<"bool">,
  ): ChannelValues {
    return {
      color: select(
        isFront,
        front.baseColor.rgb,
        back.baseColor.rgb,
      ) as Node<"vec3">,
      metalness: select(
        isFront,
        front.metalness,
        back.metalness,
      ) as Node<"float">,
      roughness: select(
        isFront,
        front.roughness,
        back.roughness,
      ) as Node<"float">,
      alpha: select(isFront, front.alpha, back.alpha) as Node<"float">,
    };
  }
}

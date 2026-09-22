import { Fn, overrideNodes, select, vec3, vec4 } from "three/tsl";
import { MeshStandardNodeMaterial, TSL } from "three/webgpu";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
import { localPointToView, localVectorToView } from "../transform";
import type { SurfaceStandardMaterialProperties } from "../material";
import type { Vec3Node } from "../types";
import type {
  ChannelSpec,
  ChannelValues,
  HitShadingInputs,
  PreparedShading,
  ShadingBackend,
} from "./types";

// Geometry globals must be the SAME node instances the stock material's
// lighting model reads. The TSL namespace of three/webgpu carries the
// canonical instances bundled with MeshStandardNodeMaterial; importing from
// three/tsl yields a different instance and the override silently misses.
const { normalView, normalViewGeometry, positionView, positionViewDirection } =
  TSL as unknown as {
    normalView: Node<"vec3">;
    normalViewGeometry: Node<"vec3">;
    positionView: Node<"vec3">;
    positionViewDirection: Node<"vec3">;
  };

/** Orient a unit normal toward the viewer (box-local; same frame as viewDir). */
function faceForwardNormal(
  gradient: Node<"vec3">,
  viewDir: Node<"vec3">,
): Node<"vec3"> {
  const s = gradient.dot(viewDir).sign();
  return gradient.mul(s);
}

/**
 * SPIKE (ticket 02): a `ShadingBackend` that drives a stock
 * `MeshStandardNodeMaterial` inside one self-contained shade `Fn`.
 *
 * The `Fn` is given a layout, so Three emits a real WGSL function (not an
 * inlined body) and every node var inside it — including the lighting
 * accumulators — becomes function-local. That is what makes the per-hit
 * lighting branch-safe and re-entrant.
 *
 * The hit geometry is injected through `overrideNodes` wrapped around the
 * function *call* (not inside the body): the override context is then active
 * while the function body is built, so the model's `normalView` /
 * `positionView` / `positionViewDirection` reads resolve to module-scope
 * per-hit slots that the body assigns before reading lighting. Wrapping the
 * body from the inside does not work — the body is built in a nested flow
 * where the override no longer applies.
 */
export class StandardBackend
  implements ShadingBackend<SurfaceStandardMaterialProperties>
{
  readonly channels: readonly ChannelSpec[] = [
    { name: "color", type: "vec3" },
    { name: "metalness", type: "float" },
    { name: "roughness", type: "float" },
    { name: "alpha", type: "float" },
  ];

  prepare(builder: NodeBuilder, _lightsNode: LightsNode): PreparedShading {
    const stock = new MeshStandardNodeMaterial();
    // setupLighting builds the context only when lights are on.
    stock.lights = true;

    // Per-hit geometry slots (module-scope `var<private>`). The function body
    // assigns these from its arguments; the model reads them through the
    // override map that wraps the call.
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
        return overrideNodes(
          [
            [normalView, normalVar],
            [normalViewGeometry, normalVar],
            [positionViewDirection, viewDirVar],
            [positionView, positionVar],
          ],
          call,
        ) as unknown as Node<"vec4">;
      },
    };
  }

  select(
    front: SurfaceStandardMaterialProperties,
    back: SurfaceStandardMaterialProperties,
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
